/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-04 — the group-post source adapter (published room recaps).
 *
 * The adapter decision, proven here at the service level over an
 * in-memory fake (the raw-SQL half of the fake is a `db.pool.query`
 * stub serving `room_recaps` rows — recaps are plain tables, not
 * Payload collections):
 *
 * - the adapter is registered with truthful capabilities
 *   (resolve + authorize; project and stableLink NOT claimed);
 * - a published, approved recap resolves with the substrate's
 *   truth — member-audience visibility, no canonical link — and
 *   the CSI-01 eligibility evaluator refuses it with named reasons;
 * - distribution is refused with zero social rows written, for
 *   published, blocked, draft and cross-site recaps alike;
 * - the projection carries the recap's own title + body only —
 *   never quote text (quotes are references into member chat);
 * - withdrawal mirrors the announcement path over
 *   provenance-matched drafts: unsent work cancels, published
 *   receipts are spared, manual handoffs are left to the operator,
 *   and a second withdrawal is a no-op.
 */
import { describe, expect, it } from 'vitest'

import {
  distributeGroupPost,
  withdrawGroupPostDistribution,
} from '../../src/modules/social/group-post-distribution'
import { SocialEnqueueError } from '../../src/modules/social/enqueue'
import {
  evaluateSocialSourceEligibility,
  getSocialSourceAdapter,
} from '../../src/modules/social/source-adapters'

const matches = (doc: any, where: any): boolean => {
  if (!where) return true
  if (where.and) return where.and.every((cond: any) => matches(doc, cond))
  return Object.entries(where).every(([field, cond]: [string, any]) => {
    const value = doc[field]
    const id = value && typeof value === 'object' ? String(value.id) : String(value ?? '')
    if (cond?.equals !== undefined) return id === String(cond.equals)
    return true
  })
}

function fakeStore(seed: Record<string, any[]>, recaps: any[] = []) {
  const pools: Record<string, any[]> = structuredClone(seed)
  let seq = 0
  return {
    pools,
    db: {
      pool: {
        query: async (_text: string, values: unknown[]) => ({
          rows: recaps.filter(
            (row) =>
              String(row.id) === String(values[0]) && String(row.site_id) === String(values[1]),
          ),
        }),
      },
    },
    find: async (args: any) => ({
      docs: (pools[args.collection] ?? []).filter((doc) => matches(doc, args.where)),
    }),
    findByID: async (args: any) =>
      (pools[args.collection] ?? []).find((doc) => String(doc.id) === String(args.id)) ?? null,
    create: async (args: any) => {
      const doc = { id: `created-${++seq}`, ...args.data }
      ;(pools[args.collection] ||= []).push(doc)
      return doc
    },
    update: async (args: any) => {
      const doc = (pools[args.collection] ?? []).find((d) => String(d.id) === String(args.id))
      if (doc) Object.assign(doc, args.data)
      return doc ?? { id: args.id, ...args.data }
    },
  }
}

const recap = (overrides: Record<string, any> = {}) => ({
  id: 'recap-1',
  site_id: 'site-a',
  source_conversation_id: 'conv-1',
  destination_group_id: null,
  author_member_id: 'member-1',
  title: 'Weekend ride recap',
  body: 'We rode the river trail and planned the next one.',
  status: 'published',
  blocked_reason: null,
  approved_by_member_id: 'mod-1',
  published_at: '2026-12-10T15:00:00.000Z',
  created_at: '2026-12-10T14:00:00.000Z',
  updated_at: '2026-12-10T15:00:00.000Z',
  ...overrides,
})

const emptySeed = () => ({
  'social-accounts': [{ id: 'acct-bsky', site: 'site-a', network: 'bluesky' }],
  'social-drafts': [],
  'social-network-variants': [],
  'social-queue-items': [],
})

describe('CSI-04 group-post source adapter', () => {
  it('is registered with truthful capabilities', () => {
    const adapter = getSocialSourceAdapter('group-post')
    expect(adapter).toBeDefined()
    expect(adapter?.capabilities).toEqual({
      resolve: true,
      authorize: true,
      project: false,
      stableLink: false,
    })
  })

  it('resolves a published recap with the substrate truth: members visibility, no link', async () => {
    const adapter = getSocialSourceAdapter('group-post')!
    const store = fakeStore(emptySeed(), [recap()])
    const resolution = await adapter.resolveSource(store as never, {
      siteId: 'site-a',
      sourceId: 'recap-1',
    })
    expect(resolution).not.toBeNull()
    expect(resolution?.published).toBe(true)
    expect(resolution?.moderationState).toBe('clear')
    expect(resolution?.visibility).toBe('members')
    expect(resolution?.canonicalUrl).toBe('')
    expect(resolution?.authorId).toBe('member-1')
    // The projection is the recap's own framing text only.
    expect(resolution?.projection.text).toContain('Weekend ride recap')
    expect(resolution?.projection.text).toContain('river trail')
    expect(resolution?.projection.attachments).toEqual([])
    expect(resolution?.projection.linkUrl).toBe('')

    const eligibility = evaluateSocialSourceEligibility(resolution!)
    expect(eligibility.eligible).toBe(false)
    expect(eligibility.reasons).toContain('source-not-public:members')
    expect(eligibility.reasons).toContain('missing-canonical-link')
  })

  it('pins the revision to the approved text: an edit is a new intent', async () => {
    const adapter = getSocialSourceAdapter('group-post')!
    const a = await adapter.resolveSource(fakeStore(emptySeed(), [recap()]) as never, {
      siteId: 'site-a',
      sourceId: 'recap-1',
    })
    const b = await adapter.resolveSource(
      fakeStore(emptySeed(), [recap({ body: 'Changed body.' })]) as never,
      { siteId: 'site-a', sourceId: 'recap-1' },
    )
    expect(a?.revision).not.toBe(b?.revision)
    const again = await adapter.resolveSource(fakeStore(emptySeed(), [recap()]) as never, {
      siteId: 'site-a',
      sourceId: 'recap-1',
    })
    expect(again?.revision).toBe(a?.revision)
  })

  it('refuses distribution of a published recap with zero rows written', async () => {
    const store = fakeStore(emptySeed(), [recap()])
    const error = await distributeGroupPost(store as never, {
      siteId: 'site-a',
      recapId: 'recap-1',
    }).catch((e) => e)
    expect(error).toBeInstanceOf(SocialEnqueueError)
    expect(error.code).toBe('SOCIAL_SOURCE_NOT_ELIGIBLE')
    expect(error.message).toContain('source-not-public:members')
    expect(store.pools['social-drafts']).toHaveLength(0)
    expect(store.pools['social-network-variants']).toHaveLength(0)
  })

  it('refuses blocked and draft recaps on their own named reasons', async () => {
    const blocked = fakeStore(emptySeed(), [recap({ status: 'blocked' })])
    const blockedError = await distributeGroupPost(blocked as never, {
      siteId: 'site-a',
      recapId: 'recap-1',
    }).catch((e) => e)
    expect(blockedError.code).toBe('SOCIAL_SOURCE_NOT_ELIGIBLE')
    expect(blockedError.message).toContain('source-moderation-held:removed')

    const draft = fakeStore(emptySeed(), [recap({ status: 'draft', published_at: null })])
    const draftError = await distributeGroupPost(draft as never, {
      siteId: 'site-a',
      recapId: 'recap-1',
    }).catch((e) => e)
    expect(draftError.code).toBe('SOCIAL_SOURCE_NOT_ELIGIBLE')
    expect(draftError.message).toContain('source-not-published')
  })

  it('reports a missing or cross-site recap as not found', async () => {
    const store = fakeStore(emptySeed(), [recap({ site_id: 'site-b' })])
    const error = await distributeGroupPost(store as never, {
      siteId: 'site-a',
      recapId: 'recap-1',
    }).catch((e) => e)
    expect(error.code).toBe('SOCIAL_SOURCE_NOT_FOUND')
  })
})

describe('CSI-04 group-post withdrawal', () => {
  const provenance = {
    source: 'source-adapter',
    sourceType: 'group-post',
    sourceId: 'recap-1',
    sourceRevision: 'sum:abc',
    intentKey: 'src:group-post:site-a:recap-1:sum:abc',
  }
  const seeded = () =>
    fakeStore(
      {
        'social-accounts': [],
        'social-drafts': [
          { id: 'draft-1', site: 'site-a', status: 'approved', provenance },
          {
            id: 'draft-other',
            site: 'site-a',
            status: 'approved',
            provenance: { ...provenance, sourceId: 'recap-2' },
          },
        ],
        'social-network-variants': [
          { id: 'var-draft', draft: 'draft-1', status: 'scheduled' },
          { id: 'var-published', draft: 'draft-1', status: 'published' },
          { id: 'var-handoff', draft: 'draft-1', status: 'manual-handoff' },
          { id: 'var-other', draft: 'draft-other', status: 'scheduled' },
        ],
        'social-queue-items': [
          { id: 'qi-1', variant: 'var-draft', status: 'scheduled' },
          { id: 'qi-2', variant: 'var-published', status: 'published' },
        ],
      },
      [],
    )

  it('cancels unsent work, spares receipts and handoffs, and is idempotent', async () => {
    const store = seeded()
    const first = await withdrawGroupPostDistribution(store as never, {
      siteId: 'site-a',
      recapId: 'recap-1',
      reason: 'group-post-eligibility-lost',
    })
    expect(first.draftsFound).toBe(1)
    expect(first.variantsCancelled).toBe(1)
    expect(first.queueItemsCancelled).toBe(1)
    expect(first.alreadyDelivered).toBe(true)
    expect(first.handoffOutstanding).toBe(1)

    const byId = (collection: string, id: string) =>
      store.pools[collection].find((doc) => doc.id === id)
    expect(byId('social-network-variants', 'var-draft').status).toBe('cancelled')
    expect(byId('social-queue-items', 'qi-1').status).toBe('cancelled')
    expect(byId('social-network-variants', 'var-published').status).toBe('published')
    expect(byId('social-network-variants', 'var-handoff').status).toBe('manual-handoff')
    expect(byId('social-network-variants', 'var-other').status).toBe('scheduled')
    // The draft itself is cancelled (its unsent intent is withdrawn)
    // while the published variant row remains as the receipt.
    expect(byId('social-drafts', 'draft-1').status).toBe('cancelled')
    expect(byId('social-drafts', 'draft-1').provenance.distributionWithdrawn.reason).toBe(
      'group-post-eligibility-lost',
    )

    const second = await withdrawGroupPostDistribution(store as never, {
      siteId: 'site-a',
      recapId: 'recap-1',
      reason: 'group-post-eligibility-lost',
    })
    expect(second.variantsCancelled).toBe(0)
    expect(second.queueItemsCancelled).toBe(0)
  })

  it('is a correct no-op when no draft exists', async () => {
    const store = fakeStore(emptySeed(), [])
    const result = await withdrawGroupPostDistribution(store as never, {
      siteId: 'site-a',
      recapId: 'recap-1',
      reason: 'group-post-eligibility-lost',
    })
    expect(result).toEqual({
      draftsFound: 0,
      variantsCancelled: 0,
      queueItemsCancelled: 0,
      alreadyDelivered: false,
      handoffOutstanding: 0,
    })
  })
})
