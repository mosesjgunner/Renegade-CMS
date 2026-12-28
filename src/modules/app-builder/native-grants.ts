import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { AppSpec } from './contracts'
import type { AppSettingsPool } from './settings'
import { validNativeAuthorize, verifyNativePkce } from './native-access'

export const NativeAuthorizeInput = z.strictObject({
  platform: z.enum(['android', 'ios']),
  returnUri: z.string().min(1).max(220),
  state: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  method: z.literal('S256'),
})
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const NativeExchangeInput = z.strictObject({
  code: token,
  verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  state: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  returnUri: z.string().min(1).max(220),
})
type ActorBinding = { actorId: string; sessionId: string; audience: AppSpec['audience'] }
export type { ActorBinding }
export type CheckActor = (binding: ActorBinding) => Promise<boolean>
type RequestRow = {
  id: string
  site_id: string
  app_id: string
  revision: number
  origin: string
  audience: AppSpec['audience']
  return_uri: string
  state: string
  challenge: string
  code_hash: string | null
  actor_id: string | null
  session_id: string | null
}
type DeviceRow = {
  id: string
  actor_id: string
  session_id: string
  audience: AppSpec['audience']
  refresh_expires_at: Date
}
const digest = (value: string) => createHash('sha256').update(value, 'ascii').digest('hex')
const secret = () => randomBytes(32).toString('base64url')
const after = (now: Date, ms: number) => new Date(now.getTime() + ms)
const minute = 60_000
const scope = (spec: AppSpec) => [
  spec.siteId,
  spec.appId,
  spec.revision,
  spec.origin,
  spec.audience,
]
const scopeSql = 'site_id=$1 AND app_id=$2 AND revision=$3 AND origin=$4 AND audience=$5'
const binding = (row: {
  actor_id: string
  session_id: string
  audience: AppSpec['audience']
}): ActorBinding => ({ actorId: row.actor_id, sessionId: row.session_id, audience: row.audience })
type Tx = Awaited<ReturnType<AppSettingsPool['connect']>>

/** Native credentials are distinct from canonical web sessions. Every use rechecks the
 * actor binding through the canonical domain, and the route must obtain a fresh
 * verified site/app specification before invoking this store. */
export class NativeAuthorizationStore {
  constructor(private readonly pool: AppSettingsPool) {}

  private async transaction<T>(fn: (db: Tx) => Promise<T>): Promise<T> {
    const db = await this.pool.connect()
    try {
      await db.query('BEGIN')
      const result = await fn(db)
      await db.query('COMMIT')
      return result
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    } finally {
      db.release()
    }
  }

  async begin(spec: AppSpec, input: unknown, now = new Date()): Promise<string> {
    const parsed = NativeAuthorizeInput.parse(input)
    if (!validNativeAuthorize(spec, parsed))
      throw new Error('Invalid native authorization request.')
    const id = randomUUID()
    await this.transaction(async (db) => {
      // Serialized per app: bound temporary credentials without a separate queue.
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['native:' + spec.appId])
      await db.query(
        'DELETE FROM app_builder_native_requests WHERE site_id=$1 AND app_id=$2 AND expires_at<=$3',
        [spec.siteId, spec.appId, now],
      )
      const pending = await db.query<{ count: string }>(
        'SELECT count(*) AS count FROM app_builder_native_requests WHERE site_id=$1 AND app_id=$2 AND consumed_at IS NULL AND expires_at>$3',
        [spec.siteId, spec.appId, now],
      )
      if (Number(pending.rows[0].count) >= 500)
        throw new Error('Too many pending native authorizations.')
      await db.query(
        'INSERT INTO app_builder_native_requests(id,site_id,app_id,revision,origin,audience,return_uri,state,challenge,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [
          id,
          ...scope(spec),
          parsed.returnUri,
          parsed.state,
          parsed.challenge,
          after(now, 5 * minute),
        ],
      )
    })
    return id
  }

  async inspect(spec: AppSpec, id: string, now = new Date()): Promise<{ id: string } | null> {
    if (!z.string().uuid().safeParse(id).success) return null
    const result = await this.pool.query<{ id: string }>(
      `SELECT id FROM app_builder_native_requests WHERE ${scopeSql} AND id=$6 AND expires_at>$7 AND consumed_at IS NULL AND code_hash IS NULL`,
      [...scope(spec), id, now],
    )
    return result.rows[0] ?? null
  }

  async approve(
    spec: AppSpec,
    id: string,
    actor: ActorBinding,
    check: CheckActor,
    now = new Date(),
  ) {
    if (
      !z.string().uuid().safeParse(id).success ||
      actor.audience !== spec.audience ||
      !(await check(actor))
    )
      return null
    const code = secret()
    const result = await this.pool.query<{ return_uri: string; state: string }>(
      `UPDATE app_builder_native_requests SET code_hash=$8,actor_id=$9,session_id=$10 WHERE ${scopeSql} AND id=$6 AND expires_at>$7 AND consumed_at IS NULL AND code_hash IS NULL RETURNING return_uri,state`,
      [...scope(spec), id, now, digest(code), actor.actorId, actor.sessionId],
    )
    const row = result.rows[0]
    return row ? { code, state: row.state, returnUri: row.return_uri } : null
  }

  async exchange(spec: AppSpec, input: unknown, check: CheckActor, now = new Date()) {
    const parsed = NativeExchangeInput.safeParse(input)
    if (!parsed.success) return null
    const { code, verifier, state, returnUri } = parsed.data
    return this.transaction(async (db) => {
      const result = await db.query<RequestRow>(
        `SELECT * FROM app_builder_native_requests WHERE ${scopeSql} AND code_hash=$6 AND expires_at>$7 AND consumed_at IS NULL FOR UPDATE`,
        [...scope(spec), digest(code), now],
      )
      const row = result.rows[0]
      if (
        !row?.actor_id ||
        !row.session_id ||
        row.state !== state ||
        row.return_uri !== returnUri ||
        !verifyNativePkce(verifier, row.challenge)
      )
        return null
      const actor = { actorId: row.actor_id, sessionId: row.session_id, audience: row.audience }
      if (!(await check(actor))) return null
      const accessToken = secret(),
        refreshToken = secret(),
        deviceId = randomUUID(),
        accessExpiresAt = after(now, 5 * minute),
        refreshExpiresAt = after(now, 24 * 60 * minute)
      await db.query('UPDATE app_builder_native_requests SET consumed_at=$2 WHERE id=$1', [
        row.id,
        now,
      ])
      await db.query(
        'DELETE FROM app_builder_native_devices WHERE site_id=$1 AND app_id=$2 AND refresh_expires_at<=$3',
        [spec.siteId, spec.appId, now],
      )
      await db.query(
        'INSERT INTO app_builder_native_devices(id,site_id,app_id,revision,origin,audience,actor_id,session_id,access_hash,refresh_hash,access_expires_at,refresh_expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
        [
          deviceId,
          ...scope(spec),
          actor.actorId,
          actor.sessionId,
          digest(accessToken),
          digest(refreshToken),
          accessExpiresAt,
          refreshExpiresAt,
        ],
      )
      return {
        accessToken,
        refreshToken,
        deviceId,
        accessExpiresAt: accessExpiresAt.toISOString(),
        refreshExpiresAt: refreshExpiresAt.toISOString(),
      }
    })
  }

  async authenticate(spec: AppSpec, access: string, check: CheckActor, now = new Date()) {
    if (!token.safeParse(access).success) return null
    const result = await this.pool.query<DeviceRow>(
      `SELECT id,actor_id,session_id,audience,refresh_expires_at FROM app_builder_native_devices WHERE ${scopeSql} AND access_hash=$6 AND access_expires_at>$7 AND refresh_expires_at>$7 AND revoked_at IS NULL`,
      [...scope(spec), digest(access), now],
    )
    const row = result.rows[0]
    if (!row || !(await check(binding(row)))) return null
    return { ...binding(row), deviceId: row.id }
  }

  async refresh(spec: AppSpec, refresh: string, check: CheckActor, now = new Date()) {
    if (!token.safeParse(refresh).success) return null
    return this.transaction(async (db) => {
      const result = await db.query<DeviceRow>(
        `SELECT id,actor_id,session_id,audience,refresh_expires_at FROM app_builder_native_devices WHERE ${scopeSql} AND refresh_hash=$6 AND refresh_expires_at>$7 AND revoked_at IS NULL FOR UPDATE`,
        [...scope(spec), digest(refresh), now],
      )
      const row = result.rows[0]
      if (!row || !(await check(binding(row)))) return null
      const accessToken = secret(),
        refreshToken = secret(),
        accessExpiresAt = new Date(Math.min(+row.refresh_expires_at, +after(now, 5 * minute)))
      await db.query(
        'UPDATE app_builder_native_devices SET access_hash=$2,refresh_hash=$3,access_expires_at=$4 WHERE id=$1',
        [row.id, digest(accessToken), digest(refreshToken), accessExpiresAt],
      )
      return {
        accessToken,
        refreshToken,
        deviceId: row.id,
        accessExpiresAt: accessExpiresAt.toISOString(),
        refreshExpiresAt: new Date(row.refresh_expires_at).toISOString(),
      }
    })
  }

  async listDevices(spec: AppSpec, actor: ActorBinding, check: CheckActor, now = new Date()) {
    if (actor.audience !== spec.audience || !(await check(actor))) return null
    // Listing contains metadata only, no hashes, session identifiers or tokens.
    // Include previous spec revisions for the same app so an owner can revoke a stale device.
    const result = await this.pool.query<{
      id: string
      revision: number
      created_at: Date
      refresh_expires_at: Date
      revoked_at: Date | null
    }>(
      'SELECT id,revision,created_at,refresh_expires_at,revoked_at FROM app_builder_native_devices WHERE site_id=$1 AND app_id=$2 AND origin=$3 AND audience=$4 AND actor_id=$5 AND refresh_expires_at>$6 ORDER BY created_at DESC LIMIT 100',
      [spec.siteId, spec.appId, spec.origin, spec.audience, actor.actorId, now],
    )
    return result.rows.map((row) => ({
      deviceId: row.id,
      revision: row.revision,
      createdAt: row.created_at.toISOString(),
      expiresAt: row.refresh_expires_at.toISOString(),
      revoked: Boolean(row.revoked_at),
    }))
  }

  async revokeDevice(
    spec: AppSpec,
    actor: ActorBinding,
    deviceId: string,
    check: CheckActor,
    now = new Date(),
  ) {
    if (
      actor.audience !== spec.audience ||
      !z.string().uuid().safeParse(deviceId).success ||
      !(await check(actor))
    )
      return false
    const result = await this.pool.query(
      'UPDATE app_builder_native_devices SET revoked_at=COALESCE(revoked_at,$7) WHERE site_id=$1 AND app_id=$2 AND origin=$3 AND audience=$4 AND actor_id=$5 AND id=$6',
      [spec.siteId, spec.appId, spec.origin, spec.audience, actor.actorId, deviceId, now],
    )
    return result.rowCount === 1
  }

  async revoke(spec: AppSpec, access: string, check: CheckActor, now = new Date()) {
    const actor = await this.authenticate(spec, access, check, now)
    if (!actor) return false
    const result = await this.pool.query(
      'UPDATE app_builder_native_devices SET revoked_at=$2 WHERE id=$1 AND revoked_at IS NULL AND access_hash=$3',
      [actor.deviceId, now, digest(access)],
    )
    return result.rowCount === 1
  }
}
