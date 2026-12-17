/**
 * ACQ-01A — the acquisition contract (src/modules/social/acquisition.ts).
 *
 * Pure-contract proof: the charter §4 vocabularies are exactly the
 * charter's values; the acquisition key is opaque, well-formed and
 * collision-free in practice; an unassessed placement is treated as
 * unsupported (never silently supported); and the specification
 * validator names every missing field instead of inventing values.
 * The persisted side of the contract (columns, per-site key
 * uniqueness, draft→campaign→variant assembly) is proven in
 * tests/integration/acq01a-acquisition-contract.integration.test.ts.
 */
import { describe, expect, it } from 'vitest'

import {
  ACQUISITION_DESTINATION_TYPES,
  ACQUISITION_GOAL_EVENT_TYPES,
  ACQUISITION_GOAL_KINDS,
  ACQUISITION_PLACEMENTS,
  effectivePlacement,
  generateAcquisitionKey,
  isAcquisitionKey,
  validateAcquisitionSpec,
  type AcquisitionSpec,
} from '../../src/modules/social/acquisition'

describe('ACQ-01A acquisition vocabularies (charter §4, verbatim)', () => {
  it('goal kinds are exactly the trusted native events of the charter', () => {
    expect(ACQUISITION_GOAL_KINDS).toEqual([
      'member-signup',
      'newsletter-confirmation',
      'qualified-participation',
      'event-registration',
      'lead-submission',
      'commerce-completion',
    ])
  })

  it('placements are exactly the charter strategies', () => {
    expect(ACQUISITION_PLACEMENTS).toEqual([
      'direct-link',
      'bio-hub',
      'story-link-assisted',
      'related-video',
      'profile-link',
      'manual-instructions',
      'unsupported',
    ])
  })

  it('destination types are first-party only', () => {
    expect(ACQUISITION_DESTINATION_TYPES).toEqual([
      'canonical-source',
      'landing-page',
      'link-hub',
      'form',
      'product',
      'event',
      'custom-path',
    ])
  })

  it('every goal kind has an explicit evidence mapping (an event type or an honest null)', () => {
    for (const kind of ACQUISITION_GOAL_KINDS) {
      expect(kind in ACQUISITION_GOAL_EVENT_TYPES).toBe(true)
    }
    // Goals with trusted emitters today.
    expect(ACQUISITION_GOAL_EVENT_TYPES['lead-submission']).toBe('form_submit')
    expect(ACQUISITION_GOAL_EVENT_TYPES['commerce-completion']).toBe('payment_completed')
    expect(ACQUISITION_GOAL_EVENT_TYPES['event-registration']).toBe('event_registration')
    // ACQ-01F wired the trusted signup outcomes (member joins at
    // magic-link completion, newsletter confirmations at double
    // opt-in completion): both goals now map to the trusted `signup`
    // event, distinguished by canonical source, never by a
    // fabricated client-side substitute.
    expect(ACQUISITION_GOAL_EVENT_TYPES['member-signup']).toBe('signup')
    expect(ACQUISITION_GOAL_EVENT_TYPES['newsletter-confirmation']).toBe('signup')
    // Still no trusted emitter: a named null, never a substitute.
    expect(ACQUISITION_GOAL_EVENT_TYPES['qualified-participation']).toBeNull()
  })
})

describe('ACQ-01A acquisition key', () => {
  it('generates well-formed opaque keys', () => {
    for (let i = 0; i < 100; i++) {
      const key = generateAcquisitionKey()
      expect(isAcquisitionKey(key)).toBe(true)
      expect(key.startsWith('acq_')).toBe(true)
      expect(key).toHaveLength(24)
    }
  })

  it('does not repeat in practice (entropy sanity)', () => {
    const keys = new Set(Array.from({ length: 2000 }, () => generateAcquisitionKey()))
    expect(keys.size).toBe(2000)
  })

  it('rejects malformed keys, including anything carrying an identifier shape', () => {
    for (const bad of [
      '',
      'acq_',
      'acq_short',
      'acq_ABCDEFGHIJ1234567890',
      'acq_abc defghij123456789',
      'user-123',
      'mailto:a@example.test',
      42,
      null,
      undefined,
      {},
    ]) {
      expect(isAcquisitionKey(bad)).toBe(false)
    }
  })
})

describe('ACQ-01A placement honesty', () => {
  it('an unassessed placement is unsupported, never supported by default', () => {
    expect(effectivePlacement({})).toBe('unsupported')
    expect(effectivePlacement({ placement: null })).toBe('unsupported')
    expect(effectivePlacement({ placement: 'something-else' })).toBe('unsupported')
  })

  it('an assessed placement passes through verbatim', () => {
    for (const placement of ACQUISITION_PLACEMENTS) {
      expect(effectivePlacement({ placement })).toBe(placement)
    }
  })
})

describe('ACQ-01A specification validator', () => {
  const completeSpec: AcquisitionSpec = {
    siteId: 'site-1',
    campaignId: 'campaign-1',
    acquisitionKey: generateAcquisitionKey(),
    sourceType: 'article',
    sourceId: 'content-1',
    sourceRevision: 'rev:1',
    canonicalUrl: '/articles/launch',
    destinationType: 'canonical-source',
    destinationRef: '/articles/launch',
    goalKind: 'member-signup',
    locale: 'en',
    accountId: 'account-1',
    network: 'bluesky',
    variantId: 'variant-1',
    placement: 'direct-link',
    placementEvidenceAt: '2026-12-15T00:00:00.000Z',
    scheduledIntentId: 'queue-1',
    deliveryId: 'post-1',
  }

  it('a fully assembled spec is complete', () => {
    expect(validateAcquisitionSpec(completeSpec)).toEqual({ complete: true, missing: [] })
  })

  it('scheduled intent and delivery are not required before they exist', () => {
    const { scheduledIntentId: _s, deliveryId: _d, ...early } = completeSpec
    expect(validateAcquisitionSpec(early as AcquisitionSpec).complete).toBe(true)
  })

  it('missing fields are named, not invented', () => {
    const verdict = validateAcquisitionSpec({
      siteId: 'site-1',
      campaignId: '',
      sourceType: 'article',
      sourceId: 'content-1',
      sourceRevision: '',
      canonicalUrl: '',
      accountId: 'account-1',
      network: 'instagram',
      variantId: 'variant-1',
      placement: null,
      placementEvidenceAt: null,
    })
    expect(verdict.complete).toBe(false)
    expect(verdict.missing).toEqual(
      expect.arrayContaining([
        'campaignId',
        'sourceRevision',
        'canonicalUrl',
        'destinationType',
        'destinationRef',
        'goalKind',
        'placement',
        'placementEvidenceAt',
      ]),
    )
  })
})
