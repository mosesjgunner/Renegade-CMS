/** A review decision concerns the new draft, not withdrawal of a live
 * immutable revision. Never resurrect hidden or archived content. */
export function retainsPublicRevision(
  contentStatus: unknown,
  publishedRevisionId: string | null | undefined,
  draftRevisionId: string | null | undefined,
  nextLifecycle: string,
): boolean {
  return (
    (contentStatus === 'published' || contentStatus === 'updated') &&
    !!publishedRevisionId &&
    !!draftRevisionId &&
    publishedRevisionId !== draftRevisionId &&
    nextLifecycle !== 'published' &&
    nextLifecycle !== 'archived'
  )
}
