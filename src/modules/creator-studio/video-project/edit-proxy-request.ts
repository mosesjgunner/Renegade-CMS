import type { Payload } from 'payload'
import { loadConfig } from '../../core/config'
import {
  findPrivateEditProxy,
  queuePrivateEditProxy,
  readReadyPrivateEditProxy,
} from '../edit-proxy-jobs'
import { editConflict, editHash, editNotFound } from '../media-edit-projects'
import type { SubmissionActor } from '../submission-targets'
import {
  captureEditProxyMaster,
  captureLongEditProxyMaster,
  isLongEditProxyMaster,
} from './edit-proxy-worker'
import { readSavedVideoRenderInput } from './video-project-store'

const unsupported = () =>
  editConflict('Select a saved, unmodified 30 fps video clip that is at most two seconds long.')

async function savedSelection(
  payload: Payload,
  actor: SubmissionActor,
  project: string,
  revision: unknown,
  clipId: unknown,
) {
  if (
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof clipId !== 'string' ||
    !clipId ||
    clipId.length > 128
  )
    throw editNotFound()
  const { document, dependencies } = await readSavedVideoRenderInput(
    payload,
    actor,
    project,
    revision,
  )
  const sequence = document.sequences.find(({ id }) => id === document.activeSequenceId)
  const clip = sequence?.tracks
    .filter(({ kind }) => kind === 'video')
    .flatMap(({ clips }) => clips)
    .find(({ id }) => id === clipId)
  const ref = clip?.mediaRef
  const media = document.media.find(({ mediaId }) => mediaId === ref?.mediaId)
  if (
    !sequence ||
    sequence.rate.num !== 30 ||
    sequence.rate.den !== 1 ||
    !clip ||
    Object.keys(clip).some(
      (key) => !['id', 'timelineStartFrame', 'durationFrames', 'mediaRef'].includes(key),
    ) ||
    !ref ||
    Object.keys(ref).some((key) => !['mediaId', 'sourceInFrame', 'sourceOutFrame'].includes(key)) ||
    ref.sourceOutFrame - ref.sourceInFrame !== clip.durationFrames ||
    !media ||
    !('kind' in media) ||
    media.kind !== 'video' ||
    !('assetId' in media) ||
    typeof media.assetId !== 'string' ||
    !('sourceTimebase' in media) ||
    !media.sourceTimebase ||
    typeof media.sourceTimebase !== 'object' ||
    !('kind' in media.sourceTimebase) ||
    media.sourceTimebase.kind !== 'cfr' ||
    !('sourceRate' in media) ||
    !media.sourceRate ||
    typeof media.sourceRate !== 'object' ||
    !('num' in media.sourceRate) ||
    !('den' in media.sourceRate) ||
    media.sourceRate.num !== 30 ||
    media.sourceRate.den !== 1
  )
    throw unsupported()
  const dependency = dependencies.find(({ id }) => id === media.assetId)
  if (!dependency) throw editNotFound()
  const window = { start: ref.sourceInFrame, end: ref.sourceOutFrame }
  const long =
    'durationFrames' in media &&
    typeof media.durationFrames === 'number' &&
    media.durationFrames > 360 &&
    'width' in media &&
    media.width === 1280 &&
    'height' in media &&
    media.height === 720
  const pin = long
    ? await captureLongEditProxyMaster(payload, loadConfig(), actor, media.assetId, window)
    : await captureEditProxyMaster(payload, actor, media.assetId, window)
  if (editHash(pin.dependency) !== editHash(dependency)) throw editNotFound()
  return { pin, revision, timelineStartFrame: clip.timelineStartFrame }
}

export async function queueSavedEditProxy(
  payload: Payload,
  actor: SubmissionActor,
  project: string,
  revision: unknown,
  clipId: unknown,
) {
  const { pin, revision: saved } = await savedSelection(payload, actor, project, revision, clipId)
  const result = await queuePrivateEditProxy(
    payload,
    actor,
    pin.dependency.id,
    pin.window,
    editHash(pin),
    isLongEditProxyMaster(pin) ? 'long' : 'short',
  )
  await readSavedVideoRenderInput(payload, actor, project, saved)
  return { state: result.state }
}

type ProxyStatus = {
  state: 'missing' | 'queued' | 'failed' | 'ready'
  timelineStartFrame: number
  sourceStartFrame: number
  frames: number
}
export type SavedEditProxyIndex = Readonly<{
  revision: number
  sourceStartFrame: number
  timelineStartFrame: number
  checksum: string
  bytes: number
  frames: number
  index: NonNullable<Awaited<ReturnType<typeof readReadyPrivateEditProxy>>['index']>
}>
export function readSavedEditProxy(
  payload: Payload,
  actor: SubmissionActor,
  project: string,
  revision: unknown,
  clipId: unknown,
  bytes: 'index',
): Promise<SavedEditProxyIndex>
export function readSavedEditProxy(
  payload: Payload,
  actor: SubmissionActor,
  project: string,
  revision: unknown,
  clipId: unknown,
  bytes: true,
): Promise<Uint8Array<ArrayBuffer>>
export function readSavedEditProxy(
  payload: Payload,
  actor: SubmissionActor,
  project: string,
  revision: unknown,
  clipId: unknown,
  bytes: false,
): Promise<ProxyStatus>
export async function readSavedEditProxy(
  payload: Payload,
  actor: SubmissionActor,
  project: string,
  revision: unknown,
  clipId: unknown,
  bytes: boolean | 'index',
) {
  const selected = await savedSelection(payload, actor, project, revision, clipId)
  const { pin } = selected
  const found = await findPrivateEditProxy(payload, actor, pin)
  if (!bytes)
    return {
      state: found.state,
      timelineStartFrame: selected.timelineStartFrame,
      sourceStartFrame: pin.window.start,
      frames: pin.window.end - pin.window.start,
    }
  if (!found.id || found.state !== 'ready') throw editNotFound()
  const ready = await readReadyPrivateEditProxy(
    payload,
    loadConfig(),
    actor,
    found.id,
    bytes === 'index',
  )
  // A slow object read must not serve bytes for a revision/source that changed
  // while the old editing copy was being loaded.
  const current = await savedSelection(payload, actor, project, revision, clipId)
  if (editHash(current.pin) !== editHash(pin)) throw editNotFound()
  if (bytes === 'index') {
    if (!ready.index) throw editNotFound()
    return {
      revision: selected.revision,
      sourceStartFrame: pin.window.start,
      timelineStartFrame: selected.timelineStartFrame,
      checksum: ready.checksum,
      bytes: ready.bytes.length,
      frames: pin.window.end - pin.window.start,
      index: ready.index,
    }
  }
  return ready.bytes
}
