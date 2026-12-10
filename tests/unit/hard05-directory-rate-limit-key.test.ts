import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GET } from '@/app/(frontend)/api/community/directory/route'
import { resetApiRateLimitsForTest } from '@/modules/integrations/rate-limit'

/**
 * HARD-05 / HF-01 (P2): the community directory route keyed its
 * process-local rate limiter on the raw first x-forwarded-for entry.
 * Any direct caller could rotate fake first entries to mint fresh
 * buckets (dodging the throttle) or name a victim's address to burn
 * their quota. The route now keys on audienceClientKey, the converted
 * pattern from rc407-public-rate-limit-key.test.ts: the shared
 * 'unknown' bucket in direct mode, and the TRUSTED_PROXY_HOPS entry
 * from the END of the chain in trusted mode.
 *
 * These are route-level tests: against the old key derivation every
 * rotating request below lands in its own bucket and the 429 never
 * fires, so both throttle tests fail pre-fix.
 */

vi.mock('@payload-config', () => ({ default: {} }))

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({
    find: vi.fn(async () => ({ docs: [], hasNextPage: false })),
  })),
}))

vi.mock('@/modules/community/site-scope', () => ({
  communitySiteForHost: vi.fn(async () => ({ id: 'site-1' })),
}))

vi.mock('@/modules/community/profile-projection', () => ({
  loadProfileProjection: vi.fn(async () => ({ profile: { discoverable: false } })),
  ProfileAccessError: class ProfileAccessError extends Error {},
}))

vi.mock('@/modules/identity/member-identity', () => ({
  currentMember: vi.fn(async () => null),
  readMemberSession: vi.fn(() => null),
}))

const directoryRequest = (xff?: string) =>
  new Request('http://localhost/api/community/directory?siteId=site-1', {
    headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
  })

// The directory read limit is 120 requests/minute per bucket
// (consumeApiRateLimit read maximum); the 121st request in the same
// bucket must be refused.
const READ_LIMIT = 120

describe('HARD-05 HF-01 community directory limiter key', () => {
  beforeEach(() => {
    resetApiRateLimitsForTest()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('direct mode: rotating spoofed x-forwarded-for values share one bucket and the throttle trips', async () => {
    vi.stubEnv('PROXY_MODE', 'direct')
    let lastStatus = 0
    for (let i = 1; i <= READ_LIMIT + 1; i++) {
      // Each request names a different "client" — including addresses
      // belonging to other people. None of that may mint a fresh
      // bucket or burn a named victim's quota: all land in 'unknown'.
      const response = await GET(directoryRequest(`198.51.100.${i}`))
      lastStatus = response.status
      if (i <= READ_LIMIT) expect(lastStatus).toBe(200)
    }
    expect(lastStatus).toBe(429)
  })

  it('trusted mode: the key is the entry TRUSTED_PROXY_HOPS from the chain end, not the first entry', async () => {
    vi.stubEnv('PROXY_MODE', 'trusted')
    vi.stubEnv('TRUSTED_PROXY_HOPS', '1')
    let lastStatus = 0
    for (let i = 1; i <= READ_LIMIT + 1; i++) {
      // The attacker-controlled prefix rotates; the entry the trusted
      // proxy itself observed (rightmost, one hop) stays constant, so
      // every request shares that client's bucket.
      const response = await GET(directoryRequest(`10.9.9.${i}, 203.0.113.7`))
      lastStatus = response.status
      if (i <= READ_LIMIT) expect(lastStatus).toBe(200)
    }
    expect(lastStatus).toBe(429)
    // A different client observed by the proxy has its own bucket and
    // is not throttled by the first client's exhaustion.
    const other = await GET(directoryRequest('198.51.100.23'))
    expect(other.status).toBe(200)
  })
})
