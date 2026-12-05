import { describe, expect, it } from 'vitest'
import { audienceClientKey } from '@/modules/audience/public-rate-limit'

/**
 * RC4-07 (closes the audience half of RC4-01 finding Y-1): the public
 * subscribe/preferences/forms limiters keyed on the first
 * x-forwarded-for entry, which any direct client can spoof — rotating
 * fake IPs dodged the throttle, and naming a victim's IP burned their
 * quota. The key now follows the installation's declared proxy
 * posture, the same contract operations/https-diagnosis enforces.
 */

const headers = (xff?: string) => new Headers(xff === undefined ? {} : { 'x-forwarded-for': xff })

describe('audienceClientKey proxy posture', () => {
  it('ignores x-forwarded-for entirely in direct mode (the default)', () => {
    expect(audienceClientKey(headers('203.0.113.7'), {})).toBe('unknown')
    expect(audienceClientKey(headers('203.0.113.7'), { PROXY_MODE: 'direct' })).toBe('unknown')
    // Rotating spoofed values cannot mint fresh buckets.
    expect(audienceClientKey(headers('198.51.100.1'), { PROXY_MODE: 'direct' })).toBe(
      audienceClientKey(headers('198.51.100.2'), { PROXY_MODE: 'direct' }),
    )
  })

  it('takes the client from the trusted hop position in trusted mode', () => {
    const env = { PROXY_MODE: 'trusted', TRUSTED_PROXY_HOPS: '1' }
    expect(audienceClientKey(headers('203.0.113.7'), env)).toBe('203.0.113.7')
    // An attacker-supplied prefix beyond the controlled proxy is not
    // trusted: with one hop, the rightmost entry is the address the
    // proxy itself observed.
    expect(audienceClientKey(headers('10.0.0.9, 203.0.113.7'), env)).toBe('203.0.113.7')
  })

  it('counts hops from the end of the chain', () => {
    const env = { PROXY_MODE: 'trusted', TRUSTED_PROXY_HOPS: '2' }
    expect(audienceClientKey(headers('spoofed, 203.0.113.7, 172.16.0.2'), env)).toBe('203.0.113.7')
  })

  it('fails closed to the shared bucket when the chain is shorter than the declared hops', () => {
    const env = { PROXY_MODE: 'trusted', TRUSTED_PROXY_HOPS: '2' }
    expect(audienceClientKey(headers('203.0.113.7'), env)).toBe('unknown')
    expect(audienceClientKey(headers(), env)).toBe('unknown')
  })

  it('clamps a malformed hop count into the supported 1..3 range', () => {
    expect(
      audienceClientKey(headers('203.0.113.7'), {
        PROXY_MODE: 'trusted',
        TRUSTED_PROXY_HOPS: 'banana',
      }),
    ).toBe('203.0.113.7')
    expect(
      audienceClientKey(headers('a, b, c, 203.0.113.7'), {
        PROXY_MODE: 'trusted',
        TRUSTED_PROXY_HOPS: '99',
      }),
    ).toBe('b')
  })
})
