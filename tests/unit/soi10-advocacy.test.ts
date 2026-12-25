/**
 * SOI-10 — advocacy and audience sovereignty bridge: unit proof
 * for the pure guards (charter §8 SOI-10; gates A34–A35).
 *
 * - only APPROVED + PUBLIC items with an eligible first-party
 *   destination kind and a safe same-site path are shareable —
 *   draft, members-only and external destinations are refused
 *   with named reasons (A34);
 * - share eligibility requires the program on, the participant
 *   type on, and a LIVE opted-in enrollment — never-enrolled
 *   and opted-out participants are refused, which is what makes
 *   opt-out immediate; no quota input exists to check;
 * - a share card is built from the item's stored path only,
 *   carries the advocate's chosen variant or edit, and is null
 *   for an unshareable item;
 * - the handoff consent shape forces marketingConsent false
 *   whatever the caller passes, and keeps contact linking only
 *   as the explicit pair (consent + linked id) (A35);
 * - an absent settings row reads as program-disabled.
 */
import { describe, expect, it } from 'vitest'

import {
  buildShareCard,
  evaluateItemShareability,
  evaluateShareEligibility,
  handoffConsentShape,
  settingsFromRow,
  type AdvocacyItemView,
} from '../../src/modules/social/advocacy'

const item = (patch: Partial<AdvocacyItemView> = {}): AdvocacyItemView => ({
  id: 'item-1',
  title: 'Welcome guide',
  destinationKind: 'content',
  destinationPath: '/articles/welcome',
  status: 'approved',
  visibility: 'public',
  shareText: 'Start here',
  variants: [{ label: 'Short', text: 'Short version' }],
  ...patch,
})

const settings = { enabled: true, staffAdvocatesEnabled: true, memberAdvocatesEnabled: true }
const enrolled = {
  id: 'enr-1',
  participantType: 'member' as const,
  participantId: 'm-1',
  status: 'opted-in',
}

describe('SOI-10 — item shareability (A34)', () => {
  it('accepts an approved public item with a safe same-site destination', () => {
    expect(evaluateItemShareability(item())).toEqual({ shareable: true, reasons: [] })
  })

  it('refuses draft, archived and members-only items with named reasons', () => {
    expect(evaluateItemShareability(item({ status: 'draft' })).reasons).toContain(
      'item-not-approved',
    )
    expect(evaluateItemShareability(item({ status: 'archived' })).reasons).toContain(
      'item-not-approved',
    )
    expect(evaluateItemShareability(item({ visibility: 'members-only' })).reasons).toContain(
      'item-not-public',
    )
  })

  it('refuses external and unsafe destinations', () => {
    expect(
      evaluateItemShareability(item({ destinationPath: 'https://evil.example/x' })).reasons,
    ).toContain('destination-not-safe-same-site-path')
    expect(evaluateItemShareability(item({ destinationPath: '//evil.example/x' })).shareable).toBe(
      false,
    )
    expect(evaluateItemShareability(item({ destinationKind: 'external' })).reasons).toContain(
      'destination-kind-not-eligible',
    )
  })

  it('accepts every first-party destination kind', () => {
    for (const destinationKind of [
      'content',
      'event',
      'product',
      'support',
      'faq',
      'community',
      'onboarding',
    ]) {
      expect(evaluateItemShareability(item({ destinationKind })).shareable).toBe(true)
    }
  })
})

describe('SOI-10 — share eligibility and opt-out (A34)', () => {
  it('allows an opted-in participant while the program is on', () => {
    expect(
      evaluateShareEligibility({ settings, item: item(), enrollment: enrolled }).eligible,
    ).toBe(true)
  })

  it('refuses when the program or the participant type is off', () => {
    expect(
      evaluateShareEligibility({
        settings: { ...settings, enabled: false },
        item: item(),
        enrollment: enrolled,
      }).reasons,
    ).toContain('advocacy-disabled-for-site')
    expect(
      evaluateShareEligibility({
        settings: { ...settings, memberAdvocatesEnabled: false },
        item: item(),
        enrollment: enrolled,
      }).reasons,
    ).toContain('member-advocates-disabled')
  })

  it('refuses never-enrolled and opted-out participants — opt-out is immediate', () => {
    expect(
      evaluateShareEligibility({ settings, item: item(), enrollment: null }).reasons,
    ).toContain('not-opted-in')
    expect(
      evaluateShareEligibility({
        settings,
        item: item(),
        enrollment: { ...enrolled, status: 'opted-out' },
      }).reasons,
    ).toContain('opted-out')
  })
})

describe('SOI-10 — share cards', () => {
  it('builds the card from the stored path with advocacy tagging', () => {
    const card = buildShareCard(item())
    expect(card?.taggedPath).toContain('/articles/welcome?')
    expect(card?.taggedPath).toContain('utm_source=advocacy-share')
    expect(card?.text).toBe('Start here')
  })

  it("uses the advocate's variant or their own edit, never a forced script", () => {
    expect(buildShareCard(item(), { variantLabel: 'Short' })?.text).toBe('Short version')
    expect(buildShareCard(item(), { editedText: 'My own words' })?.text).toBe('My own words')
  })

  it('is null for an unshareable item', () => {
    expect(buildShareCard(item({ status: 'draft' }))).toBeNull()
    expect(buildShareCard(item({ visibility: 'members-only' }))).toBeNull()
  })
})

describe('SOI-10 — handoff consent shape (A35)', () => {
  it('forces marketingConsent false whatever the caller passes', () => {
    expect(handoffConsentShape({ marketingConsent: true }).marketingConsent).toBe(false)
    expect(handoffConsentShape({ marketingConsent: 'yes' }).marketingConsent).toBe(false)
  })

  it('keeps contact linking only as the explicit consent + id pair', () => {
    expect(handoffConsentShape({ contactLinkConsented: true, linkedParticipantId: 'm-9' })).toEqual(
      {
        marketingConsent: false,
        contactLinkConsented: true,
        linkedParticipantId: 'm-9',
      },
    )
    expect(handoffConsentShape({ contactLinkConsented: true })).toEqual({
      marketingConsent: false,
      contactLinkConsented: false,
      linkedParticipantId: null,
    })
    expect(handoffConsentShape({ linkedParticipantId: 'm-9' }).contactLinkConsented).toBe(false)
  })
})

describe('SOI-10 — settings defaults', () => {
  it('an absent row reads as program-disabled, participant types open', () => {
    expect(settingsFromRow(null)).toEqual({
      enabled: false,
      staffAdvocatesEnabled: true,
      memberAdvocatesEnabled: true,
    })
  })
})
