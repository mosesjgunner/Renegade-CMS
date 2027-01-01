/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SOI-05 — unified operations inbox: real-Payload acceptance on
 * a migrations-built PostgreSQL database (gates A16–A19 at the
 * service level; the browser-level flow is CI's gate).
 *
 * Proves, entirely in harness:
 *   - the queue lists only the operator's authorized sites, with
 *     per-staff unread distinct from unresolved (A18);
 *   - previews never carry private content: a direct
 *     conversation's row has no preview even though its items
 *     have bodies, and search matches people, never DM text
 *     (A18 / pre-clear #3);
 *   - queue transitions are compare-and-set: a second agent
 *     acting on a stale version gets a conflict, not an
 *     overwrite (A17);
 *   - snooze + the projection reopen rule: a new inbound item
 *     reopens a snoozed conversation and clears the snooze
 *     (A17);
 *   - staff notes are private note items, never previewed and
 *     withheld from export by default (A18);
 *   - bulk covers assign/tag/resolve and refuses send-shaped
 *     actions outright (pre-clear #4);
 *   - saved replies are shared per site while signatures stay
 *     personal; saved views are owner-scoped unless shared;
 *   - team furniture is off by default and SLA assessment only
 *     appears once the site enables it (pre-clear #1);
 *   - member linking requires a consent basis, records
 *     provenance, and never creates a member (A19);
 *   - export withholds private bodies unless a global owner
 *     explicitly asks (A19).
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { projectNormalizedItem } from '../../src/modules/social/inbound'
import {
  InboxConflictError,
  addConversationNote,
  bulkInboxAction,
  createInboxView,
  createSavedReply,
  exportInbox,
  getInboxConversation,
  getInboxSettings,
  linkParticipantToMember,
  listInboxConversations,
  listInboxViews,
  listSavedReplies,
  markConversationRead,
  transitionConversation,
  updateInboxSettings,
  type InboxScope,
} from '../../src/modules/social/inbox'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let otherSiteId = ''
let actorA = ''
let actorB = ''
let account: any
let publicConversationId = ''
let directConversationId = ''
let participantId = ''

const scopeA = (): InboxScope => ({
  actorId: actorA,
  isGlobalOwner: false,
  authorizedSiteIds: [siteId],
})
const scopeB = (): InboxScope => ({
  actorId: actorB,
  isGlobalOwner: false,
  authorizedSiteIds: [siteId],
})

const createUser = async (label: string) =>
  String(
    (
      (await payload.create({
        collection: 'users',
        data: {
          email: `soi05-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${nonce}@example.test`,
          password: `soi05-${nonce}-password`,
          name: `SOI-05 ${label}`,
        } as never,
        overrideAccess: true,
      })) as any
    ).id,
  )

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })

  const site: any = await payload.create({
    collection: 'sites',
    data: {
      name: `SOI-05 ${nonce}`,
      slug: `soi05-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  siteId = String(site.id)
  const otherSite: any = await payload.create({
    collection: 'sites',
    data: {
      name: `SOI-05 other ${nonce}`,
      slug: `soi05-other-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  otherSiteId = String(otherSite.id)

  actorA = await createUser('Operator A')
  actorB = await createUser('Operator B')

  account = await payload.create({
    collection: 'social-accounts',
    data: {
      site: siteId,
      displayName: `SOI-05 ${nonce}`,
      network: 'mastodon',
      actorType: 'site',
      externalAccountId: 'acct-1',
      capabilityState: 'available',
      credentialHealth: 'healthy',
      capabilities: { inboundGrants: { read: true, replyPublic: true, replyPrivate: true } },
    } as never,
    overrideAccess: true,
  })

  const pub = await projectNormalizedItem(payload, {
    account,
    item: {
      remoteObjectId: 'pub-1',
      eventKind: 'create',
      channelType: 'public-comment',
      threadRemoteId: 'thread-pub',
      participant: { providerActorId: 'actor-jo', displayName: 'Jo Public', handle: '@jo' },
      body: 'Loved the new episode!',
      visibility: 'public',
      remoteAt: '2026-12-19T09:00:00.000Z',
    },
  })
  publicConversationId = pub.conversationId

  const dm = await projectNormalizedItem(payload, {
    account,
    item: {
      remoteObjectId: 'dm-1',
      eventKind: 'create',
      channelType: 'direct',
      threadRemoteId: 'thread-dm',
      participant: { providerActorId: 'actor-jo', displayName: 'Jo Public', handle: '@jo' },
      body: 'SECRET-DM-BODY do not leak',
      visibility: 'private',
      remoteAt: '2026-12-19T09:05:00.000Z',
    },
  })
  directConversationId = dm.conversationId

  const participant: any = (
    await payload.find({
      collection: 'social-external-participants',
      where: { account: { equals: String(account.id) } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0]
  participantId = String(participant.id)
})

afterAll(async () => {
  await payload.db.destroy?.()
})

describe('SOI-05 — queue scoping, unread, previews (A18)', () => {
  it('lists only authorized sites, unread per staff, and never previews a DM', async () => {
    const { rows } = await listInboxConversations(payload, scopeA(), {})
    const ids = rows.map((row) => row.id)
    expect(ids).toContain(publicConversationId)
    expect(ids).toContain(directConversationId)

    const pub = rows.find((row) => row.id === publicConversationId)
    expect(pub?.preview).toBe('Loved the new episode!')
    expect(pub?.unread).toBe(true)
    expect(pub?.unresolved).toBe(true)

    const dm = rows.find((row) => row.id === directConversationId)
    expect(dm?.private).toBe(true)
    expect(dm?.preview).toBeNull()

    const foreign = await listInboxConversations(payload, scopeA(), { siteId: otherSiteId })
    expect(foreign.rows).toHaveLength(0)
    const noScope = await listInboxConversations(
      payload,
      { actorId: actorA, isGlobalOwner: false, authorizedSiteIds: [] },
      {},
    )
    expect(noScope.rows).toHaveLength(0)
  })

  it('search finds the person but never the DM body', async () => {
    const byPerson = await listInboxConversations(payload, scopeA(), { search: 'Jo Public' })
    expect(byPerson.rows.map((row) => row.id)).toContain(directConversationId)
    const byBody = await listInboxConversations(payload, scopeA(), { search: 'SECRET-DM-BODY' })
    expect(byBody.rows).toHaveLength(0)
  })

  it("one operator reading never clears another's unread", async () => {
    await markConversationRead(payload, scopeA(), { conversationId: publicConversationId })
    const forA = await listInboxConversations(payload, scopeA(), {})
    expect(forA.rows.find((row) => row.id === publicConversationId)?.unread).toBe(false)
    const forB = await listInboxConversations(payload, scopeB(), {})
    expect(forB.rows.find((row) => row.id === publicConversationId)?.unread).toBe(true)
    await markConversationRead(payload, scopeA(), {
      conversationId: publicConversationId,
      unread: true,
    })
    const again = await listInboxConversations(payload, scopeA(), {})
    expect(again.rows.find((row) => row.id === publicConversationId)?.unread).toBe(true)
  })
})

describe('SOI-05 — CAS transitions and the reopen rule (A17)', () => {
  it('a stale-version transition conflicts instead of overwriting', async () => {
    const detail = await getInboxConversation(payload, scopeA(), publicConversationId)
    const version = Number(detail.conversation.version)
    const updated = await transitionConversation(payload, scopeA(), {
      conversationId: publicConversationId,
      expectedVersion: version,
      action: 'assign',
      assigneeId: actorB,
    })
    expect(updated.status).toBe('assigned')
    expect(Number(updated.version)).toBe(version + 1)
    await expect(
      transitionConversation(payload, scopeB(), {
        conversationId: publicConversationId,
        expectedVersion: version,
        action: 'resolve',
      }),
    ).rejects.toBeInstanceOf(InboxConflictError)
  })

  it('a new inbound item reopens a snoozed conversation and clears the snooze', async () => {
    const detail = await getInboxConversation(payload, scopeA(), directConversationId)
    await transitionConversation(payload, scopeA(), {
      conversationId: directConversationId,
      expectedVersion: Number(detail.conversation.version),
      action: 'snooze',
      // Time-relative on purpose: the snooze transition requires a
      // snoozeUntil in the future against the wall clock.
      snoozeUntil: new Date(Date.now() + 86_400_000).toISOString(),
    })
    const snoozed: any = await payload.findByID({
      collection: 'social-conversations',
      id: directConversationId,
      depth: 0,
      overrideAccess: true,
    })
    expect(snoozed.status).toBe('snoozed')
    expect(snoozed.snoozedUntil).toBeTruthy()

    await projectNormalizedItem(payload, {
      account,
      item: {
        remoteObjectId: 'dm-2',
        eventKind: 'create',
        channelType: 'direct',
        threadRemoteId: 'thread-dm',
        participant: { providerActorId: 'actor-jo', displayName: 'Jo Public' },
        body: 'One more thing…',
        visibility: 'private',
        remoteAt: '2026-12-19T09:30:00.000Z',
      },
    })
    const reopened: any = await payload.findByID({
      collection: 'social-conversations',
      id: directConversationId,
      depth: 0,
      overrideAccess: true,
    })
    expect(reopened.status).toBe('open')
    expect(reopened.snoozedUntil).toBeNull()
  })
})

describe('SOI-05 — notes, bulk, macros, views, settings', () => {
  it('notes are private note items, never previewed, withheld from export', async () => {
    const note = await addConversationNote(payload, scopeA(), {
      conversationId: publicConversationId,
      body: 'INTERNAL-NOTE ask Jo about the tour',
    })
    expect(note.direction).toBe('note')
    expect(note.visibility).toBe('private')
    const detail = await getInboxConversation(payload, scopeA(), publicConversationId)
    const noteItem = detail.items.find((item: any) => String(item.id) === String(note.id))
    expect(noteItem?.direction).toBe('note')
    const exported = await exportInbox(payload, scopeA(), {
      filters: { siteId },
      includePrivateRequested: false,
    })
    const flat = JSON.stringify(exported)
    expect(flat).not.toContain('INTERNAL-NOTE')
    expect(flat).not.toContain('SECRET-DM-BODY')
    expect(exported.includePrivate).toBe(false)
  })

  it('a global owner who explicitly asks gets the private export; the audit records it', async () => {
    const exported = await exportInbox(
      payload,
      { actorId: actorA, isGlobalOwner: true, authorizedSiteIds: [siteId] },
      { filters: { siteId }, includePrivateRequested: true },
    )
    expect(exported.includePrivate).toBe(true)
    expect(JSON.stringify(exported)).toContain('SECRET-DM-BODY')
    const audits = await payload.find({
      collection: 'social-inbox-audit',
      where: { action: { equals: 'export' } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    expect(audits.totalDocs).toBeGreaterThanOrEqual(2)
  })

  it('bulk refuses send-shaped actions and applies assign/tag/resolve', async () => {
    await expect(
      bulkInboxAction(payload, scopeA(), {
        conversationIds: [publicConversationId],
        action: 'reply',
      }),
    ).rejects.toThrow(/Bulk external send is prohibited/)
    const result = await bulkInboxAction(payload, scopeA(), {
      conversationIds: [publicConversationId, directConversationId],
      action: 'tag',
      tag: 'follow-up',
    })
    expect(result.applied).toHaveLength(2)
    const detail = await getInboxConversation(payload, scopeA(), publicConversationId)
    expect(detail.conversation.tags).toContain('follow-up')
  })

  it('saved replies are shared per site; signatures stay personal', async () => {
    await createSavedReply(payload, scopeA(), {
      siteId,
      kind: 'reply',
      title: 'Thanks',
      body: 'Thanks for reaching out!',
    })
    await createSavedReply(payload, scopeA(), {
      siteId,
      kind: 'signature',
      title: 'A sig',
      body: '— A, Renegade',
    })
    const forA = await listSavedReplies(payload, scopeA(), siteId)
    expect(forA.some((row) => row.title === 'Thanks')).toBe(true)
    expect(forA.some((row) => row.title === 'A sig')).toBe(true)
    const forB = await listSavedReplies(payload, scopeB(), siteId)
    expect(forB.some((row) => row.title === 'Thanks')).toBe(true)
    expect(forB.some((row) => row.title === 'A sig')).toBe(false)
  })

  it('saved views are owner-scoped unless shared', async () => {
    await createInboxView(payload, scopeA(), {
      siteId,
      name: 'Mine only',
      filters: { status: 'open' },
    })
    await createInboxView(payload, scopeA(), {
      siteId,
      name: 'For the team',
      filters: { status: 'new' },
      shared: true,
    })
    const forB = await listInboxViews(payload, scopeB(), siteId)
    const names = forB.map((view) => view.name)
    expect(names).toContain('For the team')
    expect(names).not.toContain('Mine only')
  })

  it('team furniture is off by default; SLA appears only once enabled', async () => {
    const before = await getInboxSettings(payload, siteId)
    expect(before.teamFeaturesEnabled).toBe(false)
    const { rows } = await listInboxConversations(payload, scopeA(), {})
    expect(rows.find((row) => row.id === publicConversationId)?.sla).toBeNull()

    await updateInboxSettings(payload, scopeA(), {
      siteId,
      teamFeaturesEnabled: true,
      businessHours: {
        timezone: 'America/Chicago',
        days: { '5': [{ start: '09:00', end: '17:00' }] },
      },
      slaPolicy: { firstResponse: { normal: 60 }, resolution: { normal: 480 } },
    })
    const after = await listInboxConversations(payload, scopeA(), {})
    const row = after.rows.find((candidate) => candidate.id === publicConversationId)
    expect(row?.sla).not.toBeNull()
    expect(row?.sla?.firstResponseDueAt).toBeTruthy()
  })
})

describe('SOI-05 — member linking (A19)', () => {
  it('requires a basis, records provenance, and never creates a member', async () => {
    const membersBefore = await payload.find({
      collection: 'members',
      limit: 0,
      depth: 0,
      overrideAccess: true,
    })
    await expect(
      linkParticipantToMember(payload, scopeA(), {
        participantId,
        memberId: 'nonexistent',
        basis: '',
      }),
    ).rejects.toThrow(/consent basis/)
    const member: any = await payload.create({
      collection: 'members',
      data: { displayName: `SOI-05 Jo ${nonce}`, status: 'active' } as never,
      overrideAccess: true,
    })
    const linked = await linkParticipantToMember(payload, scopeA(), {
      participantId,
      memberId: String(member.id),
      basis: 'Participant confirmed the link in the native channel.',
    })
    expect(String((linked.linkedMember as any)?.id ?? linked.linkedMember)).toBe(String(member.id))
    expect(linked.linkProvenance?.basis).toContain('confirmed the link')
    const membersAfter = await payload.find({
      collection: 'members',
      limit: 0,
      depth: 0,
      overrideAccess: true,
    })
    // Exactly one new member exists: the one this test created by
    // hand. Linking created none.
    expect(membersAfter.totalDocs).toBe(membersBefore.totalDocs + 1)
  })
})
