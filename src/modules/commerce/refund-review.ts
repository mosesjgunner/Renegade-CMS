import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

const reviewLifetimeMs = 10 * 60_000

export type RefundReviewFacts = {
  actorId: string
  orderId: string
  siteId: string
  orderState: string
  attemptId: string
  providerPaymentReference: string
  providerKey: string
  providerMode: string
  currency: string
  amountMinor: string
  refundableBeforeMinor: string
  requiresSecondApproval: boolean
  reason: string
}

export function createRefundReview(secret: string, facts: RefundReviewFacts, now = Date.now()) {
  const expires = now + reviewLifetimeMs
  return `${expires}.${signature(secret, facts, expires)}`
}

function signature(secret: string, facts: RefundReviewFacts, expires: number) {
  return createHmac('sha256', secret)
    .update(
      JSON.stringify([
        'ux10-refund-review',
        expires,
        facts.actorId,
        facts.siteId,
        facts.orderId,
        facts.orderState,
        facts.attemptId,
        facts.providerPaymentReference,
        facts.providerKey,
        facts.providerMode,
        facts.currency,
        facts.amountMinor,
        facts.refundableBeforeMinor,
        facts.requiresSecondApproval,
        facts.reason,
      ]),
    )
    .digest('hex')
}

export function validateRefundReview(
  secret: string,
  facts: RefundReviewFacts,
  review: string,
  now = Date.now(),
) {
  if (!/^\d{13}\.[0-9a-f]{64}$/.test(review)) return false
  const [expiry, digest] = review.split('.')
  const expires = Number(expiry)
  if (expires <= now || expires > now + reviewLifetimeMs) return false
  return timingSafeEqual(
    Buffer.from(digest, 'hex'),
    Buffer.from(signature(secret, facts, expires), 'hex'),
  )
}

export function refundReviewRecordKey(review: string, orderId: string, actorId: string) {
  return `refund-review:${createHash('sha256')
    .update(JSON.stringify([orderId, actorId, review]))
    .digest('hex')}`
}
