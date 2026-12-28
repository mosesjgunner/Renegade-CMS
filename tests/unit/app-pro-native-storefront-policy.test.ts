import { describe, expect, it } from 'vitest'
import {
  classifyNativeCart,
  nativePurchaseAction,
} from '@/modules/app-builder/native-storefront-policy'

const physical = {
  id: 'physical-a',
  siteId: 'site-a',
  state: 'published',
  kind: 'physical',
  productCapabilities: ['shippable'],
}
const digital = {
  id: 'digital-a',
  siteId: 'site-a',
  state: 'published',
  kind: 'digital',
  productCapabilities: ['digital-entitlement'],
}
const membership = {
  id: 'members-a',
  siteId: 'site-a',
  state: 'published',
  kind: 'membership',
  productCapabilities: ['subscription'],
}
const pod = {
  id: 'pod-a',
  siteId: 'site-a',
  state: 'published',
  kind: 'pod-reference',
  productCapabilities: ['pod', 'shippable'],
}
const lines = (...products: (typeof physical)[]) =>
  products.map((product) => ({
    productId: product.id,
    variantSku: 'standard',
    quantity: 1,
    kind: 'physical',
  }))

// Contract-only first red; complete acceptance needs canonical database, active offer,
// exact app/actor and browser settlement proof. No actual provider calls or live policy.
describe('APP-04C native storefront closed-by-default policy', () => {
  it('reads real published catalog classification, never a stale client snapshot', () => {
    expect(classifyNativeCart('site-a', lines(physical, pod), [physical, pod])).toBe('physical')
    expect(classifyNativeCart('site-a', lines(digital), [digital])).toBe('digital')
    expect(classifyNativeCart('site-a', lines(membership), [membership])).toBe('digital')
    expect(classifyNativeCart('site-a', lines(physical, membership), [physical, membership])).toBe(
      'mixed',
    )
    expect(
      classifyNativeCart('site-a', lines(physical), [
        {
          ...physical,
          productCapabilities: ['shippable', 'digital-entitlement'],
        },
      ]),
    ).toBe('mixed')
  })
  it('refuses uncertain, crossed, missing, archived or malformed products and lines', () => {
    expect(classifyNativeCart('site-b', lines(physical), [physical])).toBe('unknown')
    expect(classifyNativeCart('site-a', lines(physical), [])).toBe('unknown')
    expect(
      classifyNativeCart('site-a', lines(physical), [{ ...physical, state: 'archived' }]),
    ).toBe('unknown')
    expect(
      classifyNativeCart('site-a', lines(physical), [{ ...physical, productCapabilities: [] }]),
    ).toBe('unknown')
    expect(classifyNativeCart('site-a', lines(physical), [{ ...physical, kind: 'service' }])).toBe(
      'unknown',
    )
    expect(classifyNativeCart('site-a', [{ ...lines(physical)[0], quantity: 0 }], [physical])).toBe(
      'unknown',
    )
    expect(classifyNativeCart('site-a', [], [physical])).toBe('unknown')
  })
  it('does not emit a native digital purchase or external link without approved live evidence', () => {
    for (const platform of ['android', 'ios'] as const) {
      expect(
        nativePurchaseAction({
          platform,
          classification: 'mixed',
          storefront: null,
        }),
      ).toBe('unavailable')
      expect(
        nativePurchaseAction({
          platform,
          classification: 'unknown',
          storefront: null,
        }),
      ).toBe('unavailable')
      expect(
        nativePurchaseAction({
          platform,
          classification: 'digital',
          storefront: null,
        }),
      ).toBe('unavailable')
      expect(
        nativePurchaseAction({
          platform,
          classification: 'digital',
          storefront: 'US',
        }),
      ).toBe('unavailable')
      // Physical review is NOT a checkout link and confers no entitlement;
      // real scope/offer/cart validation must occur before browser handoff.
      expect(
        nativePurchaseAction({
          platform,
          classification: 'physical',
          storefront: null,
        }),
      ).toBe('physical-review')
    }
  })
})
