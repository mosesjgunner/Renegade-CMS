/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-02 — community announcement source adapter + withdrawal,
 * service-level proof over an in-memory Payload fake (the real
 * Payload/PostgreSQL journey is
 * tests/integration/csi02-announcement-distribution.integration.test.ts).
 *
 * Covered: the announcement adapter resolves only operator-
 * designated threads (an ordinary thread is never distributable);
 * the projection is title + first-post excerpt + the canonical
 * forum URL with the first post's media; the revision is a pinned
 * digest of the distributable content (stable across unrelated
 * record changes, new intent on edit); the eligibility matrix
 * refuses members-only, moderation-held, archived and
 * removed-first-post announcements; an enqueue through CSI-01
 * writes the draft with announcement provenance and a duplicate
 * enqueue creates nothing; withdrawal cancels unsent variants and
 * queue items and the draft, and never touches a published receipt
 * or a manual-handoff item.
 */
import { describe, expect, it } from 'vitest'

import { withdrawCommunityAnnouncementDistribution } from '../../src/modules/community/announcements'
import { enqueueSocialDistribution } from '../../src/modules/social/enqueue'
import {
  evaluateSocialSourceEligibility,
  getSocialSourceAdapter,
} from '../../src/modules/social/source-adapters'

const matches = (doc: any, where: any): boolean => {
  if (!where) return true
  if (Array.isArray(where.and)) return where.and.every((w: any) => matches(doc, w))
  if (Array.isArray(where.or)) return where.or.some((w: any) => matches(doc, w))
  return Object.entries(where).every(([field, cond]: [string, any]) => {
    const value = doc[field]
    const id = value && typeof value === 'object' ? String(value.id) : String(value ?? '')
    if (cond?.equals !== undefined) return id === String(cond.equals)
    if (cond?.in !== undefined) return cond.in.map(String).includes(id)
    return true
  })
}

function fakeStore(seed: Record<string, any[]>) {
  const pools: Record<string, any[]> = structuredClone(seed)
  let seq = 0
  return {
    pools,
    find: async (args: any) => ({
      docs: (pools[args.collection] ?? []).filter((doc) => matches(doc, args.where)),
    }),
    findByID: async (args: any) =>
      (pools[args.collection] ?? []).find((doc) => String(doc.id) === String(args.id)) ?? null,
    create: async (args: any) => {
      if (args.collection === 'social-network-variants') {
        const dupe = (pools[args.collection] ?? []).some(
          (doc) => doc.idempotencyKey === args.data.idempotencyKey,
        )
        if (dupe) throw new Error('duplicate key value violates unique constraint "idempotencyKey"')
      }
      const doc = { id: `created-${++seq}`, ...args.data }
      ;(pools[args.collection] ||= []).push(doc)
      return doc
    },
    update: async (args: any) => {
      const pool = (pools[args.collection] ||= [])
      const idx = pool.findIndex((doc) => String(doc.id) === String(args.id))
      if (idx >= 0) pool[idx] = { ...pool[idx], ...args.data }
      return pool[idx] ?? { id: args.id, ...args.data }
    },
  }
}

const discussion = (overrides: Record<string, any> = {}) => ({
  id: 'thread-1',
  site: 'site-a',
  kind: 'thread',
  title: 'Big Announcement',
  canonicalPath: '/forums/general/big-announcement',
  announcement: true,
  pinned: true,
  status: 'open',
  visibility: 'public',
  moderationState: 'clear',
  retentionMode: 'permanent',
  owner: 'member-1',
  updatedAt: '2026-12-14T00:00:00.000Z',
  ...overrides,
})

const firstPost = (overrides: Record<string, any> = {}) => ({
  id: 'post-1',
  discussion: 'thread-1',
  body: 'We are launching the thing on Friday.',
  displayOrder: 1,
  status: 'published',
  visibility: 'public',
  moderationState: 'clear',
  attachments: ['media-1'],
  ...overrides,
})

const seed = (discussions: any[] = [discussion()], posts: any[] = [firstPost()]) => ({
  discussions,
  'discussion-posts': posts,
  'social-accounts': [
    { id: 'acct-bsky', site: 'site-a', network: 'bluesky' },
    { id: 'acct-x', site: 'site-a', network: 'x' },
  ],
  'social-drafts': [],
  'social-network-variants': [],
  'social-queue-items': [],
})

const adapter = getSocialSourceAdapter('community-announcement')!

describe('CSI-02 community-announcement adapter', () => {
  it('is registered with all capabilities declared', () => {
    expect(adapter).toBeDefined()
    expect(adapter.capabilities).toEqual({
      resolve: true,
      authorize: true,
      project: true,
      stableLink: true,
    })
  })

  it('resolves a designated announcement into the permitted projection', async () => {
    const store = fakeStore(seed())
    const resolution = await adapter.resolveSource(store as never, {
      siteId: 'site-a',
      sourceId: 'thread-1',
    })
    expect(resolution).not.toBeNull()
    expect(resolution!.canonicalUrl).toBe('/forums/general/big-announcement')
    expect(resolution!.published).toBe(true)
    expect(resolution!.authorId).toBe('member-1')
    expect(resolution!.projection.title).toBe('Big Announcement')
    expect(resolution!.projection.text).toBe(
      'Big Announcement\n\nWe are launching the thing on Friday.\n\n/forums/general/big-announcement',
    )
    expect(resolution!.projection.linkUrl).toBe('/forums/general/big-announcement')
    expect(resolution!.projection.attachments).toEqual(['media-1'])
    expect(evaluateSocialSourceEligibility(resolution!).eligible).toBe(true)
  })

  it('pins the revision to the distributable content, not the record', async () => {
    const store = fakeStore(seed())
    const first = await adapter.resolveSource(store as never, {
      siteId: 'site-a',
      sourceId: 'thread-1',
    })
    // An unrelated record change (a later updatedAt from a reply or a
    // pin toggle) does not create a new intent.
    const touched = fakeStore(
      seed([discussion({ updatedAt: '2026-12-15T00:00:00.000Z', pinned: false })]),
    )
    const second = await adapter.resolveSource(touched as never, {
      siteId: 'site-a',
      sourceId: 'thread-1',
    })
    expect(second!.revision).toBe(first!.revision)
    // Editing the announcement body is a new revision — a new intent.
    const edited = fakeStore(
      seed([discussion()], [firstPost({ body: 'Launching Saturday instead.' })]),
    )
    const third = await adapter.resolveSource(edited as never, {
      siteId: 'site-a',
      sourceId: 'thread-1',
    })
    expect(third!.revision).not.toBe(first!.revision)
  })

  it('refuses an ordinary thread: no designation, no distribution', async () => {
    const store = fakeStore(seed([discussion({ announcement: false })]))
    const resolution = await adapter.resolveSource(store as never, {
      siteId: 'site-a',
      sourceId: 'thread-1',
    })
    expect(resolution!.published).toBe(false)
    expect(evaluateSocialSourceEligibility(resolution!).eligible).toBe(false)
  })

  it('refuses members-only, held, archived and removed-post announcements', async () => {
    const cases: Array<[any[], any[]]> = [
      [[discussion({ visibility: 'members' })], [firstPost()]],
      [[discussion({ moderationState: 'review' })], [firstPost()]],
      [[discussion({ status: 'archived' })], [firstPost()]],
      [[discussion()], [firstPost({ status: 'removed', moderationState: 'removed' })]],
      [[discussion()], [firstPost({ visibility: 'private' })]],
      [[discussion({ retentionMode: 'tombstone' })], [firstPost()]],
    ]
    for (const [discussions, posts] of cases) {
      const store = fakeStore(seed(discussions, posts))
      const resolution = await adapter.resolveSource(store as never, {
        siteId: 'site-a',
        sourceId: 'thread-1',
      })
      expect(evaluateSocialSourceEligibility(resolution!).eligible).toBe(false)
    }
  })

  it('enqueues through CSI-01 with announcement provenance; duplicate creates nothing', async () => {
    const store = fakeStore(seed())
    const result = await enqueueSocialDistribution(store as never, {
      sourceType: 'community-announcement',
      sourceId: 'thread-1',
      siteId: 'site-a',
    })
    expect(result.enqueued).toBe(true)
    if (!result.enqueued) throw new Error('expected enqueue')
    expect(store.pools['social-drafts']).toHaveLength(1)
    expect(store.pools['social-drafts'][0].provenance).toMatchObject({
      source: 'source-adapter',
      sourceType: 'community-announcement',
      sourceId: 'thread-1',
    })
    expect(store.pools['social-network-variants']).toHaveLength(2)

    const again = await enqueueSocialDistribution(store as never, {
      sourceType: 'community-announcement',
      sourceId: 'thread-1',
      siteId: 'site-a',
    })
    expect(again.enqueued && again.created).toBe(false)
    expect(store.pools['social-drafts']).toHaveLength(1)
    expect(store.pools['social-network-variants']).toHaveLength(2)
  })

  it('refuses an ineligible announcement at enqueue with zero rows', async () => {
    const store = fakeStore(seed([discussion({ visibility: 'members' })]))
    await expect(
      enqueueSocialDistribution(store as never, {
        sourceType: 'community-announcement',
        sourceId: 'thread-1',
        siteId: 'site-a',
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SOURCE_NOT_ELIGIBLE' })
    expect(store.pools['social-drafts']).toHaveLength(0)
    expect(store.pools['social-network-variants']).toHaveLength(0)
  })
})

describe('CSI-02 distribution withdrawal (A06)', () => {
  const intentDraft = {
    id: 'draft-1',
    site: 'site-a',
    canonicalUrl: '/forums/general/big-announcement',
    status: 'scheduled',
    provenance: {
      source: 'source-adapter',
      sourceType: 'community-announcement',
      sourceId: 'thread-1',
      intentKey: 'src:community-announcement:site-a:thread-1:sum:abc',
    },
  }

  it('cancels unsent variants, queue items and the draft; spares receipts and handoffs', async () => {
    const store = fakeStore({
      discussions: [discussion({ visibility: 'members' })],
      'discussion-posts': [firstPost()],
      'social-accounts': [],
      'social-drafts': [intentDraft],
      'social-network-variants': [
        { id: 'var-bsky', draft: 'draft-1', status: 'scheduled' },
        { id: 'var-x', draft: 'draft-1', status: 'manual-handoff' },
        { id: 'var-done', draft: 'draft-1', status: 'published' },
      ],
      'social-queue-items': [
        { id: 'q-bsky', variant: 'var-bsky', status: 'scheduled' },
        { id: 'q-x', variant: 'var-x', status: 'manual-handoff' },
        { id: 'q-done', variant: 'var-done', status: 'published' },
      ],
    })
    const summary = await withdrawCommunityAnnouncementDistribution(store as never, {
      siteId: 'site-a',
      discussionId: 'thread-1',
      reason: 'announcement-eligibility-lost',
    })
    expect(summary.draftsFound).toBe(1)
    expect(summary.variantsCancelled).toBe(1)
    expect(summary.queueItemsCancelled).toBe(1)
    expect(summary.alreadyDelivered).toBe(true)
    expect(summary.handoffOutstanding).toBe(1)
    const byId = (pool: any[], id: string) => pool.find((d) => d.id === id)
    expect(byId(store.pools['social-network-variants'], 'var-bsky').status).toBe('cancelled')
    expect(byId(store.pools['social-network-variants'], 'var-x').status).toBe('manual-handoff')
    expect(byId(store.pools['social-network-variants'], 'var-done').status).toBe('published')
    expect(byId(store.pools['social-queue-items'], 'q-bsky').status).toBe('cancelled')
    expect(byId(store.pools['social-drafts'], 'draft-1').status).toBe('cancelled')
    expect(
      byId(store.pools['social-drafts'], 'draft-1').provenance.distributionWithdrawn.reason,
    ).toBe('announcement-eligibility-lost')

    // Idempotent: a second withdrawal cancels nothing further.
    const second = await withdrawCommunityAnnouncementDistribution(store as never, {
      siteId: 'site-a',
      discussionId: 'thread-1',
      reason: 'announcement-eligibility-lost',
    })
    expect(second.variantsCancelled).toBe(0)
    expect(second.queueItemsCancelled).toBe(0)
  })

  it('ignores drafts of other sources that share the canonical URL space', async () => {
    const store = fakeStore({
      discussions: [discussion({ visibility: 'members' })],
      'discussion-posts': [firstPost()],
      'social-accounts': [],
      'social-drafts': [
        {
          ...intentDraft,
          id: 'draft-article',
          provenance: { source: 'source-adapter', sourceType: 'article', sourceId: 'thread-1' },
        },
      ],
      'social-network-variants': [{ id: 'var-a', draft: 'draft-article', status: 'scheduled' }],
      'social-queue-items': [{ id: 'q-a', variant: 'var-a', status: 'scheduled' }],
    })
    const summary = await withdrawCommunityAnnouncementDistribution(store as never, {
      siteId: 'site-a',
      discussionId: 'thread-1',
      reason: 'announcement-eligibility-lost',
    })
    expect(summary.draftsFound).toBe(0)
    expect(store.pools['social-network-variants'][0].status).toBe('scheduled')
  })
})
