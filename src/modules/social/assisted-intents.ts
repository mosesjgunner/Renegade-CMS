/**
 * SOI-13A.2 — the assisted-transport URL intent toolkit.
 *
 * A small, pure, allowlisted builder for the *documented* user-driven
 * composer/navigation URLs a provider publishes (X Web Intents today;
 * Threads Web Intents share the mechanism with different parameter
 * names and are accommodated in the provider shape — Threads delivery
 * is a later pass, X is this pass's scope).
 *
 * Hard law (SOI-13A §1, X automation rules):
 * - These URLs are opened by an explicit operator click in a normal
 *   top-level browser/app context. Nothing here automates, embeds,
 *   fetches or observes the provider site; opening a composer is NOT
 *   a delivery and produces NO receipt.
 * - Only allowlisted paths on the provider's canonical host are ever
 *   built. No arbitrary provider paths, no caller-supplied URLs, no
 *   secrets or private content in query strings (DM text is never
 *   placed in a URL — the DM entry point carries no body at all).
 * - Provider post IDs are decimal strings end to end. They exceed
 *   Number.MAX_SAFE_INTEGER routinely and are never parsed as JS
 *   numbers.
 */

export type IntentNetwork = 'x' | 'threads'

export type IntentAction =
  | 'post'
  | 'reply'
  | 'repost'
  | 'like'
  | 'follow'
  | 'profile'
  | 'search'
  | 'advanced-search'
  | 'messages'

export type IntentBuildResult =
  | { ok: true; url: string; action: IntentAction; network: IntentNetwork }
  | { ok: false; action: IntentAction; network: IntentNetwork; reason: string }

const X_BASE = 'https://x.com'
const THREADS_BASE = 'https://www.threads.com'

/** X handles: 1–15 chars, letters/digits/underscore. Case-insensitive. */
export const X_HANDLE_PATTERN = /^[A-Za-z0-9_]{1,15}$/

export const isValidXHandle = (value: unknown): value is string =>
  typeof value === 'string' && X_HANDLE_PATTERN.test(value)

export const normalizeXHandle = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const handle = value.trim().replace(/^@+/, '')
  return isValidXHandle(handle) ? handle : null
}

/** Provider post IDs are decimal strings; never JS numbers. */
export const X_POST_ID_PATTERN = /^\d{1,25}$/

export const isValidXPostId = (value: unknown): value is string =>
  typeof value === 'string' && X_POST_ID_PATTERN.test(value)

/**
 * Public destination validation for intent `url` parameters and
 * tracked links: absolute http(s) only, no credentials, no private or
 * loopback hosts. A link destination is rechecked here at build time
 * and again by the workbench at handoff time.
 */
const PRIVATE_HOST_PATTERN =
  /^(localhost|.*\.local|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[?::1\]?)/i

export function validatePublicDestination(
  value: unknown,
): { ok: true; url: string } | { ok: false; reason: string } {
  if (typeof value !== 'string' || !value.trim())
    return { ok: false, reason: 'A public http(s) destination is required.' }
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    return { ok: false, reason: 'The destination is not a well-formed URL.' }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    return { ok: false, reason: 'Only http(s) destinations may ride in an intent link.' }
  if (parsed.username || parsed.password)
    return { ok: false, reason: 'Destinations with embedded credentials are refused.' }
  if (PRIVATE_HOST_PATTERN.test(parsed.hostname))
    return { ok: false, reason: 'Private or loopback destinations are refused.' }
  return { ok: true, url: parsed.toString() }
}

/**
 * X's weighted character counting (the documented twitter-text rules):
 * every URL counts as 23 characters (t.co), most CJK ranges count
 * double, everything else counts once per code point. Emoji count per
 * code point here — X's full grapheme/emoji weighting is a provider
 * detail the composer itself enforces; this counter is the planning
 * estimate and never a delivery claim.
 */
export const X_URL_WEIGHT = 23
export const X_STANDARD_LIMIT = 280
export const X_PREMIUM_LIMIT = 25_000

const DOUBLE_WEIGHT_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x11ff], // Hangul Jamo
  [0x2e80, 0x9fff], // CJK radicals through CJK Unified
  [0xa000, 0xa4ff], // Yi
  [0xac00, 0xd7af], // Hangul syllables
  [0xf900, 0xfaff], // CJK compatibility ideographs
  [0xfe30, 0xfe4f], // CJK compatibility forms
  [0xff00, 0xff60], // Fullwidth forms
  [0xffe0, 0xffe6], // Fullwidth signs
  [0x20000, 0x2fffd], // CJK extension planes
  [0x30000, 0x3fffd],
]

export function xWeightedLength(text: string): number {
  const withoutUrls = text.replace(/https?:\/\/[^\s]+/g, '')
  const urlCount = (text.match(/https?:\/\/[^\s]+/g) ?? []).length
  let weight = urlCount * X_URL_WEIGHT
  for (const char of withoutUrls) {
    const code = char.codePointAt(0) ?? 0
    weight += DOUBLE_WEIGHT_RANGES.some(([lo, hi]) => code >= lo && code <= hi) ? 2 : 1
  }
  return weight
}

export const xFitsLimit = (text: string, premium = false): boolean =>
  xWeightedLength(text) <= (premium ? X_PREMIUM_LIMIT : X_STANDARD_LIMIT)

/**
 * Split approved copy into an ordered thread package at the standard
 * limit. Segments are prepared for the operator to post natively one
 * at a time; the toolkit never claims thread scheduling or atomic
 * thread delivery (SOI-13A.2).
 */
export function segmentThread(text: string, premium = false): string[] {
  const limit = premium ? X_PREMIUM_LIMIT : X_STANDARD_LIMIT
  if (xWeightedLength(text) <= limit) return [text]
  const words = text.split(/(?<=\s)/)
  const segments: string[] = []
  let current = ''
  for (const word of words) {
    if (xWeightedLength(current + word) <= limit) {
      current += word
      continue
    }
    if (current.trim()) segments.push(current.trim())
    current = word
    // A single token longer than the limit is hard-split by code point.
    while (xWeightedLength(current) > limit) {
      const chars = [...current]
      let take = 0
      let weight = 0
      while (take < chars.length && weight + (xWeightedLength(chars[take]) || 1) <= limit) {
        weight += xWeightedLength(chars[take]) || 1
        take++
      }
      segments.push(chars.slice(0, take).join(''))
      current = chars.slice(take).join('')
    }
  }
  if (current.trim()) segments.push(current.trim())
  return segments
}

const fail = (network: IntentNetwork, action: IntentAction, reason: string): IntentBuildResult => ({
  ok: false,
  network,
  action,
  reason,
})

export type PostIntentInput = {
  text: string
  url?: string | null
  hashtags?: readonly string[]
  via?: string | null
}

/**
 * Build an X post (or reply) intent. `text` is approved public copy;
 * `url` must be a validated public destination; hashtags are bare
 * tags (a leading # is stripped, never double-encoded).
 */
export function buildXPostIntent(
  input: PostIntentInput & { inReplyTo?: string | null },
): IntentBuildResult {
  const action: IntentAction = input.inReplyTo ? 'reply' : 'post'
  if (typeof input.text !== 'string' || !input.text.trim())
    return fail('x', action, 'Approved public copy is required.')
  const url = new URL('/intent/tweet', X_BASE)
  url.searchParams.set('text', input.text)
  if (input.url) {
    const destination = validatePublicDestination(input.url)
    if (!destination.ok) return fail('x', action, destination.reason)
    url.searchParams.set('url', destination.url)
  }
  const tags = (input.hashtags ?? [])
    .map((tag) => tag.trim().replace(/^#+/, ''))
    .filter((tag) => /^[A-Za-z0-9_]+$/.test(tag))
  if (tags.length) url.searchParams.set('hashtags', tags.join(','))
  if (input.via) {
    const via = normalizeXHandle(input.via)
    if (!via) return fail('x', action, 'The via handle is not a valid X handle.')
    url.searchParams.set('via', via)
  }
  if (input.inReplyTo) {
    if (!isValidXPostId(input.inReplyTo))
      return fail('x', action, 'The reply target is not a valid X post ID.')
    url.searchParams.set('in_reply_to', input.inReplyTo)
  }
  return { ok: true, network: 'x', action, url: url.toString() }
}

export function buildXTargetIntent(action: 'repost' | 'like', tweetId: string): IntentBuildResult {
  if (!isValidXPostId(tweetId)) return fail('x', action, 'A valid X post ID is required.')
  const url = new URL(action === 'repost' ? '/intent/retweet' : '/intent/like', X_BASE)
  url.searchParams.set('tweet_id', tweetId)
  return { ok: true, network: 'x', action, url: url.toString() }
}

export function buildXProfileIntent(
  action: 'follow' | 'profile',
  handle: string,
): IntentBuildResult {
  const normalized = normalizeXHandle(handle)
  if (!normalized) return fail('x', action, 'A valid X handle is required.')
  const url = new URL(action === 'follow' ? '/intent/follow' : '/intent/user', X_BASE)
  url.searchParams.set('screen_name', normalized)
  return { ok: true, network: 'x', action, url: url.toString() }
}

/**
 * The DM entry point. It carries NO message text and no recipient
 * beyond the documented messages surface: the operator writes the
 * reply inside X and confirms manually (SOI-13A.2 — never put DMs or
 * sensitive content into query strings).
 */
export function buildXMessagesIntent(): IntentBuildResult {
  return { ok: true, network: 'x', action: 'messages', url: `${X_BASE}/messages` }
}

export type SearchIntentInput = {
  query: string
  /** `live` adds the Latest tab parameter — a compatibility-tested
   * navigation convenience, not an API contract (SOI-13A.5). */
  latest?: boolean
}

/**
 * Saved-search launcher (SOI-13A.5). The operator opens the search in
 * X on demand; nothing is fetched, counted or refreshed by Renegade.
 */
export function buildXSearchIntent(input: SearchIntentInput): IntentBuildResult {
  if (typeof input.query !== 'string' || !input.query.trim())
    return fail('x', 'search', 'A search query is required.')
  if (input.query.length > 512) return fail('x', 'search', 'The search query is too long.')
  const url = new URL('/search', X_BASE)
  url.searchParams.set('q', input.query.trim())
  if (input.latest) url.searchParams.set('f', 'live')
  return { ok: true, network: 'x', action: 'search', url: url.toString() }
}

export function buildXAdvancedSearchIntent(): IntentBuildResult {
  return {
    ok: true,
    network: 'x',
    action: 'advanced-search',
    url: `${X_BASE}/search-advanced`,
  }
}

/**
 * Threads intent shape — accommodated in the toolkit design per the
 * assisted-transport map (same mechanism, different parameters:
 * `text`, `url`, `tag`, `reply_post_shortcode`, `quote_post_shortcode`).
 * Threads *delivery* is out of SOI-13A scope; the builder exists so
 * the toolkit is provider-shaped, and its outputs carry the same
 * honesty rules (opened ≠ posted).
 */
export function buildThreadsPostIntent(input: {
  text: string
  url?: string | null
  tag?: string | null
}): IntentBuildResult {
  if (typeof input.text !== 'string' || !input.text.trim())
    return fail('threads', 'post', 'Approved public copy is required.')
  const url = new URL('/intent/post', THREADS_BASE)
  url.searchParams.set('text', input.text)
  if (input.url) {
    const destination = validatePublicDestination(input.url)
    if (!destination.ok) return fail('threads', 'post', destination.reason)
    url.searchParams.set('url', destination.url)
  }
  if (input.tag) {
    const tag = input.tag.trim().replace(/^#+/, '')
    if (!/^[^\s#]+$/.test(tag)) return fail('threads', 'post', 'The tag is not well-formed.')
    url.searchParams.set('tag', tag)
  }
  return { ok: true, network: 'threads', action: 'post', url: url.toString() }
}

/**
 * Normalize a pasted or shared X post URL to its canonical form
 * (SOI-13A.4). Accepts only the documented public shapes on x.com /
 * twitter.com (and their www/mobile subdomains): `/<handle>/status/<id>`
 * and `/i/web/status/<id>`. Tracking parameters are stripped; anything
 * else — other hosts, other paths, non-decimal IDs, private surfaces —
 * is rejected, never fetched.
 */
export type NormalizedXPostUrl = {
  canonicalUrl: string
  postId: string
  handle: string | null
}

const X_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
])

export function normalizeXPostUrl(value: unknown): NormalizedXPostUrl | null {
  if (typeof value !== 'string' || !value.trim()) return null
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  if (!X_HOSTS.has(parsed.hostname.toLowerCase())) return null
  if (parsed.username || parsed.password) return null
  const parts = parsed.pathname.split('/').filter(Boolean)
  if (parts.length === 3 && parts[1] === 'status' && isValidXPostId(parts[2])) {
    const handle = normalizeXHandle(parts[0])
    if (!handle) return null
    return {
      canonicalUrl: `${X_BASE}/${handle}/status/${parts[2]}`,
      postId: parts[2],
      handle,
    }
  }
  if (
    parts.length === 4 &&
    parts[0] === 'i' &&
    parts[1] === 'web' &&
    parts[2] === 'status' &&
    isValidXPostId(parts[3])
  ) {
    return { canonicalUrl: `${X_BASE}/i/web/status/${parts[3]}`, postId: parts[3], handle: null }
  }
  return null
}

/** Extract the first X post URL from shared text (PWA share payloads
 * carry the URL inside `text` on several platforms). Pure extraction —
 * no fetch, no import. */
export function extractXPostUrl(text: unknown): NormalizedXPostUrl | null {
  if (typeof text !== 'string') return null
  const direct = normalizeXPostUrl(text)
  if (direct) return direct
  const match = text.match(/https?:\/\/[^\s<>"']+/i)
  return match ? normalizeXPostUrl(match[0].replace(/[).,]+$/, '')) : null
}
