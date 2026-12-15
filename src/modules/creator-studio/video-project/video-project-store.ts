import { loadConfig } from '../../core/config'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Payload } from 'payload'
import type { MediaEditProject } from '@/payload-types'
import { releaseTransaction } from '../../releases/transaction'
import { withUploadLock } from '../../media/upload-staging'
import { MediaWorkflowError } from '../../media/workflow'
import {
  editAccessOptions,
  editConflict,
  editHash,
  editNotFound,
  editUsage,
  ownedEditSource,
  ownEditProject,
  requireEdit,
  type EditSnapshot,
} from '../media-edit-projects'
import type { SubmissionActor } from '../submission-targets'
import { prepareVideoCheckpoint, type VideoCheckpoint } from './video-checkpoint'
import { inspectVideoTimeline } from './timeline-invariants'
import {
  canExportPlainStillCaptionCues,
  convertedStillCaptionCues,
  isPlainStillCaptionText,
  stillCaptionInsertionIndex,
  type StillCaptionCue,
} from './still-captions'
import { readVideoProjectDocument } from './project-document'
import { nativeCaptionBinding, nativeCaptionLayout } from './native-captions'
import { verifySoundtrackSource, unsupportedSoundtrack } from './soundtrack-proof'
import { soundtrackSamplesPerFrame } from './soundtrack-wav'
import {
  mapStillRecipe,
  stillCaptionConverterVersion,
  stillChapterConverterVersion,
  stillConverterVersion,
  unsupportedRecipe,
} from './recipe-conversion'
import {
  captureEditProxyMaster,
  captureLongEditProxyMaster,
  inspectPrivateEditProxyWindow,
} from './edit-proxy-worker'
import { queuePrivateEditProxy, readReadyPrivateEditProxy } from '../edit-proxy-jobs'
import { longEditProxyMaxFrames } from './long-edit-proxy-window'
import { verifyCfrSource, verifySlipSource } from './slip-source-proof'
import {
  insetCornerTransform,
  pipCorners,
  readInsetCandidate,
  readPictureInPictureLayout,
} from './picture-in-picture-layout'
import { applyVideoClipSlip } from './timeline-clip-slip'
import { applyVideoStillCut } from './timeline-still-split'
import { applyVideoClipTrim } from './timeline-clip-trim'
import { applyVideoClipMove } from './timeline-clip-move'
import { applyVideoPointMarkerMove, applyVideoPointMarkerUpdate } from './timeline-point-marker'

const format = 'video-project-v2'
const historyLimit = 24
type VideoHistory = Readonly<{ cursor: number; versions: readonly VideoCheckpoint[] }>
const historyOf = (row: MediaEditProject) => row.history as unknown as VideoHistory
const move = z.strictObject({
  sequenceId: z.string().min(1).max(128),
  clipId: z.string().min(1).max(128),
  toFrame: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  toTrackId: z.string().min(1).max(128).optional(),
})

const slip = z.strictObject({
  sequenceId: z.string().min(1).max(128),
  clipId: z.string().min(1).max(128),
  deltaFrames: z.number().int().min(-1800).max(1800),
})

const trim = slip.extend({ edge: z.enum(['head', 'tail']), mode: z.literal('trim') })

function readCfrPictureOperation(kind: 'clip.slip' | 'clip.trim', input: unknown) {
  if (kind === 'clip.trim') {
    const parsed = trim.safeParse(input)
    if (!parsed.success)
      throw new MediaWorkflowError('Select a clip, an edge, and a whole-frame trim.')
    const { sequenceId, ...payload } = parsed.data
    return { sequenceId, operation: { type: kind, payload } } as const
  }
  const parsed = slip.safeParse(input)
  if (!parsed.success) throw new MediaWorkflowError('Select a clip and a whole-frame slip.')
  const { sequenceId, ...payload } = parsed.data
  return { sequenceId, operation: { type: kind, payload } } as const
}

function appendCheckpoint(history: VideoHistory, checkpoint: VideoCheckpoint) {
  const versions = [...history.versions.slice(0, history.cursor + 1), checkpoint].slice(
    -historyLimit,
  )
  // The oldest retained entry is a complete checkpoint with no retained
  // predecessor. Do not expose it as a replayable segment.
  if (versions[0].ops?.length) versions[0] = { ...versions[0], ops: [] }
  return versions
}

function verifiedCheckpoint(row: MediaEditProject, actor: SubmissionActor, cursor?: number) {
  const history = historyOf(row)
  const index = cursor ?? history?.cursor
  const checkpoint = Number.isInteger(index) ? history?.versions?.[index] : undefined
  if (
    !checkpoint ||
    !Number.isSafeInteger(checkpoint.revision) ||
    checkpoint.revision < 1 ||
    checkpoint.revision > row.revision ||
    checkpoint.snapshot?.revision !== checkpoint.revision ||
    checkpoint.snapshot.id !== row.id ||
    checkpoint.snapshot.siteId !== actor.siteId ||
    checkpoint.snapshot.ownerId !== actor.memberId ||
    checkpoint.hash !==
      editHash({ snapshot: checkpoint.snapshot, dependencies: checkpoint.dependencies })
  )
    throw editConflict('The saved video checkpoint could not be verified.')
  return checkpoint
}

function reopen(row: MediaEditProject, actor: SubmissionActor) {
  const history = historyOf(row)
  const checkpoint = verifiedCheckpoint(row, actor)
  const result = readVideoProjectDocument({
    ...checkpoint.snapshot,
    id: row.id,
    siteId: actor.siteId,
    ownerId: actor.memberId,
    revision: row.revision,
    history,
  })
  if (!result.ok) throw editConflict('The saved video checkpoint is invalid.')
  return result.document
}

const lookup = (payload: Payload, actor: SubmissionActor) => async (id: string) => {
  const { asset, dependency } = await ownedEditSource(payload, actor, id)
  return { kind: asset.kind, dependency }
}

export async function reopenVideoProject(payload: Payload, actor: SubmissionActor, id: string) {
  await requireEdit(payload, actor)
  return reopen(await ownEditProject(payload, actor, id, format), actor)
}

/** Internal renderer input; always resolved from the owned, saved revision. */
export async function readSavedVideoRenderInput(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  revision: number,
) {
  await requireEdit(payload, actor)
  const row = await ownEditProject(payload, actor, id, format)
  if (revision !== row.revision) throw editConflict('Save or reload the current version first.')
  return { document: reopen(row, actor), dependencies: verifiedCheckpoint(row, actor).dependencies }
}

export async function createVideoProject(payload: Payload, actor: SubmissionActor, input: unknown) {
  await requireEdit(payload, actor)
  return withUploadLock(payload, `creator-edits:${actor.siteId}:${actor.memberId}`, async () => {
    const { totalDocs } = await payload.count({
      collection: 'media-edit-projects',
      ...editAccessOptions,
      where: { and: [{ site: { equals: actor.siteId } }, { owner: { equals: actor.memberId } }] },
    })
    if (totalDocs >= 100) throw editConflict('This account has reached its 100 project limit.')
    return releaseTransaction(payload, async (tx) => {
      // Payload assigns the ID on insert. The placeholder, validated
      // checkpoint and DAM usage all commit or roll back together.
      const row = await tx.create({
        collection: 'media-edit-projects',
        ...editAccessOptions,
        data: {
          site: actor.siteId,
          owner: actor.memberId,
          format,
          title: 'New video project',
          revision: 1,
          history: {},
        },
      })
      const checkpoint = await prepareVideoCheckpoint(
        input,
        {
          id: row.id,
          siteId: actor.siteId,
          ownerId: actor.memberId,
          revision: 1,
          createdAt: row.createdAt,
          updatedAt: row.createdAt,
        },
        lookup(tx, actor),
      )
      return commitCheckpoint(tx, actor, row.id, checkpoint, [checkpoint])
    })
  })
}

/**
 * Opt-in copy of an owned, exact legacy revision. Validate every undo/redo
 * checkpoint and all its source pins before committing one new project.
 */
export async function convertStillRecipeProject(
  payload: Payload,
  actor: SubmissionActor,
  sourceId: string,
  expectedRevision: unknown,
) {
  await requireEdit(payload, actor)
  return withUploadLock(payload, `creator-edits:${actor.siteId}:${actor.memberId}`, () =>
    withUploadLock(payload, `creator-edit:${sourceId}`, async () => {
      const source = await ownEditProject(payload, actor, sourceId)
      if (source.revision !== expectedRevision)
        throw editConflict('Save or reload the current recipe before converting.')
      const history = source.history as { cursor: number; versions: EditSnapshot[] }
      if (
        !Number.isInteger(history?.cursor) ||
        !Array.isArray(history.versions) ||
        history.versions.length > historyLimit ||
        !history.versions[history.cursor]
      )
        throw editConflict('The saved recipe history could not be verified.')
      const documents = history.versions.map((version, index) =>
        mapStillRecipe(version, source.id, index + 1),
      )
      const conversionKey = editHash([
        documents.some(({ origin }) => origin.converterVersion === stillCaptionConverterVersion)
          ? stillCaptionConverterVersion
          : documents.some(({ origin }) => origin.converterVersion === stillChapterConverterVersion)
            ? stillChapterConverterVersion
            : stillConverterVersion,
        actor.siteId,
        actor.memberId,
        source.id,
        history.cursor,
        history.versions.map(({ hash }) => hash),
      ])
      const {
        docs: [existing],
      } = await payload.find({
        collection: 'media-edit-projects',
        ...editAccessOptions,
        limit: 1,
        where: {
          and: [
            { site: { equals: actor.siteId } },
            { owner: { equals: actor.memberId } },
            { format: { equals: format } },
            { conversionKey: { equals: conversionKey } },
          ],
        },
      })
      if (existing) return { document: reopen(existing, actor), created: false }
      const { totalDocs } = await payload.count({
        collection: 'media-edit-projects',
        ...editAccessOptions,
        where: { and: [{ site: { equals: actor.siteId } }, { owner: { equals: actor.memberId } }] },
      })
      if (totalDocs >= 100) throw editConflict('This account has reached its 100 project limit.')
      return releaseTransaction(payload, async (tx) => {
        const selected = documents[history.cursor]
        const row = await tx.create({
          collection: 'media-edit-projects',
          ...editAccessOptions,
          data: {
            site: actor.siteId,
            owner: actor.memberId,
            format,
            conversionKey,
            title: selected.title,
            revision: documents.length,
            history: {},
          },
        })
        const versions: VideoCheckpoint[] = []
        const live = new Map<string, ReturnType<ReturnType<typeof lookup>>>()
        const checkSource = (id: string) => {
          let result = live.get(id)
          if (!result) {
            result = lookup(tx, actor)(id)
            live.set(id, result)
          }
          return result
        }
        for (const [index, document] of documents.entries()) {
          const prior = history.versions[index]
          const checkpoint = await prepareVideoCheckpoint(
            document,
            {
              id: row.id,
              siteId: actor.siteId,
              ownerId: actor.memberId,
              revision: index + 1,
              createdAt: row.createdAt,
              updatedAt: row.updatedAt,
            },
            checkSource,
            prior.dependencies,
          )
          if (editHash(checkpoint.dependencies) !== editHash(prior.dependencies))
            throw unsupportedRecipe(index + 1, 'Saved source pins changed.')
          versions.push(checkpoint)
        }
        const updated = await tx.update({
          collection: 'media-edit-projects',
          id: row.id,
          ...editAccessOptions,
          data: { history: { cursor: history.cursor, versions } },
        })
        const pinned = new Set(
          versions.flatMap(({ dependencies }) => dependencies.map(({ id }) => id)),
        )
        for (const id of pinned) await editUsage(tx, actor, row.id, id, 'source', row.revision)
        return { document: reopen(updated, actor), created: true }
      })
    }),
  )
}

export async function saveVideoProject(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  expectedRevision: unknown,
  input: unknown,
) {
  await requireEdit(payload, actor)
  return withUploadLock(payload, `creator-edit:${id}`, async () => {
    const row = await ownEditProject(payload, actor, id, format)
    if (expectedRevision !== row.revision)
      throw editConflict('This project was changed elsewhere. Reload before saving.')
    const current = reopen(row, actor)
    const prior = historyOf(row)
    return releaseTransaction(payload, async (tx) => {
      const revision = row.revision + 1
      const checkpoint = await prepareVideoCheckpoint(
        input,
        {
          id,
          siteId: actor.siteId,
          ownerId: actor.memberId,
          revision,
          createdAt: current.createdAt,
          updatedAt: new Date().toISOString(),
        },
        lookup(tx, actor),
        prior.versions[prior.cursor]?.dependencies,
      )
      return commitCheckpoint(tx, actor, id, checkpoint, appendCheckpoint(prior, checkpoint))
    })
  })
}

const captionTextEdit = z.strictObject({
  cueId: z.string().min(1).max(128),
  text: z.string().min(1).max(500),
})

const captionTimingEdit = z.strictObject({
  cueId: z.string().min(1).max(128),
  startFrame: z.number().int().min(0).max(240),
  endFrame: z.number().int().min(0).max(240),
})

const captionAdd = z.strictObject({
  startFrame: z.number().int().min(0).max(240),
  endFrame: z.number().int().min(0).max(240),
  text: z.string().min(1).max(500),
})

const captionRemove = z.strictObject({ cueId: z.string().min(1).max(128) })

type BoundCaptionEdit =
  | ({ action: 'caption.text' } & z.infer<typeof captionTextEdit>)
  | ({ action: 'caption.timing' } & z.infer<typeof captionTimingEdit>)
  | ({ action: 'caption.add' } & z.infer<typeof captionAdd>)
  | ({ action: 'caption.remove' } & z.infer<typeof captionRemove>)

/** Commit a whole checkpoint so caption edits can undo without pretending to be
 * media or geometry operations. Source pins and the caption binding stay fixed. */
export async function editSavedVideoCaption(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  expectedRevision: unknown,
  action: BoundCaptionEdit['action'],
  input: unknown,
) {
  await requireEdit(payload, actor)
  let edit: BoundCaptionEdit
  if (action === 'caption.text') {
    const parsed = captionTextEdit.safeParse(input)
    if (!parsed.success || !isPlainStillCaptionText(parsed.data.text))
      throw new MediaWorkflowError('Enter plain caption text on one line, without markup.')
    edit = { action, ...parsed.data }
  } else if (action === 'caption.timing') {
    const parsed = captionTimingEdit.safeParse(input)
    if (!parsed.success)
      throw new MediaWorkflowError('Enter whole start and end frames for one caption.')
    edit = { action, ...parsed.data }
  } else if (action === 'caption.remove') {
    const parsed = captionRemove.safeParse(input)
    if (!parsed.success) throw new MediaWorkflowError('Choose one existing caption.')
    edit = { action, ...parsed.data }
  } else {
    const parsed = captionAdd.safeParse(input)
    if (!parsed.success || !isPlainStillCaptionText(parsed.data.text))
      throw new MediaWorkflowError('Enter whole frames and plain caption text on one line.')
    edit = { action, ...parsed.data }
  }
  return withUploadLock(payload, `creator-edit:${id}`, async () => {
    const row = await ownEditProject(payload, actor, id, format)
    if (expectedRevision !== row.revision)
      throw editConflict('This project was changed elsewhere. Reload before saving.')
    const current = reopen(row, actor)
    const sequence = current.sequences[0]
    const pictureEnd = sequence?.tracks[0]?.clips.reduce(
      (end, clip) => Math.max(end, clip.timelineStartFrame + clip.durationFrames),
      0,
    )
    const frames = sequence?.durationFrames ?? pictureEnd ?? 0
    const native = nativeCaptionLayout(current)
    const cues = native?.cues ?? convertedStillCaptionCues(current, frames)
    if (!cues) throw editConflict('This timeline does not support manual captions.')
    let nextCues: readonly StillCaptionCue[]
    if (edit.action === 'caption.add') {
      const candidate = { startFrame: edit.startFrame, endFrame: edit.endFrame, text: edit.text }
      const slot = stillCaptionInsertionIndex(cues, candidate, frames)
      if (slot === undefined)
        throw new MediaWorkflowError('Choose a free caption range inside this timeline.')
      nextCues = [...cues.slice(0, slot), { id: randomUUID(), ...candidate }, ...cues.slice(slot)]
    } else {
      const target = cues.find((cue) => cue.id === edit.cueId)
      if (!target || cues.filter((cue) => cue.id === edit.cueId).length !== 1)
        throw new MediaWorkflowError('Choose one existing caption.')
      if (edit.action === 'caption.remove') {
        if (cues.length < 2 && !native)
          throw new MediaWorkflowError('The caption track must keep at least one caption.')
        nextCues = cues.filter((cue) => cue !== target)
      } else {
        const updated =
          edit.action === 'caption.text'
            ? { ...target, text: edit.text }
            : { ...target, startFrame: edit.startFrame, endFrame: edit.endFrame }
        nextCues = cues.map((cue) => (cue === target ? updated : cue))
        if (!canExportPlainStillCaptionCues(nextCues, frames))
          throw new MediaWorkflowError(
            'Caption timing must stay inside the timeline without overlapping or reordering cues.',
          )
        if (
          target.text === updated.text &&
          target.startFrame === updated.startFrame &&
          target.endFrame === updated.endFrame
        )
          return current
      }
    }
    const prior = historyOf(row)
    const { dependencies } = verifiedCheckpoint(row, actor)
    return releaseTransaction(payload, async (tx) => {
      const checkpoint = await prepareVideoCheckpoint(
        {
          ...current,
          ...(native
            ? nativeCaptionBinding(current, native.frames, nextCues)
            : {
                captionTracks: [
                  { id: 'legacy-captions', language: 'en', source: 'manual', cues: nextCues },
                ],
              }),
        },
        {
          id,
          siteId: actor.siteId,
          ownerId: actor.memberId,
          revision: row.revision + 1,
          createdAt: current.createdAt,
          updatedAt: new Date().toISOString(),
        },
        lookup(tx, actor),
        dependencies,
      )
      if (editHash(checkpoint.dependencies) !== editHash(dependencies))
        throw editConflict('The saved video sources changed. Reload before saving.')
      return commitCheckpoint(tx, actor, id, checkpoint, appendCheckpoint(prior, checkpoint))
    })
  })
}

/** Apply one ordinary move on a trusted saved document. The receipt, inverse,
 * snapshot and source pins are written in the same transaction. */
export async function moveSavedVideoClip(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  expectedRevision: unknown,
  rawMove: unknown,
) {
  await requireEdit(payload, actor)
  const parsed = move.safeParse(rawMove)
  if (!parsed.success) throw new MediaWorkflowError('Select a clip and a whole frame.')
  const { sequenceId, ...placement } = parsed.data
  return withUploadLock(payload, `creator-edit:${id}`, async () => {
    const row = await ownEditProject(payload, actor, id, format)
    if (expectedRevision !== row.revision)
      throw editConflict('This project was changed elsewhere. Reload before saving.')
    const current = reopen(row, actor)
    const prior = historyOf(row)
    const applied = applyVideoClipMove(current, sequenceId, {
      type: 'clip.move',
      payload: placement,
    })
    if (!applied.ok) throw new MediaWorkflowError('That clip cannot move to the selected frame.')
    if (applied.document === current) return current
    return releaseTransaction(payload, async (tx) => {
      const updatedAt = new Date().toISOString()
      const checked = await prepareVideoCheckpoint(
        applied.document,
        {
          id,
          siteId: actor.siteId,
          ownerId: actor.memberId,
          revision: row.revision + 1,
          createdAt: current.createdAt,
          updatedAt,
        },
        lookup(tx, actor),
        prior.versions[prior.cursor]?.dependencies,
      )
      const checkpoint: VideoCheckpoint = {
        ...checked,
        ops: [
          {
            opId: randomUUID(),
            type: 'clip.move',
            actorId: actor.memberId,
            at: updatedAt,
            baseRevision: row.revision,
            payload: parsed.data,
            inverse: { type: 'clip.move', payload: { sequenceId, ...applied.inverse.payload } },
          },
        ],
      }
      return commitCheckpoint(tx, actor, id, checkpoint, appendCheckpoint(prior, checkpoint))
    })
  })
}

const markerSelection = z.strictObject({
  sequenceId: z.string().min(1).max(128),
  markerId: z.string().min(1).max(128),
})
const markerMove = markerSelection.extend({
  toFrame: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
})
const markerUpdate = markerSelection.extend({ title: z.string().max(200).nullable() })

function readMarkerEdit(type: 'marker.move' | 'marker.update', input: unknown) {
  if (type === 'marker.update') {
    const parsed = markerUpdate.safeParse(input)
    if (!parsed.success) throw new MediaWorkflowError('Select a point marker and a valid title.')
    return { type, payload: parsed.data } as const
  }
  const parsed = markerMove.safeParse(input)
  if (!parsed.success) throw new MediaWorkflowError('Select a point marker and a whole frame.')
  return { type, payload: parsed.data } as const
}

export async function editSavedVideoPointMarker(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  expectedRevision: unknown,
  type: 'marker.move' | 'marker.update',
  input: unknown,
) {
  await requireEdit(payload, actor)
  const operation = readMarkerEdit(type, input)
  return withUploadLock(payload, `creator-edit:${id}`, async () => {
    const row = await ownEditProject(payload, actor, id, format)
    if (expectedRevision !== row.revision)
      throw editConflict('This project was changed elsewhere. Reload before saving.')
    const current = reopen(row, actor)
    const prior = historyOf(row)
    const performEdit = () => {
      if (operation.type === 'marker.update') {
        const result = applyVideoPointMarkerUpdate(current, operation)
        return result.ok ? { ...result, edit: { ...operation, inverse: result.inverse } } : null
      }
      const result = applyVideoPointMarkerMove(current, operation)
      return result.ok ? { ...result, edit: { ...operation, inverse: result.inverse } } : null
    }
    const applied = performEdit()
    if (!applied) throw editConflict('Choose an ordinary point marker within its sequence.')
    if (applied.document === current) return current

    return releaseTransaction(payload, async (tx) => {
      const updatedAt = new Date().toISOString()
      const checked = await prepareVideoCheckpoint(
        applied.document,
        {
          id,
          siteId: actor.siteId,
          ownerId: actor.memberId,
          revision: row.revision + 1,
          createdAt: current.createdAt,
          updatedAt,
        },
        lookup(tx, actor),
        prior.versions[prior.cursor]?.dependencies,
      )
      const checkpoint: VideoCheckpoint = {
        ...checked,
        ops: [
          {
            ...applied.edit,
            opId: randomUUID(),
            actorId: actor.memberId,
            at: updatedAt,
            baseRevision: row.revision,
          },
        ],
      }
      return commitCheckpoint(tx, actor, id, checkpoint, appendCheckpoint(prior, checkpoint))
    })
  })
}

const split = z.strictObject({
  sequenceId: z.string().min(1).max(128),
  clipId: z.string().min(1).max(128),
  atFrame: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
})

export async function splitSavedVideoClip(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  expectedRevision: unknown,
  input: unknown,
) {
  await requireEdit(payload, actor)
  const parsed = split.safeParse(input)
  if (!parsed.success) throw new MediaWorkflowError('Select a clip and a whole split frame.')
  const { sequenceId, ...cut } = parsed.data
  return withUploadLock(payload, `creator-edit:${id}`, async () => {
    const row = await ownEditProject(payload, actor, id, format)
    if (expectedRevision !== row.revision)
      throw editConflict('This project was changed elsewhere. Reload before saving.')
    const current = reopen(row, actor)
    const prior = historyOf(row)
    const source = verifiedCheckpoint(row, actor)
    const sequence = current.sequences.find((item) => item.id === sequenceId)
    const track = sequence?.tracks.find((item) => item.clips.some((clip) => clip.id === cut.clipId))
    const clip = track?.clips.find((item) => item.id === cut.clipId)
    if (
      !sequence ||
      !track ||
      track.locked ||
      track.kind !== 'video' ||
      !clip ||
      cut.atFrame <= clip.timelineStartFrame ||
      cut.atFrame >= clip.timelineStartFrame + clip.durationFrames
    )
      throw new MediaWorkflowError('Choose an unlocked plain clip and a frame inside it.')
    const media = current.media.find((item) => item.mediaId === clip.mediaRef?.mediaId)
    let evidence: (Awaited<ReturnType<typeof verifySlipSource>> & { mediaId: string }) | undefined
    if (media && 'kind' in media && media.kind === 'video' && 'assetId' in media) {
      const pin = source.dependencies.find((item) => item.id === media.assetId)
      if (!pin) throw editConflict('The saved video source could not be verified.')
      const { asset } = await ownedEditSource(payload, actor, pin.id)
      if (asset.publicPolicy !== 'private') throw editConflict('Choose a private video source.')
      evidence = {
        ...(await verifySlipSource(payload, actor, pin, sequence.rate)),
        mediaId: media.mediaId,
      }
    }
    const placement = { ...cut, rightClipId: randomUUID() }
    const applied = applyVideoStillCut(
      current,
      sequenceId,
      {
        type: 'clip.split',
        payload: placement,
      },
      evidence,
    )
    if (!applied.ok || applied.inverse.type !== 'clip.join')
      throw new MediaWorkflowError('Choose an unlocked plain clip and a frame inside it.')
    const inverse = {
      type: applied.inverse.type,
      payload: { sequenceId, ...applied.inverse.payload },
    } as const
    return releaseTransaction(payload, async (tx) => {
      const updatedAt = new Date().toISOString()
      const checked = await prepareVideoCheckpoint(
        applied.document,
        {
          id,
          siteId: actor.siteId,
          ownerId: actor.memberId,
          revision: row.revision + 1,
          createdAt: current.createdAt,
          updatedAt,
        },
        async (assetId) => {
          const fresh = await ownedEditSource(tx, actor, assetId)
          if (
            evidence &&
            media &&
            'assetId' in media &&
            assetId === media.assetId &&
            fresh.asset.publicPolicy !== 'private'
          )
            throw editConflict('Choose a private video source.')
          return { kind: fresh.asset.kind, dependency: fresh.dependency }
        },
        source.dependencies,
      )
      const checkpoint: VideoCheckpoint = {
        ...checked,
        ops: [
          {
            opId: randomUUID(),
            type: 'clip.split',
            actorId: actor.memberId,
            at: updatedAt,
            baseRevision: row.revision,
            payload: {
              sequenceId,
              ...placement,
              ...(evidence ? { sourceEvidence: evidence } : {}),
            },
            inverse,
          },
        ],
      }
      return commitCheckpoint(tx, actor, id, checkpoint, appendCheckpoint(prior, checkpoint))
    })
  })
}

/** Save a source-window edit only after proving the original bytes have a real CFR clock.
 * No caller-supplied timing evidence is trusted or written into the receipt. */
export async function editSavedCfrVideoClip(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  expectedRevision: unknown,
  kind: 'clip.slip' | 'clip.trim',
  input: unknown,
) {
  await requireEdit(payload, actor)
  const { sequenceId, operation } = readCfrPictureOperation(kind, input)
  const { clipId } = operation.payload
  return withUploadLock(payload, `creator-edit:${id}`, async () => {
    const row = await ownEditProject(payload, actor, id, format)
    if (expectedRevision !== row.revision)
      throw editConflict('This project was changed elsewhere. Reload before saving.')
    const current = reopen(row, actor)
    const history = historyOf(row)
    const checkpoint = verifiedCheckpoint(row, actor)
    const sequence = current.sequences.find(({ id }) => id === sequenceId)
    const track = sequence?.tracks.find(({ clips }) => clips.some(({ id }) => id === clipId))
    const clip = track?.clips.find(({ id }) => id === clipId)
    if (!sequence || !track || !clip) throw editConflict('That clip is not in the saved timeline.')
    if (track.locked) throw editConflict('Unlock this track before editing a clip.')
    const ref = clip.mediaRef
    const media = current.media.find(({ mediaId }) => mediaId === ref?.mediaId)
    if (
      !ref ||
      !media ||
      !('assetId' in media) ||
      !('kind' in media) ||
      media.kind !== 'video' ||
      clip.speed !== undefined ||
      clip.audio ||
      track.kind !== 'video' ||
      clip.linkedGroupId !== undefined ||
      clip.groupId !== undefined ||
      sequence.transitions?.some(({ leftClipId, rightClipId }) =>
        [leftClipId, rightClipId].includes(clip.id),
      )
    )
      throw editConflict('This clip needs a different source or a coordinated edit.')
    const pin = checkpoint.dependencies.find(({ id }) => id === media.assetId)
    if (!pin) throw editConflict('The saved video source could not be verified.')
    const evidence = {
      ...(await verifySlipSource(payload, actor, pin, sequence.rate)),
      clipId: clip.id,
      mediaId: ref.mediaId,
      basis: 'cfr-silent-unit-speed' as const,
    }
    const applied =
      operation.type === 'clip.trim'
        ? applyVideoClipTrim(current, sequenceId, operation, evidence)
        : applyVideoClipSlip(current, sequenceId, operation, evidence)
    if (!applied.ok) {
      if (applied.reason === 'insufficient-handles')
        throw editConflict('This edit would go past the source or leave no frames.')
      if (applied.reason === 'compound-edit-required' || applied.reason === 'invalid-placement')
        throw editConflict('This edit would overlap another clip or needs a coordinated edit.')
      throw editConflict('The clip range does not match the verified source footage.')
    }
    if (applied.document === current) return current
    return releaseTransaction(payload, async (tx) => {
      const updatedAt = new Date().toISOString()
      const next = await prepareVideoCheckpoint(
        applied.document,
        {
          id,
          siteId: actor.siteId,
          ownerId: actor.memberId,
          revision: row.revision + 1,
          createdAt: current.createdAt,
          updatedAt,
        },
        lookup(tx, actor),
        checkpoint.dependencies,
      )
      const metadata = {
        opId: randomUUID(),
        actorId: actor.memberId,
        at: updatedAt,
        baseRevision: row.revision,
      }
      const inverseDelta = applied.inverse.payload.deltaFrames
      const edit =
        operation.type === 'clip.trim'
          ? ({
              ...metadata,
              type: operation.type,
              payload: { sequenceId, ...operation.payload, sourceEvidence: evidence },
              inverse: {
                type: operation.type,
                payload: { sequenceId, ...operation.payload, deltaFrames: inverseDelta },
              },
            } as const)
          : ({
              ...metadata,
              type: operation.type,
              payload: { sequenceId, ...operation.payload, sourceEvidence: evidence },
              inverse: {
                type: operation.type,
                payload: { sequenceId, ...operation.payload, deltaFrames: inverseDelta },
              },
            } as const)
      const saved: VideoCheckpoint = { ...next, ops: [edit] }
      return commitCheckpoint(tx, actor, id, saved, appendCheckpoint(history, saved))
    })
  })
}

const verifiedVideo = z.strictObject({ assetId: z.string().uuid() })

/** Append one private moving source. Only the source ID and saved revision
 * come from the client; frame count, frame rate, and source pins do not. */
export async function appendSavedCfrVideo(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  expectedRevision: unknown,
  input: unknown,
) {
  await requireEdit(payload, actor)
  const parsed = verifiedVideo.safeParse(input)
  if (!parsed.success) throw new MediaWorkflowError('Select a private MP4 source.')
  return appendOwnedCfrVideo(payload, actor, id, expectedRevision, parsed.data.assetId)
}

const proxySourceWindow = verifiedVideo.extend({
  startFrame: z.number().int().min(0).max(359),
  endFrame: z.number().int().min(1).max(360),
})

/** Author the first short range for the lightweight source monitor. The saved
 * timeline still references the original, not the future editing copy. */
export async function appendSavedProxySourceWindow(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  expectedRevision: unknown,
  input: unknown,
  signal: AbortSignal,
) {
  await requireEdit(payload, actor)
  const parsed = proxySourceWindow.safeParse(input)
  if (
    !parsed.success ||
    parsed.data.endFrame <= parsed.data.startFrame ||
    parsed.data.endFrame - parsed.data.startFrame > 60
  )
    throw new MediaWorkflowError('Select a silent MP4 and a range of one to 60 frames.')
  const { assetId, startFrame, endFrame } = parsed.data
  return appendOwnedCfrVideo(payload, actor, id, expectedRevision, assetId, {
    start: startFrame,
    end: endFrame,
    signal,
  })
}

const longProxySourceWindow = verifiedVideo.extend({
  startFrame: z
    .number()
    .int()
    .min(0)
    .max(longEditProxyMaxFrames - 1),
  endFrame: z.number().int().min(1).max(longEditProxyMaxFrames),
})

/** Stage an owned cut in the existing queue. Only a ready, checked worker
 * result can authorize appending it; HTTP never probes the longer source. */
export async function appendSavedLongProxyWindow(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  expectedRevision: unknown,
  input: unknown,
  signal: AbortSignal,
) {
  await requireEdit(payload, actor)
  const parsed = longProxySourceWindow.safeParse(input)
  if (
    !parsed.success ||
    parsed.data.endFrame <= parsed.data.startFrame ||
    parsed.data.endFrame - parsed.data.startFrame > 60
  )
    throw new MediaWorkflowError('Select a silent MP4 and a range of one to 60 source frames.')
  const row = await ownEditProject(payload, actor, id, format)
  if (expectedRevision !== row.revision)
    throw editConflict('This project was changed elsewhere. Reload before saving.')
  const current = reopen(row, actor)
  const active = current.sequences.find((sequence) => sequence.id === current.activeSequenceId)
  const track = active?.tracks[0]
  if (
    !active ||
    current.sequences.length !== 1 ||
    active.rate.num !== 30 ||
    active.rate.den !== 1 ||
    active.tracks.length !== 1 ||
    active.markers?.length ||
    !track ||
    track.kind !== 'video' ||
    track.locked ||
    track.clips.length
  )
    throw editConflict('Start with a blank 30 fps timeline for this longer-source cut.')
  const { assetId, startFrame, endFrame } = parsed.data
  const config = loadConfig()
  const window = { start: startFrame, end: endFrame }
  const pin = await captureLongEditProxyMaster(payload, config, actor, assetId, window)
  signal.throwIfAborted()
  const job = await queuePrivateEditProxy(payload, actor, assetId, window, editHash(pin), 'long')
  if (job.state !== 'ready') {
    const fresh = await ownEditProject(payload, actor, id, format)
    if (fresh.revision !== expectedRevision)
      throw editConflict('This project was changed elsewhere. Reload before saving.')
    return { preparation: job.state }
  }
  const ready = await readReadyPrivateEditProxy(payload, config, actor, job.id, true)
  if (!ready.index || ready.sourceFrames === undefined) throw editNotFound()
  return appendOwnedCfrVideo(payload, actor, id, expectedRevision, assetId, {
    ...window,
    signal,
    long: { pinKey: editHash(pin), frameCount: ready.sourceFrames },
  })
}

async function appendOwnedCfrVideo(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  expectedRevision: unknown,
  assetId: string,
  window?: {
    start: number
    end: number
    signal: AbortSignal
    long?: { pinKey: string; frameCount: number }
  },
) {
  return withUploadLock(payload, `creator-edit:${id}`, async () => {
    const row = await ownEditProject(payload, actor, id, format)
    if (expectedRevision !== row.revision)
      throw editConflict('This project was changed elsewhere. Reload before saving.')
    const current = reopen(row, actor)
    const sequence = current.sequences.find((item) => item.id === current.activeSequenceId)
    const track = sequence?.tracks.find((lane) => lane.kind === 'video' && !lane.locked)
    if (!sequence || !track || sequence.markers?.length)
      throw editConflict('Choose an unlocked picture timeline without markers.')
    const { asset, dependency } = await ownedEditSource(payload, actor, assetId)
    if (asset.kind !== 'video' || asset.publicPolicy !== 'private')
      throw editConflict('Select a private MP4 source.')
    if (
      window &&
      (current.sequences.length !== 1 ||
        sequence.rate.num !== 30 ||
        sequence.rate.den !== 1 ||
        sequence.tracks.length !== 1 ||
        track.clips.length !== 0)
    )
      throw editConflict('Start with a blank 30 fps timeline for this high-resolution cut.')
    const config = window ? loadConfig() : undefined
    const windowPin =
      window &&
      (window.long
        ? await captureLongEditProxyMaster(payload, config!, actor, assetId, {
            start: window.start,
            end: window.end,
          })
        : await captureEditProxyMaster(payload, actor, assetId, {
            start: window.start,
            end: window.end,
          }))
    if (
      windowPin &&
      (editHash(windowPin.dependency) !== editHash(dependency) ||
        (window?.long && editHash(windowPin) !== window.long.pinKey))
    )
      throw editConflict('That source changed while it was checked. Select it again.')
    const proof = window?.long
      ? {
          frameCount: window.long.frameCount,
          rate: { num: 30, den: 1 },
          checksum: dependency.checksum,
          width: 1280,
          height: 720,
        }
      : window && windowPin && !('versionKey' in windowPin)
        ? await inspectPrivateEditProxyWindow(payload, config!, actor, windowPin, window.signal)
        : undefined
    const proven = proof ?? (await verifySlipSource(payload, actor, dependency, sequence.rate))
    const start = inspectVideoTimeline(current).durations.get(sequence.id) ?? 0
    const { frameCount, rate } = proven
    const from = window?.start ?? 0
    const to = window?.end ?? frameCount
    const mediaId = randomUUID()
    const clip = {
      id: randomUUID(),
      timelineStartFrame: start,
      durationFrames: to - from,
      mediaRef: { mediaId, sourceInFrame: from, sourceOutFrame: to },
    }
    window?.signal.throwIfAborted()
    const checkpoint = verifiedCheckpoint(row, actor)
    return releaseTransaction(payload, async (tx) => {
      const lookupSource = lookup(tx, actor)
      const next = await prepareVideoCheckpoint(
        {
          ...current,
          media: [
            ...current.media,
            {
              mediaId,
              assetId,
              kind: 'video',
              durationFrames: frameCount,
              ...(proof ? { width: proof.width, height: proof.height } : {}),
              sourceRate: rate,
              sourceTimebase: { kind: 'cfr', nominalRate: rate },
              blobId: dependency.blob,
              checksum: proven.checksum,
            },
          ],
          sequences: current.sequences.map((item) =>
            item !== sequence
              ? item
              : {
                  ...item,
                  ...(item.durationFrames === undefined
                    ? {}
                    : { durationFrames: start + clip.durationFrames }),
                  tracks: item.tracks.map((lane) =>
                    lane === track ? { ...lane, clips: [...lane.clips, clip] } : lane,
                  ),
                },
          ),
        },
        {
          id,
          siteId: actor.siteId,
          ownerId: actor.memberId,
          revision: row.revision + 1,
          createdAt: current.createdAt,
          updatedAt: new Date().toISOString(),
        },
        async (sourceId) => {
          if (sourceId !== assetId) return lookupSource(sourceId)
          const fresh = await ownedEditSource(tx, actor, sourceId)
          if (
            fresh.asset.publicPolicy !== 'private' ||
            editHash(fresh.dependency) !== editHash(dependency)
          )
            throw editConflict('That source changed while it was checked. Select it again.')
          if (
            window?.long &&
            editHash(
              await captureLongEditProxyMaster(tx, config!, actor, sourceId, {
                start: window.start,
                end: window.end,
              }),
            ) !== window.long.pinKey
          )
            throw editConflict('That source changed while it was checked. Select it again.')
          return { kind: fresh.asset.kind, dependency: fresh.dependency }
        },
        checkpoint.dependencies,
      )
      return commitCheckpoint(tx, actor, id, next, appendCheckpoint(historyOf(row), next))
    })
  })
}

const soundtrackPlacement = z.strictObject({
  assetId: z.string().uuid(),
  startFrame: z.number().int().min(0).max(239),
})

/** Attach one verified soundtrack without changing picture or project length. */
const insetPlacement = z.strictObject({
  assetId: z.uuid(),
  startFrame: z.number().int().min(0).max(239),
  durationFrames: z.number().int().min(1).max(240),
  corner: z.enum(pipCorners),
})

/** Add a new inset without rewriting the source files or base timing. */
export async function editSavedPictureInPicture(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  expectedRevision: unknown,
  action: 'picture-in-picture.add' | 'picture-in-picture.remove',
  input: unknown,
) {
  await requireEdit(payload, actor)
  const placement =
    action === 'picture-in-picture.add' ? insetPlacement.safeParse(input) : undefined
  if ((placement && !placement.success) || (!placement && input !== undefined))
    throw new MediaWorkflowError('Select a video, a corner, and a whole range of frames.')
  return withUploadLock(payload, `creator-edit:${id}`, async () => {
    const row = await ownEditProject(payload, actor, id, format)
    if (expectedRevision !== row.revision)
      throw editConflict('This project was changed elsewhere. Reload before saving.')
    const current = reopen(row, actor)
    const prior = historyOf(row)
    const previous = verifiedCheckpoint(row, actor).dependencies
    let nextDocument: unknown
    if (action === 'picture-in-picture.remove') {
      const layout = readPictureInPictureLayout(current)
      if (!layout) throw editConflict('This revision does not have a supported inset.')
      const [sequence] = current.sequences
      const [base, inset] = sequence.tracks
      const insetMediaId = inset.clips[0].mediaRef?.mediaId
      nextDocument = {
        ...current,
        sequences: [{ ...sequence, tracks: [base] }],
        media: current.media.filter((item) => item.mediaId !== insetMediaId),
      }
    } else {
      if (!placement?.success) throw new MediaWorkflowError('Choose an inset video.')
      const { assetId, startFrame, durationFrames, corner } = placement.data
      const base = readInsetCandidate(current)
      if (!base || current.media.length !== 1 || assetId === base.assetId)
        throw editConflict('Use a different private video as an inset on one saved main clip.')
      if (startFrame + durationFrames > base.clip.durationFrames)
        throw editConflict('Keep the inset completely inside the main clip.')
      // Resolve the inset before any source probe so another member's asset
      // never reveals video metadata or creates work.
      const inset = await ownedEditSource(payload, actor, assetId)
      const background = await ownedEditSource(payload, actor, base.assetId)
      const basePin = previous.find((pin) => pin.id === base.assetId)
      if (
        !basePin ||
        editHash(basePin) !== editHash(background.dependency) ||
        background.asset.publicPolicy !== 'private' ||
        inset.asset.publicPolicy !== 'private' ||
        background.asset.kind !== 'video' ||
        inset.asset.kind !== 'video'
      )
        throw editConflict('Select two different private videos.')
      const mainProof = await verifyCfrSource(payload, actor, basePin, base.sequence.rate)
      const insetProof = await verifyCfrSource(payload, actor, inset.dependency, base.sequence.rate)
      const dimensions = insetProof.picture
      if (
        !mainProof.picture.isUnrotatedBt709 ||
        !dimensions.isUnrotatedBt709 ||
        mainProof.audioChannels ||
        insetProof.audioChannels ||
        mainProof.picture.width !== base.width ||
        mainProof.picture.height !== base.height ||
        mainProof.frameCount > 240 ||
        insetProof.frameCount > 240 ||
        typeof dimensions.width !== 'number' ||
        typeof dimensions.height !== 'number' ||
        durationFrames > insetProof.frameCount
      )
        throw editConflict(
          'Use short silent SDR BT.709 MP4s at 30 fps. The main video must match the canvas size and the inset must contain every requested frame.',
        )
      const transform = insetCornerTransform(
        { width: dimensions.width, height: dimensions.height },
        base,
        corner,
      )
      if (!transform)
        throw editConflict(
          'This inset cannot be resized to a supported corner placement. Try a different source.',
        )
      const mediaId = randomUUID()
      const rate = base.sequence.rate
      const timebase = { kind: 'cfr', nominalRate: rate }
      const composed = {
        ...current,
        sequences: [
          {
            ...base.sequence,
            tracks: [
              base.track,
              {
                id: randomUUID(),
                kind: 'video',
                name: 'Picture-in-picture',
                clips: [
                  {
                    id: randomUUID(),
                    timelineStartFrame: startFrame,
                    durationFrames,
                    transform,
                    mediaRef: { mediaId, sourceInFrame: 0, sourceOutFrame: durationFrames },
                  },
                ],
              },
            ],
          },
        ],
        media: [
          {
            ...base.media,
            width: base.width,
            height: base.height,
            durationFrames: mainProof.frameCount,
            sourceRate: rate,
            sourceTimebase: timebase,
          },
          {
            mediaId,
            assetId,
            kind: 'video',
            width: dimensions.width,
            height: dimensions.height,
            durationFrames: insetProof.frameCount,
            sourceRate: rate,
            sourceTimebase: timebase,
            blobId: inset.dependency.blob,
            checksum: insetProof.checksum,
          },
        ],
      }
      if (!readPictureInPictureLayout(composed))
        throw editConflict('This inset layout cannot be saved.')
      nextDocument = composed
    }
    return releaseTransaction(payload, async (tx) => {
      const checkpoint = await prepareVideoCheckpoint(
        nextDocument,
        {
          id,
          siteId: actor.siteId,
          ownerId: actor.memberId,
          revision: row.revision + 1,
          createdAt: current.createdAt,
          updatedAt: new Date().toISOString(),
        },
        lookup(tx, actor),
        previous,
      )
      return commitCheckpoint(tx, actor, id, checkpoint, appendCheckpoint(prior, checkpoint))
    })
  })
}

export async function addSavedSoundtrack(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  expectedRevision: unknown,
  input: unknown,
) {
  await requireEdit(payload, actor)
  const parsed = soundtrackPlacement.safeParse(input)
  if (!parsed.success) throw new MediaWorkflowError('Select a WAV and enter a whole start frame.')
  const { assetId, startFrame } = parsed.data
  return withUploadLock(payload, `creator-edit:${id}`, async () => {
    const row = await ownEditProject(payload, actor, id, format)
    if (expectedRevision !== row.revision)
      throw editConflict('This project was changed elsewhere. Reload before saving.')
    const current = reopen(row, actor)
    const sequence = current.sequences[0]
    const picture = sequence?.tracks[0]
    const pip = readPictureInPictureLayout(current)
    const pictureEnd =
      picture?.clips.reduce(
        (end, clip) => Math.max(end, clip.timelineStartFrame + clip.durationFrames),
        0,
      ) ?? 0
    if (
      current.sequences.length !== 1 ||
      sequence.id !== current.activeSequenceId ||
      sequence.rate.num !== 30 ||
      sequence.rate.den !== 1 ||
      sequence.markers?.length ||
      sequence.transitions?.length ||
      (!pip && sequence.tracks.length !== 1) ||
      picture.kind !== 'video' ||
      picture.clips.length > 2 ||
      (!pip &&
        picture.clips.some(
          (clip) =>
            !clip.mediaRef ||
            Object.keys(clip).some(
              (key) => !['id', 'timelineStartFrame', 'durationFrames', 'mediaRef'].includes(key),
            ),
        )) ||
      pictureEnd < 1 ||
      pictureEnd > 240
    )
      throw editConflict(
        'Choose a supported short 30 fps picture timeline without chapters or another soundtrack.',
      )
    const { asset, dependency } = await ownedEditSource(payload, actor, assetId)
    if (asset.kind !== 'audio' || asset.publicPolicy !== 'private') throw unsupportedSoundtrack()
    const { frames } = await verifySoundtrackSource(payload, actor, dependency)
    if (startFrame + frames > pictureEnd)
      throw editConflict('The soundtrack must fit inside the existing picture timeline.')

    const mediaId = randomUUID()
    const { dependencies } = verifiedCheckpoint(row, actor)
    return releaseTransaction(payload, async (tx) => {
      const lookupSource = lookup(tx, actor)
      const next = await prepareVideoCheckpoint(
        {
          ...current,
          media: [
            ...current.media,
            {
              mediaId,
              assetId,
              kind: 'audio',
              audioChannels: 1,
              durationSamples: frames * soundtrackSamplesPerFrame,
              durationFrames: frames,
            },
          ],
          sequences: [
            {
              ...sequence,
              tracks: [
                ...sequence.tracks,
                {
                  id: randomUUID(),
                  kind: 'audio',
                  name: 'Soundtrack',
                  clips: [
                    {
                      id: randomUUID(),
                      timelineStartFrame: startFrame,
                      durationFrames: frames,
                      mediaRef: { mediaId, sourceInFrame: 0, sourceOutFrame: frames },
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          id,
          siteId: actor.siteId,
          ownerId: actor.memberId,
          revision: row.revision + 1,
          createdAt: current.createdAt,
          updatedAt: new Date().toISOString(),
        },
        async (sourceId) => {
          if (sourceId !== assetId) return lookupSource(sourceId)
          const fresh = await ownedEditSource(tx, actor, sourceId)
          if (
            fresh.asset.publicPolicy !== 'private' ||
            editHash(fresh.dependency) !== editHash(dependency)
          )
            throw editConflict('That source changed while it was checked. Select it again.')
          return { kind: fresh.asset.kind, dependency: fresh.dependency }
        },
        dependencies,
      )
      return commitCheckpoint(tx, actor, id, next, appendCheckpoint(historyOf(row), next))
    })
  })
}

/** Move the saved-history cursor, not the concurrency revision. The revision
 * always advances, so a tab holding the older view cannot overwrite it. */
export async function restoreVideoProjectCheckpoint(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  expectedRevision: unknown,
  direction: 'undo' | 'redo',
) {
  await requireEdit(payload, actor)
  return withUploadLock(payload, `creator-edit:${id}`, async () => {
    const row = await ownEditProject(payload, actor, id, format)
    if (expectedRevision !== row.revision)
      throw editConflict('This project was changed elsewhere. Reload before saving.')
    const current = reopen(row, actor)
    const history = historyOf(row)
    const cursor = history.cursor + (direction === 'undo' ? -1 : 1)
    if (cursor < 0 || cursor >= history.versions.length) return current
    const checkpoint = verifiedCheckpoint(row, actor, cursor)
    return releaseTransaction(payload, async (tx) => {
      const revision = row.revision + 1
      // Historical inputs are not fresh permission to view or use an asset.
      // Re-resolve the original pinned media before changing anything.
      const resolved = await prepareVideoCheckpoint(
        checkpoint.snapshot,
        {
          id,
          siteId: actor.siteId,
          ownerId: actor.memberId,
          revision: checkpoint.revision,
          createdAt: current.createdAt,
          updatedAt: checkpoint.createdAt,
        },
        lookup(tx, actor),
        checkpoint.dependencies,
      )
      if (resolved.hash !== checkpoint.hash)
        throw editConflict('The saved video checkpoint no longer matches its sources.')
      const updated = await tx.update({
        collection: 'media-edit-projects',
        id,
        ...editAccessOptions,
        data: {
          title: String(checkpoint.snapshot.title),
          revision,
          history: { cursor, versions: history.versions },
        },
      })
      for (const dependency of resolved.dependencies)
        await editUsage(tx, actor, id, dependency.id, 'source', revision)
      return reopen(updated, actor)
    })
  })
}

async function commitCheckpoint(
  tx: Payload,
  actor: SubmissionActor,
  id: string,
  checkpoint: VideoCheckpoint,
  versions: readonly VideoCheckpoint[],
) {
  const updated = await tx.update({
    collection: 'media-edit-projects',
    id,
    ...editAccessOptions,
    data: {
      title: String(checkpoint.snapshot.title),
      revision: checkpoint.revision,
      history: { cursor: versions.length - 1, versions },
    },
  })
  for (const dependency of checkpoint.dependencies)
    await editUsage(tx, actor, id, dependency.id, 'source', checkpoint.revision)
  return reopen(updated, actor)
}
