/**
 * SOI-07 — listening pure helpers (charter §7 SOI-07; gates
 * A23–A26). No database: query discipline, canonical-URL
 * clustering, sentiment honesty, anomaly sufficiency, the feed
 * parser and the X notification-email candidate.
 */
import { describe, expect, it } from 'vitest'

import {
  canonicalListeningUrl,
  detectListeningVolumeAnomaly,
  listeningClusterKey,
  listeningCoverageNote,
  listeningDedupeKey,
  listeningQueryToSearchString,
  normalizeListeningQuery,
  parseListeningFeed,
  parseXNotificationEmail,
  scoreListeningSentiment,
} from '../../src/modules/social/listening'

describe('SOI-07 query discipline', () => {
  it('normalizes a bounded query', () => {
    const query = normalizeListeningQuery({
      terms: [' renegade cms ', 'launch day'],
      exclusions: ['spam'],
      accounts: ['@moses'],
      hashtags: ['podcast'],
      language: 'en',
    })
    expect(query.terms).toEqual(['renegade cms', 'launch day'])
    expect(query.accounts).toEqual(['@moses'])
    expect(listeningQueryToSearchString(query)).toContain('"renegade cms"')
    expect(listeningQueryToSearchString(query)).toContain('-spam')
    expect(listeningQueryToSearchString(query)).toContain('#podcast')
  })

  it('refuses operator syntax and oversize lists', () => {
    expect(() => normalizeListeningQuery({ terms: ['a(b|c)'] })).toThrow(/operator syntax/)
    expect(() =>
      normalizeListeningQuery({ terms: Array.from({ length: 11 }, (_, i) => `t${i}`) }),
    ).toThrow(/capped at 10/)
    expect(() => normalizeListeningQuery({ terms: 'not-a-list' })).toThrow(/must be a list/)
  })
})

describe('SOI-07 dedupe and clustering (A24)', () => {
  it('strips tracking parameters and fragments for the canonical URL', () => {
    expect(canonicalListeningUrl('HTTPS://Example.com/Post/?utm_source=x&b=1#frag')).toBe(
      'https://example.com/Post?b=1',
    )
    expect(canonicalListeningUrl('not a url')).toBeNull()
  })

  it('clusters the same item across streams despite tracking variance', () => {
    const a = listeningClusterKey({
      network: 'bluesky',
      sourceUrl: 'https://bsky.app/profile/a/post/1?utm_source=feed',
    })
    const b = listeningClusterKey({
      network: 'mastodon',
      sourceUrl: 'https://bsky.app/profile/a/post/1?fbclid=zzz',
    })
    expect(a).toBe(b)
  })

  it('prefers the provider ID for per-stream dedupe', () => {
    expect(
      listeningDedupeKey({ network: 'x', remoteId: '123', sourceUrl: 'https://x.com/a/status/1' }),
    ).toBe('id:x:123')
    expect(listeningDedupeKey({ network: 'rss', sourceUrl: 'https://blog.example/p' })).toMatch(
      /^url:/,
    )
  })
})

describe('SOI-07 sentiment honesty', () => {
  it('labels a clearly positive text with confidence', () => {
    const result = scoreListeningSentiment(
      'I love this, great work, excellent and amazing — the best, thank you!',
    )
    expect(result.label).toBe('positive')
    expect(result.confidence).not.toBeNull()
  })

  it('answers unknown when there is no signal instead of guessing', () => {
    expect(scoreListeningSentiment('the meeting is at noon on tuesday')).toEqual({
      label: 'unknown',
      confidence: null,
    })
    expect(scoreListeningSentiment('good')).toEqual({ label: 'unknown', confidence: null })
  })

  it('labels a clearly negative text', () => {
    expect(
      scoreListeningSentiment('terrible, broken and slow — an awful, disappointing failure').label,
    ).toBe('negative')
  })
})

describe('SOI-07 anomaly sufficiency (A25)', () => {
  it('stays quiet on a sparse baseline', () => {
    const result = detectListeningVolumeAnomaly([1, 2], 500, { minBaselineDays: 7 })
    expect(result.anomaly).toBe(false)
    if (!result.anomaly) expect(result.reason).toBe('insufficient-history')
  })

  it('fires on a real spike over sufficient history', () => {
    const result = detectListeningVolumeAnomaly([2, 3, 2, 4, 3, 2, 3, 2], 40, {
      minBaselineDays: 7,
      multiplier: 3,
    })
    expect(result.anomaly).toBe(true)
  })

  it('does not fire within baseline noise', () => {
    const result = detectListeningVolumeAnomaly([10, 12, 11, 13, 12, 11, 10, 12], 14, {
      minBaselineDays: 7,
    })
    expect(result.anomaly).toBe(false)
  })
})

const RSS = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>Example</title>
<item><title>Renegade launches</title><link>https://blog.example/launch</link>
<guid>post-1</guid><pubDate>Mon, 22 Dec 2026 10:00:00 GMT</pubDate>
<description><![CDATA[<p>Great news &amp; more</p>]]></description><dc:creator>Sam</dc:creator></item>
<item><title>Second</title><link>https://blog.example/two</link>
<guid>post-2</guid><pubDate>Mon, 22 Dec 2026 11:00:00 GMT</pubDate>
<description>Follow up</description></item>
</channel></rss>`

const ATOM = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<entry><title>Atom post</title><link href="https://blog.example/atom-1"/>
<id>urn:1</id><published>2026-12-22T09:00:00Z</published><summary>Hello</summary></entry>
</feed>`

describe('SOI-07 feed parser', () => {
  it('parses RSS items with sanitized summaries', () => {
    const items = parseListeningFeed(RSS)
    expect(items).toHaveLength(2)
    expect(items[0].remoteId).toBe('post-1')
    expect(items[0].summary).not.toContain('<p>')
    expect(items[0].author).toBe('Sam')
  })

  it('parses Atom entries', () => {
    const items = parseListeningFeed(ATOM)
    expect(items).toHaveLength(1)
    expect(items[0].link).toBe('https://blog.example/atom-1')
  })

  it('throws on a document with no items rather than faking a zero', () => {
    expect(() => parseListeningFeed('<html><body>nope</body></html>')).toThrow(/no readable/)
    expect(() => parseListeningFeed('')).toThrow(/empty/)
  })
})

describe('SOI-07 X notification-email candidate', () => {
  it('accepts an allowlisted sender and labels the item unverified-candidate', () => {
    const result = parseXNotificationEmail(
      {
        from: 'X <notify@x.com>',
        subject: '@fan mentioned you on X',
        body: '@fan mentioned you: "love the new episode" https://x.com/fan/status/123',
      },
      ['notify@x.com'],
    )
    expect(result.accepted).toBe(true)
    if (result.accepted) {
      expect(result.item.evidenceLevel).toBe('unverified-candidate')
      expect(result.item.authorHandle).toBe('@fan')
      expect(result.item.sourceUrl).toContain('x.com/fan/status/123')
    }
  })

  it('refuses a sender outside the allowlist unopened', () => {
    const result = parseXNotificationEmail(
      { from: 'attacker@phish.example', subject: '@fan mentioned you', body: 'click' },
      ['notify@x.com'],
    )
    expect(result.accepted).toBe(false)
  })
})

describe('SOI-07 coverage labels', () => {
  it('labels the X email route an unverified candidate and licensed a contract only', () => {
    expect(listeningCoverageNote({ kind: 'x-notification-email' })).toContain(
      'UNVERIFIED CANDIDATE',
    )
    expect(listeningCoverageNote({ kind: 'licensed-connector' })).toContain('contract only')
    expect(listeningCoverageNote({ kind: 'keyword-search', network: 'bluesky' })).toContain(
      'not whole-internet coverage',
    )
  })
})
