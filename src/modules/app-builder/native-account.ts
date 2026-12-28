import { createHash, createHmac } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'
import { z } from 'zod'
import type { AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { checkNativeActor } from './native-authority'
import { transactionPayload } from '../core/transaction-payload'
import { loadConfig } from '../core/config'
import { projectMemberProfile, ProfileAccessError } from '../community/profile-projection'
import { saveMemberProfile } from '../community/profile-service'

const allowed = (spec: AppSpec, actor: ActorBinding) =>
  spec.audience === 'reader' && actor.audience === 'reader' && spec.features.includes('community')

export const NativeProfileUpdate = z.strictObject({
  idempotencyKey: z.string().uuid(),
  expectedRevision: z.string().datetime(),
  changes: z
    .strictObject({
      displayName: z.string().trim().min(1).max(120).optional(),
      bio: z.string().max(2000).optional(),
      visibility: z.enum(['public', 'unlisted', 'members', 'private']).optional(),
      discoveryOptOut: z.boolean().optional(),
    })
    .refine((changes) => Object.keys(changes).length > 0),
})

/** Self only. Installation-wide canonical profile, not a second app identity. */
export async function nativeSelfProfile(payload: Payload, spec: AppSpec, actor: ActorBinding) {
  if (!allowed(spec, actor) || !(await checkNativeActor(payload, spec, actor))) return null
  const found = await payload.find({
    collection: 'profiles',
    where: { member: { equals: actor.actorId } },
    limit: 2,
    depth: 0,
    overrideAccess: true,
  })
  if (found.docs.length !== 1) return null
  const raw = found.docs[0]
  const projected = projectMemberProfile(raw as unknown as Record<string, unknown>, {
    memberId: actor.actorId,
    signedIn: true,
  })
  return {
    scope: 'installation-profile' as const,
    profileId: projected.id,
    handle: projected.handle,
    displayName: projected.displayName,
    bio: projected.bio ?? '',
    visibility: projected.visibility,
    discoveryOptOut: raw.discoveryOptOut === true,
    revision: raw.updatedAt,
    accountSettingsPath: '/members/settings',
    accountDeletionPath: '/members/settings/delete',
  }
}

/** Atomic canonical mutation + bounded metadata-only replay receipt. */
export async function updateNativeSelfProfile(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding & { deviceId: string },
  accessToken: string,
  rawInput: unknown,
): Promise<{ status: number; receipt?: { revision: string; replayed: boolean } }> {
  const input = NativeProfileUpdate.safeParse(rawInput)
  if (!input.success) return { status: 400 }
  if (!allowed(spec, actor) || !/^[A-Za-z0-9_-]{43}$/.test(accessToken)) return { status: 404 }
  const txId = await payload.db.beginTransaction()
  if (!txId) return { status: 503 }
  const req = await createLocalReq({}, payload)
  req.transactionID = txId
  const db = (
    payload.db as unknown as {
      sessions: Record<
        string,
        { db: { execute: (query: unknown) => Promise<{ rows: unknown[] }> } }
      >
    }
  ).sessions[txId].db
  const tx = transactionPayload(payload, req)
  try {
    const accessHash = createHash('sha256').update(accessToken, 'ascii').digest('hex')
    const device = await db.execute(sql`SELECT id FROM app_builder_native_devices
      WHERE id=${actor.deviceId}::uuid AND site_id=${spec.siteId}::uuid AND app_id=${spec.appId}::uuid
        AND revision=${spec.revision} AND origin=${spec.origin} AND audience='reader'
        AND actor_id=${actor.actorId}::uuid AND session_id=${actor.sessionId}::uuid
        AND access_hash=${accessHash} AND access_expires_at>clock_timestamp()
        AND refresh_expires_at>clock_timestamp() AND revoked_at IS NULL FOR SHARE`)
    if (device.rows.length !== 1) {
      await payload.db.rollbackTransaction(txId)
      return { status: 404 }
    }
    const locked = await db.execute(
      sql`SELECT id, updated_at FROM profiles WHERE member_id=${actor.actorId}::uuid FOR UPDATE`,
    )
    if (locked.rows.length !== 1 || !(await checkNativeActor(tx, spec, actor))) {
      await payload.db.rollbackTransaction(txId)
      return { status: 404 }
    }
    const row = locked.rows[0] as { id: string; updated_at: string | Date }
    const { expectedRevision, idempotencyKey, changes } = input.data
    const digest = createHmac('sha256', loadConfig().payloadSecret)
      .update(JSON.stringify([spec.siteId, spec.appId, actor.actorId, expectedRevision, changes]))
      .digest('hex')
    const prior =
      await db.execute(sql`SELECT digest, result_revision FROM app_builder_profile_receipts
      WHERE site_id=${spec.siteId}::uuid AND app_id=${spec.appId}::uuid AND member_id=${actor.actorId}::uuid AND idempotency_key=${idempotencyKey}::uuid`)
    if (prior.rows.length) {
      const value = prior.rows[0] as { digest: string; result_revision: string | Date }
      await payload.db.commitTransaction(txId)
      return value.digest === digest
        ? {
            status: 200,
            receipt: { revision: new Date(value.result_revision).toISOString(), replayed: true },
          }
        : { status: 409 }
    }
    if (new Date(row.updated_at).toISOString() !== expectedRevision) {
      await payload.db.rollbackTransaction(txId)
      return { status: 409 }
    }
    await db.execute(
      sql`DELETE FROM app_builder_profile_receipts WHERE member_id=${actor.actorId}::uuid AND created_at < now() - interval '7 days'`,
    )
    const count = await db.execute(
      sql`SELECT count(*)::int AS count FROM app_builder_profile_receipts WHERE member_id=${actor.actorId}::uuid`,
    )
    if (Number((count.rows[0] as { count: number }).count) >= 500) {
      await payload.db.rollbackTransaction(txId)
      return { status: 429 }
    }
    await saveMemberProfile(tx, actor.actorId, changes, undefined, spec.siteId)
    const updated = await nativeSelfProfile(tx, spec, actor)
    if (!updated) {
      await payload.db.rollbackTransaction(txId)
      return { status: 404 }
    }
    await db.execute(sql`INSERT INTO app_builder_profile_receipts(site_id,app_id,member_id,idempotency_key,digest,result_revision)
      VALUES(${spec.siteId}::uuid,${spec.appId}::uuid,${actor.actorId}::uuid,${idempotencyKey}::uuid,${digest},${updated.revision}::timestamptz)`)
    await payload.db.commitTransaction(txId)
    return { status: 200, receipt: { revision: updated.revision, replayed: false } }
  } catch (error) {
    await payload.db.rollbackTransaction(txId)
    if (error instanceof ProfileAccessError) return { status: error.status }
    throw error
  }
}
