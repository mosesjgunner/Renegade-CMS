import { createHash, createHmac, randomUUID } from 'node:crypto'
import { createLocalReq, type Payload } from 'payload'
import { sql } from '@payloadcms/db-postgres'
import { z } from 'zod'
import { APP_PROTOCOL, canonicalAppJSON, type AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { appNativePool, checkNativeActor, resolveNativeApp } from './native-authority'
import {
  currentStaffGrant,
  effectiveStaffJobActions,
  eligibleStaff,
} from './native-staff-dashboard'
import { loadConfig } from '../core/config'
import { transactionPayload } from '../core/transaction-payload'
import { assertMediaPermission, MediaWorkflowError } from '../media/workflow'
import { standardRecipes, recipeFingerprint } from '../media/variants'
import { requireEdit, ownedEditSource } from '../creator-studio/media-edit-projects'
import { jobsRunLockKey } from '../operations/job-runner'
import { jobsQueueCap } from '../operations/job-admission'
import { cancelPayloadJob, requeuePayloadJobUnderLock } from '../operations/job-actions'

const uuid = z.string().uuid()
const revision = z.number().int().positive()
const Base = { specRevision: revision, permissionRevision: revision }
const Input = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('list'),
    specRevision: revision,
    permissionRevision: revision.optional(),
    after: uuid.optional(),
  }),
  z.strictObject({
    ...Base,
    action: z.literal('decide'),
    jobId: uuid,
    decision: z.enum(['retry', 'cancel']),
    reviewDigest: z.string().regex(/^[a-f0-9]{64}$/),
    idempotencyKey: uuid,
  }),
])
const Variant = z.strictObject({
  mediaAssetId: uuid,
  idempotencyKey: z.string().min(1).max(2000),
  recipeKeys: z.array(z.string()).min(1).max(50),
  force: z.boolean().optional(),
  mediaJobId: z.null().optional(),
})
const Peaks = z.strictObject({
  mediaAssetId: uuid,
  idempotencyKey: z.string().min(1).max(256),
  creatorSite: uuid,
  creatorMember: uuid,
})
type Row = {
  id: string
  task: string
  queue: string
  input: unknown
  processing: boolean
  has_error: boolean
  cancelled: boolean
  completed_at: string | null
  total_tried: number
  asset_id: string
  title: string
  checksum: string
  owner_id: string | null
  kind: string
  retention_mode: string
  processing_state: string
  snapshot: string
}
const columns = sql`j.id,j.task_slug::text AS task,j.queue,j.input,j.processing,j.has_error,
 COALESCE(j.error->>'cancelled'='true',false) AS cancelled,j.completed_at,j.total_tried::int,
 a.id AS asset_id,a.title,a.checksum,a.owner_id,a.kind,a.retention_mode,a.processing_state,
 encode(sha256(convert_to(to_jsonb(j)::text,'UTF8')),'hex') AS snapshot`

/** Scope only explicitly known local asset jobs. Staff mobile cannot execute
 * arbitrary tasks; existing worker remains the only execution entry point. */
export async function nativeStaffJobActions(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding & { deviceId: string },
  access: string,
  raw: unknown,
): Promise<{ status: number; data?: unknown }> {
  const parsed = Input.safeParse(raw)
  if (!parsed.success) return { status: 400 }
  const input = parsed.data
  if (
    spec.audience !== 'staff' ||
    actor.audience !== 'staff' ||
    spec.revision !== input.specRevision ||
    !spec.features.includes('job-actions') ||
    !/^[A-Za-z0-9_-]{43}$/.test(access) ||
    !(await checkNativeActor(payload, spec, actor))
  )
    return { status: 404 }
  const transactionID = await payload.db.beginTransaction()
  if (!transactionID) return { status: 503 }
  const db = (
    payload.db as unknown as {
      sessions: Record<string, { db: { execute: (q: unknown) => Promise<{ rows: unknown[] }> } }>
    }
  ).sessions[transactionID].db
  const req = await createLocalReq(
    { user: { id: actor.actorId, collection: 'users' } as never },
    payload,
  )
  req.transactionID = transactionID
  const tx = transactionPayload(payload, req)
  const reject = async (status: number) => {
    await payload.db.rollbackTransaction(transactionID)
    return { status }
  }
  try {
    const device = (
      await db.execute(sql`SELECT u.member_id FROM app_builder_native_devices d
      JOIN app_builder_apps app ON app.site_id=d.site_id AND app.app_id=d.app_id
      JOIN admin_sessions s ON s.id=d.session_id AND s.user_id=d.actor_id
      JOIN users u ON u.id=d.actor_id JOIN sites site ON site.id=d.site_id
      JOIN app_builder_domain_proofs p ON p.site_id=d.site_id AND p.origin=d.origin
      WHERE d.id=${actor.deviceId}::uuid AND d.actor_id=${actor.actorId}::uuid AND d.session_id=${actor.sessionId}::uuid
      AND d.site_id=${spec.siteId}::uuid AND d.app_id=${spec.appId}::uuid AND d.revision=${spec.revision} AND d.origin=${spec.origin}
      AND d.audience='staff' AND d.access_hash=${createHash('sha256').update(access, 'ascii').digest('hex')} AND d.access_expires_at>clock_timestamp()
      AND d.refresh_expires_at>clock_timestamp() AND d.revoked_at IS NULL AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
      AND app.latest_revision=d.revision AND site.lifecycle='active' AND p.verified_until>clock_timestamp()
      AND u.role IN ('owner','administrator','staff') FOR UPDATE OF d FOR SHARE OF app,s,u,site,p`)
    ).rows[0] as { member_id: string | null } | undefined
    if (!device) return await reject(404)
    if (device.member_id) {
      await db.execute(sql`SELECT id FROM members WHERE id=${device.member_id}::uuid FOR SHARE`)
      await db.execute(
        sql`SELECT id FROM member_site_roles WHERE site_id=${spec.siteId}::uuid AND member_id=${device.member_id}::uuid FOR SHARE`,
      )
    }
    const user = await eligibleStaff(tx, spec, actor.actorId)
    if (!user) return await reject(404)
    await assertMediaPermission(
      tx,
      user as never,
      { kind: 'site', siteId: spec.siteId },
      'content.edit',
    )
    const grant = await currentStaffGrant(appNativePool(payload), spec, actor.actorId)
    const actions = effectiveStaffJobActions(grant, spec)
    if (
      !grant ||
      !actions.includes('read') ||
      (input.action === 'decide' && !actions.includes(input.decision))
    )
      return await reject(404)
    if (input.permissionRevision !== undefined && grant.revision !== input.permissionRevision)
      return await reject(409)
    const envelope = {
      protocol: APP_PROTOCOL,
      audience: 'staff' as const,
      siteId: spec.siteId,
      appId: spec.appId,
      specRevision: spec.revision,
      permissionRevision: grant.revision,
    }
    const hmac = (v: unknown) =>
      createHmac('sha256', loadConfig().payloadSecret).update(canonicalAppJSON(v)).digest('hex')
    const scope = [
      spec.siteId,
      spec.appId,
      spec.origin,
      spec.revision,
      grant.revision,
      actor.actorId,
      actor.deviceId,
      actor.sessionId,
    ]
    const current = async () => {
      const app = await resolveNativeApp(payload, new URL(spec.origin).host, 'staff', spec.appId)
      const valid = await db.execute(
        sql`SELECT id FROM app_builder_native_devices WHERE id=${actor.deviceId}::uuid AND access_expires_at>clock_timestamp() AND revoked_at IS NULL`,
      )
      return (
        app?.revision === spec.revision &&
        app.origin === spec.origin &&
        valid.rows.length === 1 &&
        (await checkNativeActor(payload, spec, actor))
      )
    }
    const filter = sql`a.site_id=${spec.siteId}::uuid AND a.retention_mode NOT IN ('tombstone','archive') AND a.processing_state='ready'
      AND ((j.task_slug::text='media-variant-generate' AND j.queue='media' AND j.input->>'mediaJobId' IS NULL)
        OR (j.task_slug::text='media-peaks' AND j.queue='media-heavy' AND j.input->>'creatorSite'=${spec.siteId}
        AND j.input->>'creatorMember'=${device.member_id ?? ''}))`
    const valid = async (row: Row) => {
      if (!row || !payload.config.jobs?.tasks?.some((t) => t.slug === row.task)) return false
      const asset = await tx
        .findByID({
          collection: 'media-assets',
          id: row.asset_id,
          user,
          depth: 0,
          overrideAccess: false,
        })
        .catch(() => null)
      if (!asset || asset.checksum !== row.checksum) return false
      if (row.task === 'media-variant-generate') {
        const v = Variant.safeParse(row.input)
        if (!v.success || v.data.mediaAssetId !== row.asset_id || row.kind !== 'image') return false
        const keys = [...new Set(v.data.recipeKeys)].sort()
        if (
          keys.length !== v.data.recipeKeys.length ||
          keys.some((k) => !Object.prototype.hasOwnProperty.call(standardRecipes, k))
        )
          return false
        return (
          v.data.idempotencyKey ===
          'variants:' +
            row.asset_id +
            ':' +
            row.checksum +
            ':' +
            keys.map((k) => recipeFingerprint(standardRecipes[k]!)).join(',')
        )
      }
      const v = Peaks.safeParse(row.input)
      if (
        !v.success ||
        !['audio', 'video'].includes(row.kind) ||
        !(Number(asset.durationSeconds) > 0 && Number(asset.durationSeconds) <= 120) ||
        !device.member_id ||
        v.data.creatorMember !== device.member_id ||
        v.data.creatorSite !== spec.siteId ||
        v.data.mediaAssetId !== row.asset_id ||
        v.data.idempotencyKey !== 'creator-waveform:' + row.asset_id + ':' + row.checksum
      )
        return false
      try {
        const actorScope = { siteId: spec.siteId, memberId: device.member_id }
        await requireEdit(tx, actorScope)
        await ownedEditSource(tx, actorScope, row.asset_id)
        return true
      } catch {
        return false
      }
    }
    const decisionFor = (row: Row) => {
      if (row.completed_at || row.processing) return []
      if (row.has_error) return row.cancelled ? [] : actions.includes('retry') ? ['retry'] : []
      return actions.includes('cancel') ? ['cancel'] : []
    }
    const reviewDigest = (row: Row, decision: string) =>
      hmac([
        'staff-job-review-v1',
        scope,
        row.id,
        row.snapshot,
        row.asset_id,
        row.title,
        row.checksum,
        decision,
      ])
    const dto = (row: Row) => ({
      id: row.id,
      asset: { id: row.asset_id, title: row.title },
      task: row.task === 'media-variant-generate' ? 'Image variants' : 'Waveform peaks',
      state: row.completed_at
        ? 'completed'
        : row.processing
          ? 'running'
          : row.cancelled
            ? 'cancelled'
            : row.has_error
              ? 'failed'
              : 'queued',
      attempts: row.total_tried,
      decisions: decisionFor(row).map((decision) => ({
        decision,
        reviewDigest: reviewDigest(row, decision),
      })),
    })
    if (input.action === 'list') {
      const rows = (
        await db.execute(sql`SELECT ${columns} FROM payload_jobs j JOIN media_assets a ON a.id::text=j.input->>'mediaAssetId'
        WHERE ${filter} AND j.completed_at IS NULL AND (${input.after ?? null}::uuid IS NULL OR j.id>${input.after ?? null}::uuid)
        ORDER BY j.id LIMIT 21`)
      ).rows as Row[]
      const jobs = []
      for (const row of rows.slice(0, 20)) if (await valid(row)) jobs.push(dto(row))
      if (!(await current())) return await reject(404)
      await payload.db.commitTransaction(transactionID)
      return {
        status: 200,
        data: { ...envelope, jobs, nextCursor: rows.length > 20 ? rows[19].id : null },
      }
    }
    const load = async (lock: boolean) => {
      const found =
        await db.execute(sql`SELECT ${columns} FROM payload_jobs j JOIN media_assets a ON a.id::text=j.input->>'mediaAssetId'
        WHERE ${filter} AND j.id=${input.jobId}::uuid ${lock ? sql`FOR UPDATE OF j FOR SHARE OF a` : sql``}`)
      return found.rows[0] as Row | undefined
    }
    const initial = await load(false)
    if (!initial || !(await valid(initial))) return await reject(404)
    const digest = hmac(['staff-job-decision-v1', scope, input])
    const prior = (
      await db.execute(
        sql`SELECT request_digest,result FROM app_builder_staff_job_audit WHERE device_id=${actor.deviceId}::uuid AND idempotency_key=${input.idempotencyKey}::uuid`,
      )
    ).rows[0] as { request_digest: string; result: unknown } | undefined
    if (prior) {
      if (prior.request_digest !== digest) return await reject(409)
      if (!(await current())) return await reject(404)
      await payload.db.commitTransaction(transactionID)
      return { status: 200, data: prior.result }
    }
    const locked = (
      await db.execute(
        sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${jobsRunLockKey(initial.queue)},0)) AS acquired`,
      )
    ).rows[0] as { acquired: boolean }
    if (!locked.acquired) return await reject(409)
    const row = await load(true)
    if (!row || row.queue !== initial.queue || !(await valid(row))) return await reject(404)
    if (
      !decisionFor(row).includes(input.decision) ||
      input.reviewDigest !== reviewDigest(row, input.decision)
    )
      return await reject(409)
    const counts = (
      await db.execute(sql`SELECT count(*) FILTER(WHERE device_id=${actor.deviceId}::uuid)::int AS device,
      count(*) FILTER(WHERE site_id=${spec.siteId}::uuid AND job_id=${row.id}::uuid AND action='retry' AND created_at>clock_timestamp()-interval '24 hours')::int AS retries FROM app_builder_staff_job_audit
      WHERE device_id=${actor.deviceId}::uuid OR (site_id=${spec.siteId}::uuid AND job_id=${row.id}::uuid)`)
    ).rows[0] as { device: number; retries: number }
    if (counts.device >= 1000 || (input.decision === 'retry' && counts.retries >= 3))
      return await reject(429)
    if (input.decision === 'retry') {
      const admitted = (
        await db.execute(
          sql`SELECT count(*)::int AS count FROM payload_jobs WHERE queue=${row.queue} AND completed_at IS NULL AND has_error IS NOT TRUE`,
        )
      ).rows[0] as { count: number }
      if (admitted.count >= jobsQueueCap(row.queue)) return await reject(429)
    }
    if (!(await current())) return await reject(404)
    const outcome =
      input.decision === 'cancel'
        ? await cancelPayloadJob(tx, row.id, actor.actorId, { queuedTransaction: true })
        : await requeuePayloadJobUnderLock(tx, row.id, actor.actorId, { queuedTransaction: true })
    if (!outcome.ok) return await reject(outcome.status)
    const actual = await load(true)
    if (
      !actual ||
      actual.processing ||
      actual.completed_at ||
      (input.decision === 'cancel'
        ? !actual.cancelled || !actual.has_error
        : actual.has_error || actual.total_tried !== 0) ||
      !(await current())
    )
      return await reject(409)
    const auditId = randomUUID()
    const data = {
      ...envelope,
      id: row.id,
      assetId: row.asset_id,
      decision: input.decision,
      state: input.decision === 'cancel' ? 'cancelled' : 'queued',
      auditId,
    }
    await db.execute(sql`INSERT INTO app_builder_staff_job_audit(id,device_id,idempotency_key,actor_id,site_id,app_id,spec_revision,permission_revision,job_id,media_asset_id,task,action,request_digest,result)
      VALUES(${auditId}::uuid,${actor.deviceId}::uuid,${input.idempotencyKey}::uuid,${actor.actorId}::uuid,${spec.siteId}::uuid,${spec.appId}::uuid,${spec.revision},${grant.revision},${row.id}::uuid,${row.asset_id}::uuid,${row.task},${input.decision},${digest},${JSON.stringify(data)}::jsonb)`)
    await payload.db.commitTransaction(transactionID)
    return { status: 200, data }
  } catch (e) {
    await payload.db.rollbackTransaction(transactionID)
    if (e instanceof MediaWorkflowError)
      return { status: [403, 404].includes(e.status) ? 404 : e.status }
    throw e
  }
}
