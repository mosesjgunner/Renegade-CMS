/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-04 — automation triggers, group posts and digests against a
 * real Payload/PostgreSQL instance (disposable *_release_acceptance
 * database; no network is touched — enqueue stops at drafts).
 *
 *   published-content — an article published before any rule
 *   exists produces nothing (charter §4 default OFF, proven
 *   through the real content afterChange hook); once an active,
 *   approved rule names the article source, the hook itself
 *   enqueues a review-gated draft for a newly published article,
 *   and the runner produces one for the earlier article.
 *
 *   community-event — an announcement published with no explicit
 *   distribute choice and no rule produces nothing (the CSI-02
 *   default, intact); with an active, approved community-event
 *   rule, the next announcement's distribution is enqueued by the
 *   rule; an explicit distribute:false still wins over the rule.
 *
 *   digest — with an active, approved digest rule, the runner
 *   enqueues exactly one digest draft for the closed window
 *   containing the site's public discussions, and a re-tick
 *   creates nothing new.
 *
 *   group-post — a published, approved room recap in a real
 *   `room_recaps` row is refused by the eligibility recheck with
 *   the substrate's named reasons and zero social rows.
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { publishCommunityAnnouncement } from '../../src/modules/community/announcements'
import { executeDbQuery } from '../../src/modules/community/db-query'
import type { CommunityActor } from '../../src/modules/community/contracts'
import { consumeMagicLink, issueMagicLink } from '../../src/modules/identity/member-identity'
import { digestWindowFor, runCommunityDigestTriggers } from '../../src/modules/social/digest'
import {
  COMMUNITY_ANNOUNCEMENT_EVENT,
  runPublishedContentTrigger,
} from '../../src/modules/social/distribution-triggers'
import { distributeGroupPost } from '../../src/modules/social/group-post-distribution'

const nonce = randomUUID().slice(0, 8)

let payload: Payload
let siteId = ''
let authorId = ''
let forumId = ''
let blueskyAccountId = ''

const authorActor = (): CommunityActor => ({
  kind: 'member',
  memberId: authorId,
  status: 'active',
  isStaff: false,
  isModerator: false,
})

async function makeMember(email: string): Promise<string> {
  const issued = await issueMagicLink(payload as never, email)
  const result = await consumeMagicLink(payload as never, issued.token!)
  return String(result!.memberId)
}

const body = (value: string) => ({
  root: {
    type: 'root',
    version: 1,
    children: [
      { type: 'paragraph', version: 1, children: [{ type: 'text', version: 1, text: value }] },
    ],
  },
})

async function createArticle(title: string, slug: string) {
  return payload.create({
    collection: 'content',
    data: {
      site: siteId,
      contentType: 'article',
      title,
      slug,
      summary: 'A short summary for distribution.',
      body: body('The article body.'),
      canonicalUrl: `/articles/${slug}`,
      visibility: 'public',
      moderationState: 'clear',
      status: 'published',
    } as never,
    overrideAccess: true,
  })
}

async function createRule(trigger: Record<string, unknown>, name: string) {
  return payload.create({
    collection: 'automation-definitions',
    data: {
      site: siteId,
      name,
      status: 'active',
      version: '1',
      trigger,
      actions: [{ type: 'notify' }],
      requiresApproval: true,
      approvedAt: new Date(Date.now() - 60_000).toISOString(),
    } as never,
    overrideAccess: true,
  })
}

async function draftsForSource(sourceId: string) {
  const found = await payload.find({
    collection: 'social-drafts',
    where: { site: { equals: siteId } },
    limit: 200,
    depth: 0,
    overrideAccess: true,
  })
  return (found.docs as any[]).filter((doc) => String(doc?.provenance?.sourceId ?? '') === sourceId)
}

async function digestDrafts() {
  const found = await payload.find({
    collection: 'social-drafts',
    where: {
      and: [{ site: { equals: siteId } }, { canonicalUrl: { equals: '/forums' } }],
    },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  return (found.docs as any[]).filter((doc) => doc?.provenance?.sourceType === 'community-digest')
}

beforeAll(async () => {
  payload = await getPayload({ config })
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: `CSI-04 ${nonce}`,
      slug: `csi04-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  siteId = String(site.id)

  authorId = await makeMember(`csi04-author-${nonce}@example.test`)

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

  const bluesky = await payload.create({
    collection: 'social-accounts',
    data: {
      site: siteId,
      displayName: `CSI-04 Bluesky ${nonce}`,
      network: 'bluesky',
      actorType: 'site',
      externalAccountId: `did:plc:csi04${nonce}`,
      capabilityState: 'available',
      capabilities: {},
    } as never,
    overrideAccess: true,
  })
  blueskyAccountId = String(bluesky.id)
})

afterAll(async () => {
  await payload.destroy()
})

describe('CSI-04 published-content trigger (real Payload)', () => {
  it('fires only under a rule: hook for new publishes, runner for earlier ones', async () => {
    const early = await createArticle(`CSI-04 Early ${nonce}`, `csi04-early-${nonce}`)
    // The afterChange hook ran during create — with no rule in
    // existence it must have produced nothing.
    expect(await draftsForSource(String(early.id))).toHaveLength(0)

    await createRule(
      { type: 'published-content', sourceType: 'article' },
      `CSI-04 content rule ${nonce}`,
    )

    const outcome = await runPublishedContentTrigger(payload as never, {
      siteId,
      sourceId: String(early.id),
    })
    expect(outcome.rule).not.toBeNull()
    expect(outcome.result?.enqueued).toBe(true)
    const earlyDrafts = await draftsForSource(String(early.id))
    expect(earlyDrafts).toHaveLength(1)
    expect(earlyDrafts[0]).toMatchObject({ status: 'draft', requiresReview: true })

    // A new publish now fires through the hook itself.
    const late = await createArticle(`CSI-04 Late ${nonce}`, `csi04-late-${nonce}`)
    const lateDrafts = await draftsForSource(String(late.id))
    expect(lateDrafts).toHaveLength(1)
    expect(lateDrafts[0]).toMatchObject({ status: 'draft', requiresReview: true })
    void blueskyAccountId
  })
})

describe('CSI-04 community-event trigger (real Payload)', () => {
  it('leaves the CSI-02 default intact without a rule, fires with one, yields to explicit false', async () => {
    const first = await publishCommunityAnnouncement(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: authorId,
        title: `No rule yet ${nonce}`,
        body: 'Published before any community-event rule exists.',
        visibility: 'public',
      },
      { siteId, actor: authorActor() },
    )
    expect(first.distribution).toBeUndefined()
    expect(await draftsForSource(String(first.discussion.id))).toHaveLength(0)

    await createRule(
      { type: 'community-event', event: COMMUNITY_ANNOUNCEMENT_EVENT },
      `CSI-04 community rule ${nonce}`,
    )

    const second = await publishCommunityAnnouncement(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: authorId,
        title: `Rule fires ${nonce}`,
        body: 'Published under an active community-event rule.',
        visibility: 'public',
      },
      { siteId, actor: authorActor() },
    )
    expect(second.distribution?.enqueued).toBe(true)
    const drafts = await draftsForSource(String(second.discussion.id))
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({ status: 'draft', requiresReview: true })

    const third = await publishCommunityAnnouncement(
      payload,
      {
        siteId,
        forumId,
        authorMemberId: authorId,
        title: `Explicit opt out ${nonce}`,
        body: 'The operator said no, explicitly.',
        visibility: 'public',
        distribute: false,
      },
      { siteId, actor: authorActor() },
    )
    expect(third.distribution).toBeUndefined()
    expect(await draftsForSource(String(third.discussion.id))).toHaveLength(0)
  })
})

describe('CSI-04 digest runner (real Payload)', () => {
  it('enqueues exactly one digest draft for the closed window and converges', async () => {
    await createRule(
      { type: 'community-event', event: 'community-digest', cadence: 'weekly', timeZone: 'UTC' },
      `CSI-04 digest rule ${nonce}`,
    )
    // Place this suite's announcement discussions inside the
    // current closed weekly window.
    const at = new Date()
    const window = digestWindowFor('weekly', 'UTC', at)
    const inside = new Date(window.start.getTime() + 3_600_000).toISOString()
    await executeDbQuery(payload, `UPDATE discussions SET created_at = $1 WHERE site_id = $2`, [
      inside,
      siteId,
    ])

    const outcomes = await runCommunityDigestTriggers(payload as never, { at })
    const mine = outcomes.filter((outcome) => outcome.siteId === siteId)
    expect(mine).toHaveLength(1)
    expect(mine[0].result?.enqueued).toBe(true)
    const drafts = await digestDrafts()
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({ status: 'draft', requiresReview: true })
    expect(String(drafts[0].title)).toContain('Community digest')

    const again = await runCommunityDigestTriggers(payload as never, { at })
    const againMine = again.filter((outcome) => outcome.siteId === siteId)
    expect(againMine).toHaveLength(1)
    if (againMine[0].result?.enqueued) expect(againMine[0].result.created).toBe(false)
    expect(await digestDrafts()).toHaveLength(1)
  })
})

describe('CSI-04 group-post adapter (real Payload)', () => {
  it('refuses a published recap with named reasons and zero social rows', async () => {
    const conversation = await executeDbQuery<{ id: string }>(
      payload,
      `INSERT INTO conversations (site_id, kind) VALUES ($1, 'group') RETURNING id`,
      [siteId],
    )
    const recapRows = await executeDbQuery<{ id: string }>(
      payload,
      `INSERT INTO room_recaps (site_id, source_conversation_id, destination_group_id, author_member_id, title, body, status, approved_by_member_id, published_at)
       VALUES ($1, $2, NULL, $3, $4, $5, 'published', $3, now()) RETURNING id`,
      [
        siteId,
        String(conversation[0].id),
        authorId,
        `Trail recap ${nonce}`,
        'We rode the river trail and planned the next one.',
      ],
    )
    const recapId = String(recapRows[0].id)

    const before = await payload.find({
      collection: 'social-drafts',
      where: { site: { equals: siteId } },
      limit: 200,
      depth: 0,
      overrideAccess: true,
    })
    const error = await distributeGroupPost(payload as never, {
      siteId,
      recapId,
    }).catch((e) => e)
    expect(error.code).toBe('SOCIAL_SOURCE_NOT_ELIGIBLE')
    expect(error.message).toContain('source-not-public:members')
    expect(error.message).toContain('missing-canonical-link')

    const after = await payload.find({
      collection: 'social-drafts',
      where: { site: { equals: siteId } },
      limit: 200,
      depth: 0,
      overrideAccess: true,
    })
    expect(after.docs).toHaveLength(before.docs.length)
    expect(await draftsForSource(recapId)).toHaveLength(0)
  })
})
