import { z } from 'zod'

import projectSchema from './project-schema.json'
import { inspectVideoTimeline, type VideoTimelineView } from './timeline-invariants'

/** Only the repository's bundled schema is compiled; no external schema loading. */
const documentShape = z.fromJSONSchema(projectSchema as Parameters<typeof z.fromJSONSchema>[0])

type VideoProjectDocument = VideoTimelineView &
  Readonly<{
    schema: 'renegade.videoProject'
    schemaVersion?: 2
    id: string
    title: string
    createdAt: string
    updatedAt: string
    revision: number
    history: Readonly<{ cursor: number; versions: readonly unknown[] }>
  }>

type DocumentIssue = Readonly<{ code: string; path: string }>
type DocumentResult =
  | Readonly<{ ok: true; document: VideoProjectDocument }>
  | Readonly<{ ok: false; issues: readonly DocumentIssue[] }>

/**
 * Read a decoded JSON document using the canonical L1 shape and the existing
 * L2 timeline checks. Never repair or strip content in this reader. In particular,
 * metadata belonging to a newer writer must round-trip unchanged.
 *
 * The history's snapshots and operations are not trusted by this reader.
 * Persistence must separately enforce ownership, version and media pins before
 * replaying history or using the document for a render.
 */
export function readVideoProjectDocument(input: unknown): DocumentResult {
  const shape = documentShape.safeParse(input)
  if (!shape.success)
    return {
      ok: false,
      issues: shape.error.issues.map((issue) => ({
        code: issue.code,
        path: issue.path.map(String).join('.'),
      })),
    }

  // The bundled L1 schema guarantees the fields used by the timeline view.
  const document = input as VideoProjectDocument
  const issues: DocumentIssue[] = [...inspectVideoTimeline(document).issues]
  if (document.history.cursor >= document.history.versions.length)
    issues.push({ code: 'history-cursor', path: 'history.cursor' })

  return issues.length ? { ok: false, issues } : { ok: true, document }
}
