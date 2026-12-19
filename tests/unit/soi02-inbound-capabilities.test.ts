/**
 * SOI-02 — connection capability snapshot, unit proofs (CONTRACTS §1).
 *
 * The frozen rule under test: effective = documented ∩ granted ∩
 * operator-permitted ∩ policy ∩ budget, and a publishing connection
 * implies NOTHING inbound. Every blocked action must carry its
 * honest reason — the Command Center panel renders these strings.
 */
import { describe, expect, it } from 'vitest'

import { computeInboundCapabilitySnapshot } from '../../src/modules/social/inbound-capabilities'
import { pollBackoffMs } from '../../src/modules/social/inbound-poll'

const account = (overrides: Record<string, unknown> = {}) => ({
  id: 'acc-1',
  network: 'bluesky',
  credentialHealth: 'healthy',
  capabilities: {},
  ...overrides,
})

describe('SOI-02 inbound capability snapshot', () => {
  it('grants nothing inbound to a publishing-only connection', () => {
    const snapshot = computeInboundCapabilitySnapshot(account())
    for (const cell of Object.values(snapshot.actions)) {
      expect(cell.effective).toBe(false)
    }
    expect(snapshot.actions.read.safeFailureReason).toContain('No inbound grant recorded')
  })

  it('makes a documented, granted, healthy action effective', () => {
    const snapshot = computeInboundCapabilitySnapshot(
      account({ capabilities: { inboundGrants: { read: true, replyPublic: true } } }),
    )
    expect(snapshot.actions.read.effective).toBe(true)
    expect(snapshot.actions.read.safeFailureReason).toBeNull()
    expect(snapshot.actions.moderate.effective).toBe(false)
  })

  it('never promotes an undocumented action (Threads search, TikTok inbound)', () => {
    // SOI-04 refresh (2026-12-18): Threads read/reply/moderate
    // are documented now; Threads SEARCH stays unclaimed, and
    // TikTok inbound stays assisted-only (Q5) — both must remain
    // undocumented and ineffective even with a grant recorded.
    const threads = computeInboundCapabilitySnapshot(
      account({ network: 'threads', capabilities: { inboundGrants: { search: true } } }),
    )
    expect(threads.actions.search.documented).toBe(false)
    expect(threads.actions.search.effective).toBe(false)
    expect(threads.actions.search.safeFailureReason).toContain('Not documented')
    const tiktok = computeInboundCapabilitySnapshot(
      account({ network: 'tiktok', capabilities: { inboundGrants: { read: true } } }),
    )
    expect(tiktok.actions.read.effective).toBe(false)
  })

  it('makes Threads read effective once documented and granted (SOI-04 refresh)', () => {
    const threads = computeInboundCapabilitySnapshot(
      account({ network: 'threads', capabilities: { inboundGrants: { read: true } } }),
    )
    expect(threads.actions.read.documented).toBe(true)
    expect(threads.actions.read.effective).toBe(true)
  })

  it('blocks X reads until a hard budget cap exists (Q2)', () => {
    const uncapped = computeInboundCapabilitySnapshot(
      account({ network: 'x', capabilities: { inboundGrants: { read: true } } }),
    )
    expect(uncapped.actions.read.policyClear).toBe(false)
    expect(uncapped.actions.read.effective).toBe(false)
    expect(uncapped.actions.read.safeFailureReason).toContain('budget cap')
    const capped = computeInboundCapabilitySnapshot(
      account({
        network: 'x',
        capabilities: { inboundGrants: { read: true } },
        transportBudget: { monthlyCapUsd: 25 },
      }),
    )
    expect(capped.actions.read.effective).toBe(true)
  })

  it('fails closed on revoked or expired credentials and operator denial', () => {
    const revoked = computeInboundCapabilitySnapshot(
      account({
        credentialHealth: 'revoked',
        capabilities: { inboundGrants: { read: true } },
      }),
    )
    expect(revoked.actions.read.effective).toBe(false)
    const denied = computeInboundCapabilitySnapshot(
      account({
        capabilities: {
          inboundGrants: { read: true },
          inboundOperatorPermitted: { read: false },
        },
      }),
    )
    expect(denied.actions.read.effective).toBe(false)
    expect(denied.actions.read.safeFailureReason).toContain('Disabled by the operator')
  })

  it('marks Meta actions documented but review-gated', () => {
    const snapshot = computeInboundCapabilitySnapshot(account({ network: 'facebook' }))
    expect(snapshot.actions.read.evidenceLevel).toBe('documented-review-gated')
  })
})

describe('SOI-02 poll backoff', () => {
  it('grows exponentially, caps, and honors Retry-After', () => {
    const zero = () => 0.5 // jitter factor exactly 1.0
    expect(pollBackoffMs(1, undefined, zero)).toBe(30_000)
    expect(pollBackoffMs(2, undefined, zero)).toBe(60_000)
    expect(pollBackoffMs(3, undefined, zero)).toBe(120_000)
    expect(pollBackoffMs(20, undefined, zero)).toBe(30 * 60 * 1000)
    expect(pollBackoffMs(1, 600, zero)).toBe(600_000)
  })
})
