import { createHash, createHmac } from 'node:crypto'
import { createLocalReq, type Payload } from 'payload'
import { sql } from '@payloadcms/db-postgres'
import { z } from 'zod'
import { APP_PROTOCOL, canonicalAppJSON, type AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { appNativePool, checkNativeActor, resolveNativeApp } from './native-authority'
import {
  currentStaffGrant,
  effectiveStaffMediaUpload,
  eligibleStaff,
} from './native-staff-dashboard'
import { loadConfig } from '../core/config'
import { transactionPayload } from '../core/transaction-payload'
import { assertMediaPermission, MediaWorkflowError } from '../media/workflow'
import {
  createUploadSession,
  readUploadSession,
  writeUploadChunkUnderLock,
  finalizeUploadSessionUnderLock,
  cancelUploadSessionUnderLock,
} from '../media/upload-sessions'
import {
  sha256,
  uploadChunkLimit,
  uploadSessionLock,
  withUploadAdmission,
} from '../media/upload-staging'

const uuid = z.string().uuid()
const sha = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const Base = {
  specRevision: z.number().int().positive(),
  permissionRevision: z.number().int().positive(),
}
const Input = z.discriminatedUnion('action', [
  z.strictObject({
    ...Base,
    action: z.literal('create'),
    idempotencyKey: uuid,
    filename: z.string().trim().min(1).max(255),
    title: z.string().trim().min(1).max(180),
    altText: z.string().max(500).optional(),
    caption: z.string().max(1000).optional(),
    size: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    checksum: sha,
  }),
  z.strictObject({
    specRevision: Base.specRevision,
    permissionRevision: Base.permissionRevision.optional(),
    action: z.literal('list'),
  }),
  z.strictObject({ ...Base, action: z.literal('status'), uploadId: uuid }),
  z.strictObject({
    ...Base,
    action: z.literal('chunk'),
    uploadId: uuid,
    idempotencyKey: z.string().max(100),
    index: z.number().int().nonnegative().max(2147483647),
    start: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    total: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    checksum: sha,
  }),
  z.strictObject({
    ...Base,
    action: z.literal('finalize'),
    uploadId: uuid,
    idempotencyKey: z.string().max(100),
  }),
  z.strictObject({
    ...Base,
    action: z.literal('cancel'),
    uploadId: uuid,
    idempotencyKey: z.string().max(100),
  }),
])

/** An independent native permission for the original canonical staff upload
 * engine. No direct storage URL, machine token, arbitrary owner or session ID. */
export async function nativeStaffUpload(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding & { deviceId: string },
  access: string,
  raw: unknown,
  bytes?: Uint8Array,
): Promise<{ status: number; data?: unknown }> {
  const parsed = Input.safeParse(raw)
  if (!parsed.success) return { status: 400 }
  const input = parsed.data
  if (
    spec.audience !== 'staff' ||
    actor.audience !== 'staff' ||
    spec.revision !== input.specRevision ||
    !spec.features.includes('media-upload') ||
    !/^[A-Za-z0-9_-]{43}$/.test(access) ||
    !(await checkNativeActor(payload, spec, actor))
  )
    return { status: 404 }
  if (
    input.action === 'chunk' &&
    (!bytes ||
      bytes.byteLength < 1 ||
      bytes.byteLength > uploadChunkLimit ||
      sha256(bytes) !== input.checksum ||
      input.idempotencyKey !== input.uploadId + ':' + input.index)
  )
    return { status: 400 }
  if (
    (input.action === 'finalize' || input.action === 'cancel') &&
    input.idempotencyKey !== input.uploadId + ':' + input.action
  )
    return { status: 400 }
  const mutate = input.action !== 'status' && input.action !== 'list'
  const run = async () => {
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
    const config = loadConfig()
    const maxUploadBytes = Math.min(config.storage.maxUploadBytes, uploadChunkLimit * 512)
    try {
      const device = (
        await db.execute(sql`SELECT u.member_id FROM app_builder_native_devices d
        JOIN app_builder_apps a ON a.site_id=d.site_id AND a.app_id=d.app_id
        JOIN admin_sessions s ON s.id=d.session_id AND s.user_id=d.actor_id
        JOIN users u ON u.id=d.actor_id JOIN members m ON m.id=u.member_id
        JOIN sites site ON site.id=d.site_id JOIN app_builder_domain_proofs p ON p.site_id=d.site_id AND p.origin=d.origin
        WHERE d.id=${actor.deviceId}::uuid AND d.actor_id=${actor.actorId}::uuid AND d.session_id=${actor.sessionId}::uuid
        AND d.site_id=${spec.siteId}::uuid AND d.app_id=${spec.appId}::uuid AND d.revision=${spec.revision} AND d.origin=${spec.origin}
        AND d.audience='staff' AND d.access_hash=${createHash('sha256').update(access, 'ascii').digest('hex')} AND d.access_expires_at>clock_timestamp()
        AND d.refresh_expires_at>clock_timestamp() AND d.revoked_at IS NULL AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
        AND a.latest_revision=d.revision AND site.lifecycle='active' AND p.verified_until>clock_timestamp()
        AND u.role IN ('owner','administrator','staff') AND m.status='active' FOR UPDATE OF d FOR SHARE OF a,s,u,m,site,p`)
      ).rows[0] as { member_id: string } | undefined
      if (!device) return await reject(404)
      await db.execute(
        sql`SELECT id FROM member_site_roles WHERE site_id=${spec.siteId}::uuid AND member_id=${device.member_id}::uuid FOR SHARE`,
      )
      const user = await eligibleStaff(tx, spec, actor.actorId)
      if (!user) return await reject(404)
      // The linked, locked member is the canonical owner; never create one from mobile input.
      const memberId = typeof user.member === 'string' ? user.member : String(user.member?.id ?? '')
      if (memberId !== device.member_id) return await reject(404)
      await assertMediaPermission(
        tx,
        user as never,
        { kind: 'site', siteId: spec.siteId },
        'content.edit',
      )
      const grant = await currentStaffGrant(appNativePool(payload), spec, actor.actorId)
      if (!grant || !effectiveStaffMediaUpload(grant, spec)) return await reject(404)
      if (input.permissionRevision !== undefined && input.permissionRevision !== grant.revision)
        return await reject(409)
      const envelope = {
        protocol: APP_PROTOCOL,
        audience: 'staff' as const,
        siteId: spec.siteId,
        appId: spec.appId,
        specRevision: spec.revision,
        permissionRevision: grant.revision,
      }
      const current = async () => {
        const a = await resolveNativeApp(payload, new URL(spec.origin).host, 'staff', spec.appId)
        const deviceNow = await db.execute(
          sql`SELECT id FROM app_builder_native_devices WHERE id=${actor.deviceId}::uuid AND access_expires_at>clock_timestamp() AND refresh_expires_at>clock_timestamp() AND revoked_at IS NULL`,
        )
        return (
          a?.revision === spec.revision &&
          a.origin === spec.origin &&
          deviceNow.rows.length === 1 &&
          (await checkNativeActor(payload, spec, actor))
        )
      }
      const bindingScope = sql`b.device_id=${actor.deviceId}::uuid AND b.actor_id=${actor.actorId}::uuid AND b.member_id=${device.member_id}::uuid
        AND b.session_id=${actor.sessionId}::uuid AND b.site_id=${spec.siteId}::uuid AND b.app_id=${spec.appId}::uuid
        AND b.spec_revision=${spec.revision} AND b.permission_revision=${grant.revision} AND b.origin=${spec.origin}
        AND u.site_id=b.site_id AND u.owner_id=b.member_id AND u.expected_checksum=b.expected_sha AND u.expected_size=b.expected_size
        AND u.creator_key IS NULL`
      const status = async (id: string, store: Payload = tx) => {
        const session = await readUploadSession(store, user as never, id)
        return {
          id: session.id,
          state: session.state,
          chunkSize: session.chunkSize,
          expectedSize: session.expectedSize,
          receivedBytes: session.receivedBytes,
          receivedChunks: session.receivedChunks,
          expiresAt: session.expiresAt,
          ...(session.assetId ? { assetId: session.assetId } : {}),
          ...(session.state === 'failed'
            ? { failureReason: 'Upload finalization failed. Review the original and retry.' }
            : {}),
        }
      }
      const finish = async (data: unknown) => {
        if (!(await current())) return await reject(404)
        await payload.db.commitTransaction(transactionID)
        return { status: 200, data }
      }
      if (input.action === 'list') {
        const rows = (
          await db.execute(sql`SELECT b.upload_id,u.filename,b.expected_size,b.expected_sha,u.state
          FROM app_builder_staff_upload_bindings b JOIN media_upload_sessions u ON u.id=b.upload_id
          WHERE ${bindingScope} AND u.state IN ('open','failed','finalizing') AND u.expires_at>clock_timestamp()
          ORDER BY b.created_at DESC LIMIT 10`)
        ).rows
        return await finish({ ...envelope, maxUploadBytes, uploads: rows })
      }
      if (input.action === 'create') {
        if (input.size > maxUploadBytes) return await reject(413)
        const digest = createHmac('sha256', config.payloadSecret)
          .update(
            canonicalAppJSON([
              'staff-upload-create-v1',
              spec.siteId,
              spec.appId,
              spec.origin,
              spec.revision,
              grant.revision,
              actor.actorId,
              actor.deviceId,
              input,
            ]),
          )
          .digest('hex')
        const prior = (
          await db.execute(sql`SELECT upload_id,request_digest,permission_revision FROM app_builder_staff_upload_bindings
          WHERE device_id=${actor.deviceId}::uuid AND idempotency_key=${input.idempotencyKey}::uuid`)
        ).rows[0] as
          | { upload_id: string; request_digest: string; permission_revision: number }
          | undefined
        if (prior) {
          if (prior.request_digest !== digest || prior.permission_revision !== grant.revision)
            return await reject(409)
          const found =
            await db.execute(sql`SELECT b.upload_id FROM app_builder_staff_upload_bindings b JOIN media_upload_sessions u ON u.id=b.upload_id
          WHERE ${bindingScope} AND b.upload_id=${prior.upload_id}::uuid`)
          if (found.rows.length !== 1) return await reject(404)
          return await finish({ ...envelope, session: await status(prior.upload_id) })
        }
        await db.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${'native-media-admission:' + spec.siteId},0))`,
        )
        const count = (
          await db.execute(sql`SELECT count(*) FILTER(WHERE b.device_id=${actor.deviceId}::uuid)::int AS device,count(*)::int AS site
          FROM app_builder_staff_upload_bindings b JOIN media_upload_sessions u ON u.id=b.upload_id
          WHERE b.site_id=${spec.siteId}::uuid AND u.state IN ('open','failed','finalizing') AND u.expires_at>clock_timestamp()`)
        ).rows[0] as { device: number; site: number }
        if (count.device >= 3 || count.site >= 10) return await reject(429)
        const session = await createUploadSession(tx, config, {
          user: user as never,
          scope: { kind: 'site', siteId: spec.siteId },
          filename: input.filename,
          title: input.title,
          altText: input.altText,
          caption: input.caption,
          size: input.size,
          checksum: input.checksum,
        })
        await db.execute(sql`INSERT INTO app_builder_staff_upload_bindings(upload_id,device_id,actor_id,member_id,session_id,site_id,app_id,origin,spec_revision,permission_revision,idempotency_key,request_digest,expected_sha,expected_size)
          VALUES(${session.id}::uuid,${actor.deviceId}::uuid,${actor.actorId}::uuid,${device.member_id}::uuid,${actor.sessionId}::uuid,${spec.siteId}::uuid,${spec.appId}::uuid,${spec.origin},${spec.revision},${grant.revision},${input.idempotencyKey}::uuid,${digest},${input.checksum},${input.size})`)
        return await finish({ ...envelope, session: await status(session.id) })
      }
      const permitted =
        await db.execute(sql`SELECT b.upload_id FROM app_builder_staff_upload_bindings b JOIN media_upload_sessions u ON u.id=b.upload_id
        WHERE ${bindingScope} AND b.upload_id=${input.uploadId}::uuid FOR SHARE OF b`)
      if (permitted.rows.length !== 1) return await reject(404)
      await db.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${uploadSessionLock(input.uploadId)},0))`,
      )
      const stillBound =
        await db.execute(sql`SELECT b.upload_id FROM app_builder_staff_upload_bindings b JOIN media_upload_sessions u ON u.id=b.upload_id
        WHERE ${bindingScope} AND b.upload_id=${input.uploadId}::uuid`)
      if (stillBound.rows.length !== 1 || !(await current())) return await reject(404)
      if (input.action === 'status')
        return await finish({ ...envelope, session: await status(input.uploadId) })
      if (input.action === 'chunk') {
        const progress = await writeUploadChunkUnderLock(
          tx,
          config,
          user as never,
          input.uploadId,
          input.index,
          input.start,
          input.total,
          bytes!,
        )
        return await finish({ ...envelope, session: await status(input.uploadId), progress })
      }
      // Filesystem and canonical media object lifecycle own their commits. Hold
      // the exact native permission and canonical upload advisory lock, but do
      // not acquire a conflicting upload-session row lock on this connection.
      if (input.action === 'finalize') {
        const asset = await finalizeUploadSessionUnderLock(
          payload,
          config,
          user as never,
          input.uploadId,
        )
        const session = await status(input.uploadId, payload)
        if (session.assetId !== asset.id || session.state !== 'completed') return await reject(409)
        await payload.db.commitTransaction(transactionID)
        return { status: 200, data: { ...envelope, session, asset: { id: asset.id } } }
      }
      await cancelUploadSessionUnderLock(payload, config, user as never, input.uploadId)
      const session = await status(input.uploadId, payload)
      await payload.db.commitTransaction(transactionID)
      return { status: 200, data: { ...envelope, session } }
    } catch (e) {
      await payload.db.rollbackTransaction(transactionID)
      if (e instanceof MediaWorkflowError)
        return { status: [403, 404].includes(e.status) ? 404 : e.status }
      throw e
    }
  }
  try {
    return mutate ? await withUploadAdmission(run) : await run()
  } catch (e) {
    if (e instanceof MediaWorkflowError)
      return { status: [403, 404].includes(e.status) ? 404 : e.status }
    throw e
  }
}
