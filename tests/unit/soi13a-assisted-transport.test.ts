import { describe, expect, it } from 'vitest'

import {
  capabilityFor,
  estimateXApiCost,
  resolveTransport,
  X_API_PRICING,
} from '../../src/modules/social/assisted-transport'
import { buildSharePackage, sharePayloadFor } from '../../src/modules/social/assisted-share-package'

/**
 * SOI-13A.1/.6 routing and SOI-13A-M1/M2 package proofs
 * (gates F01/F12/F14, M01/M02/M03):
 * assisted routing is decidable with no credentials at all; managed
 * transport is refused everywhere; direct requires consent, a
 * verified connection and budget headroom; a policy-blocked source
 * stays blocked on every transport; the share package never drops or
 * duplicates its destination; the two share payload shapes each carry
 * the URL in exactly one field.
 */

describe('SOI-13A transport routing', () => {
  it('routes assisted by default with no credential evidence consulted', () => {
    const route = resolveTransport({ network: 'x', action: 'publish' })
    expect(route.transport).toBe('assisted')
    expect(route.operatorReported).toBe(true)
  })

  it('refuses managed transport with the commercial-authorization reason', () => {
    const route = resolveTransport({
      network: 'x',
      action: 'publish',
      accountTransport: 'managed-api',
      directConsent: true,
      connectionEarnedLive: true,
    })
    expect(route.transport).toBeNull()
    expect(route.evidence).toBe('managed-api')
    expect(route.reason).toContain('disabled')
  })

  it('keeps a policy-blocked source blocked on every transport', () => {
    for (const override of ['assisted', 'direct-api'] as const) {
      const route = resolveTransport({
        network: 'x',
        action: 'publish',
        override,
        sourcePolicyBlocked: true,
        directConsent: true,
        connectionEarnedLive: true,
      })
      expect(route.transport).toBeNull()
      expect(route.evidence).toBe('unsupported')
    }
  })

  it('direct requires consent, then a verified connection, then budget headroom', () => {
    const noConsent = resolveTransport({
      network: 'x',
      action: 'publish',
      override: 'direct-api',
      connectionEarnedLive: true,
    })
    expect(noConsent.transport).toBeNull()
    expect(noConsent.reason).toContain('consent')

    const noConnection = resolveTransport({
      network: 'x',
      action: 'publish',
      override: 'direct-api',
      directConsent: true,
      connectionEarnedLive: false,
    })
    expect(noConnection.transport).toBeNull()
    expect(noConnection.reason).toContain('verified connection')

    const estimate = estimateXApiCost({ action: 'post', hasUrl: true })
    const overCap = resolveTransport({
      network: 'x',
      action: 'publish',
      override: 'direct-api',
      directConsent: true,
      connectionEarnedLive: true,
      budget: { monthlyCapUsd: 1 },
      monthSpentUsd: 0.9,
      estimate,
    })
    expect(overCap.transport).toBeNull()
    expect(overCap.reason).toContain('monthly cap')

    const stopped = resolveTransport({
      network: 'x',
      action: 'publish',
      override: 'direct-api',
      directConsent: true,
      connectionEarnedLive: true,
      budget: { emergencyStop: true },
    })
    expect(stopped.transport).toBeNull()
    expect(stopped.reason).toContain('emergency-stopped')

    const ok = resolveTransport({
      network: 'x',
      action: 'publish',
      override: 'direct-api',
      directConsent: true,
      connectionEarnedLive: true,
      budget: { monthlyCapUsd: 5 },
      monthSpentUsd: 0,
      estimate,
    })
    expect(ok.transport).toBe('direct-api')
    expect(ok.operatorReported).toBe(false)
  })

  it('assisted cannot read replies; the capability record says so honestly', () => {
    const route = resolveTransport({ network: 'x', action: 'read-replies' })
    expect(route.transport).toBeNull()
    expect(capabilityFor('x', 'read-metrics')?.transport).toBe('not-verified')
    expect(capabilityFor('bluesky', 'publish')).toBeNull()
  })
})

describe('SOI-13A X cost estimates (Dec 15, 2026 pricing record)', () => {
  it('prices plain posts, URL posts and reads at the recorded rates', () => {
    expect(X_API_PRICING.asOf).toBe('2026-12-15')
    expect(estimateXApiCost({ action: 'post' }).estimatedUsd).toBe(0.015)
    expect(estimateXApiCost({ action: 'post', hasUrl: true }).estimatedUsd).toBe(0.2)
    expect(estimateXApiCost({ action: 'read' }).estimatedUsd).toBe(0.005)
    expect(estimateXApiCost({ action: 'read', ownMentions: true }).estimatedUsd).toBe(0.001)
    expect(estimateXApiCost({ action: 'post', hasUrl: true, count: 10 }).estimatedUsd).toBe(2)
  })
})

describe('SOI-13A-M share package', () => {
  const asset = {
    mediaId: 'media-1',
    mime: 'image/jpeg',
    filename: 'promo.jpg',
    altText: 'A promo photo',
    checksum: 'sha256:abc',
    sizeBytes: 1234,
  }

  it('builds caption + exactly one destination, preserving tracking params and unicode', () => {
    const result = buildSharePackage({
      variantId: 'variant-1',
      approvedRevision: 'sha256:rev',
      text: 'Launch day 🎉 — 100% & more',
      destinationUrl: 'https://example.com/landing?utm_source=x&campaign=launch',
      assets: [asset],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.pkg.caption).toBe('Launch day 🎉 — 100% & more')
    expect(result.pkg.completeText).toBe(
      'Launch day 🎉 — 100% & more\nhttps://example.com/landing?utm_source=x&campaign=launch',
    )
    expect(result.pkg.completeText.match(/example\.com\/landing/g)).toHaveLength(1)
  })

  it('deduplicates the destination when the approved copy already contains it', () => {
    const result = buildSharePackage({
      variantId: 'variant-1',
      approvedRevision: 'sha256:rev',
      text: 'Read more https://example.com/post today',
      destinationUrl: 'https://example.com/post',
      assets: [],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.pkg.caption).toBe('Read more today')
    expect(result.pkg.completeText).toBe('Read more today\nhttps://example.com/post')
  })

  it('never truncates the destination to fit: oversized copy is refused for editing', () => {
    const result = buildSharePackage({
      variantId: 'variant-1',
      approvedRevision: 'sha256:rev',
      text: 'a'.repeat(300),
      destinationUrl: 'https://example.com/post',
      assets: [],
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reasons.join(' ')).toContain('never truncated or dropped')
  })

  it('refuses credential-shaped destination parameters and non-media assets', () => {
    const bad = buildSharePackage({
      variantId: 'v',
      approvedRevision: 'r',
      text: 'hi',
      destinationUrl: 'https://example.com/?access_token=secret',
      assets: [],
    })
    expect(bad.ok).toBe(false)
    const badAsset = buildSharePackage({
      variantId: 'v',
      approvedRevision: 'r',
      text: 'hi',
      destinationUrl: 'https://example.com/post',
      assets: [{ mediaId: 'm', mime: 'application/pdf', filename: 'x.pdf', checksum: 'sha256:z' }],
    })
    expect(badAsset.ok).toBe(false)
  })

  it('payload shapes A and B each carry the URL in exactly one field (M2)', () => {
    const result = buildSharePackage({
      variantId: 'v',
      approvedRevision: 'r',
      text: 'Caption here',
      destinationUrl: 'https://example.com/post',
      assets: [asset],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const a = sharePayloadFor(result.pkg, 'A')
    expect(a.url).toBeUndefined()
    expect(a.text).toContain('https://example.com/post')
    const b = sharePayloadFor(result.pkg, 'B')
    expect(b.url).toBe('https://example.com/post')
    expect(b.text).not.toContain('https://example.com/post')
    expect(a.fileCount).toBe(1)
    expect(b.fileCount).toBe(1)
  })
})
