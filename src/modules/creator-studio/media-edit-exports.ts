import { mkdtemp, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Payload, TaskConfig, Where } from 'payload'
import type { MediaEditExport } from '@/payload-types'
import { loadConfig, type AppConfig } from '../core/config'
import { withUploadLock } from '../media/upload-staging'
import { persistReviewedCreatorMedia } from '../media/workflow'
import { MediaWorkflowError } from '../media/workflow'
import { withExecutionLock } from '../operations/execution-lock'
import { materializeEditSources } from './media-edit-sources'
import { relationId, uuid, type SubmissionActor } from './submission-targets'
import {
  editAccessOptions,
  editConflict,
  editHash,
  editNotFound,
  editSnapshot,
  editUsage,
  ownEditProject,
  ownedEditSource,
  requireEdit,
  type EditSnapshot,
} from './media-edit-projects'
import {
  mediaEditQueue,
  mediaEditTaskSlug,
  exportProfiles,
  timelineDuration,
  type ExportProfile,
} from './media-edit-recipe'
import {
  fileDigest,
  renderDeadlineMs,
  renderMediaEdit,
  renderRecipeVersion,
} from './media-edit-render'
import {
  captureNativeStillSnapshot,
  nativeStillDuration,
  nativeStillProfile,
  renderNativeStillSnapshot,
  verifyNativeStillSnapshot,
  type NativeStillSnapshot,
} from './video-project/still-v2-render'
import { queueJobGuarded } from '../operations/job-admission'

const collection = 'media-edit-exports' as const
const workerLock = 'creator-media-export:engine'
const byOwner = (actor: SubmissionActor): Where[] => [
  { site: { equals: actor.siteId } },
  { owner: { equals: actor.memberId } },
]

type ExportSnapshot = EditSnapshot | NativeStillSnapshot
const isNative = (snapshot: ExportSnapshot): snapshot is NativeStillSnapshot =>
  'format' in snapshot && snapshot.format === nativeStillProfile

function snapshotOf(row: MediaEditExport): ExportSnapshot {
  const snapshot = row.snapshot as unknown as ExportSnapshot
  if (
    !snapshot ||
    (row.profile === nativeStillProfile ? !isNative(snapshot) : 'format' in snapshot)
  )
    throw editConflict('The queued export format could not be verified.')
  return snapshot
}

const durationOf = (snapshot: ExportSnapshot) =>
  isNative(snapshot) ? nativeStillDuration(snapshot) : timelineDuration(snapshot.recipe)

function exportView(row: MediaEditExport) {
  return {
    id: row.id,
    revision: row.projectRevision,
    profile: row.profile as ExportProfile | typeof nativeStillProfile,
    state: row.state,
    video: relationId(row.video),
    thumbnail: relationId(row.thumbnail),
    report: row.report,
    error: row.error,
  }
}
export type EditExportView = ReturnType<typeof exportView>

export async function listEditExports(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  native = false,
) {
  await ownEditProject(payload, actor, id, native ? 'video-project-v2' : 'recipe-v1')
  const { docs } = await payload.find({
    collection,
    ...editAccessOptions,
    limit: 50,
    sort: '-createdAt',
    where: { and: [...byOwner(actor), { project: { equals: id } }] },
  })
  return docs.map(exportView)
}

export async function readyNativeStillAsset(
  payload: Payload,
  actor: SubmissionActor,
  project: string,
  id: string,
) {
  await ownEditProject(payload, actor, project, 'video-project-v2')
  if (!uuid.test(id)) throw editNotFound()
  const row = await payload.findByID({ collection, id, ...editAccessOptions, disableErrors: true })
  if (
    !row ||
    row.profile !== nativeStillProfile ||
    row.state !== 'ready' ||
    relationId(row.project) !== project ||
    relationId(row.site) !== actor.siteId ||
    relationId(row.owner) !== actor.memberId ||
    !relationId(row.video)
  )
    throw editNotFound()
  return relationId(row.video)
}

async function enqueue(payload: Payload, row: MediaEditExport) {
  const job = await queueJobGuarded(payload, {
    task: mediaEditTaskSlug,
    queue: mediaEditQueue,
    input: { exportId: row.id },
  })
  return payload.update({
    collection,
    id: row.id,
    ...editAccessOptions,
    data: { state: 'queued', jobId: String(job.id), error: null },
  })
}

export async function queueEditExport(
  payload: Payload,
  actor: SubmissionActor,
  id: string,
  data: Record<string, unknown>,
  native = false,
) {
  const profile = native
    ? data.profile === nativeStillProfile
      ? nativeStillProfile
      : undefined
    : exportProfiles.find((item) => item === data.profile)
  if (
    !profile ||
    (data.requestKey !== undefined &&
      (typeof data.requestKey !== 'string' || !uuid.test(data.requestKey)))
  )
    throw editConflict('Select a valid export profile.')
  return withUploadLock(payload, `creator-edits:${actor.siteId}:${actor.memberId}`, async () => {
    const { quota } = await requireEdit(payload, actor)
    const project = await ownEditProject(
      payload,
      actor,
      id,
      native ? 'video-project-v2' : 'recipe-v1',
    )
    if (data.revision !== project.revision)
      throw editConflict('Save or reload the current version first.')
    const snapshot = native
      ? await captureNativeStillSnapshot(payload, actor, id, project.revision)
      : editSnapshot(project)
    if (!isNative(snapshot) && !snapshot.recipe.clips.length)
      throw editConflict('Add at least one clip before exporting.')
    const key = editHash([
      id,
      project.revision,
      snapshot.hash,
      profile,
      renderRecipeVersion,
      data.requestKey,
    ])
    const {
      docs: [existing],
    } = await payload.find({
      collection,
      ...editAccessOptions,
      where: { key: { equals: key } },
      limit: 1,
    })
    if (existing && !['failed', 'pending'].includes(existing.state)) return exportView(existing)
    const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString()
    const usage = await payload.find({
      collection,
      ...editAccessOptions,
      pagination: false,
      where: { and: [...byOwner(actor), { createdAt: { greater_than_equal: since } }] },
    })
    if (!quota.exportJobs || (!existing && usage.docs.length >= Math.min(quota.exportJobs, 100)))
      throw editConflict('The daily export quota has been reached.')
    if (
      usage.docs.filter(({ state }) => ['pending', 'queued', 'rendering'].includes(state)).length >=
        2 &&
      existing?.state !== 'pending'
    )
      throw editConflict('Wait for an active export to finish before starting another.')
    const duration = durationOf(snapshot)
    const minutes = usage.docs.reduce(
      (sum, row) => (row.id === existing?.id ? sum : sum + durationOf(snapshotOf(row)) / 60),
      0,
    )
    if (!quota.processingMinutes || minutes + duration / 60 > quota.processingMinutes + 0.0001)
      throw editConflict('The daily processing quota has been reached.')
    const row =
      existing ??
      (await payload.create({
        collection,
        ...editAccessOptions,
        data: {
          site: actor.siteId,
          owner: actor.memberId,
          project: id,
          key,
          projectRevision: project.revision,
          profile,
          state: 'pending',
          snapshot,
        },
      }))
    return exportView(await enqueue(payload, row))
  })
}

async function registerOutput(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  row: MediaEditExport,
  type: 'video' | 'thumbnail',
  file: { filename: string; size: number; checksum: string },
  title: string,
  dimensions: { width: number; height: number; duration?: number },
) {
  const video = type === 'video'
  const extension = video ? 'mp4' : 'jpg'
  const source = `creator-edit:${row.id}:${type}:${file.checksum}`
  const {
    docs: [existing],
  } = await payload.find({
    collection: 'media-assets',
    ...editAccessOptions,
    limit: 1,
    where: { and: [...byOwner(actor), { source: { equals: source } }] },
  })
  const asset =
    existing ??
    (await persistReviewedCreatorMedia(
      payload,
      config,
      {
        user: { member: actor.memberId },
        scope: { kind: 'site', siteId: actor.siteId },
        title: `${title} · ${row.profile} ${type}`,
        originalFilename: `${row.profile}-${type}.${extension}`,
      },
      file,
      {
        kind: video ? 'video' : 'image',
        mimeType: video ? 'video/mp4' : 'image/jpeg',
        extension,
        source,
        private: true,
        width: dimensions.width,
        height: dimensions.height,
        durationSeconds: dimensions.duration,
      },
    ))
  if (asset.rightsStatus !== 'pending')
    await payload.update({
      collection: 'media-assets',
      id: String(asset.id),
      ...editAccessOptions,
      data: { rightsStatus: 'pending' },
    })
  return String(asset.id)
}

async function renderExport(payload: Payload, config: AppConfig, id: string, jobId: string) {
  return withExecutionLock(payload, workerLock, async () => {
    const initial = await payload.findByID({
      collection,
      id,
      ...editAccessOptions,
      disableErrors: true,
    })
    if (!initial) return false
    const row = await withExecutionLock(
      payload,
      `creator-edits:${relationId(initial.site)}:${relationId(initial.owner)}`,
      async () => {
        const row = await payload.findByID({
          collection,
          id,
          ...editAccessOptions,
          disableErrors: true,
        })
        if (!row || row.jobId !== jobId || !['queued', 'rendering'].includes(row.state)) return null
        return payload.update({
          collection,
          id,
          ...editAccessOptions,
          data: { state: 'rendering' },
        })
      },
    )
    if (!row) return false
    const actor = { siteId: relationId(row.site), memberId: relationId(row.owner) }
    const project = relationId(row.project)
    const signal = AbortSignal.timeout(renderDeadlineMs)
    let directory: string | undefined
    try {
      const snapshot = snapshotOf(row)
      const native = isNative(snapshot)
      const format = native ? 'video-project-v2' : 'recipe-v1'
      await requireEdit(payload, actor)
      await ownEditProject(payload, actor, project, format)
      directory = await mkdtemp(path.join(os.tmpdir(), 'renegade-creator-edit-'))
      const result = native
        ? await (async () => {
            verifyNativeStillSnapshot(snapshot, actor, project, row.projectRevision)
            const {
              output: filename,
              frames,
              width,
              height,
              fps,
            } = await renderNativeStillSnapshot(payload, config, actor, snapshot, directory, signal)
            return {
              video: {
                filename,
                size: (await stat(filename)).size,
                checksum: await fileDigest(filename),
              },
              thumbnail: null,
              report: {
                frames,
                width,
                height,
                fps,
                duration: nativeStillDuration(snapshot),
                format: nativeStillProfile,
              },
            }
          })()
        : await renderMediaEdit({
            directory,
            recipe: snapshot.recipe,
            sources: await materializeEditSources(
              payload,
              config,
              actor,
              snapshot.dependencies,
              directory,
              signal,
            ),
            profile: row.profile as ExportProfile,
            signal,
          })
      signal.throwIfAborted()
      await requireEdit(payload, actor)
      if (native) await ownEditProject(payload, actor, project, format)
      for (const expected of snapshot.dependencies) {
        const source = await ownedEditSource(payload, actor, expected.id)
        if (editHash(source.dependency) !== editHash(expected))
          throw editConflict('A source changed during rendering.')
      }
      const title = native ? snapshot.document.title : snapshot.recipe.title
      const video = await registerOutput(
        payload,
        config,
        actor,
        row,
        'video',
        result.video,
        title,
        result.report,
      )
      const thumbnail =
        result.thumbnail && 'thumbnailWidth' in result.report
          ? await registerOutput(
              payload,
              config,
              actor,
              row,
              'thumbnail',
              result.thumbnail,
              title,
              {
                width: result.report.thumbnailWidth,
                height: result.report.thumbnailHeight,
              },
            )
          : null
      await editUsage(payload, actor, project, video, 'video', row.projectRevision)
      if (thumbnail)
        await editUsage(payload, actor, project, thumbnail, 'thumbnail', row.projectRevision)
      await payload.update({
        collection,
        id,
        ...editAccessOptions,
        data: {
          state: 'ready',
          video,
          thumbnail,
          error: null,
          report: {
            ...result.report,
            videoChecksum: result.video.checksum,
            ...(result.thumbnail ? { thumbnailChecksum: result.thumbnail.checksum } : {}),
            dependencyHash: snapshot.hash,
          },
        },
      })
      return true
    } catch (error) {
      payload.logger.error({ err: error, event: 'creator.media_export_failed', exportId: id })
      const message = signal.aborted
        ? 'The export exceeded the worker time limit.'
        : error instanceof MediaWorkflowError
          ? error.message
          : 'Rendering or verification failed. Check the source ranges and retry.'
      await payload.update({
        collection,
        id,
        ...editAccessOptions,
        data: { state: 'failed', error: message },
      })
      return false
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true })
    }
  })
}

type EditExportTask = { input: { exportId: string }; output: { verified: boolean } }
export const creatorMediaExportTask: TaskConfig<EditExportTask> = {
  slug: mediaEditTaskSlug,
  label: 'Render and verify a Creator Studio media edit',
  inputSchema: [{ name: 'exportId', type: 'text', required: true }],
  outputSchema: [{ name: 'verified', type: 'checkbox', required: true }],
  concurrency: () => workerLock,
  handler: async ({ input, job, req }) => ({
    output: {
      verified: await renderExport(req.payload, loadConfig(), input.exportId, String(job.id)),
    },
  }),
}

export async function recoverCreatorMediaExports(payload: Payload) {
  const cutoff = new Date(Date.now() - renderDeadlineMs - 5 * 60_000).toISOString()
  const { docs } = await payload.find({
    collection,
    ...editAccessOptions,
    limit: 10,
    where: {
      and: [
        { state: { in: ['pending', 'queued', 'rendering'] } },
        { updatedAt: { less_than: cutoff } },
      ],
    },
  })
  if (!docs.length) return
  await withExecutionLock(payload, workerLock, async () => {
    for (const old of docs) {
      const row = await payload.findByID({
        collection,
        id: old.id,
        ...editAccessOptions,
        disableErrors: true,
      })
      if (
        !row ||
        !['pending', 'queued', 'rendering'].includes(row.state) ||
        row.updatedAt >= cutoff
      )
        continue
      const job = row.jobId
        ? await payload.findByID({
            collection: 'payload-jobs',
            id: row.jobId,
            ...editAccessOptions,
            disableErrors: true,
          })
        : null
      if (
        job?.taskSlug === mediaEditTaskSlug &&
        !job.hasError &&
        !job.completedAt &&
        !job.processing
      )
        continue
      if (job?.taskSlug === mediaEditTaskSlug && job.processing) {
        await payload.update({
          collection: 'payload-jobs',
          id: job.id,
          ...editAccessOptions,
          data: { processing: false, hasError: true },
        })
      }
      await payload.update({
        collection,
        id: row.id,
        ...editAccessOptions,
        data: { state: 'failed', error: 'The worker was interrupted. Retry this export.' },
      })
    }
  })
}
