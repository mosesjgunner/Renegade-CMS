/**
 * PERF-08: indexed lookups for the social queue table.
 *
 * Each queue row used to run two `Array.find` scans (over the
 * external-posts list and the publish-attempts list) inside the
 * render map, so rendering the table cost O(rows × (posts +
 * attempts)) — and the whole table re-renders on every canonical
 * copy keystroke in the same component. The index is built once per
 * source-array change and preserves `find` semantics EXACTLY:
 *
 * - external posts: a row matches a post when the post's variant id
 *   equals the row's variant id, or the post's queueItem (id or
 *   object) equals the row id. `find` returns the first post in
 *   array order satisfying ANY of these, so the index records the
 *   first array index per key and a lookup picks the earliest-index
 *   candidate across the row's keys.
 * - publish attempts: first attempt whose queueItem matches the
 *   row id, in array order.
 */

function refId(ref: unknown): string {
  if (ref === null || ref === undefined) return ''
  return String(typeof ref === 'object' ? (ref as { id?: unknown }).id : ref)
}

function variantIdOf(record: { variant?: unknown }): string {
  const variant = record.variant
  return String(
    typeof variant === 'object' && variant !== null ? (variant as { id?: unknown }).id : variant,
  )
}

type IndexedPost<T> = { post: T; index: number }

export type QueueRowLookups<ExternalPost, PublishAttempt> = {
  externalPostFor: (row: { id: unknown; variant?: unknown }) => ExternalPost | undefined
  latestAttemptFor: (row: { id: unknown }) => PublishAttempt | undefined
}

export function buildQueueRowLookups<
  ExternalPost extends { variant?: unknown; queueItem?: unknown },
  PublishAttempt extends { queueItem?: unknown },
>(
  externalPosts: readonly ExternalPost[],
  publishAttempts: readonly PublishAttempt[],
): QueueRowLookups<ExternalPost, PublishAttempt> {
  const postsByVariant = new Map<string, IndexedPost<ExternalPost>>()
  const postsByQueueItem = new Map<string, IndexedPost<ExternalPost>>()
  externalPosts.forEach((post, index) => {
    const variantKey = variantIdOf(post)
    if (!postsByVariant.has(variantKey)) postsByVariant.set(variantKey, { post, index })
    const queueKey = refId(post.queueItem)
    if (!postsByQueueItem.has(queueKey)) postsByQueueItem.set(queueKey, { post, index })
  })
  const attemptsByQueueItem = new Map<string, PublishAttempt>()
  for (const attempt of publishAttempts) {
    const key = refId(attempt.queueItem)
    if (!attemptsByQueueItem.has(key)) attemptsByQueueItem.set(key, attempt)
  }
  return {
    externalPostFor: (row) => {
      const byVariant = postsByVariant.get(variantIdOf(row))
      const byQueueItem = postsByQueueItem.get(String(row.id))
      if (byVariant && byQueueItem)
        return byVariant.index <= byQueueItem.index ? byVariant.post : byQueueItem.post
      return (byVariant ?? byQueueItem)?.post
    },
    latestAttemptFor: (row) => attemptsByQueueItem.get(String(row.id)),
  }
}
