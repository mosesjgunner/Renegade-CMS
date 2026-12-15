/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-04 — recurring community digests (charter §10 A11).
 *
 * Proven at the service level over an in-memory Payload fake:
 *
 * - window math is zone-correct: daily and weekly windows are
 *   local-midnight bounded, so a window spanning the
 *   America/Chicago spring-forward is 167 hours (weekly) / 23
 *   hours (daily), never a fixed 168/24;
 * - only closed windows are digested (yesterday / last ISO week);
 * - the adapter aggregates a site's public forum activity —
 *   designated announcements and public threads — and excludes
 *   members-only, moderation-held, removed, archived, attached
 *   and out-of-window items; ordinary threads contribute title +
 *   link only, never body text;
 * - enqueue is idempotent per window + contents (dedup), a
 *   changed window is a new intent, and an empty window is
 *   refused with zero rows;
 * - the task runner fires only under an active, approved digest
 *   rule and converges on repeated ticks.
 */
import { describe, expect, it } from 'vitest'

import {
  digestWindowFor,
  enqueueCommunityDigest,
  runCommunityDigestTriggers,
} from '../../src/modules/social/digest'
import {
  getSocialSourceAdapter,
  parseDigestWindowSourceId,
} from '../../src/modules/social/source-adapters'

const matches = (doc: any, where: any): boolean => {
  if (!where) return true
  if (where.and) return where.and.every((cond: any) => matches(doc, cond))
  return Object.entries(where).every(([field, cond]: [string, any]) => {
    const value = doc[field]
    const id = value && typeof value === 'object' ? String(value.id) : String(value ?? '')
    if (cond?.equals !== undefined) return id === String(cond.equals)
    if (cond?.greater_than_equal !== undefined)
      return String(value) >= String(cond.greater_than_equal)
    if (cond?.less_than !== undefined) return String(value) < String(cond.less_than)
    return true
  })
}

function fakeStore(seed: Record<string, any[]>) {
  const pools: Record<string, any[]> = structuredClone(seed)
  let seq = 0
  return {
    pools,
    find: async (args: any) => {
      let docs = (pools[args.collection] ?? []).filter((doc) => matches(doc, args.where))
      if (args.sort === 'createdAt')
        docs = docs.slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      if (typeof args.limit === 'number') docs = docs.slice(0, args.limit)
      return { docs }
    },
    findByID: async (args: any) =>
      (pools[args.collection] ?? []).find((doc) => String(doc.id) === String(args.id)) ?? null,
    create: async (args: any) => {
      if (args.collection === 'social-network-variants') {
        const dupe = (pools[args.collection] ?? []).some(
          (doc) => doc.idempotencyKey === args.data.idempotencyKey,
        )
        if (dupe) throw new Error('duplicate key value violates unique constraint')
      }
      const doc = { id: `created-${++seq}`, ...args.data }
      ;(pools[args.collection] ||= []).push(doc)
      return doc
    },
    update: async (args: any) => ({ id: args.id, ...args.data }),
  }
}

const thread = (overrides: Record<string, any> = {}) => ({
  id: 'thread-1',
  site: 'site-a',
  kind: 'thread',
  title: 'Saturday ride route',
  canonicalPath: '/forums/general/saturday-ride',
  announcement: false,
  visibility: 'public',
  moderationState: 'clear',
  status: 'published',
  retentionMode: 'standard',
  owner: 'member-2',
  createdAt: '2026-12-08T10:00:00.000Z',
  ...overrides,
})

const post = (discussionId: string, overrides: Record<string, any> = {}) => ({
  id: `post-${discussionId}`,
  discussion: discussionId,
  displayOrder: 0,
  body: `Body of ${discussionId} — must not leak into highlights.`,
  status: 'published',
  moderationState: 'clear',
  visibility: 'public',
  attachments: [],
  ...overrides,
})

// The closed weekly window for `at` = Wed 2026-12-16 (UTC rules):
// Mon 2026-12-07 .. Mon 2026-12-14.
const AT = new Date('2026-12-16T12:00:00.000Z')
const WINDOW = { start: '2026-12-07T00:00:00.000Z', end: '2026-12-14T00:00:00.000Z' }

const seed = (discussions: any[], definitions: any[] = []) => ({
  discussions,
  'discussion-posts': discussions.map((d) => post(d.id)),
  'automation-definitions': definitions,
  'social-accounts': [{ id: 'acct-bsky', site: 'site-a', network: 'bluesky' }],
  'social-drafts': [],
  'social-network-variants': [],
})

describe('CSI-04 digest window math (A11)', () => {
  it('computes closed daily and weekly windows in UTC', () => {
    const weekly = digestWindowFor('weekly', 'UTC', AT)
    expect(weekly.start.toISOString()).toBe(WINDOW.start)
    expect(weekly.end.toISOString()).toBe(WINDOW.end)

    const daily = digestWindowFor('daily', 'UTC', AT)
    expect(daily.start.toISOString()).toBe('2026-12-15T00:00:00.000Z')
    expect(daily.end.toISOString()).toBe('2026-12-16T00:00:00.000Z')
  })

  it('honors DST: the Chicago spring-forward week is 167 hours, its Sunday 23', () => {
    // DST 2026: clocks spring forward Sun Mar 8. At Wed Mar 11 in
    // Chicago, last week is Mon Mar 2 (CST, UTC-6) .. Mon Mar 9
    // (CDT, UTC-5).
    const weekly = digestWindowFor(
      'weekly',
      'America/Chicago',
      new Date('2026-03-11T15:00:00.000Z'),
    )
    expect(weekly.start.toISOString()).toBe('2026-03-02T06:00:00.000Z')
    expect(weekly.end.toISOString()).toBe('2026-03-09T05:00:00.000Z')
    expect((weekly.end.getTime() - weekly.start.getTime()) / 3_600_000).toBe(167)

    const daily = digestWindowFor('daily', 'America/Chicago', new Date('2026-03-09T15:00:00.000Z'))
    expect(daily.start.toISOString()).toBe('2026-03-08T06:00:00.000Z')
    expect(daily.end.toISOString()).toBe('2026-03-09T05:00:00.000Z')
    expect((daily.end.getTime() - daily.start.getTime()) / 3_600_000).toBe(23)
  })

  it('round-trips the window source id', () => {
    const weekly = digestWindowFor('weekly', 'UTC', AT)
    const parsed = parseDigestWindowSourceId(weekly.key)
    expect(parsed?.start.toISOString()).toBe(WINDOW.start)
    expect(parsed?.end.toISOString()).toBe(WINDOW.end)
    expect(parseDigestWindowSourceId('weekly:2026-W51')).toBeNull()
    expect(parseDigestWindowSourceId('digest:not-a-date..also-not')).toBeNull()
  })
})

describe('CSI-04 community-digest adapter', () => {
  it('aggregates only eligible public activity, titles + links only for threads', async () => {
    const store = fakeStore(
      seed([
        thread({
          id: 't-announce',
          title: 'Club night moved',
          announcement: true,
          canonicalPath: '/forums/general/club-night',
        }),
        thread({ id: 't-plain' }),
        thread({ id: 't-members', title: 'Members only plans', visibility: 'members' }),
        thread({ id: 't-held', title: 'Held thread', moderationState: 'held' }),
        thread({ id: 't-archived', title: 'Old news', status: 'archived' }),
        thread({ id: 't-attached', title: 'Comment section', kind: 'attached' }),
        thread({ id: 't-early', title: 'Last week', createdAt: '2026-12-01T10:00:00.000Z' }),
      ]),
    )
    const adapter = getSocialSourceAdapter('community-digest')!
    const window = digestWindowFor('weekly', 'UTC', AT)
    const resolution = await adapter.resolveSource(store as never, {
      siteId: 'site-a',
      sourceId: window.key,
    })
    expect(resolution?.published).toBe(true)
    expect(resolution?.canonicalUrl).toBe('/forums')
    const text = resolution?.projection.text ?? ''
    expect(text).toContain('Announcements')
    expect(text).toContain('Club night moved')
    expect(text).toContain('Discussions')
    expect(text).toContain('Saturday ride route')
    expect(text).not.toContain('Members only plans')
    expect(text).not.toContain('Held thread')
    expect(text).not.toContain('Old news')
    expect(text).not.toContain('Comment section')
    expect(text).not.toContain('Last week')
    // Ordinary thread bodies are never projected into a highlight.
    expect(text).not.toContain('must not leak')
  })

  it('enqueues once per window + contents, and a changed window is a new intent', async () => {
    const store = fakeStore(seed([thread({})]))
    const first = await enqueueCommunityDigest(store as never, { siteId: 'site-a', at: AT })
    expect(first.result.enqueued).toBe(true)
    if (first.result.enqueued) expect(first.result.created).toBe(true)
    expect(store.pools['social-drafts']).toHaveLength(1)
    expect(store.pools['social-drafts'][0]).toMatchObject({
      status: 'draft',
      requiresReview: true,
      canonicalUrl: '/forums',
    })

    const replay = await enqueueCommunityDigest(store as never, { siteId: 'site-a', at: AT })
    if (replay.result.enqueued) expect(replay.result.created).toBe(false)
    expect(store.pools['social-drafts']).toHaveLength(1)

    store.pools.discussions.push(
      thread({
        id: 'thread-2',
        title: 'New thread',
        canonicalPath: '/forums/general/new',
        createdAt: '2026-12-09T09:00:00.000Z',
      }),
    )
    store.pools['discussion-posts'].push(post('thread-2'))
    const changed = await enqueueCommunityDigest(store as never, { siteId: 'site-a', at: AT })
    if (changed.result.enqueued) expect(changed.result.created).toBe(true)
    expect(store.pools['social-drafts']).toHaveLength(2)
  })

  it('refuses an empty window with zero rows', async () => {
    const store = fakeStore(seed([]))
    const error = await enqueueCommunityDigest(store as never, {
      siteId: 'site-a',
      at: AT,
    }).catch((e) => e)
    expect(error.code).toBe('SOCIAL_SOURCE_NOT_ELIGIBLE')
    expect(error.message).toContain('source-not-published')
    expect(store.pools['social-drafts']).toHaveLength(0)
  })
})

describe('CSI-04 digest rule runner', () => {
  const digestRule = (overrides: Record<string, any> = {}) => ({
    id: 'def-digest',
    site: 'site-a',
    status: 'active',
    requiresApproval: true,
    approvedAt: '2026-12-01T00:00:00.000Z',
    trigger: {
      type: 'community-event',
      event: 'community-digest',
      cadence: 'weekly',
      timeZone: 'UTC',
    },
    actions: [{ type: 'notify' }],
    ...overrides,
  })

  it('fires only under an active, approved digest rule and converges on re-tick', async () => {
    const store = fakeStore(seed([thread({})], [digestRule()]))
    const first = await runCommunityDigestTriggers(store as never, { at: AT })
    expect(first).toHaveLength(1)
    expect(first[0].result?.enqueued).toBe(true)
    expect(first[0].window?.start.toISOString()).toBe(WINDOW.start)
    expect(store.pools['social-drafts']).toHaveLength(1)

    const second = await runCommunityDigestTriggers(store as never, { at: AT })
    expect(second).toHaveLength(1)
    if (second[0].result?.enqueued) expect(second[0].result.created).toBe(false)
    expect(store.pools['social-drafts']).toHaveLength(1)
  })

  it('does not fire for unapproved, paused, or non-digest rules', async () => {
    for (const def of [
      digestRule({ approvedAt: null }),
      digestRule({ status: 'paused' }),
      digestRule({
        trigger: { type: 'community-event', event: 'community.announcement.published.v1' },
      }),
      digestRule({ trigger: { type: 'published-content', sourceType: 'article' } }),
    ]) {
      const store = fakeStore(seed([thread({})], [def]))
      const outcomes = await runCommunityDigestTriggers(store as never, { at: AT })
      expect(outcomes).toHaveLength(0)
      expect(store.pools['social-drafts']).toHaveLength(0)
    }
  })
})
