import { describe, expect, it } from 'vitest'
import {
  assertCatalogItem,
  canonicalCatalogPayload,
  catalogChecksum,
  computeMarketFee,
  haversineKm,
  type CatalogItem,
} from '../../src/modules/marketplace/contracts'

/**
 * RC4-10 (#52) contract proofs: the fee arithmetic is exact and
 * itemized, the signed catalog's canonical form is deterministic,
 * and local-centric distance is real geography.
 */
describe('RC4-10 market fee', () => {
  it('is zero for hosted shops, whatever the gross', () => {
    expect(computeMarketFee({ hostingMode: 'hosted', grossAmountMinor: '0' }).feeAmountMinor).toBe(
      '0',
    )
    expect(
      computeMarketFee({ hostingMode: 'hosted', grossAmountMinor: '999999' }).feeAmountMinor,
    ).toBe('0')
    expect(computeMarketFee({ hostingMode: 'hosted', grossAmountMinor: '999999' }).basis).toBe(
      'hosted-free',
    )
  })

  it('is exactly 50 + 2% (half-up) for self-hosted submissions', () => {
    const fee = (gross: string) =>
      computeMarketFee({ hostingMode: 'self-hosted', grossAmountMinor: gross }).feeAmountMinor
    expect(fee('1500')).toBe('80') // 50 + 30
    expect(fee('1525')).toBe('81') // 50 + 31 (30.5 rounds half-up)
    expect(fee('25')).toBe('51') // 50 + 1 (0.5 rounds half-up)
    expect(fee('24')).toBe('50') // 50 + 0 (0.48 rounds down)
    expect(fee('0')).toBe('50')
    expect(fee('100000000000')).toBe('2000000050') // BigInt-exact at scale
  })

  it('explains itself in the itemization', () => {
    const quote = computeMarketFee({ hostingMode: 'self-hosted', grossAmountMinor: '1500' })
    expect(quote.explanation).toContain('50 minor flat + 2% of gross 1500')
    expect(quote.explanation).toContain('never withheld')
  })

  it('rejects a non-integer gross instead of rounding silently', () => {
    expect(() =>
      computeMarketFee({ hostingMode: 'self-hosted', grossAmountMinor: '15.5' }),
    ).toThrow()
    expect(() => computeMarketFee({ hostingMode: 'self-hosted', grossAmountMinor: '-5' })).toThrow()
  })
})

describe('RC4-10 canonical catalog', () => {
  const items: CatalogItem[] = [
    {
      externalRef: 'b-2',
      title: 'Second',
      priceAmountMinor: '200',
      currency: 'USD',
      stockingMode: 'dropship',
    },
    {
      externalRef: 'a-1',
      title: 'First',
      priceAmountMinor: '100',
      currency: 'USD',
      stockingMode: 'own-inventory',
    },
  ]

  it('is order-insensitive and checksum-stable', () => {
    const forward = canonicalCatalogPayload({ sellerKeyId: 'k1', items })
    const reversed = canonicalCatalogPayload({ sellerKeyId: 'k1', items: [...items].reverse() })
    expect(forward).toBe(reversed)
    expect(catalogChecksum(forward)).toBe(catalogChecksum(reversed))
    expect(forward.indexOf('a-1')).toBeLessThan(forward.indexOf('b-2'))
  })

  it('changes with the key id and with any item fact', () => {
    const base = canonicalCatalogPayload({ sellerKeyId: 'k1', items })
    expect(canonicalCatalogPayload({ sellerKeyId: 'k2', items })).not.toBe(base)
    const dearer = items.map((i) =>
      i.externalRef === 'a-1' ? { ...i, priceAmountMinor: '101' } : i,
    )
    expect(canonicalCatalogPayload({ sellerKeyId: 'k1', items: dearer })).not.toBe(base)
  })

  it('validates catalog items at the boundary', () => {
    expect(
      assertCatalogItem(
        {
          externalRef: 'x',
          title: 'X',
          priceAmountMinor: '100',
          currency: 'USD',
          stockingMode: 'affiliate',
        },
        0,
      ).stockingMode,
    ).toBe('affiliate')
    expect(() =>
      assertCatalogItem(
        {
          externalRef: 'x',
          title: 'X',
          priceAmountMinor: '10.5',
          currency: 'USD',
          stockingMode: 'affiliate',
        },
        0,
      ),
    ).toThrow(/priceAmountMinor/)
    expect(() =>
      assertCatalogItem(
        {
          externalRef: 'x',
          title: 'X',
          priceAmountMinor: '100',
          currency: 'usd',
          stockingMode: 'affiliate',
        },
        0,
      ),
    ).toThrow(/currency/)
    expect(() =>
      assertCatalogItem(
        {
          externalRef: 'x',
          title: 'X',
          priceAmountMinor: '100',
          currency: 'USD',
          stockingMode: 'warehouse',
        },
        0,
      ),
    ).toThrow(/stockingMode/)
  })
})

describe('RC4-10 local-centric distance', () => {
  const sanAntonio = { latitude: 29.4241, longitude: -98.4936 }
  const austin = { latitude: 30.2672, longitude: -97.7431 }

  it('is zero for the same point and ~119 km San Antonio → Austin', () => {
    expect(haversineKm(austin, austin)).toBe(0)
    const distance = haversineKm(sanAntonio, austin)
    expect(distance).toBeGreaterThan(110)
    expect(distance).toBeLessThan(130)
  })

  it('orders nearest first', () => {
    const buyer = { latitude: 30.3, longitude: -97.7 }
    expect(haversineKm(buyer, austin)).toBeLessThan(haversineKm(buyer, sanAntonio))
  })
})
