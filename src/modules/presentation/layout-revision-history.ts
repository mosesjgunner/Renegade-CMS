import type { PayloadRequest } from 'payload'

/** Server-only authorization for revision history produced by native writers.
 * A runtime token, not a JSON property a REST caller could supply. This does
 * not grant collection or site access, which still runs in the normal API. */
const revisionWriter = Symbol('layout-revision-writer')
export const layoutRevisionWriteContext = () => ({ layoutRevisionWriter: revisionWriter })
export const canWriteLayoutRevisionHistory = ({ req }: { req: PayloadRequest }) =>
  req.context?.layoutRevisionWriter === revisionWriter

/** A native rollback restores the conversion state of the selected historical
 * snapshot too. Preserve audit rows but exclude superseded review decisions.
 * First entry per revision matches the canonical rollback's snapshot lookup. */
export function activeConversionHistory(record: { revisionHistory?: unknown }) {
  const history = Array.isArray(record.revisionHistory)
    ? (record.revisionHistory as Array<Record<string, unknown>>)
    : []
  type Link = { entry: Record<string, unknown>; previous: Link | null }
  const snapshots = new Map<number, Link>()
  let active: Link | null = null
  for (const entry of history) {
    if (entry?.action === 'rollback' && typeof entry.rollbackTo === 'number') {
      const restored = snapshots.get(entry.rollbackTo)
      if (restored) active = restored
    }
    active = { entry, previous: active }
    if (typeof entry?.revision === 'number' && !snapshots.has(entry.revision))
      snapshots.set(entry.revision, active)
  }
  const result: Array<Record<string, unknown>> = []
  for (let link = active; link; link = link.previous) result.push(link.entry)
  return result.reverse()
}
