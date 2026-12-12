/**
 * SITE-02 PX-14 — layout revision-history summaries (CX-01 fold).
 *
 * Rollback at HEAD is by revision NUMBER typed into a box. The data
 * for a browsable list already exists: every save appends
 * `{ revision, blocks, action, savedAt }` to the layout's
 * `revisionHistory` JSON. This summarizer turns that raw JSON into a
 * display list — revision, what happened, when, how many blocks —
 * WITHOUT ever emitting the stored block payloads, so the history
 * surface stays light and cannot leak draft content into a list view.
 * Restoring still goes through the existing rollback route and its
 * revision-checked flow; this module only describes history.
 */

export type RevisionHistorySummary = Readonly<{
  revision: number
  action: string
  savedAt: string | null
  blockCount: number
  isCurrent: boolean
  isPublished: boolean
}>

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

export function summarizeRevisionHistory(args: {
  revisionHistory: unknown
  currentRevision: number
  publishedRevision?: number | null
}): RevisionHistorySummary[] {
  const raw = Array.isArray(args.revisionHistory) ? args.revisionHistory : []
  const byRevision = new Map<number, RevisionHistorySummary>()
  for (const candidate of raw) {
    const entry = asRecord(candidate)
    if (!entry) continue
    const revision = typeof entry.revision === 'number' ? entry.revision : Number(entry.revision)
    if (!Number.isFinite(revision) || revision < 1) continue
    const blocks = Array.isArray(entry.blocks) ? entry.blocks : []
    byRevision.set(revision, {
      revision,
      action: typeof entry.action === 'string' && entry.action ? entry.action : 'saved',
      savedAt: typeof entry.savedAt === 'string' ? entry.savedAt : null,
      blockCount: blocks.length,
      isCurrent: revision === args.currentRevision,
      isPublished: args.publishedRevision != null && revision === args.publishedRevision,
    })
  }
  return [...byRevision.values()].sort((a, b) => b.revision - a.revision)
}
