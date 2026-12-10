import { describe, expect, it } from 'vitest'

import nextConfig from '../../next.config'

/**
 * HARD-05 / F-4 (P3): next.config headers() used to set only
 * X-Robots-Tag noindex on private surfaces — no global
 * security-header baseline at all. It now serves nosniff, a
 * Referrer-Policy, and CSP frame-ancestors 'self' on every path,
 * with an explicit frame-ancestors * exception for the podcast
 * episode embed player (the one surface designed to be framed by
 * third parties). No blanket default-src CSP is set: the Payload
 * admin and Puck editor load inline/dynamic resources, and
 * user-content responses already carry their own sandboxed CSP.
 *
 * Against the old config every baseline assertion below fails (the
 * '/:path*' rule did not exist).
 */

type HeaderRule = {
  source: string
  headers: Array<{ key: string; value: string }>
}

const rules = (await nextConfig.headers!()) as HeaderRule[]
// withPayload appends its own '/:path*' rule (Accept-CH / Vary /
// X-Powered-By — no key overlap with the baseline), so look values up
// by scanning rules in order rather than keying a Map by source.
const headerValue = (source: string, key: string) =>
  rules
    .filter((rule) => rule.source === source)
    .flatMap((rule) => rule.headers)
    .find((header) => header.key.toLowerCase() === key.toLowerCase())?.value

describe('HARD-05 F-4 global security-header baseline', () => {
  it('serves nosniff, a referrer policy and frame-ancestors self on every path', () => {
    expect(headerValue('/:path*', 'X-Content-Type-Options')).toBe('nosniff')
    expect(headerValue('/:path*', 'Referrer-Policy')).toBe('strict-origin-when-cross-origin')
    expect(headerValue('/:path*', 'Content-Security-Policy')).toBe("frame-ancestors 'self'")
  })

  it('keeps the podcast embed player frameable by third parties', () => {
    expect(headerValue('/podcasts/episodes/:slug/embed', 'Content-Security-Policy')).toBe(
      'frame-ancestors *',
    )
    expect(headerValue('/podcasts/episodes/:slug/embed', 'X-Content-Type-Options')).toBe('nosniff')
  })

  it('sets no blanket CSP directives that would break the admin or the editor', () => {
    for (const rule of rules) {
      for (const header of rule.headers) {
        if (header.key.toLowerCase() !== 'content-security-policy') continue
        expect(header.value).not.toMatch(/default-src|script-src|style-src/)
      }
    }
  })

  it('retains the pre-existing noindex rules for private surfaces', () => {
    expect(headerValue('/admin/:path*', 'X-Robots-Tag')).toBe('noindex, nofollow')
    expect(headerValue('/login', 'X-Robots-Tag')).toBe('noindex, nofollow')
  })
})
