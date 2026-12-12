import { inspectVideoTimeline, type VideoTimelineView } from './timeline-invariants'

export type VideoTimelineMetadataOperation =
  | Readonly<{ type: 'project.rename'; payload: { readonly title: string } }>
  | Readonly<{ type: 'project.setActiveSequence'; payload: { readonly sequenceId: string } }>
  | Readonly<{
      type: 'sequence.rename'
      payload: { readonly sequenceId: string; readonly name: string }
    }>

export type VideoTimelineMetadataDocument = Omit<VideoTimelineView, 'sequences'> &
  Readonly<{
    title: string
    sequences: readonly (VideoTimelineView['sequences'][number] & { readonly name: string })[]
  }>

type ApplyResult =
  | { ok: true; document: VideoTimelineMetadataDocument; inverse: VideoTimelineMetadataOperation }
  | {
      ok: false
      reason: 'invalid-document' | 'invalid-name' | 'unknown-sequence' | 'unsupported-op'
    }

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Decoder for this P1 subset; an unknown committed op never becomes a no-op. */
export function decodeVideoTimelineMetadata(value: unknown): VideoTimelineMetadataOperation {
  if (record(value) && record(value.payload)) {
    const { payload } = value
    if (value.type === 'project.rename' && typeof payload.title === 'string')
      return { type: value.type, payload: { title: payload.title } }
    if (value.type === 'project.setActiveSequence' && typeof payload.sequenceId === 'string')
      return { type: value.type, payload: { sequenceId: payload.sequenceId } }
    if (
      value.type === 'sequence.rename' &&
      typeof payload.sequenceId === 'string' &&
      typeof payload.name === 'string'
    )
      return { type: value.type, payload: { sequenceId: payload.sequenceId, name: payload.name } }
  }
  throw new Error('Unsupported or malformed video timeline metadata operation')
}

/**
 * Deliverable 08 §4 metadata subset. Only the caller can append the op and its
 * inverse to a revision. Never mutate a snapshot or accept an unsupported op.
 */
export function applyVideoTimelineMetadata(
  document: VideoTimelineMetadataDocument,
  operation: VideoTimelineMetadataOperation,
): ApplyResult {
  if (inspectVideoTimeline(document).issues.length) return { ok: false, reason: 'invalid-document' }
  switch (operation.type) {
    case 'project.rename':
      if (!operation.payload.title.trim()) return { ok: false, reason: 'invalid-name' }
      return {
        ok: true,
        document: { ...document, title: operation.payload.title },
        inverse: { type: operation.type, payload: { title: document.title } },
      }
    case 'project.setActiveSequence':
      if (!document.sequences.some(({ id }) => id === operation.payload.sequenceId))
        return { ok: false, reason: 'unknown-sequence' }
      return {
        ok: true,
        document: { ...document, activeSequenceId: operation.payload.sequenceId },
        inverse: { type: operation.type, payload: { sequenceId: document.activeSequenceId } },
      }
    case 'sequence.rename': {
      const { sequenceId, name } = operation.payload
      const current = document.sequences.find(({ id }) => id === sequenceId)
      if (!current) return { ok: false, reason: 'unknown-sequence' }
      if (!name.trim()) return { ok: false, reason: 'invalid-name' }
      return {
        ok: true,
        document: {
          ...document,
          sequences: document.sequences.map((seq) => (seq === current ? { ...seq, name } : seq)),
        },
        inverse: { type: operation.type, payload: { sequenceId, name: current.name } },
      }
    }
    default:
      return { ok: false, reason: 'unsupported-op' }
  }
}
