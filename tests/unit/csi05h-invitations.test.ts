import { describe, expect, it } from 'vitest'

import { classForPurpose, isEmailPurpose, PURPOSE_TO_CLASS } from '../../src/modules/email/classes'
import { classifyInvitationCandidate } from '../../src/modules/portability/migration/invitations'

const eligibleGate = {
  consentState: 'subscribed',
  consentEvidence: 'source-export',
  contactStatus: 'lead',
  suppressionReason: null,
  subscriberStatus: null,
  subscriberGlobalUnsubscribed: false,
}

describe('CSI-05H migration-invitation email purpose', () => {
  it('registers the purpose as operational — never audience/marketing', () => {
    expect(isEmailPurpose('migration-invitation')).toBe(true)
    expect(PURPOSE_TO_CLASS['migration-invitation']).toBe('operational')
    expect(classForPurpose('migration-invitation')).toBe('operational')
  })
})

describe('CSI-05H invitation eligibility (subscribed-with-evidence only)', () => {
  it('admits a subscribed candidate with recorded evidence and no blocks', () => {
    expect(classifyInvitationCandidate(eligibleGate)).toEqual({ eligible: true, reason: null })
  })

  it('excludes unknown consent by default', () => {
    expect(classifyInvitationCandidate({ ...eligibleGate, consentState: 'unknown' })).toEqual({
      eligible: false,
      reason: 'consent-unknown',
    })
  })

  it('excludes imported unsubscribes', () => {
    expect(classifyInvitationCandidate({ ...eligibleGate, consentState: 'unsubscribed' })).toEqual({
      eligible: false,
      reason: 'consent-unsubscribed',
    })
  })

  it('excludes subscribed claims without evidence', () => {
    expect(classifyInvitationCandidate({ ...eligibleGate, consentEvidence: 'none' })).toEqual({
      eligible: false,
      reason: 'consent-evidence-missing',
    })
    expect(classifyInvitationCandidate({ ...eligibleGate, consentEvidence: '' })).toEqual({
      eligible: false,
      reason: 'consent-evidence-missing',
    })
  })

  it('a canonical suppression wins over consent evidence', () => {
    expect(
      classifyInvitationCandidate({ ...eligibleGate, suppressionReason: 'complaint' }),
    ).toEqual({ eligible: false, reason: 'suppressed' })
  })

  it('subscriber opt-out state wins over consent evidence', () => {
    expect(
      classifyInvitationCandidate({ ...eligibleGate, subscriberStatus: 'unsubscribed' }),
    ).toEqual({ eligible: false, reason: 'subscriber-unsubscribed' })
    expect(
      classifyInvitationCandidate({ ...eligibleGate, subscriberGlobalUnsubscribed: true }),
    ).toEqual({ eligible: false, reason: 'subscriber-unsubscribed' })
    expect(
      classifyInvitationCandidate({ ...eligibleGate, subscriberStatus: 'suppressed' }),
    ).toEqual({ eligible: false, reason: 'subscriber-suppressed' })
  })

  it('blocked or archived contacts are never invited', () => {
    expect(classifyInvitationCandidate({ ...eligibleGate, contactStatus: 'blocked' })).toEqual({
      eligible: false,
      reason: 'contact-blocked',
    })
    expect(classifyInvitationCandidate({ ...eligibleGate, contactStatus: 'archived' })).toEqual({
      eligible: false,
      reason: 'contact-archived',
    })
  })
})
