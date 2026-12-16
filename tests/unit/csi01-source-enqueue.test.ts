/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-01 — canonical source adapter contract + enqueue service.
 *
 * Service-level proof over an in-memory Payload fake (the real
 * Payload/Postgres journey is
 * tests/integration/csi01-source-enqueue.integration.test.ts).
 *
 * Covered: the article adapter wraps the existing producer behavior;
 * an enqueue writes exactly the drafts-route persistence shape (one
 * social-draft + one variant per destination account, both born
 * 'draft', requiresReview true, never approved); the variant
 * idempotency key is a deterministic function of the intent, so a
 * duplicate enqueue creates nothing; a new source revision is a new
 * intent; ineligible sources (unpublished, non-public,
 * moderation-held, link-less) are refused with zero rows written;
 * unregistered source types are rejected; cross-site sources and
 * accounts are refused (TA-P1-1); a site with no destination
 * accounts enqueues nothing and says why.
 */
import { describe, expect, it } from 'vitest'

import { SocialEnqueueError, enqueueSocialDistribution } from '../../src/modules/social/enqueue'
import {
  evaluateSocialSourceEligibility,
  getSocialSourceAdapter,
  listSocialSourceAdapters,
  socialSourceIntentKey,
  socialSourceVariantKey,
} from '../../src/modules/social/source-adapters'

const matches = (doc: any, where: any): boolean => {
  if (!where) return true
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
    update: async (args: any) => ({ id: args.id, ...args.data }),
  }
}

const article = (overrides: Record<string, any> = {}) => ({
  id: 'article-1',
  site: 'site-a',
  title: 'Hello World',
  summary: 'A short summary.',
  slug: 'hello-world',
  canonicalUrl: '/articles/hello-world',
  visibility: 'public',
  moderationState: 'clear',
  status: 'published',
  currentRevisionSequence: 3,
  heroMedia: 'media-1',
  authors: [{ author: 'author-1' }],
  ...overrides,
})

const seed = (content: any[] = [article()], accounts: any[] | null = null) => ({
  content,
  'social-accounts': accounts ?? [
    { id: 'acct-bsky', site: 'site-a', network: 'bluesky' },
    { id: 'acct-masto', site: 'site-a', network: 'mastodon' },
  ],
  'social-drafts': [],
  'social-network-variants': [],
})

describe('CSI-01 source adapter registry', () => {
  it('registers the article adapter, with all capabilities declared', () => {
    // CSI-01 registered the article alone; CSI-02 added the community
    // announcement; CSI-04 added the group post and the community
    // digest; ACQ-01B added the podcast episode and the public video.
    // The registry grows only by a written adapter.
    expect(listSocialSourceAdapters().map((a) => a.sourceType)).toEqual([
      'article',
      'community-announcement',
      'group-post',
      'community-digest',
      'podcast-episode',
      'video',
    ])
    const adapter = getSocialSourceAdapter('article')
    expect(adapter?.capabilities).toEqual({
      resolve: true,
      authorize: true,
      project: true,
      stableLink: true,
    })
    expect(getSocialSourceAdapter('forum-thread')).toBeUndefined()
    expect(getSocialSourceAdapter('space')).toBeUndefined()
  })

  it('builds deterministic intent and variant keys from the intent itself', () => {
    const intent = socialSourceIntentKey({
      sourceType: 'article',
      siteId: 'site-a',
      sourceId: 'article-1',
      revision: 'seq:3',
    })
    expect(intent).toBe('src:article:site-a:article-1:seq:3')
    expect(socialSourceVariantKey(intent, 'acct-bsky')).toBe(`${intent}:acct-bsky`)
    // Same intent, rebuilt later (replay/restart), is the same key.
    expect(
      socialSourceIntentKey({
        sourceType: 'article',
        siteId: 'site-a',
        sourceId: 'article-1',
        revision: 'seq:3',
      }),
    ).toBe(intent)
  })

  it('eligibility: only published + public + clear + linked sources pass', () => {
    const base: any = {
      sourceType: 'article',
      sourceId: 'a',
      siteId: 's',
      revision: 'seq:1',
      canonicalUrl: '/articles/a',
      visibility: 'public',
      moderationState: 'clear',
      published: true,
      projection: { title: 'A', text: 'A body', linkUrl: '/articles/a', attachments: [] },
    }
    expect(evaluateSocialSourceEligibility(base)).toEqual({ eligible: true, reasons: [] })
    expect(evaluateSocialSourceEligibility({ ...base, published: false }).reasons).toContain(
      'source-not-published',
    )
    expect(evaluateSocialSourceEligibility({ ...base, visibility: 'members' }).reasons).toContain(
      'source-not-public:members',
    )
    expect(evaluateSocialSourceEligibility({ ...base, visibility: 'unlisted' }).eligible).toBe(
      false,
    )
    expect(
      evaluateSocialSourceEligibility({ ...base, moderationState: 'review' }).reasons,
    ).toContain('source-moderation-held:review')
    expect(evaluateSocialSourceEligibility({ ...base, canonicalUrl: '' }).reasons).toContain(
      'missing-canonical-link',
    )
  })
})

describe('CSI-01 enqueue service', () => {
  it('rejects an unregistered source type and writes nothing', async () => {
    const store = fakeStore(seed())
    await expect(
      enqueueSocialDistribution(store as never, {
        sourceType: 'forum-thread',
        sourceId: 't-1',
        siteId: 'site-a',
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SOURCE_TYPE_UNREGISTERED' })
    expect(store.pools['social-drafts']).toHaveLength(0)
    expect(store.pools['social-network-variants']).toHaveLength(0)
  })

  it('enqueues an article as the drafts-route shape: one draft + one variant per account', async () => {
    const store = fakeStore(seed())
    const result = await enqueueSocialDistribution(store as never, {
      sourceType: 'article',
      sourceId: 'article-1',
      siteId: 'site-a',
      createdById: 'op-1',
    })
    expect(result.enqueued).toBe(true)
    if (!result.enqueued) throw new Error('expected enqueue')
    expect(result.created).toBe(true)
    expect(result.intentKey).toBe('src:article:site-a:article-1:seq:3')

    const drafts = store.pools['social-drafts']
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({
      site: 'site-a',
      title: 'Hello World',
      sourceContent: 'article-1',
      canonicalUrl: '/articles/hello-world',
      status: 'draft',
      requiresReview: true,
      createdBy: 'op-1',
      provenance: {
        source: 'source-adapter',
        sourceType: 'article',
        sourceId: 'article-1',
        sourceRevision: 'seq:3',
        intentKey: result.intentKey,
      },
    })

    const variants = store.pools['social-network-variants']
    expect(variants).toHaveLength(2)
    for (const variant of variants) {
      expect(variant).toMatchObject({
        draft: result.draftId,
        status: 'draft',
        linkUrl: '/articles/hello-world',
        attachments: ['media-1'],
      })
      expect(variant.text).toContain('Hello World')
      expect(variant.text).toContain('A short summary.')
      expect(variant.text).toContain('/articles/hello-world')
      expect(variant.idempotencyKey).toBe(`${result.intentKey}:${variant.account}`)
      expect(variant.label).toBe(`${variant.network} variant`)
    }
    expect(result.variantIds.sort()).toEqual(variants.map((v: any) => v.id).sort())
  })

  it('is idempotent: a duplicate enqueue returns the same intent and creates nothing', async () => {
    const store = fakeStore(seed())
    const first = await enqueueSocialDistribution(store as never, {
      sourceType: 'article',
      sourceId: 'article-1',
      siteId: 'site-a',
    })
    const second = await enqueueSocialDistribution(store as never, {
      sourceType: 'article',
      sourceId: 'article-1',
      siteId: 'site-a',
    })
    if (!first.enqueued || !second.enqueued) throw new Error('expected enqueues')
    expect(second.created).toBe(false)
    expect(second.draftId).toBe(first.draftId)
    expect(second.variantIds.sort()).toEqual(first.variantIds.sort())
    expect(store.pools['social-drafts']).toHaveLength(1)
    expect(store.pools['social-network-variants']).toHaveLength(2)
  })

  it('treats a new source revision as a new intent', async () => {
    const store = fakeStore(seed())
    const first = await enqueueSocialDistribution(store as never, {
      sourceType: 'article',
      sourceId: 'article-1',
      siteId: 'site-a',
    })
    store.pools.content[0].currentRevisionSequence = 4
    const second = await enqueueSocialDistribution(store as never, {
      sourceType: 'article',
      sourceId: 'article-1',
      siteId: 'site-a',
    })
    if (!first.enqueued || !second.enqueued) throw new Error('expected enqueues')
    expect(second.created).toBe(true)
    expect(second.draftId).not.toBe(first.draftId)
    expect(second.intentKey).toBe('src:article:site-a:article-1:seq:4')
    expect(store.pools['social-drafts']).toHaveLength(2)
    expect(store.pools['social-network-variants']).toHaveLength(4)
  })

  it.each([
    ['unpublished', { status: 'draft' }],
    ['non-public', { visibility: 'members' }],
    ['moderation-held', { moderationState: 'review' }],
    ['link-less', { canonicalUrl: '', slug: '', canonicalPath: undefined }],
  ])('refuses an ineligible article (%s) with zero rows written', async (_label, overrides) => {
    const store = fakeStore(seed([article(overrides as any)]))
    const error = await enqueueSocialDistribution(store as never, {
      sourceType: 'article',
      sourceId: 'article-1',
      siteId: 'site-a',
    }).catch((e) => e)
    expect(error).toBeInstanceOf(SocialEnqueueError)
    expect(error.code).toBe('SOCIAL_SOURCE_NOT_ELIGIBLE')
    expect(store.pools['social-drafts']).toHaveLength(0)
    expect(store.pools['social-network-variants']).toHaveLength(0)
  })

  it('refuses a source that belongs to another site', async () => {
    const store = fakeStore(seed([article({ site: 'site-b' })]))
    await expect(
      enqueueSocialDistribution(store as never, {
        sourceType: 'article',
        sourceId: 'article-1',
        siteId: 'site-a',
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SOURCE_SITE_MISMATCH' })
    expect(store.pools['social-drafts']).toHaveLength(0)
  })

  it('refuses a destination account that belongs to another site (TA-P1-1)', async () => {
    const store = fakeStore(
      seed([article()], [{ id: 'acct-foreign', site: 'site-b', network: 'bluesky' }]),
    )
    await expect(
      enqueueSocialDistribution(store as never, {
        sourceType: 'article',
        sourceId: 'article-1',
        siteId: 'site-a',
        accountIds: ['acct-foreign'],
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_ACCOUNT_SITE_MISMATCH' })
    expect(store.pools['social-drafts']).toHaveLength(0)
    expect(store.pools['social-network-variants']).toHaveLength(0)
  })

  it('enqueues nothing and says why when the site has no destination accounts', async () => {
    const store = fakeStore(seed([article()], []))
    const result = await enqueueSocialDistribution(store as never, {
      sourceType: 'article',
      sourceId: 'article-1',
      siteId: 'site-a',
    })
    expect(result).toEqual({
      enqueued: false,
      reason: 'no-destination-accounts',
      canonicalUrl: '/articles/hello-world',
    })
    expect(store.pools['social-drafts']).toHaveLength(0)
  })

  it('reports a missing source honestly', async () => {
    const store = fakeStore(seed([]))
    await expect(
      enqueueSocialDistribution(store as never, {
        sourceType: 'article',
        sourceId: 'nope',
        siteId: 'site-a',
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SOURCE_NOT_FOUND' })
  })
})
