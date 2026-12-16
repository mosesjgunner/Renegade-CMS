/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * ACQ-01B — the repurpose workbench, service-level proof over an
 * in-memory Payload fake (the real Payload/Postgres journey is
 * tests/integration/acq01b-repurpose-workbench.integration.test.ts).
 *
 * Covered: the two new source adapters (podcast episode, public
 * video) resolve with the registry's discipline — published +
 * public + availability gates, digest revisions, approved
 * attachments; members-only and removed sources are refused by the
 * enqueue path with zero rows written; the deterministic candidate
 * builder fits each network's own capability contract, carries an
 * EXACT source quote or none, plans (never assesses) the link
 * strategy, and marks AV clip candidates blocked with the named
 * seam; prepare runs the first vertical (campaign adoption +
 * canonical enqueue + candidate application), converges on replay,
 * and never overwrites an operator-edited variant; preview writes
 * nothing.
 */
import { describe, expect, it } from 'vitest'

import { isAcquisitionKey } from '../../src/modules/social/acquisition'
import { enqueueSocialDistribution } from '../../src/modules/social/enqueue'
import {
  getSocialSourceAdapter,
  podcastEpisodeSourceAdapter,
  videoSourceAdapter,
} from '../../src/modules/social/source-adapters'
import {
  buildRepurposeCandidates,
  extractExactQuote,
  prepareRepurposeWorkbench,
  previewRepurposeWorkbench,
  suggestHashtags,
} from '../../src/modules/social/workbench'

const matches = (doc: any, where: any): boolean => {
  if (!where) return true
  const entries = where.and
    ? where.and.flatMap((cond: any) => Object.entries(cond))
    : Object.entries(where)
  return entries.every(([field, cond]: [string, any]) => {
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
      const doc = (pools[args.collection] ?? []).find(
        (entry) => String(entry.id) === String(args.id),
      )
      if (doc) Object.assign(doc, args.data)
      return doc ?? { id: args.id, ...args.data }
    },
  }
}

const episode = (overrides: Record<string, any> = {}) => ({
  id: 'ep-1',
  site: 'site-a',
  show: 'show-1',
  slug: 'episode-one',
  title: 'Episode One',
  description: 'A great episode about promotion wiring and shared systems.',
  status: 'published',
  membersOnly: false,
  artwork: 'art-episode',
  ...overrides,
})

const show = (overrides: Record<string, any> = {}) => ({
  id: 'show-1',
  site: 'site-a',
  slug: 'the-show',
  title: 'The Show',
  artwork: 'art-show',
  feedVisibility: 'public',
  ...overrides,
})

const video = (overrides: Record<string, any> = {}) => ({
  id: 'vid-1',
  site: 'site-a',
  slug: 'launch-film',
  title: 'Launch Film',
  description: 'The launch film walks through the new community home step by step.',
  status: 'published',
  availability: 'available',
  visibility: 'public',
  poster: 'poster-1',
  thumbnail: 'thumb-1',
  ...overrides,
})

const baseSeed = () => ({
  content: [] as any[],
  discussions: [] as any[],
  'discussion-posts': [] as any[],
  'podcast-episodes': [episode()],
  'podcast-shows': [show()],
  videos: [video()],
  'social-accounts': [
    { id: 'acct-bsky', site: 'site-a', network: 'bluesky', displayName: 'Site Bluesky' },
    { id: 'acct-masto', site: 'site-a', network: 'mastodon', displayName: 'Site Mastodon' },
  ],
  'social-drafts': [] as any[],
  'social-network-variants': [] as any[],
  campaigns: [] as any[],
})

describe('ACQ-01B podcast-episode source adapter', () => {
  it('resolves a published public episode with its artwork and canonical path', async () => {
    const store = fakeStore(baseSeed())
    const resolution = await podcastEpisodeSourceAdapter.resolveSource(store as never, {
      siteId: 'site-a',
      sourceId: 'ep-1',
    })
    expect(resolution).not.toBeNull()
    expect(resolution?.canonicalUrl).toBe('/podcasts/episodes/episode-one')
    expect(resolution?.published).toBe(true)
    expect(resolution?.visibility).toBe('public')
    expect(resolution?.projection.attachments).toEqual(['art-episode'])
    expect(resolution?.projection.text).toContain('A great episode about promotion')
    expect(resolution?.revision).toMatch(/^sum:[a-f0-9]{24}$/)
  })

  it('falls back to the show artwork and folds a members feed into visibility', async () => {
    const store = fakeStore(baseSeed())
    store.pools['podcast-episodes'][0].artwork = undefined
    store.pools['podcast-shows'][0].feedVisibility = 'members'
    const resolution = await podcastEpisodeSourceAdapter.resolveSource(store as never, {
      siteId: 'site-a',
      sourceId: 'ep-1',
    })
    expect(resolution?.projection.attachments).toEqual(['art-show'])
    expect(resolution?.visibility).toBe('members')
  })

  it('a members-only episode is refused by enqueue with zero rows written', async () => {
    const store = fakeStore(baseSeed())
    store.pools['podcast-episodes'][0].membersOnly = true
    await expect(
      enqueueSocialDistribution(store as never, {
        sourceType: 'podcast-episode',
        sourceId: 'ep-1',
        siteId: 'site-a',
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SOURCE_NOT_ELIGIBLE' })
    expect(store.pools['social-drafts']).toHaveLength(0)
    expect(store.pools['social-network-variants']).toHaveLength(0)
  })

  it('an episode enqueues through the canonical service as a first-class source', async () => {
    const store = fakeStore(baseSeed())
    const result = await enqueueSocialDistribution(store as never, {
      sourceType: 'podcast-episode',
      sourceId: 'ep-1',
      siteId: 'site-a',
    })
    expect(result.enqueued).toBe(true)
    if (result.enqueued) {
      expect(result.created).toBe(true)
      const draft = store.pools['social-drafts'][0]
      expect(draft.provenance).toMatchObject({
        source: 'source-adapter',
        sourceType: 'podcast-episode',
        sourceId: 'ep-1',
      })
    }
    expect(store.pools['social-network-variants']).toHaveLength(2)
  })
})

describe('ACQ-01B video source adapter', () => {
  it('resolves a published, available, public video with poster and thumbnail', async () => {
    const store = fakeStore(baseSeed())
    const resolution = await videoSourceAdapter.resolveSource(store as never, {
      siteId: 'site-a',
      sourceId: 'vid-1',
    })
    expect(resolution?.canonicalUrl).toBe('/videos/launch-film')
    expect(resolution?.published).toBe(true)
    expect(resolution?.projection.attachments).toEqual(['poster-1', 'thumb-1'])
    expect(getSocialSourceAdapter('video')).toBe(videoSourceAdapter)
  })

  it('a removed video is not published even with a published status', async () => {
    const store = fakeStore(baseSeed())
    store.pools.videos[0].availability = 'removed'
    const resolution = await videoSourceAdapter.resolveSource(store as never, {
      siteId: 'site-a',
      sourceId: 'vid-1',
    })
    expect(resolution?.published).toBe(false)
    await expect(
      enqueueSocialDistribution(store as never, {
        sourceType: 'video',
        sourceId: 'vid-1',
        siteId: 'site-a',
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SOURCE_NOT_ELIGIBLE' })
  })

  it('an unlisted video is refused as not public', async () => {
    const store = fakeStore(baseSeed())
    store.pools.videos[0].visibility = 'unlisted'
    await expect(
      enqueueSocialDistribution(store as never, {
        sourceType: 'video',
        sourceId: 'vid-1',
        siteId: 'site-a',
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SOURCE_NOT_ELIGIBLE' })
    expect(store.pools['social-drafts']).toHaveLength(0)
  })
})

describe('ACQ-01B deterministic candidates', () => {
  const longEpisode = episode({
    description:
      'The committee authorized the funds in March after a long public hearing. ' +
      'The agency distributed them in June. The contractor spent them by September, ' +
      'and the ledger shows every single step of the journey for anyone who cares to look.',
  })

  it('extracts an exact quote verbatim, or none at all', () => {
    const excerpt =
      'The committee authorized the funds in March after a long public hearing. Short one. The agency distributed them in June.'
    const quote = extractExactQuote(excerpt)
    expect(quote).toBe('The committee authorized the funds in March after a long public hearing.')
    expect(excerpt.includes(String(quote))).toBe(true)
    expect(extractExactQuote('Too short. Also short.')).toBeNull()
  })

  it('suggests at most three hashtags from the title', () => {
    expect(suggestHashtags('Episode One: The Ledger Returns Again')).toEqual([
      '#Episode',
      '#Ledger',
      '#Returns',
    ])
  })

  it('fits each network contract, plans the strategy, and never assesses it', async () => {
    const store = fakeStore({ ...baseSeed(), 'podcast-episodes': [longEpisode] })
    const resolution = await podcastEpisodeSourceAdapter.resolveSource(store as never, {
      siteId: 'site-a',
      sourceId: 'ep-1',
    })
    const candidates = buildRepurposeCandidates(resolution!, ['x', 'instagram', 'bluesky'])
    const x = candidates.find((c) => c.network === 'x')!
    expect(x.shortPost.length).toBeLessThanOrEqual(280)
    expect(x.shortPost).toContain('/podcasts/episodes/episode-one')
    expect(x.quoteCard?.text).toBe(
      'The committee authorized the funds in March after a long public hearing.',
    )
    const instagram = candidates.find((c) => c.network === 'instagram')!
    expect(instagram.linkStrategy.planned).toBe('bio-hub')
    // Planned is not assessed: the account was never evidenced.
    expect(instagram.linkStrategy.assessed).toBe('unsupported')
    // The episode is an AV source: the clip candidate is honestly blocked.
    expect(x.clip?.status).toBe('blocked')
    expect(x.clip?.reason).toContain('Video Studio')
    // Deterministic: a second build is byte-identical.
    expect(buildRepurposeCandidates(resolution!, ['x', 'instagram', 'bluesky'])).toEqual(candidates)
  })
})

describe('ACQ-01B workbench prepare (the first vertical)', () => {
  it('preview writes nothing', async () => {
    const store = fakeStore(baseSeed())
    const preview = await previewRepurposeWorkbench(store as never, {
      siteId: 'site-a',
      sourceType: 'podcast-episode',
      sourceId: 'ep-1',
    })
    expect(preview.candidates).toHaveLength(2)
    expect(store.pools['social-drafts']).toHaveLength(0)
    expect(store.pools.campaigns).toHaveLength(0)
  })

  it('prepare creates the campaign, enqueues, links, applies candidates, and names the spec gaps', async () => {
    const store = fakeStore(baseSeed())
    const prepared = await prepareRepurposeWorkbench(store as never, {
      siteId: 'site-a',
      sourceType: 'podcast-episode',
      sourceId: 'ep-1',
      goalKind: 'member-signup',
    })
    expect(prepared.campaignCreated).toBe(true)
    expect(prepared.draftCreated).toBe(true)
    expect(isAcquisitionKey(prepared.acquisitionKey)).toBe(true)
    const campaign = store.pools.campaigns[0]
    expect(campaign.goalKind).toBe('member-signup')
    expect(campaign.destinationType).toBe('canonical-source')
    expect(campaign.destinationRef).toBe('/podcasts/episodes/episode-one')
    const draft = store.pools['social-drafts'][0]
    expect(String(draft.campaign)).toBe(prepared.campaignId)
    expect(draft.provenance.workbench).toMatchObject({ campaignId: prepared.campaignId })
    // Candidates were applied to the untouched variants.
    expect(prepared.variants.every((v) => v.candidateApplied)).toBe(true)
    for (const variant of store.pools['social-network-variants']) {
      expect(variant.text).not.toBe(prepared.source.canonicalUrl)
      expect(variant.text.length).toBeGreaterThan(0)
    }
    // The spec assembles; ACQ-01D assesses placement per account at
    // prepare — both seeded accounts are contract-proven direct-link
    // destinations, so the spec now completes.
    expect(prepared.specValidation.complete).toBe(true)
    expect(prepared.specValidation.missing).toEqual([])
    expect(prepared.spec.goalKind).toBe('member-signup')
  })

  it('replay converges on the same campaign and draft, creating nothing', async () => {
    const store = fakeStore(baseSeed())
    const first = await prepareRepurposeWorkbench(store as never, {
      siteId: 'site-a',
      sourceType: 'video',
      sourceId: 'vid-1',
      goalKind: 'lead-submission',
    })
    const second = await prepareRepurposeWorkbench(store as never, {
      siteId: 'site-a',
      sourceType: 'video',
      sourceId: 'vid-1',
      goalKind: 'lead-submission',
    })
    expect(second.campaignId).toBe(first.campaignId)
    expect(second.draftId).toBe(first.draftId)
    expect(second.campaignCreated).toBe(false)
    expect(second.draftCreated).toBe(false)
    expect(store.pools.campaigns).toHaveLength(1)
    expect(store.pools['social-drafts']).toHaveLength(1)
  })

  it('never overwrites an operator-edited variant', async () => {
    const store = fakeStore(baseSeed())
    await prepareRepurposeWorkbench(store as never, {
      siteId: 'site-a',
      sourceType: 'podcast-episode',
      sourceId: 'ep-1',
    })
    const variant = store.pools['social-network-variants'][0]
    variant.text = 'Operator rewrote this by hand.'
    const again = await prepareRepurposeWorkbench(store as never, {
      siteId: 'site-a',
      sourceType: 'podcast-episode',
      sourceId: 'ep-1',
    })
    const firstVariant = again.variants.find((v) => v.variantId === String(variant.id))
    expect(firstVariant?.candidateApplied).toBe(false)
    expect(variant.text).toBe('Operator rewrote this by hand.')
  })

  it('refuses a source from another site and a site with no accounts', async () => {
    const store = fakeStore(baseSeed())
    await expect(
      prepareRepurposeWorkbench(store as never, {
        siteId: 'site-b',
        sourceType: 'podcast-episode',
        sourceId: 'ep-1',
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SOURCE_SITE_MISMATCH' })

    const noAccounts = fakeStore({ ...baseSeed(), 'social-accounts': [] })
    await expect(
      prepareRepurposeWorkbench(noAccounts as never, {
        siteId: 'site-a',
        sourceType: 'podcast-episode',
        sourceId: 'ep-1',
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_ENQUEUE_REFUSED' })
    expect(noAccounts.pools.campaigns).toHaveLength(0)
    expect(noAccounts.pools['social-drafts']).toHaveLength(0)
  })
})
