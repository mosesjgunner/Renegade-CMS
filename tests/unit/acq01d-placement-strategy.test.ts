/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * ACQ-01D — placement strategy, unit proofs (charter §7).
 *
 * The pure assessor's matrix over the real adapter contracts, the
 * evidence ladder's downgrades, the dispatch gate, and the service
 * layer's persistence over an in-memory store:
 *
 *   - direct-link is claimed ONLY where the destination adapter's
 *     own contract proves a link post (never YouTube, never
 *     Instagram/TikTok captions);
 *   - Instagram routes to the published hub when one exists and
 *     downgrades honestly when it does not;
 *   - TikTok/YouTube account-level features require account-declared
 *     evidence — eligibility is never inferred from the network;
 *   - YouTube Shorts route to related video; format is never
 *     inferred;
 *   - an unavailable account assesses to unsupported;
 *   - the dispatch gate passes unassessed variants, blocks
 *     unsupported/unavailable/stale-evidence variants;
 *   - assessDraftPlacements persists exactly the ACQ-01A claim pair.
 */
import { describe, expect, it } from 'vitest'

import { getSocialAdapter } from '../../src/modules/social/worker'
import {
  assessDraftPlacements,
  assessPlacement,
  assessVariantPlacement,
  placementDispatchGate,
  placementInstructions,
  type PlacementAccountInput,
} from '../../src/modules/social/placement'

const NOW = new Date('2026-12-16T12:00:00.000Z')

const assess = (network: string, account: PlacementAccountInput = {}, extra: object = {}) =>
  assessPlacement({
    network,
    capabilities: getSocialAdapter(network as never).capabilities,
    account,
    hubPublished: false,
    destinationUrl: 'https://example.com/join',
    now: NOW,
    ...extra,
  })

describe('ACQ-01D assessor — contract-proven direct links', () => {
  it.each(['facebook', 'threads', 'x', 'linkedin', 'mastodon', 'bluesky', 'discord', 'telegram'])(
    '%s assesses to direct-link on the adapter contract',
    (network) => {
      const result = assess(network)
      expect(result.placement).toBe('direct-link')
      expect(result.supported).toBe(true)
      expect(result.evidenceKind).toBe('adapter-contract')
      expect(result.assessedAt).toBe(NOW.toISOString())
      expect(result.instructions).toContain('the post itself carries')
    },
  )

  it('pinterest is direct-link with the board constraint named as publish-time, not placement', () => {
    const result = assess('pinterest')
    expect(result.placement).toBe('direct-link')
    expect(result.basis.join(' ')).toContain('board selection is a publish-time account constraint')
  })

  it('an unavailable account assesses to unsupported on every network', () => {
    for (const network of ['facebook', 'instagram', 'youtube', 'tiktok']) {
      const result = assess(network, { capabilityState: 'unavailable' })
      expect(result.placement).toBe('unsupported')
      expect(result.supported).toBe(false)
      expect(result.evidenceKind).toBe('none')
    }
  })
})

describe('ACQ-01D assessor — the honest downgrades', () => {
  it('instagram routes to the published hub (site-resource evidence)', () => {
    const result = assess('instagram', {}, { hubPublished: true })
    expect(result.placement).toBe('bio-hub')
    expect(result.evidenceKind).toBe('site-resource')
    expect(result.instructions).toContain('/links')
  })

  it('instagram without a hub downgrades to manual instructions and says why', () => {
    const result = assess('instagram')
    expect(result.placement).toBe('manual-instructions')
    expect(result.evidenceKind).toBe('operator-assisted')
    expect(result.reasons.join(' ')).toContain('No published link hub')
    // Story stickers are an assisted option in prose, never the assessed placement.
    expect(result.placement).not.toBe('story-link-assisted')
  })

  it('tiktok profile-link requires account-declared evidence', () => {
    const unproven = assess('tiktok')
    expect(unproven.placement).toBe('manual-instructions')
    expect(unproven.reasons.join(' ')).toContain('never assumed')
    const proven = assess('tiktok', { declaredCapabilities: { profileLink: true } })
    expect(proven.placement).toBe('profile-link')
    expect(proven.evidenceKind).toBe('account-declared')
  })

  it('youtube shorts route to related video (operator-assisted)', () => {
    const result = assess('youtube', {}, { format: 'short' })
    expect(result.placement).toBe('related-video')
    expect(result.evidenceKind).toBe('operator-assisted')
    expect(result.instructions).toContain('YouTube Studio')
  })

  it('youtube long-form description links require account-declared evidence', () => {
    const unproven = assess('youtube', {}, { format: 'long-form' })
    expect(unproven.placement).toBe('manual-instructions')
    const proven = assess(
      'youtube',
      { declaredCapabilities: { descriptionLinks: true } },
      { format: 'long-form' },
    )
    expect(proven.placement).toBe('direct-link')
    expect(proven.evidenceKind).toBe('account-declared')
  })

  it('youtube never infers format: unconfirmed format takes the conservative path', () => {
    const result = assess('youtube')
    expect(result.placement).toBe('manual-instructions')
    expect(result.reasons.join(' ')).toContain('Format unconfirmed')
  })

  it('every placement carries exact operator instructions', () => {
    for (const placement of [
      'direct-link',
      'bio-hub',
      'story-link-assisted',
      'related-video',
      'profile-link',
      'manual-instructions',
      'unsupported',
    ] as const) {
      const text = placementInstructions(placement, {
        network: 'instagram',
        destinationUrl: 'https://example.com/join',
      })
      expect(text.length).toBeGreaterThan(20)
    }
    expect(
      placementInstructions('manual-instructions', {
        network: 'x',
        destinationUrl: 'https://example.com/join',
      }),
    ).toContain('operator-reported, never API-confirmed')
  })
})

describe('ACQ-01D dispatch gate', () => {
  const fresh = {
    placement: 'direct-link',
    placementEvidenceAt: '2026-12-16T12:00:00.000Z',
  }

  it('passes unassessed variants (pre-ACQ and non-ACQ flows are outside the gate)', () => {
    expect(placementDispatchGate({}, { capabilityState: 'unavailable' }).blocked).toBe(false)
    expect(placementDispatchGate({ placement: null, placementEvidenceAt: null }, {}).blocked).toBe(
      false,
    )
  })

  it('passes a fresh, supported assessment on an unchanged account', () => {
    expect(
      placementDispatchGate(fresh, {
        capabilityState: 'available',
        updatedAt: '2026-12-16T11:00:00.000Z',
      }).blocked,
    ).toBe(false)
  })

  it('blocks an unsupported assessment', () => {
    const gate = placementDispatchGate(
      { placement: 'unsupported', placementEvidenceAt: fresh.placementEvidenceAt },
      { capabilityState: 'available' },
    )
    expect(gate.blocked).toBe(true)
    expect(gate.reasons.join(' ')).toContain('assessed as unsupported')
  })

  it('blocks when the account became unavailable', () => {
    const gate = placementDispatchGate(fresh, { capabilityState: 'unavailable' })
    expect(gate.blocked).toBe(true)
    expect(gate.reasons.join(' ')).toContain('become unavailable')
  })

  it('blocks when the account record changed after the evidence (re-review)', () => {
    const gate = placementDispatchGate(fresh, {
      capabilityState: 'available',
      updatedAt: '2026-12-16T12:30:00.000Z',
    })
    expect(gate.blocked).toBe(true)
    expect(gate.reasons.join(' ')).toContain('changed after the placement evidence')
  })
})

/* The service layer over an in-memory store (the ACQ-01B fake shape). */

type Doc = Record<string, any>
const matches = (doc: Doc, where: any): boolean => {
  if (!where) return true
  const conds: any[] = where.and ?? [where]
  return conds.every((cond) =>
    Object.entries(cond).every(([key, expected]: [string, any]) => {
      const value = doc[key]
      if (expected && typeof expected === 'object' && 'equals' in expected) {
        return String(value) === String(expected.equals)
      }
      return value === expected
    }),
  )
}

function fakeStore(seed: Record<string, Doc[]>) {
  const pools: Record<string, Doc[]> = { ...seed }
  return {
    pools,
    async find(args: any) {
      const docs = (pools[args.collection] ?? []).filter((doc) => matches(doc, args.where))
      return { docs: docs.slice(0, args.limit ?? docs.length), totalDocs: docs.length }
    },
    async findByID(args: any) {
      const doc = (pools[args.collection] ?? []).find((row) => String(row.id) === String(args.id))
      if (!doc) throw new Error('not found')
      return doc
    },
    async update(args: any) {
      const pool = pools[args.collection] ?? []
      const index = pool.findIndex((row) => String(row.id) === String(args.id))
      if (index < 0) throw new Error('not found')
      pool[index] = { ...pool[index], ...args.data }
      return pool[index]
    },
  }
}

const serviceSeed = () => ({
  'social-accounts': [
    {
      id: 'acct-fb',
      site: 'site-a',
      network: 'facebook',
      capabilityState: 'available',
      capabilities: {},
    },
    {
      id: 'acct-ig',
      site: 'site-a',
      network: 'instagram',
      capabilityState: 'manual-handoff',
      capabilities: {},
    },
  ],
  'social-network-variants': [
    {
      id: 'var-fb',
      draft: 'draft-1',
      account: 'acct-fb',
      network: 'facebook',
      linkUrl: 'https://example.com/join',
    },
    {
      id: 'var-ig',
      draft: 'draft-1',
      account: 'acct-ig',
      network: 'instagram',
      linkUrl: 'https://example.com/join',
    },
  ],
  'link-hubs': [] as Doc[],
  'link-hub-tiles': [] as Doc[],
})

describe('ACQ-01D service — assessment persists the ACQ-01A claim pair', () => {
  it('assessDraftPlacements persists placement + evidence per variant', async () => {
    const store = fakeStore(serviceSeed())
    const results = await assessDraftPlacements(store as never, {
      siteId: 'site-a',
      draftId: 'draft-1',
      now: NOW,
    })
    expect(results).toHaveLength(2)
    const fb = store.pools['social-network-variants'].find((v) => v.id === 'var-fb')!
    expect(fb.placement).toBe('direct-link')
    expect(fb.placementEvidenceAt).toBe(NOW.toISOString())
    // No hub in the seed: instagram honestly lands on manual instructions.
    const ig = store.pools['social-network-variants'].find((v) => v.id === 'var-ig')!
    expect(ig.placement).toBe('manual-instructions')
    expect(ig.placementEvidenceAt).toBe(NOW.toISOString())
  })

  it('a published hub flips instagram to bio-hub', async () => {
    const seed = serviceSeed()
    seed['link-hubs'] = [
      {
        id: 'hub-1',
        site: 'site-a',
        path: '/links',
        status: 'published',
        visibility: 'public',
      },
    ]
    const store = fakeStore(seed)
    const result = await assessVariantPlacement(store as never, {
      siteId: 'site-a',
      variantId: 'var-ig',
      now: NOW,
    })
    expect(result.placement).toBe('bio-hub')
    expect(store.pools['social-network-variants'][1].placement).toBe('bio-hub')
  })

  it('a cross-site account is a named refusal, never a silent skip', async () => {
    const seed = serviceSeed()
    seed['social-accounts'][0].site = 'site-b'
    const store = fakeStore(seed)
    await expect(
      assessVariantPlacement(store as never, { siteId: 'site-a', variantId: 'var-fb' }),
    ).rejects.toThrow(/does not belong to site/)
  })
})
