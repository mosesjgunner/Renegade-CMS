import type { AdjustmentInput, PricedInputLine } from './pricing'

/** Terms supplied only by a server-owned reward rule, never checkout JSON. */
export type CheckoutLoyaltyReward = Readonly<{
  siteId: string
  memberId: string
  currency: string
  revision: string
  points: number
  discountMinor: string
}>

export class CheckoutLoyaltyRewardUnavailable extends Error {
  readonly status = 409
  constructor() {
    super('This points reward cannot be used with this checkout. Review your cart and try again.')
  }
}

export function checkoutLoyaltyRewardKey(reward: CheckoutLoyaltyReward): string {
  const identifier = (value: unknown) =>
    typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
  if (
    !identifier(reward.siteId) ||
    !identifier(reward.memberId) ||
    !identifier(reward.revision) ||
    typeof reward.currency !== 'string' ||
    !/^[A-Z]{3}$/.test(reward.currency) ||
    !Number.isSafeInteger(reward.points) ||
    reward.points <= 0 ||
    reward.points > 2_147_483_647 ||
    typeof reward.discountMinor !== 'string' ||
    !/^[1-9][0-9]{0,17}$/.test(reward.discountMinor)
  ) {
    throw new CheckoutLoyaltyRewardUnavailable()
  }
  return [
    'loyalty-reward-v1',
    reward.siteId,
    reward.memberId,
    reward.currency,
    reward.revision,
    reward.points,
    reward.discountMinor,
  ].join(':')
}

/** A points reward reduces merchandise before tax. It is not a tender or coupon code. */
export function checkoutLoyaltyAdjustment(
  reward: CheckoutLoyaltyReward,
  cart: {
    siteId: string
    customerId?: string
    currency: string
    appliedCouponCodes: readonly string[]
    items: readonly unknown[]
  },
  lines: readonly PricedInputLine[],
): AdjustmentInput {
  checkoutLoyaltyRewardKey(reward)
  const subtotal = lines.reduce(
    (sum, line) => sum + BigInt(line.unitPriceMinor) * BigInt(line.quantity),
    0n,
  )
  if (
    reward.siteId !== cart.siteId ||
    reward.memberId !== cart.customerId ||
    reward.currency !== cart.currency ||
    // First release is either a coupon or a reward. Never remove a coupon silently.
    cart.appliedCouponCodes.length ||
    cart.items.length !== lines.length ||
    lines.some((line) => line.kind !== 'digital' && line.kind !== 'physical') ||
    BigInt(reward.discountMinor) >= subtotal
  ) {
    throw new CheckoutLoyaltyRewardUnavailable()
  }
  return { description: 'Loyalty points reward', scope: 'order', amountMinor: reward.discountMinor }
}
