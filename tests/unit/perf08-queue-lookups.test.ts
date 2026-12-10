import { describe, expect, it } from 'vitest'

import { buildQueueRowLookups } from '@/modules/admin/social-queue-lookups'

/**
 * PERF-08 characterization: the indexed queue-row lookups must
 * return exactly what the pre-PERF-08 per-row `Array.find` calls
 * returned (copied verbatim below), including first-match-in-array
 * order when a post could match by either key.
 */
type Post = { variant?: unknown; queueItem?: unknown }
type Attempt = { queueItem?: unknown }
type Row = { id: unknown; variant?: unknown }

function legacyExternalPost(posts: Post[], item: Row): Post | undefined {
  const variantId =
    typeof item.variant === 'object' && item.variant !== null
      ? String((item.variant as { id?: unknown }).id)
      : String(item.variant)
  return posts.find(
    (p) =>
      String(
        typeof p.variant === 'object' && p.variant !== null
          ? (p.variant as { id?: unknown }).id
          : p.variant,
      ) === variantId ||
      String(p.queueItem) === String(item.id) ||
      String((p.queueItem as { id?: unknown } | undefined)?.id) === String(item.id),
  )
}

function legacyLatestAttempt(attempts: Attempt[], item: Row): Attempt | undefined {
  return attempts.find(
    (attempt) =>
      String((attempt.queueItem as { id?: unknown } | undefined)?.id || attempt.queueItem) ===
      String(item.id),
  )
}

const POSTS: Post[] = [
  { variant: 'v-1', queueItem: 'q-1' },
  { variant: { id: 'v-2' }, queueItem: { id: 'q-2' } },
  { variant: 'v-3', queueItem: 'q-9' },
  { variant: { id: 'v-1' }, queueItem: 'q-3' }, // duplicate variant v-1, later in array
  { variant: 'v-4', queueItem: { id: 'q-4' } },
]
const ATTEMPTS: Attempt[] = [
  { queueItem: { id: 'q-2' } },
  { queueItem: 'q-1' },
  { queueItem: { id: 'q-2' } }, // duplicate, later
  { queueItem: 'q-7' },
]
const ROWS: Row[] = [
  { id: 'q-1', variant: 'v-1' },
  { id: 'q-2', variant: { id: 'v-2' } },
  { id: 'q-9', variant: 'v-x' }, // matches post 3 by queueItem only
  { id: 'q-3', variant: 'v-1' }, // variant matches posts 1 & 4; queueItem matches post 4
  { id: 'q-4', variant: 'v-4' },
  { id: 'q-7', variant: 'v-none' }, // attempt only, no post
  { id: 'q-absent', variant: 'v-absent' }, // neither
]

describe('PERF-08 social queue lookups', () => {
  it('externalPostFor matches the legacy find on every row', () => {
    const lookups = buildQueueRowLookups(POSTS, ATTEMPTS)
    for (const row of ROWS) {
      expect(lookups.externalPostFor(row)).toBe(legacyExternalPost(POSTS, row))
    }
  })

  it('latestAttemptFor matches the legacy find on every row', () => {
    const lookups = buildQueueRowLookups(POSTS, ATTEMPTS)
    for (const row of ROWS) {
      expect(lookups.latestAttemptFor(row)).toBe(legacyLatestAttempt(ATTEMPTS, row))
    }
  })

  it('first-in-array wins when a variant appears twice', () => {
    const lookups = buildQueueRowLookups(POSTS, ATTEMPTS)
    expect(lookups.externalPostFor({ id: 'q-unrelated', variant: 'v-1' })).toBe(POSTS[0])
  })

  it('handles empty sources', () => {
    const lookups = buildQueueRowLookups([], [])
    expect(lookups.externalPostFor(ROWS[0])).toBeUndefined()
    expect(lookups.latestAttemptFor(ROWS[0])).toBeUndefined()
  })
})
