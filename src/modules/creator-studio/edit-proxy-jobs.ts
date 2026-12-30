import { sql } from '@payloadcms/db-postgres'
import { createHash, randomUUID } from 'node:crypto'
import { createLocalReq, type Payload, type TaskConfig } from 'payload'
import { loadConfig, type AppConfig } from '../core/config'
import { mediaStorage } from '../media/storage'
import { tryWithExecutionLock } from '../operations/execution-lock'
import { editConflict, editHash, editNotFound, requireEdit } from './media-edit-projects'
import { mediaEditQueue } from './media-edit-recipe'
import { uuid, type SubmissionActor } from './submission-targets'
import {
  captureEditProxyMaster,
  captureLongEditProxyMaster,
  isLongEditProxyMaster,
  qualifyOwnedLongLocalEditSource,
  renderOwnedLongLocalEditWindow,
  type EditProxyMaster,
  renderPrivateEditProxyWindow,
} from './video-project/edit-proxy-worker'
import { longEditProxyMaxFrames } from './video-project/long-edit-proxy-window'
import { readEditProxyIndex } from './video-project/edit-proxy-index'
import { cleanupExpiredLongEditSourceReceipts } from './video-project/long-edit-proxy-receipts'
import { pipMaxInputBytes } from './video-project/picture-in-picture-index'
import { queueJobGuarded } from '../operations/job-admission'

const task = 'creator-edit-proxy'
type Pin = EditProxyMaster
type ProxyJob = {
  id: string
  site_id: string
  owner_id: string
  pin: Pin
  pin_key: string
  size: number | null
  checksum: string | null
  decode_index: unknown
}
const unavailable = () => editConflict('This editing copy is not available.')
const keyFor = (id: string) => `private-edit-proxies/${id}.mp4`
const lockFor = (id: string) => `creator-edit-proxy:row:${id}`
const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')

async function activeRow(payload: Payload, id: string): Promise<ProxyJob | undefined> {
  if (!uuid.test(id)) return
  const { rows } = await payload.db.pool.query<ProxyJob>(
    'SELECT * FROM creator_edit_proxy_jobs WHERE id=$1 AND expires_at>now()',
    [id],
  )
  return rows[0]
}

async function verifyPin(payload: Payload, actor: SubmissionActor, row: ProxyJob) {
  if (row.site_id !== actor.siteId || row.owner_id !== actor.memberId) throw editNotFound()
  const asset = row.pin.dependency.id
  const window = row.pin.window
  const current = isLongEditProxyMaster(row.pin)
    ? await captureLongEditProxyMaster(payload, loadConfig(), actor, asset, window)
    : await captureEditProxyMaster(payload, actor, asset, window)
  if (editHash(current) !== row.pin_key || editHash(row.pin) !== row.pin_key) throw unavailable()
}

export async function queuePrivateEditProxy(
  payload: Payload,
  actor: SubmissionActor,
  assetId: string,
  window: Pin['window'],
  expectedKey?: string,
  mode: 'short' | 'long' = 'short',
) {
  const pin =
    mode === 'long'
      ? await captureLongEditProxyMaster(payload, loadConfig(), actor, assetId, window)
      : await captureEditProxyMaster(payload, actor, assetId, window)
  const pinKey = editHash(pin)
  if (expectedKey !== undefined && pinKey !== expectedKey) throw unavailable()
  const { quota } = await requireEdit(payload, actor)
  const req = await createLocalReq({}, payload)
  const transactionID = await payload.db.beginTransaction()
  if (!transactionID) throw unavailable()
  req.transactionID = transactionID
  try {
    const db = payload.db.sessions?.[String(transactionID)]?.db as
      | { execute(query: ReturnType<typeof sql>): Promise<{ rows: Record<string, unknown>[] }> }
      | undefined
    if (typeof db?.execute !== 'function') throw unavailable()
    // Serialize the quota and write both the scoped receipt and Payload job in one
    // transaction. Neither a stranded row nor an orphaned job can be committed.
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended('creator-edit-proxy:admission', 0))`,
    )
    const existing = (
      await db.execute(sql`
      SELECT p.id, p.size, j.has_error, j.completed_at, j.id AS live_job
      FROM creator_edit_proxy_jobs p LEFT JOIN payload_jobs j ON j.id=p.job_id
      WHERE pin_key=${pinKey} AND expires_at>now()
    `)
    ).rows[0]
    if (existing) {
      await payload.db.commitTransaction(transactionID)
      return {
        id: String(existing.id),
        state: existing.size
          ? 'ready'
          : !existing.live_job || existing.has_error || existing.completed_at
            ? 'failed'
            : 'queued',
      } as const
    }
    const expired = (
      await db.execute(sql`SELECT 1 FROM creator_edit_proxy_jobs WHERE pin_key=${pinKey}`)
    ).rows[0]
    if (expired) throw editConflict('The expired editing copy is awaiting cleanup.')
    const frames = window.end - window.start
    const usage = (
      await db.execute(sql`
      SELECT
        count(*) FILTER (WHERE p.created_at>now()-interval '24 hours') AS global_count,
        count(*) AS retained,
        count(*) FILTER (WHERE size IS NULL AND expires_at>now()
          AND j.id IS NOT NULL AND j.completed_at IS NULL AND NOT coalesce(j.has_error, false))
          AS global_pending,
        count(*) FILTER (WHERE site_id=${actor.siteId} AND owner_id=${actor.memberId}
          AND p.created_at>now()-interval '24 hours') AS owner_count,
        coalesce(sum(frames) FILTER (WHERE site_id=${actor.siteId} AND owner_id=${actor.memberId}
          AND p.created_at>now()-interval '24 hours'), 0) AS owner_frames
      FROM creator_edit_proxy_jobs p LEFT JOIN payload_jobs j ON p.job_id=j.id
    `)
    ).rows[0]
    if (
      !quota.exportJobs ||
      !quota.processingMinutes ||
      Number(usage.global_count) >= 120 ||
      Number(usage.retained) >= 256 ||
      Number(usage.global_pending) >= 8 ||
      Number(usage.owner_count) >= Math.min(quota.exportJobs, 12) ||
      Number(usage.owner_frames) + frames > quota.processingMinutes * 1800
    )
      throw editConflict('The editing-copy processing limit has been reached.')
    const id = randomUUID()
    const job = await queueJobGuarded(payload, {
      task,
      queue: mediaEditQueue,
      input: { proxyId: id },
      req,
    })
    // Expired rows are removed only by cleanup, which also removes their file.
    // A unique key prevents racing a late completion or replacing its storage.
    await db.execute(sql`
      INSERT INTO creator_edit_proxy_jobs(id, site_id, owner_id, pin_key, pin, frames, job_id)
      VALUES(${id},${actor.siteId},${actor.memberId},${pinKey},${JSON.stringify(pin)}::jsonb,${frames},${job.id})
    `)
    await payload.db.commitTransaction(transactionID)
    return { id, state: 'queued' } as const
  } catch (error) {
    await payload.db.rollbackTransaction(transactionID)
    throw error
  }
}

/** The server supplies a pin derived from an owned saved clip, never a client receipt. */
export async function findPrivateEditProxy(payload: Payload, actor: SubmissionActor, pin: Pin) {
  if (pin.site !== actor.siteId || pin.owner !== actor.memberId) throw editNotFound()
  const { rows } = await payload.db.pool.query<{
    id: string
    size: number | null
    live_job: string | null
    has_error: boolean | null
    completed_at: Date | null
  }>(
    `SELECT p.id, p.size, j.id AS live_job, j.has_error, j.completed_at
     FROM creator_edit_proxy_jobs p LEFT JOIN payload_jobs j ON j.id=p.job_id
     WHERE p.pin_key=$1 AND p.site_id=$2 AND p.owner_id=$3 AND p.expires_at>now()`,
    [editHash(pin), actor.siteId, actor.memberId],
  )
  const row = rows[0]
  if (!row) return { id: null, state: 'missing' } as const
  return {
    id: row.id,
    state: row.size
      ? 'ready'
      : !row.live_job || row.has_error || row.completed_at
        ? 'failed'
        : 'queued',
  } as const
}

type Storage = ReturnType<typeof mediaStorage>

async function checkedBytes(storage: Storage, id: string, size: number, checksum: string) {
  if (!Number.isSafeInteger(size) || size < 1 || size > pipMaxInputBytes) throw unavailable()
  // Read one byte beyond the declared size, with a bounded allocation. Neither
  // corrupted storage metadata nor a truncated/overlong object can pass.
  const stream = await storage.open(keyFor(id), 0, size).catch(() => null)
  if (!stream) throw unavailable()
  const reader = stream.getReader()
  const bytes = new Uint8Array(size)
  let offset = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (offset + value.length > size) throw unavailable()
      bytes.set(value, offset)
      offset += value.length
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  if (offset !== size || digest(bytes) !== checksum) throw unavailable()
  return bytes
}

function verifiedDecodeIndex(row: ProxyJob, bytes: Uint8Array) {
  const sealed = row.decode_index
  if (
    !sealed ||
    typeof sealed !== 'object' ||
    !('index' in sealed) ||
    !('seal' in sealed) ||
    !row.checksum
  )
    return null
  const sourceFrames = 'sourceFrames' in sealed ? sealed.sourceFrames : undefined
  if (
    isLongEditProxyMaster(row.pin) &&
    (typeof sourceFrames !== 'number' ||
      !Number.isInteger(sourceFrames) ||
      sourceFrames <= 360 ||
      sourceFrames > longEditProxyMaxFrames ||
      sourceFrames < row.pin.window.end)
  )
    return null
  if (!isLongEditProxyMaster(row.pin) && sourceFrames !== undefined) return null
  if (
    editHash({
      pin: row.pin_key,
      checksum: row.checksum,
      index: sealed.index,
      ...(sourceFrames === undefined ? {} : { sourceFrames }),
    }) !== sealed.seal
  )
    return null
  const index = readEditProxyIndex(sealed.index, bytes, row.pin.window.end - row.pin.window.start)
  return index
    ? { index, sourceFrames: typeof sourceFrames === 'number' ? sourceFrames : undefined }
    : null
}

/** Internal only. Never issue a public asset ID or treat this copy as export input. */
export async function readReadyPrivateEditProxy(
  payload: Payload,
  config: AppConfig,
  actor: SubmissionActor,
  id: string,
  includeIndex = false,
) {
  const row = await activeRow(payload, id)
  if (!row || !row.size || !row.checksum) throw editNotFound()
  await verifyPin(payload, actor, row)
  const bytes = await checkedBytes(mediaStorage(config), row.id, row.size, row.checksum)
  if (!(await activeRow(payload, id))) throw editNotFound()
  await verifyPin(payload, actor, row)
  const proof =
    includeIndex || isLongEditProxyMaster(row.pin) ? verifiedDecodeIndex(row, bytes) : null
  if (isLongEditProxyMaster(row.pin) && !proof) throw unavailable()
  return {
    bytes,
    sourceFrames: proof?.sourceFrames,
    window: row.pin.window,
    checksum: row.checksum,
    index: includeIndex ? (proof?.index ?? null) : null,
  }
}

type ProxyTask = { input: { proxyId: string }; output: { ready: boolean } }
export const creatorEditProxyTask: TaskConfig<ProxyTask> = {
  slug: task,
  label: 'Prepare private video editing copy',
  inputSchema: [{ name: 'proxyId', type: 'text', required: true }],
  outputSchema: [{ name: 'ready', type: 'checkbox', required: true }],
  retries: { attempts: 2, backoff: { delay: 1000, type: 'exponential' } },
  concurrency: () => 'creator.edit-proxy',
  handler: async ({ input, req }) => {
    const payload = req.payload
    const id = input.proxyId
    if (!uuid.test(id)) return { output: { ready: false } }
    const attempt = await tryWithExecutionLock(payload, lockFor(id), async () => {
      const row = await activeRow(payload, id)
      if (!row) return false
      const actor = { siteId: row.site_id, memberId: row.owner_id }
      await verifyPin(payload, actor, row)
      const config = loadConfig()
      const storage = mediaStorage(config)
      if (row.size && row.checksum) {
        await checkedBytes(storage, id, row.size, row.checksum)
        return true
      }
      const signal = req.signal ?? new AbortController().signal
      const rendered = isLongEditProxyMaster(row.pin)
        ? await renderOwnedLongLocalEditWindow(
            payload,
            config,
            actor,
            row.pin.dependency.id,
            await qualifyOwnedLongLocalEditSource(
              payload,
              config,
              actor,
              row.pin.dependency.id,
              signal,
            ),
            row.pin.window,
            signal,
          )
        : await renderPrivateEditProxyWindow(payload, config, actor, row.pin, signal)
      const { bytes, receipt } = rendered
      if ('key' in receipt && receipt.key !== row.pin_key) throw unavailable()
      const witness = 'sourceFrames' in rendered ? { sourceFrames: rendered.sourceFrames } : {}
      // A retry of an interrupted publication overwrites the same PRIVATE
      // object. A reader cannot see it unless the verified receipt commits.
      req.signal?.throwIfAborted()
      await storage.put(keyFor(id), bytes, 'video/mp4')
      await checkedBytes(storage, id, receipt.size, receipt.checksum)
      await verifyPin(payload, actor, row)
      req.signal?.throwIfAborted()
      if (!readEditProxyIndex(receipt.index, bytes, receipt.frames)) throw unavailable()
      const sealed = {
        index: receipt.index,
        ...witness,
        seal: editHash({
          pin: row.pin_key,
          checksum: receipt.checksum,
          index: receipt.index,
          ...witness,
        }),
      }
      const result = await payload.db.pool.query(
        'UPDATE creator_edit_proxy_jobs SET size=$2, checksum=$3, decode_index=$4::jsonb WHERE id=$1 AND expires_at>now() AND size IS NULL',
        [id, receipt.size, receipt.checksum, JSON.stringify(sealed)],
      )
      return result.rowCount === 1
    })
    if (!attempt.acquired) throw unavailable()
    return { output: { ready: attempt.value } }
  },
}

/** Expired rows retain the sole pointer to any interrupted write until cleanup succeeds. */
export async function cleanupExpiredEditProxies(payload: Payload, config: AppConfig) {
  await cleanupExpiredLongEditSourceReceipts(payload)
  const { rows } = await payload.db.pool.query<{ id: string }>(
    'SELECT id FROM creator_edit_proxy_jobs WHERE expires_at<=now() ORDER BY expires_at LIMIT 12',
  )
  const storage = mediaStorage(config)
  for (const { id } of rows) {
    await tryWithExecutionLock(payload, lockFor(id), async () => {
      await storage.remove(keyFor(id))
      await payload.db.pool.query(
        'DELETE FROM creator_edit_proxy_jobs WHERE id=$1 AND expires_at<=now()',
        [id],
      )
    })
  }
}

// A process terminated after writing the private object can leave Payload's
// processing flag stuck. Recover only this task, at most once per receipt, and
// only when its actual DB-backed work lock is free.
export async function recoverInterruptedEditProxies(payload: Payload) {
  const { rows } = await payload.db.pool.query<{ id: string }>(`
    SELECT p.id FROM creator_edit_proxy_jobs p JOIN payload_jobs j ON j.id=p.job_id
    WHERE p.size IS NULL AND p.expires_at>now() AND j.task_slug='creator-edit-proxy'
      AND j.processing AND j.updated_at<now()-interval '5 minutes'
    ORDER BY j.updated_at LIMIT 8
  `)
  for (const { id } of rows) {
    await tryWithExecutionLock(payload, lockFor(id), async () => {
      await payload.db.pool.query(
        `
        WITH stale AS (
          UPDATE payload_jobs j SET processing=false, has_error=p.recovered, updated_at=now()
          FROM creator_edit_proxy_jobs p
          WHERE p.id=$1 AND p.size IS NULL AND p.expires_at>now()
            AND j.id=p.job_id AND j.task_slug='creator-edit-proxy'
            AND j.processing AND j.updated_at<now()-interval '5 minutes'
          RETURNING p.id
        )
        UPDATE creator_edit_proxy_jobs p SET recovered=true FROM stale s WHERE p.id=s.id
      `,
        [id],
      )
    })
  }
}
