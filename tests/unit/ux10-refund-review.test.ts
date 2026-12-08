import { describe, expect, it } from 'vitest'
import {
  createRefundReview,
  refundReviewRecordKey,
  validateRefundReview,
  type RefundReviewFacts,
} from '@/modules/commerce/refund-review'
import {
  commerceStateLabel,
  operatorMoney,
  operatorRefundMinor,
} from '@/modules/admin/refund-display'

describe('UX-10 refund review', () => {
  it('does not round or guess the currency denomination', () => {
    expect(operatorRefundMinor('12.34', 'USD')).toBe('1234')
    expect(operatorRefundMinor('12', 'JPY')).toBe('12')
    expect(operatorRefundMinor('1.015', 'KWD')).toBe('1015')
    expect(operatorMoney('90071992547409931234', 'USD')).toBe('USD 900719925474099312.34')
    expect(() => operatorRefundMinor('1.2', 'JPY')).toThrow('does not use decimal places')
    expect(() => operatorRefundMinor('1.235', 'USD')).toThrow('at most 2')
    expect(() => operatorRefundMinor('0', 'USD')).toThrow('greater than zero')
    expect(() => operatorRefundMinor('1e3', 'USD')).toThrow()
  })
  it('binds the exact refund and invalidates previews after changes or expiry', () => {
    const now = 1_799_000_000_000
    const secret = 'fixture-secret-for-ux10-review-only'
    const facts: RefundReviewFacts = {
      actorId: 'operator',
      orderId: 'order',
      siteId: 'site',
      orderState: 'paid',
      attemptId: 'payment',
      providerPaymentReference: 'deterministic-reference',
      providerKey: 'deterministic-test',
      providerMode: 'deterministic-test',
      currency: 'USD',
      amountMinor: '125',
      refundableBeforeMinor: '1000',
      requiresSecondApproval: false,
      reason: 'Audited fixture reason',
    }
    const token = createRefundReview(secret, facts, now)
    expect(validateRefundReview(secret, facts, token, now + 1)).toBe(true)
    for (const changed of [
      { siteId: 'other' },
      { actorId: 'other' },
      { amountMinor: '126' },
      { refundableBeforeMinor: '875' },
      { reason: 'Different reason' },
      { providerMode: 'live' },
      { providerPaymentReference: 'different-ref' },
      { currency: 'JPY' },
      { requiresSecondApproval: true },
    ])
      expect(validateRefundReview(secret, { ...facts, ...changed }, token, now + 1)).toBe(false)
    expect(validateRefundReview(secret, facts, token, now + 600_000)).toBe(false)
    expect(refundReviewRecordKey(token, 'order', 'operator')).toBe(
      refundReviewRecordKey(token, 'order', 'operator'),
    )
    expect(refundReviewRecordKey(token, 'order', 'operator')).not.toBe(
      refundReviewRecordKey(token, 'order', 'other'),
    )
  })
  it('distinguishes authorization, payment and an unconfirmed outcome', () => {
    expect(commerceStateLabel('authorized')).toMatch(/not captured/)
    expect(commerceStateLabel('paid')).toBe('Paid')
    expect(commerceStateLabel('unknown')).toMatch(/verify before retrying/)
  })
})
