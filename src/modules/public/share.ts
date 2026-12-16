/**
 * ACQ-01E — share eligibility (charter §8).
 *
 * The reusable share component mounts only on content that is
 * already public: published, public visibility, no entitlement
 * gate, no moderation hold. Eligibility is decided server-side
 * from the record itself, so a share button can never leak a
 * private URL, preview or member identifier — private, draft,
 * members-only and premium records simply never render it.
 * Sharing is a visitor's explicit act; nothing here counts a
 * share-sheet completion as a publication, a visit or a join.
 */
export type ShareCandidate = {
  status?: string | null
  visibility?: string | null
  requiredEntitlement?: unknown
  moderationState?: string | null
  publishedAt?: string | null
  removeFromDiscovery?: boolean | null
}

export function isShareablePublic(candidate: ShareCandidate, now = new Date()): boolean {
  if (candidate.visibility && candidate.visibility !== 'public') return false
  if (candidate.status && !['published', 'updated', 'active', 'open'].includes(candidate.status))
    return false
  if (candidate.requiredEntitlement) return false
  if (candidate.moderationState && candidate.moderationState !== 'clear') return false
  if (candidate.publishedAt && new Date(candidate.publishedAt).getTime() > now.getTime())
    return false
  return true
}
