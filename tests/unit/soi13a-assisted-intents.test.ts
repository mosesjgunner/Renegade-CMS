import { describe, expect, it } from 'vitest'

import {
  buildThreadsPostIntent,
  buildXMessagesIntent,
  buildXPostIntent,
  buildXProfileIntent,
  buildXSearchIntent,
  buildXTargetIntent,
  extractXPostUrl,
  normalizeXPostUrl,
  segmentThread,
  validatePublicDestination,
  xFitsLimit,
  xWeightedLength,
} from '../../src/modules/social/assisted-intents'

/**
 * SOI-13A.2 intent toolkit proofs (gates F02/F03/F04/F10):
 * approved copy round-trips through the official composer parameters
 * with encoding preserved; hostile destinations and malformed IDs are
 * refused; IDs beyond the safe-integer range survive as strings;
 * search launchers are user-driven URLs only.
 */

describe('SOI-13A intents — post/reply building', () => {
  it('round-trips text, link, hashtags and via with encoding preserved', () => {
    const result = buildXPostIntent({
      text: 'Big news 🎉\n100% real & ready #launch',
      url: 'https://example.com/landing?utm_source=x&campaign=launch',
      hashtags: ['#Renegade', 'cms'],
      via: '@SomeHandle',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const url = new URL(result.url)
    expect(url.origin + url.pathname).toBe('https://x.com/intent/tweet')
    expect(url.searchParams.get('text')).toBe('Big news 🎉\n100% real & ready #launch')
    expect(url.searchParams.get('url')).toBe(
      'https://example.com/landing?utm_source=x&campaign=launch',
    )
    expect(url.searchParams.get('hashtags')).toBe('Renegade,cms')
    expect(url.searchParams.get('via')).toBe('SomeHandle')
  })

  it('builds a reply intent against an exact post ID, kept as a string beyond safe integers', () => {
    const bigId = '1999999999999999999' // > Number.MAX_SAFE_INTEGER
    const result = buildXPostIntent({ text: 'Agreed.', inReplyTo: bigId })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.action).toBe('reply')
    expect(new URL(result.url).searchParams.get('in_reply_to')).toBe(bigId)
  })

  it('refuses malformed IDs, handles and empty copy', () => {
    expect(buildXPostIntent({ text: 'x', inReplyTo: '12a34' }).ok).toBe(false)
    expect(buildXPostIntent({ text: '   ' }).ok).toBe(false)
    expect(buildXPostIntent({ text: 'x', via: 'not a handle!' }).ok).toBe(false)
    expect(buildXTargetIntent('repost', 'abc').ok).toBe(false)
    expect(buildXProfileIntent('follow', 'way_too_long_handle_16').ok).toBe(false)
  })

  it('targets repost/like/follow/profile exactly, with no automatic action surface', () => {
    const repost = buildXTargetIntent('repost', '123456789')
    const like = buildXTargetIntent('like', '123456789')
    const follow = buildXProfileIntent('follow', '@handle_1')
    const profile = buildXProfileIntent('profile', 'handle_1')
    expect(repost.ok && repost.url).toContain('/intent/retweet?tweet_id=123456789')
    expect(like.ok && like.url).toContain('/intent/like?tweet_id=123456789')
    expect(follow.ok && follow.url).toContain('/intent/follow?screen_name=handle_1')
    expect(profile.ok && profile.url).toContain('/intent/user?screen_name=handle_1')
  })

  it('refuses hostile destinations: non-http schemes, credentials, loopback and private hosts', () => {
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD4=',
      'https://user:pass@example.com/x',
      'http://127.0.0.1/admin',
      'https://localhost/secret',
      'https://192.168.1.10/internal',
      'ftp://example.com/file',
      'not a url',
    ]) {
      expect(validatePublicDestination(bad).ok, bad).toBe(false)
      expect(buildXPostIntent({ text: 'hi', url: bad }).ok, bad).toBe(false)
    }
    expect(validatePublicDestination('https://example.com/ok?a=1&b=2').ok).toBe(true)
  })

  it('the DM entry point carries no text and no recipient data', () => {
    const result = buildXMessagesIntent()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.url).toBe('https://x.com/messages')
    expect(result.url).not.toContain('?')
  })
})

describe('SOI-13A intents — weighted counting and threads', () => {
  it('counts URLs at the t.co weight of 23 regardless of length', () => {
    expect(xWeightedLength('see https://example.com/a/very/long/path?x=1 now')).toBe(
      'see '.length + 23 + ' now'.length,
    )
  })

  it('counts CJK double and plain text once per code point', () => {
    expect(xWeightedLength('hello')).toBe(5)
    expect(xWeightedLength('漢字')).toBe(4)
    expect(xFitsLimit('a'.repeat(280))).toBe(true)
    expect(xFitsLimit('a'.repeat(281))).toBe(false)
  })

  it('segments an over-limit thread without splitting the destination URL', () => {
    const url = 'https://example.com/destination'
    const text = `${'word '.repeat(80)}${url}`
    const segments = segmentThread(text)
    expect(segments.length).toBeGreaterThan(1)
    for (const segment of segments) expect(xWeightedLength(segment)).toBeLessThanOrEqual(280)
    expect(segments.join(' ')).toContain(url)
  })
})

describe('SOI-13A intents — search launchers and URL normalization', () => {
  it('builds user-driven search URLs, latest tab optional', () => {
    const plain = buildXSearchIntent({ query: '"brand name" OR @handle' })
    expect(plain.ok).toBe(true)
    if (!plain.ok) return
    const url = new URL(plain.url)
    expect(url.pathname).toBe('/search')
    expect(url.searchParams.get('q')).toBe('"brand name" OR @handle')
    expect(url.searchParams.get('f')).toBeNull()
    const live = buildXSearchIntent({ query: '@handle', latest: true })
    expect(live.ok && new URL(live.url).searchParams.get('f')).toBe('live')
    expect(buildXSearchIntent({ query: ' ' }).ok).toBe(false)
  })

  it('normalizes canonical post URLs and strips tracking parameters', () => {
    const normalized = normalizeXPostUrl(
      'https://x.com/SomeHandle/status/1234567890123456789?s=20&t=abc&utm_source=share',
    )
    expect(normalized).toEqual({
      canonicalUrl: 'https://x.com/SomeHandle/status/1234567890123456789',
      postId: '1234567890123456789',
      handle: 'SomeHandle',
    })
    expect(normalizeXPostUrl('https://twitter.com/a/status/42')?.canonicalUrl).toBe(
      'https://x.com/a/status/42',
    )
    expect(normalizeXPostUrl('https://x.com/i/web/status/777')?.postId).toBe('777')
  })

  it('rejects non-post URLs, foreign hosts and private surfaces without fetching', () => {
    for (const bad of [
      'https://x.com/home',
      'https://x.com/messages',
      'https://evil-x.com/a/status/1',
      'https://x.com/a/status/notanumber',
      'https://x.com/a/status/1/extra',
      'javascript:alert(1)',
      '',
    ])
      expect(normalizeXPostUrl(bad), bad).toBeNull()
  })

  it('extracts a post URL from shared text', () => {
    expect(extractXPostUrl('Look at this https://x.com/handle/status/555. wow')?.postId).toBe('555')
    expect(extractXPostUrl('no link here')).toBeNull()
  })

  it('builds the Threads intent shape (toolkit accommodates it; delivery is a later pass)', () => {
    const result = buildThreadsPostIntent({ text: 'Hello threads', url: 'https://example.com/x' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const url = new URL(result.url)
    expect(url.origin + url.pathname).toBe('https://www.threads.com/intent/post')
    expect(url.searchParams.get('url')).toBe('https://example.com/x')
  })
})
