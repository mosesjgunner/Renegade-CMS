import { describe, expect, it } from 'vitest'
import {
  createEmptyCart,
  reResolveCart,
  type CatalogProductLookup,
  type CartItem,
} from '../../src/modules/commerce/cart'
import {
  createCheckoutProposal,
  assertProposalValidForCheckout,
} from '../../src/modules/commerce/proposal'
import { CheckoutLoyaltyRewardUnavailable } from '../../src/modules/commerce/loyalty-reward'

const product: CatalogProductLookup = {
  id: 'ebook',
  state: 'published',
  name: 'Book',
  kind: 'digital',
  variants: [{ sku: 'pdf', status: 'active', inventoryPolicy: 'digital', digitalAvailable: true }],
  offers: [
    {
      id: 'price',
      version: 1,
      status: 'active',
      variantSku: 'pdf',
      currency: 'USD',
      amountMinor: '1000',
    },
  ],
}
const item: CartItem = {
  productId: product.id,
  variantSku: 'pdf',
  kind: 'digital',
  lineId: 'line-1',
  quantity: 2,
  displaySnapshot: { title: 'Book', unitPriceMinor: '1', currency: 'USD' },
}
const member = createEmptyCart({
  id: 'cart',
  siteId: 'shop',
  merchantConnectionId: 'merchant',
  currency: 'USD',
  customerId: 'buyer',
})
const cart = { ...member, items: [item] }
const reward = {
  siteId: 'shop',
  memberId: 'buyer',
  currency: 'USD',
  revision: 'rule-1',
  points: 70,
  discountMinor: '345',
}

function resolve() {
  return reResolveCart({
    cart,
    products: [product],
    loyaltyReward: reward,
    shippingAmountMinor: '400',
    taxTotalMinor: '111',
  })
}

describe('server-owned checkout points pricing', () => {
  it('reduces authoritative merchandise before tax, not shipping, without creating a coupon', () => {
    const result = resolve()
    expect(result.pricingSnapshot).toMatchObject({
      subtotalMinor: '2000',
      adjustmentsTotalMinor: '345',
      taxTotalMinor: '111',
      netShippingMinor: '400',
      grandTotalMinor: '2166',
      loyaltyReward: reward,
      lines: [{ netAmountMinor: '1655' }],
    })
    expect(result.cart.appliedCouponCodes).toEqual([])
    expect(result.pricingSnapshot.loyaltyReward).not.toBe(reward)
    expect(reResolveCart({ cart, products: [product] }).pricingSnapshot.grandTotalMinor).toBe(
      '2000',
    )
  })

  it('rejects another shopper, site, currency, stale product data, and an existing coupon', () => {
    for (const next of [
      { ...cart, customerId: undefined },
      { ...cart, customerId: 'other' },
      { ...cart, siteId: 'other' },
      { ...cart, appliedCouponCodes: ['VIP'] },
    ]) {
      expect(() =>
        reResolveCart({ cart: next, products: [product], loyaltyReward: reward }),
      ).toThrow(CheckoutLoyaltyRewardUnavailable)
    }
    for (const products of [
      [],
      [{ ...product, kind: 'donation' }],
      [{ ...product, productCapabilities: ['donation'] }],
    ]) {
      expect(() => reResolveCart({ cart, products, loyaltyReward: reward })).toThrow(
        CheckoutLoyaltyRewardUnavailable,
      )
    }
    for (const terms of [
      { ...reward, currency: 'CAD' },
      { ...reward, discountMinor: '2000' },
      { ...reward, points: 1.5 },
    ]) {
      expect(() => reResolveCart({ cart, products: [product], loyaltyReward: terms })).toThrow(
        CheckoutLoyaltyRewardUnavailable,
      )
    }
  })

  it('binds reward terms into the proposal digest without changing totals to detect edits', () => {
    const priced = reResolveCart({ cart, products: [product], loyaltyReward: reward })
    const proposal = createCheckoutProposal({
      ...priced,
      customer: { email: 'buyer@example.test', isGuest: false, memberId: 'buyer' },
      consents: { termsAccepted: true, privacyAccepted: true, timestamp: new Date().toISOString() },
    })
    expect(() => assertProposalValidForCheckout(proposal, priced.cart)).not.toThrow()
    for (const loyaltyReward of [
      undefined,
      { ...reward, points: 10 },
      { ...reward, revision: 'rule-2' },
      { ...reward, discountMinor: '100' },
    ]) {
      expect(() =>
        assertProposalValidForCheckout(
          {
            ...proposal,
            pricingSnapshot: { ...proposal.pricingSnapshot, loyaltyReward },
          },
          priced.cart,
        ),
      ).toThrow('integrity')
    }
  })
})
