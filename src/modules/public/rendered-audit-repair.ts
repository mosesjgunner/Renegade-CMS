import type { RenderedAuditIssue } from './discovery-audit'
import type { DiscoveryDocument } from './discovery'

/** A repair route is derived solely from the authorized published document set.
 * Unmapped or ambiguous findings remain explanatory, not a guessed link.
 */
export function attachRenderedAuditRepairs(
  issues: readonly RenderedAuditIssue[],
  documents: readonly Pick<DiscoveryDocument, 'canonicalUrl' | 'revisions'>[],
): RenderedAuditIssue[] {
  const routes = new Map<string, string | null>()
  for (const doc of documents) {
    const { collection, entityId } = doc.revisions
    if (!entityId || !/^[a-zA-Z0-9_-]{1,128}$/.test(entityId)) continue
    const route =
      collection === 'page-layouts'
        ? `/builder/${entityId}`
        : collection === 'content'
          ? `/admin/collections/content/${entityId}`
          : null
    if (route) routes.set(doc.canonicalUrl, routes.has(doc.canonicalUrl) ? null : route)
  }
  return issues.map((issue) => {
    const repairUrl = routes.get(issue.url)
    return repairUrl ? { ...issue, repairUrl } : issue
  })
}

/** Persisted legacy repair labels and hostile URLs must never become clickable links. */
export function isLocalRepairHref(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return false
  if (value.includes('\\') || [...value].some((character) => character.charCodeAt(0) < 32))
    return false
  try {
    return new URL(value, 'https://local.invalid').origin === 'https://local.invalid'
  } catch {
    return false
  }
}
