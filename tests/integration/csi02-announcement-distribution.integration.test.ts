/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-02 — community announcements into the existing scheduler,
 * real-Payload acceptance.
 *
 * The joined journey, end to end on a disposable
 * *_release_acceptance database with the deterministic AT-protocol
 * fixture (tests/rc03/provider-fixture.mjs, isolated on
 * 127.0.0.1:13162) as the Bluesky destination and X as the
 * manual-handoff destination:
 *
 *   A01 — publishing an announcement (with the operator's explicit
 *         distribute choice) produces exactly one social draft in
 *         the existing queue surface, born 'draft' with
 *         requiresReview, one variant per destination account;
 *         operator approval + scheduling then happen through the
 *         existing drafts-route write shape (replicated here at the
 *         service layer, as in the rc316 journey).
 *   A04 — the announcement's canonical public route resolves for
 *         an anonymous visitor (the forum page's own lookup +
 *         policy read + posts page).
 *   A07 — replaying the producer and draining the outbox create
 *         nothing new; re-executing a delivered queue item sends
 *         nothing twice.
 *   A05 — members-only, moderation-held, removed-first-post and
 *         cross-site announcements are refused at enqueue with
 *         zero distribution rows; an ordinary (undesignated)
 *         thread has no event and cannot be produced at all.
 *   A06 — after approval + scheduling, narrowing the announcement's
 *         visibility (Payload path) or removing it through
 *         moderation (raw-SQL path) withdraws the intent, and the
 *         executor's existing recheck delivers nothing.
 *
 * No real network is touched.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import {
  distributeCommunityAnnouncement,
  drainCommunityAnnouncementOutbox,
  publishCommunityAnnouncement,
} from '../../src/modules/community/announcements'
import { executeDbQuery } from '../../src/modules/community/db-query'
import { discussionPostsPage } from '../../src/modules/community/discussion-operations'
import { applyModerationAction } from '../../src/modules/community/moderation-actions'
import { evaluateCommunityPolicy } from '../../src/modules/community/policy'
import { createForumThread } from '../../src/modules/community/service'
import type { CommunityActor } from '../../src/modules/community/contracts'
import { consumeMagicLink, issueMagicLink } from '../../src/modules/identity/member-identity'
import { socialHash } from '../../src/modules/social/contracts'
import { encryptSecret } from '../../src/modules/social/security'
import { executeSocialQueueItem } from '../../src/modules/social/tasks'

const FIXTURE = 'http://127.0.0.1:13162'
const nonce = randomUUID().slice(0, 8)
const DID = `did:plc:csi02${nonce}`

let payload: Payload
let fixtureProc: ChildProcess | null = null
const originalAllowedOrigins = process.env.SOCIAL_LOCAL_ADAPTER_ORIGINS

let siteId = ''
let otherSiteId = ''
let userId = ''
let authorId = ''
let moderatorId = ''
let forumId = ''
let forumSlug = ''
let blueskyAccountId = ''
let xAccountId = ''

const authorActor = (): CommunityActor => ({
  kind: 'member',
  memberId: authorId,
  status: 'active',
  isStaff: false,
  isModerator: false,
})

async function fixtureState(): Promise<any> {
  const res = await fetch(`${FIXTURE}/state`)
  return res.json()
}
async function fixtureUp(): Promise<boolean> {
  try {
    return (await fetch(`${FIXTURE}/state`)).ok
  } catch {
    return false
  }
}

const idOf = (value: any): string =>
  value && typeof value === 'object' ? String(value.id ?? '') : String(value ?? '')

async function makeMember(email: string): Promise<string> {
  const issued = await issueMagicLink(payload as never, email)
  const result = await consumeMagicLink(payload as never, issued.token!)
  return String(result!.memberId)
}

async function draftsAt(canonicalUrl: string) {
  const found = await payload.find({
    collection: 'social-drafts',
    where: {
      and: [{ site: { equals: siteId } }, { canonicalUrl: { equals: canonicalUrl } }],
    },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  return found.docs as any[]
}

async function variantsOf(draftId: string) {
  const found = await payload.find({
    collection: 'social-network-variants',
    where: { draft: { equals: draftId } },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  return found.docs as any[]
}

/**
 * The operator half of the journey, replicating the drafts route's
 * approve + schedule write shape field for field (the route itself
 * is exercised by the rc316 journey): approval hash per variant,
 * then one queue item per approved variant keyed
 * `scheduled:draft:<draftId>:<variantId>:<approvalHash>`.
 */
async function approveAndSchedule(draftId: string): Promise<Map<string, string>> {
  const variants = await variantsOf(draftId)
  const now = new Date().toISOString()
  for (const variant of variants) {
    const hash = socialHash({
      network: variant.network,
      text: variant.text,
      linkUrl: variant.linkUrl,
      attachments: (variant.attachments ?? []).map((att: any) => ({
        mediaAssetId: idOf(att),
        role: 'image' as const,
      })),
    })
    await payload.update({
      collection: 'social-network-variants',
      id: variant.id,
      data: {
        status: 'approved',
        approvalHash: hash,
        approvedAt: now,
        approvedBy: userId,
      } as never,
      overrideAccess: true,
    })
    variant.approvalHash = hash
  }
  await payload.update({
    collection: 'social-drafts',
    id: draftId,
    data: { status: 'approved' } as never,
    overrideAccess: true,
  })
  const queueByNetwork = new Map<string, string>()
  for (const variant of variants) {
    const key = `scheduled:draft:${draftId}:${variant.id}:${variant.approvalHash}`
    const queue = await payload.create({
      collection: 'social-queue-items',
      data: {
        variant: variant.id,
        account: idOf(variant.account),
        scheduledFor: new Date(Date.now() - 60_000).toISOString(),
        timeZone: 'UTC',
        status: 'scheduled',
        idempotencyKey: key,
      } as never,
      overrideAccess: true,
    })
    await payload.update({
      collection: 'social-network-variants',
      id: variant.id,
      data: { status: 'scheduled' } as never,
      overrideAccess: true,
    })
    queueByNetwork.set(String(variant.network), String(queue.id))
  }
  await payload.update({
    collection: 'social-drafts',
    id: draftId,
    data: { status: 'scheduled' } as never,
    overrideAccess: true,
  })
  return queueByNetwork
}

beforeAll(async () => {
  process.env.SOCIAL_LOCAL_ADAPTER_ORIGINS = FIXTURE
  if (await fixtureUp()) throw new Error('CSI-02 fixture port is already occupied')
  fixtureProc = spawn('node', ['tests/rc03/provider-fixture.mjs'], {
    cwd: process.cwd(),
    stdio: 'ignore',
    env: { ...process.env, SOCIAL_FIXTURE_PORT: '13162' },
  })
  const t0 = Date.now()
  while (!(await fixtureUp())) {
    if (Date.now() - t0 > 30_000) throw new Error('provider fixture did not start')
    await new Promise((r) => setTimeout(r, 500))
  }

  payload = await getPayload({ config })

  const site = await payload.create({
    collection: 'sites',
    data: {
      name: `CSI-02 ${nonce}`,
      slug: `csi02-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  siteId = String(site.id)
  const otherSite = await payload.create({
    collection: 'sites',
    data: {
      name: `CSI-02 other ${nonce}`,
      slug: `csi02-other-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  otherSiteId = String(otherSite.id)

  const user = await payload.create({
    collection: 'users',
    data: { email: `csi02-operator-${nonce}@example.test`, role: 'administrator' } as never,
    overrideAccess: true,
  })
  userId = String(user.id)

  authorId = await makeMember(`csi02-author-${nonce}@example.test`)
  moderatorId = await makeMember(`csi02-mod-${nonce}@example.test`)

  const section = await payload.create({
    collection: 'forum-sections',
    data: { site: siteId, name: `General ${nonce}`, slug: `general-${nonce}` } as never,
    overrideAccess: true,
  })
  const forum = await payload.create({
    collection: 'forums',
    data: {
      site: siteId,
      section: String(section.id),
      name: `Announcements ${nonce}`,
      slug: `ann-${nonce}`,
    } as never,
    overrideAccess: true,
  })
  forumId = String(forum.id)
  forumSlug = `ann-${nonce}`

  const bluesky = await payload.create({
    collection: 'social-accounts',
    data: {
      site: siteId,
      displayName: `CSI-02 Bluesky ${nonce}`,
      network: 'bluesky',
      actorType: 'site',
      externalAccountId: DID,
      capabilityState: 'available',
      capabilities: {},
      credentialHealth: 'healthy',
      connectionReference: `enc:${encryptSecret(
        // The fixture's session DID is `did:plc:<identifier>` — the
        // credential identifier is the bare handle, as in rc316.
        JSON.stringify({ identifier: `csi02${nonce}`, appPassword: 'pw', service: FIXTURE }),
      )}`,
    } as never,
    overrideAccess: true,
  })
  blueskyAccountId = String(bluesky.id)
  const x = await payload.create({
    collection: 'social-accounts',
    data: {
      site: siteId,
      displayName: `CSI-02 X ${nonce}`,
      network: 'x',
      actorType: 'site',
      externalAccountId: `csi02-x-${nonce}`,
      capabilityState: 'available',
      capabilities: {},
    } as never,
    overrideAccess: true,
  })
  xAccountId = String(x.id)
}, 240_000)

afterAll(async () => {
  if (payload) await payload.destroy()
  fixtureProc?.kill()
  if (originalAllowedOrigins === undefined) delete process.env.SOCIAL_LOCAL_ADAPTER_ORIGINS
  else process.env.SOCIAL_LOCAL_ADAPTER_ORIGINS = originalAllowedOrigins
})

describe('CSI-02 announcement distribution (real Payload)', () => {
  it('A01/A04/A07: announcement → one draft in the queue → approved, scheduled, delivered once; X parks as manual handoff', async () => {
    const published = await publishCommunityAnnouncement(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: authorId,
        title: `Launch Day ${nonce}`,
        body: 'The community hub is live. Come say hello and meet the neighbours.',
        distribute: { createdById: userId },
      },
      { siteId, actor: authorActor() },
    )
    expect(published.eventId).toBeTruthy()
    expect(published.distribution?.enqueued).toBe(true)
    const discussionId = String(published.discussion.id)
    const canonicalPath = String(published.discussion.canonicalPath)
    expect(canonicalPath).toBe(`/forums/${forumSlug}/launch-day-${nonce}`)

    // The durable event is the producer's trigger record.
    const events = await executeDbQuery<{ count: string }>(
      payload,
      `SELECT count(*)::text AS count FROM outbox_events
       WHERE event_type = 'community.announcement.published.v1'
         AND payload->>'discussion_id' = $1`,
      [discussionId],
    )
    expect(Number(events[0]?.count)).toBe(1)

    // A01: exactly one draft, born into review, one variant per account.
    const drafts = await draftsAt(canonicalPath)
    expect(drafts).toHaveLength(1)
    const draft = drafts[0]
    expect(draft.status).toBe('draft')
    expect(draft.requiresReview).toBe(true)
    expect(draft.provenance).toMatchObject({
      source: 'source-adapter',
      sourceType: 'community-announcement',
      sourceId: discussionId,
    })
    const variants = await variantsOf(String(draft.id))
    expect(variants).toHaveLength(2)
    for (const variant of variants) {
      expect(variant.status).toBe('draft')
      expect(variant.linkUrl).toBe(canonicalPath)
      expect(variant.text).toContain(`Launch Day ${nonce}`)
      expect(variant.text).toContain(canonicalPath)
    }

    // A04 (local half): the public route resolves anonymously — the
    // forum page's own lookup shape, policy read, and posts page.
    const found = await payload.find({
      collection: 'discussions',
      where: {
        and: [
          { site: { equals: siteId } },
          { forum: { equals: forumId } },
          { canonicalPath: { equals: canonicalPath } },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect(found.docs).toHaveLength(1)
    const anonymous = { kind: 'anonymous', isStaff: false, isModerator: false } as const
    const readDecision = evaluateCommunityPolicy(
      { siteId, actor: anonymous as never },
      {
        siteId,
        ownerId: authorId,
        visibility: 'public',
        moderationState: 'clear',
        status: 'open',
      },
      'read',
    )
    expect(readDecision.allowed).toBe(true)
    const page = await discussionPostsPage(payload, discussionId, {
      siteId,
      actor: anonymous as never,
    })
    expect(page.posts.length).toBeGreaterThanOrEqual(1)
    expect(String((page.posts[0] as any).body)).toContain('community hub is live')

    // A07: producer replay + outbox drain create nothing new.
    const replay = await distributeCommunityAnnouncement(payload, {
      siteId,
      discussionId,
      createdById: userId,
    })
    expect(replay.enqueued && replay.created).toBe(false)
    const drained = await drainCommunityAnnouncementOutbox(payload, { siteId })
    expect(drained).toHaveLength(1)
    expect(await draftsAt(canonicalPath)).toHaveLength(1)
    expect(await variantsOf(String(draft.id))).toHaveLength(2)

    // Operator approval + scheduling through the existing shape.
    const queueByNetwork = await approveAndSchedule(String(draft.id))

    const createsBefore = (await fixtureState()).creates[DID] ?? 0
    const delivered = await executeSocialQueueItem(payload, {
      queueItemId: queueByNetwork.get('bluesky')!,
      workerId: 'csi02-test',
    })
    expect(delivered.output.status).toBe('published')
    expect((await fixtureState()).creates[DID]).toBe(createsBefore + 1)
    const external = await payload.find({
      collection: 'external-posts',
      where: { variant: { equals: String(variants.find((v) => v.network === 'bluesky')!.id) } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    expect(external.docs).toHaveLength(1)

    // Replay of a delivered item sends nothing twice.
    const replayed = await executeSocialQueueItem(payload, {
      queueItemId: queueByNetwork.get('bluesky')!,
      workerId: 'csi02-test',
    })
    expect(replayed.output.skipped).toBe(true)
    expect((await fixtureState()).creates[DID]).toBe(createsBefore + 1)

    // The restricted destination parks as a manual handoff carrying
    // the approved copy — never a fabricated API success (A03 shape).
    const handedOff = await executeSocialQueueItem(payload, {
      queueItemId: queueByNetwork.get('x')!,
      workerId: 'csi02-test',
    })
    expect(handedOff.output.status).toBe('manual-handoff')
    expect(handedOff.output.handoff?.text).toContain(canonicalPath)
    const xExternal = await payload.find({
      collection: 'external-posts',
      where: { variant: { equals: String(variants.find((v) => v.network === 'x')!.id) } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    expect(xExternal.docs).toHaveLength(0)
  }, 120_000)

  it('A05: ineligible and undesignated sources are refused with zero distribution rows', async () => {
    const refuse = async (discussionId: string, canonicalPath: string, code: string) => {
      await expect(
        distributeCommunityAnnouncement(payload, { siteId, discussionId }),
      ).rejects.toMatchObject({ code })
      expect(await draftsAt(canonicalPath)).toHaveLength(0)
    }

    // Members-only announcement: published and designated, but its
    // visibility is not public.
    const membersOnly = await publishCommunityAnnouncement(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: authorId,
        title: `Members Note ${nonce}`,
        body: 'For members only.',
        visibility: 'members',
      },
      { siteId, actor: authorActor() },
    )
    await refuse(
      String(membersOnly.discussion.id),
      String(membersOnly.discussion.canonicalPath),
      'SOCIAL_SOURCE_NOT_ELIGIBLE',
    )

    // Removed first post: the announcement's body is gone.
    const removedPost = await publishCommunityAnnouncement(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: authorId,
        title: `Pulled Note ${nonce}`,
        body: 'This will be pulled.',
      },
      { siteId, actor: authorActor() },
    )
    await payload.update({
      collection: 'discussion-posts',
      id: String(removedPost.firstPost.id),
      data: { status: 'removed', moderationState: 'removed' } as never,
      overrideAccess: true,
    })
    await refuse(
      String(removedPost.discussion.id),
      String(removedPost.discussion.canonicalPath),
      'SOCIAL_SOURCE_NOT_ELIGIBLE',
    )

    // Moderation-held discussion.
    const held = await publishCommunityAnnouncement(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: authorId,
        title: `Held Note ${nonce}`,
        body: 'Awaiting review.',
      },
      { siteId, actor: authorActor() },
    )
    await payload.update({
      collection: 'discussions',
      id: String(held.discussion.id),
      data: { moderationState: 'review' } as never,
      overrideAccess: true,
    })
    await refuse(
      String(held.discussion.id),
      String(held.discussion.canonicalPath),
      'SOCIAL_SOURCE_NOT_ELIGIBLE',
    )

    // Cross-site: the announcement belongs to site A; site B cannot
    // distribute it.
    await expect(
      distributeCommunityAnnouncement(payload, {
        siteId: otherSiteId,
        discussionId: String(held.discussion.id),
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SOURCE_SITE_MISMATCH' })

    // An ordinary thread is not an announcement: no designation, no
    // durable event, no producer path at all.
    const ordinary = await createForumThread(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: authorId,
        title: `Ordinary Thread ${nonce}`,
        body: 'Just a thread.',
      },
      { siteId, actor: authorActor() },
    )
    await expect(
      distributeCommunityAnnouncement(payload, {
        siteId,
        discussionId: String(ordinary.discussion.id),
      }),
    ).rejects.toMatchObject({ code: 'ANNOUNCEMENT_EVENT_MISSING' })
    expect(await draftsAt(String(ordinary.discussion.canonicalPath))).toHaveLength(0)
  }, 120_000)

  it('A06: a post-scheduling visibility change withdraws the intent; the executor delivers nothing', async () => {
    const published = await publishCommunityAnnouncement(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: authorId,
        title: `Quiet Update ${nonce}`,
        body: 'This announcement will be pulled back to members only.',
        distribute: { accountIds: [blueskyAccountId], createdById: userId },
      },
      { siteId, actor: authorActor() },
    )
    const discussionId = String(published.discussion.id)
    const canonicalPath = String(published.discussion.canonicalPath)
    const drafts = await draftsAt(canonicalPath)
    expect(drafts).toHaveLength(1)
    const queueByNetwork = await approveAndSchedule(String(drafts[0].id))
    const queueId = queueByNetwork.get('bluesky')!

    const createsBefore = (await fixtureState()).creates[DID] ?? 0
    await payload.update({
      collection: 'discussions',
      id: discussionId,
      data: { visibility: 'members' } as never,
      overrideAccess: true,
    })

    const queue = await payload.findByID({
      collection: 'social-queue-items',
      id: queueId,
      depth: 0,
      overrideAccess: true,
    })
    expect((queue as any).status).toBe('cancelled')
    const draftAfter = await payload.findByID({
      collection: 'social-drafts',
      id: String(drafts[0].id),
      depth: 0,
      overrideAccess: true,
    })
    expect((draftAfter as any).status).toBe('cancelled')
    expect((draftAfter as any).provenance.distributionWithdrawn.reason).toBe(
      'announcement-eligibility-lost',
    )

    const executed = await executeSocialQueueItem(payload, {
      queueItemId: queueId,
      workerId: 'csi02-test',
    })
    expect(executed.output.skipped).toBe(true)
    expect((await fixtureState()).creates[DID] ?? 0).toBe(createsBefore)
  }, 120_000)

  it('A06: moderation removal through the raw-SQL action path withdraws the intent', async () => {
    const published = await publishCommunityAnnouncement(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: authorId,
        title: `Struck Note ${nonce}`,
        body: 'This announcement will be removed by moderation.',
        distribute: { accountIds: [blueskyAccountId], createdById: userId },
      },
      { siteId, actor: authorActor() },
    )
    const discussionId = String(published.discussion.id)
    const canonicalPath = String(published.discussion.canonicalPath)
    const drafts = await draftsAt(canonicalPath)
    expect(drafts).toHaveLength(1)
    const queueByNetwork = await approveAndSchedule(String(drafts[0].id))
    const queueId = queueByNetwork.get('bluesky')!

    const createsBefore = (await fixtureState()).creates[DID] ?? 0
    const caseRows = await executeDbQuery<{ id: string }>(
      payload,
      `INSERT INTO moderation_cases (site_id, target_type, target_id)
       VALUES ($1, 'discussion', $2) RETURNING id`,
      [siteId, discussionId],
    )
    await applyModerationAction(payload, {
      siteId,
      caseId: String(caseRows[0]!.id),
      actorMemberId: moderatorId,
      targetType: 'discussion',
      targetId: discussionId,
      action: 'remove',
      scope: 'object',
      scopeId: discussionId,
      reason: 'CSI-02 acceptance: announcement removed after scheduling.',
    })

    const discussion = await payload.findByID({
      collection: 'discussions',
      id: discussionId,
      depth: 0,
      overrideAccess: true,
    })
    expect((discussion as any).moderationState).toBe('removed')
    const queue = await payload.findByID({
      collection: 'social-queue-items',
      id: queueId,
      depth: 0,
      overrideAccess: true,
    })
    expect((queue as any).status).toBe('cancelled')

    const executed = await executeSocialQueueItem(payload, {
      queueItemId: queueId,
      workerId: 'csi02-test',
    })
    expect(executed.output.skipped).toBe(true)
    expect((await fixtureState()).creates[DID] ?? 0).toBe(createsBefore)
  }, 120_000)
})
