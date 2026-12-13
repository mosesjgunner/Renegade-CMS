import type { Payload } from 'payload'
import type { MediaEditProject } from '@/payload-types'
import { releaseTransaction } from '../../releases/transaction'
import { withUploadLock } from '../../media/upload-staging'
import {
  editAccessOptions,
  editConflict,
  editHash,
  editUsage,
  ownedEditSource,
  ownEditProject,
  requireEdit,
} from '../media-edit-projects'
import type { SubmissionActor } from '../submission-targets'
import { prepareVideoCheckpoint, type VideoCheckpoint } from './video-checkpoint'
import { readVideoProjectDocument } from './project-document'

const format = 'video-project-v2'
const historyLimit = 24
type VideoHistory = Readonly<{ cursor: number; versions: readonly VideoCheckpoint[] }>
const historyOf = (row: MediaEditProject) => row.history as unknown as VideoHistory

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
      const versions = [...prior.versions.slice(0, prior.cursor + 1), checkpoint].slice(
        -historyLimit,
      )
      return commitCheckpoint(tx, actor, id, checkpoint, versions)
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
