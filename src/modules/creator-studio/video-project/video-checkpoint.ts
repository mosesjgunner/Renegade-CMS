import { MediaWorkflowError } from '../../media/workflow'
import { editConflict, editHash, maxSourceBytes, type Dependency } from '../media-edit-projects'
import type { VideoPointMarkerMove, VideoPointMarkerUpdate } from './timeline-point-marker'
import type { PictureTiming } from './timeline-clip-slip'
import { readVideoProjectDocument } from './project-document'
import { hasNativeCaptionBinding, nativeCaptionLayout } from './native-captions'

type JsonRecord = Record<string, unknown>
type ProjectIdentity = Readonly<{
  id: string
  siteId: string
  ownerId: string
  revision: number
  createdAt: string
  updatedAt: string
}>
type Source = Readonly<{ kind: string; dependency: Dependency }>
export type VideoMoveReceipt = Readonly<{
  opId: string
  type: 'clip.move'
  actorId: string
  at: string
  baseRevision: number
  payload: Readonly<{ sequenceId: string; clipId: string; toFrame: number; toTrackId?: string }>
  inverse: Readonly<{ type: 'clip.move'; payload: VideoMoveReceipt['payload'] }>
}>

export type VideoSlipReceipt = Readonly<{
  opId: string
  type: 'clip.slip'
  actorId: string
  at: string
  baseRevision: number
  payload: Readonly<{
    sequenceId: string
    clipId: string
    deltaFrames: number
    sourceEvidence: PictureTiming & { checksum: string }
  }>
  inverse: Readonly<{
    type: 'clip.slip'
    payload: Readonly<{ sequenceId: string; clipId: string; deltaFrames: number }>
  }>
}>

type TrimSelection = Readonly<{
  sequenceId: string
  clipId: string
  edge: 'head' | 'tail'
  deltaFrames: number
  mode: 'trim'
}>

export type VideoTrimReceipt = Readonly<{
  opId: string
  type: 'clip.trim'
  actorId: string
  at: string
  baseRevision: number
  payload: TrimSelection & Readonly<{ sourceEvidence: PictureTiming & { checksum: string } }>
  inverse: Readonly<{ type: 'clip.trim'; payload: TrimSelection }>
}>

export type VideoSplitReceipt = Readonly<{
  opId: string
  type: 'clip.split'
  actorId: string
  at: string
  baseRevision: number
  payload: Readonly<{
    sequenceId: string
    clipId: string
    atFrame: number
    rightClipId: string
    sourceEvidence?: Readonly<{
      mediaId: string
      rate: { num: number; den: number }
      frameCount: number
      checksum: string
    }>
  }>
  inverse: Readonly<{
    type: 'clip.join'
    payload: Readonly<{ sequenceId: string; leftClipId: string; rightClipId: string }>
  }>
}>

type MarkerReceipt<Operation> = Operation &
  Readonly<{
    opId: string
    actorId: string
    at: string
    baseRevision: number
    inverse: Operation
  }>
export type VideoMarkerMoveReceipt = MarkerReceipt<VideoPointMarkerMove>
export type VideoMarkerUpdateReceipt = MarkerReceipt<VideoPointMarkerUpdate>

export type VideoCheckpoint = Readonly<{
  revision: number
  createdAt: string
  authorId: string
  snapshot: JsonRecord
  dependencies: readonly Dependency[]
  hash: string
  ops: readonly (
    | VideoMoveReceipt
    | VideoSlipReceipt
    | VideoTrimReceipt
    | VideoSplitReceipt
    | VideoMarkerMoveReceipt
    | VideoMarkerUpdateReceipt
  )[]
}>

const record = (value: unknown): JsonRecord => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new MediaWorkflowError('Invalid Video Studio v2 document.')
  return value as JsonRecord
}

/** Prepare an explicit native save. Input history, identities and job state are not persisted. */
export async function prepareVideoCheckpoint(
  raw: unknown,
  identity: ProjectIdentity,
  lookup: (id: string) => Promise<Source>,
  previous: readonly Dependency[] = [],
): Promise<VideoCheckpoint> {
  const input = record(raw)
  const snapshot: JsonRecord = { ...input, ...identity }
  delete snapshot.history
  delete snapshot.renderJobs
  if (snapshot.captionTracks === undefined) delete snapshot.captionTracks

  const provisional = {
    ...snapshot,
    history: {
      cursor: 0,
      versions: [{ revision: identity.revision, createdAt: identity.updatedAt, hash: 'pending' }],
    },
  }
  const parsed = readVideoProjectDocument(provisional)
  if (!parsed.ok) throw new MediaWorkflowError('Invalid Video Studio v2 document.')
  if (
    hasNativeCaptionBinding(parsed.document) &&
    !nativeCaptionLayout(parsed.document)?.cues.length
  )
    throw editConflict('Remove manual captions before changing to an unsupported picture layout.')

  // This native checkpoint path owns its pins. Proxies, external caption
  // attachments and transcript links require their own authorized resolver.
  for (const value of (snapshot.captionTracks as unknown[] | undefined) ?? []) {
    const track = record(value)
    if (track.assetId !== undefined || track.transcriptDocId !== undefined)
      throw new MediaWorkflowError('External caption sources are not supported in v2 saves yet.')
  }
  const prior = new Map(previous.map((dep) => [dep.id, dep]))
  const resolved = new Map<string, Source>()
  let bytes = 0
  const media: JsonRecord[] = []
  for (const value of snapshot.media as unknown[]) {
    const item = record(value)
    const id = String(item.assetId)
    if (item.proxyAssetId !== undefined || item.offline === true)
      throw new MediaWorkflowError('Only online, original sources are supported in v2 saves yet.')
    let source = resolved.get(id)
    if (!source) {
      source = await lookup(id)
      resolved.set(id, source)
      const before = prior.get(id)
      if (before && editHash(before) !== editHash(source.dependency))
        throw editConflict('A source changed. Remove it and explicitly select it again.')
      bytes += source.dependency.size
      if (bytes > maxSourceBytes)
        throw new MediaWorkflowError('Combined sources exceed 256 MiB.', 413)
    }
    if (source.dependency.id !== id || source.kind !== item.kind)
      throw new MediaWorkflowError('Incorrect source type.')
    if (
      (item.blobId !== undefined && item.blobId !== source.dependency.blob) ||
      (item.checksum !== undefined && item.checksum !== source.dependency.checksum)
    )
      throw editConflict('A source changed. Remove it and explicitly select it again.')
    const pinned = { ...item }
    delete pinned.rights
    media.push({
      ...pinned,
      blobId: source.dependency.blob,
      checksum: source.dependency.checksum,
      mimeType: source.dependency.mimeType,
      sizeBytes: source.dependency.size,
    })
  }
  snapshot.media = media

  // The resolver's output also has to satisfy the canonical contract.
  if (!readVideoProjectDocument({ ...provisional, media }).ok)
    throw new MediaWorkflowError('Invalid Video Studio v2 source evidence.')
  const dependencies = [...resolved.values()]
    .map(({ dependency }) => dependency)
    .sort((a, b) => a.id.localeCompare(b.id))
  return {
    revision: identity.revision,
    authorId: identity.ownerId,
    createdAt: identity.updatedAt,
    snapshot,
    dependencies,
    hash: editHash({ snapshot, dependencies }),
    ops: [],
  }
}
