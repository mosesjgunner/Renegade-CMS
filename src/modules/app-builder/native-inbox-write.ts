import { createHash, createHmac } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'
import { z } from 'zod'
import { canonicalAppJSON, type AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { nativeInboxAuthority, nativeInboxNotice } from './native-inbox'
import { transactionPayload } from '../core/transaction-payload'
import { loadConfig } from '../core/config'
import { markMemberNotificationsRead } from '../community/service'

const Input = z.strictObject({
  idempotencyKey: z.string().uuid(),
  specRevision: z.number().int().positive(),
  notificationId: z.string().uuid(),
})
const tokenHash = (token: string) => createHash('sha256').update(token, 'ascii').digest('hex')

/** A bounded, single-owned canonical notice mutation. Never create a second inbox
 * or return a stale receipt after the device or notice loses access. */
export async function markNativeInboxRead(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding & { deviceId: string },
  access: string,
  raw: unknown,
) {
  const parsed = Input.safeParse(raw)
  if (!parsed.success) return { status: 400 }
  const input = parsed.data
  if (
    input.specRevision !== spec.revision ||
    !/^[A-Za-z0-9_-]{43}$/.test(access) ||
    !(await nativeInboxAuthority(payload, spec, actor))
  )
    return { status: 404 }
  const txId = await payload.db.beginTransaction()
  if (!txId) return { status: 503 }
  const req = await createLocalReq({}, payload)
  req.transactionID = txId
  const db = (
    payload.db as unknown as {
      sessions: Record<string, { db: { execute: (q: unknown) => Promise<{ rows: unknown[] }> } }>
    }
  ).sessions[txId].db
  const tx = transactionPayload(payload, req)
  const rollback = async (status: number) => {
    await payload.db.rollbackTransaction(txId)
    return { status }
  }
  try {
    const valid =
      await db.execute(sql`SELECT d.id FROM app_builder_native_devices d JOIN app_builder_apps a ON a.site_id=d.site_id AND a.app_id=d.app_id
      JOIN member_sessions s ON s.id=d.session_id AND s.member_id=d.actor_id
      JOIN members m ON m.id=d.actor_id JOIN member_site_roles r ON r.site_id=d.site_id AND r.member_id=d.actor_id
      JOIN app_builder_domain_proofs p ON p.site_id=d.site_id AND p.origin=d.origin
      WHERE d.id=${actor.deviceId}::uuid AND d.site_id=${spec.siteId}::uuid AND d.app_id=${spec.appId}::uuid AND d.revision=${spec.revision} AND a.latest_revision=d.revision AND d.origin=${spec.origin} AND d.audience='reader'
      AND d.actor_id=${actor.actorId}::uuid AND d.session_id=${actor.sessionId}::uuid AND d.access_hash=${tokenHash(access)} AND d.access_expires_at>clock_timestamp()
      AND d.refresh_expires_at>clock_timestamp() AND d.revoked_at IS NULL AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND m.status IN ('active','restricted')
      AND m.deletion_requested_at IS NULL AND p.verified_until>clock_timestamp() FOR UPDATE OF d FOR SHARE OF a,s,m,r,p`)
    if (valid.rows.length !== 1 || !(await nativeInboxAuthority(tx, spec, actor)))
      return await rollback(404)
    const digest = createHmac('sha256', loadConfig().payloadSecret)
      .update(
        canonicalAppJSON([
          'native-mark-read-v1',
          spec.siteId,
          spec.appId,
          spec.revision,
          spec.origin,
          actor.actorId,
          actor.deviceId,
          input,
        ]),
      )
      .digest('hex')
    // Lock the canonical row across devices before inspecting or changing read status.
    const owned =
      await db.execute(sql`SELECT n.id FROM notifications n JOIN activity_events e ON e.id=n.activity_event_id
      WHERE n.id=${input.notificationId}::uuid AND n.recipient_member_id=${actor.actorId}::uuid
      AND e.site_id=${spec.siteId}::uuid FOR UPDATE OF n`)
    if (
      owned.rows.length !== 1 ||
      !(await nativeInboxNotice(tx, spec, actor, input.notificationId))
    )
      return await rollback(404)
    const prior = await db.execute(
      sql`SELECT digest,marked FROM app_builder_inbox_read_receipts WHERE device_id=${actor.deviceId}::uuid AND idempotency_key=${input.idempotencyKey}::uuid`,
    )
    const saved = prior.rows[0] as { digest: string; marked: number } | undefined
    if (saved) {
      if (saved.digest !== digest) return await rollback(409)
      await payload.db.commitTransaction(txId)
      return {
        status: 200,
        receipt: { id: input.notificationId, read: true, marked: saved.marked, replayed: true },
      }
    }
    const count = await db.execute(
      sql`SELECT count(*)::int AS count FROM app_builder_inbox_read_receipts WHERE device_id=${actor.deviceId}::uuid`,
    )
    if ((count.rows[0] as { count: number }).count >= 1000) return await rollback(429)
    const result = await markMemberNotificationsRead(
      tx,
      actor.actorId,
      {
        siteId: spec.siteId,
        actor: {
          kind: 'member',
          memberId: actor.actorId,
          status: 'active',
          isStaff: false,
          isModerator: false,
        },
      },
      input.notificationId,
    )
    if (!(await nativeInboxNotice(tx, spec, actor, input.notificationId))?.read)
      return await rollback(404)
    await db.execute(
      sql`INSERT INTO app_builder_inbox_read_receipts(device_id,idempotency_key,digest,marked) VALUES(${actor.deviceId}::uuid,${input.idempotencyKey}::uuid,${digest},${result.marked})`,
    )
    await payload.db.commitTransaction(txId)
    return {
      status: 200,
      receipt: { id: input.notificationId, read: true, marked: result.marked, replayed: false },
    }
  } catch (e) {
    await payload.db.rollbackTransaction(txId)
    throw e
  }
}
