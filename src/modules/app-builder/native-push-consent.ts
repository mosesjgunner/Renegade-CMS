import { createHash, createHmac } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'
import { z } from 'zod'
import type { AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { appNativePool } from './native-authority'
import { nativeInboxAuthority } from './native-inbox'
import { transactionPayload } from '../core/transaction-payload'
import { loadConfig } from '../core/config'
import {
  buildTextKeyring,
  encryptTextEnvelope,
  decryptTextEnvelope,
} from '../core/credential-envelope'
import { canonicalAppJSON } from './contracts'

type Device = ActorBinding & { deviceId: string }
type Preference = {
  revision: number
  replies: boolean
  account: boolean
  provider: 'apns' | 'fcm' | null
  environment: string | null
  target_ciphertext?: string | null
}
const initial: Preference = {
  revision: 0,
  replies: false,
  account: false,
  provider: null,
  environment: null,
}
const common = {
  idempotencyKey: z.string().uuid(),
  specRevision: z.number().int().positive(),
  expectedRevision: z.number().int().nonnegative().max(2147483646),
}
const consent = z.strictObject({
  ...common,
  action: z.literal('consent'),
  replies: z.boolean(),
  account: z.boolean(),
})
const unregister = z.strictObject({ ...common, action: z.literal('unregister') })
const register = z.strictObject({
  ...common,
  action: z.literal('register'),
  provider: z.enum(['fcm', 'apns']),
  target: z
    .string()
    .min(16)
    .max(2048)
    .regex(/^[A-Za-z0-9_:.-]+$/),
})
const Input = z.discriminatedUnion('action', [consent, unregister, register])
const tokenHash = (token: string) => createHash('sha256').update(token, 'ascii').digest('hex')
const mac = (v: unknown) =>
  createHmac('sha256', loadConfig().payloadSecret).update(canonicalAppJSON(v)).digest('hex')
const keys = () =>
  buildTextKeyring({
    primaryRaw: mac(['renegade', 'native-push-envelope-v1']),
    label: 'Native push',
  })
const scope = (spec: AppSpec, actor: Device) => [
  spec.siteId,
  spec.appId,
  spec.revision,
  spec.origin,
  actor.actorId,
  actor.deviceId,
]
const project = (spec: AppSpec, actor: Device, row: Preference) => ({
  siteId: spec.siteId,
  appId: spec.appId,
  specRevision: spec.revision,
  deviceId: actor.deviceId,
  origin: spec.origin,
  revision: row.revision,
  topics: { replies: row.replies, account: row.account, marketing: false },
  registration: row.provider ? 'fixture-only' : 'not-configured',
  deliveryAvailable: false,
  explanation:
    'Optional alerts can notify you about replies and account activity. The in-app inbox works without push. Marketing is disabled.',
})
export function nativePushFixtureEnabled() {
  if (process.env.ALLOW_FIXTURE_SEED !== 'true') return false
  try {
    const url = new URL(process.env.DATABASE_URL ?? '')
    return (
      ['postgresql:', 'postgres:'].includes(url.protocol) &&
      ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(url.hostname) &&
      url.search === '' &&
      /^\/[a-z0-9_]+_release_acceptance$/.test(url.pathname)
    )
  } catch {
    return false
  }
}

/** No provider adapter is configured. Only explicit local fixture registration is accepted;
 * an HTTP client cannot enable the fixture adapter or claim a production environment. */
export async function readNativePushPreferences(payload: Payload, spec: AppSpec, actor: Device) {
  if (!(await nativeInboxAuthority(payload, spec, actor))) return null
  const row = await appNativePool(payload).query<Preference>(
    `SELECT COALESCE(p.revision,0) AS revision,COALESCE(p.replies,false) AS replies,COALESCE(p.account,false) AS account,p.provider,p.environment
    FROM app_builder_native_devices d LEFT JOIN app_builder_push_preferences p ON p.device_id=d.id
    WHERE d.id=$1 AND d.site_id=$2 AND d.app_id=$3 AND d.revision=$4 AND d.origin=$5 AND d.actor_id=$6 AND d.session_id=$7 AND d.audience='reader' AND d.revoked_at IS NULL AND d.refresh_expires_at>now()`,
    [
      actor.deviceId,
      spec.siteId,
      spec.appId,
      spec.revision,
      spec.origin,
      actor.actorId,
      actor.sessionId,
    ],
  )
  return row.rows[0] && (await nativeInboxAuthority(payload, spec, actor))
    ? project(spec, actor, row.rows[0])
    : null
}
export async function updateNativePushPreferences(
  payload: Payload,
  spec: AppSpec,
  actor: Device,
  access: string,
  raw: unknown,
  fixtureAdapter = false,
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
  if (input.action === 'register' && (!fixtureAdapter || !nativePushFixtureEnabled()))
    return { status: 503 }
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
    // Lock the exact credential and every canonical identity/domain dependency.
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
    const digest = mac([...scope(spec, actor), input])
    const prior = await db.execute(
      sql`SELECT digest,result_revision FROM app_builder_push_receipts WHERE device_id=${actor.deviceId}::uuid AND idempotency_key=${input.idempotencyKey}::uuid`,
    )
    const saved = prior.rows[0] as { digest: string; result_revision: number } | undefined
    if (saved) {
      await payload.db.commitTransaction(txId)
      return saved.digest === digest
        ? { status: 200, receipt: { revision: saved.result_revision, replayed: true } }
        : { status: 409 }
    }
    const found = await db.execute(
      sql`SELECT revision,replies,account,provider,environment,target_ciphertext FROM app_builder_push_preferences WHERE device_id=${actor.deviceId}::uuid FOR UPDATE`,
    )
    const current = (found.rows[0] as Preference | undefined) ?? initial
    if (current.revision !== input.expectedRevision || current.revision >= 2147483646)
      return await rollback(409)
    const count = await db.execute(
      sql`SELECT count(*)::int AS count FROM app_builder_push_receipts WHERE device_id=${actor.deviceId}::uuid`,
    )
    // A saturated receipt window must never prevent withdrawing a topic.
    // At most two additional actual withdrawals are possible once enabling is capped.
    const withdrawal =
      input.action === 'unregister'
        ? current.replies || current.account || current.provider !== null
        : input.action === 'consent' &&
          (!input.replies || current.replies) &&
          (!input.account || current.account) &&
          ((current.replies && !input.replies) || (current.account && !input.account))
    if (Number((count.rows[0] as { count: number }).count) >= 500 && !withdrawal)
      return await rollback(429)
    const revision = current.revision + 1
    if (input.action === 'register') {
      if (!current.replies && !current.account) return await rollback(409)
      const sealed = encryptTextEnvelope(
        canonicalAppJSON({
          scope: scope(spec, actor),
          provider: input.provider,
          environment: 'fixture',
          target: input.target,
        }),
        keys(),
      )
      const hash = mac(['target', input.provider, 'fixture', input.target])
      // The same installation token cannot silently move to another actor/app.
      await db.execute(
        sql`UPDATE app_builder_push_preferences SET provider=${input.provider},environment='fixture',target_ciphertext=${sealed},target_hash=${hash},revision=${revision},updated_at=now() WHERE device_id=${actor.deviceId}::uuid`,
      )
    } else {
      const replies = input.action === 'consent' && input.replies,
        account = input.action === 'consent' && input.account,
        keep = replies || account
      await db.execute(sql`INSERT INTO app_builder_push_preferences(device_id,revision,replies,account) VALUES(${actor.deviceId}::uuid,${revision},${replies},${account})
        ON CONFLICT(device_id) DO UPDATE SET revision=EXCLUDED.revision,replies=EXCLUDED.replies,account=EXCLUDED.account,
        provider=CASE WHEN ${keep} THEN app_builder_push_preferences.provider ELSE NULL END,
        environment=CASE WHEN ${keep} THEN app_builder_push_preferences.environment ELSE NULL END,
        target_ciphertext=CASE WHEN ${keep} THEN app_builder_push_preferences.target_ciphertext ELSE NULL END,
        target_hash=CASE WHEN ${keep} THEN app_builder_push_preferences.target_hash ELSE NULL END,updated_at=now()`)
    }
    await db.execute(
      sql`INSERT INTO app_builder_push_receipts(device_id,idempotency_key,digest,result_revision) VALUES(${actor.deviceId}::uuid,${input.idempotencyKey}::uuid,${digest},${revision})`,
    )
    await payload.db.commitTransaction(txId)
    return { status: 200, receipt: { revision, replayed: false } }
  } catch (e) {
    await payload.db.rollbackTransaction(txId)
    if (
      (e as { code?: string }).code === '23505' ||
      (e as { cause?: { code?: string } }).cause?.code === '23505'
    )
      return { status: 409 }
    throw e
  }
}
/** Local test transport only: verifies encrypted scope after decoding, never provides a token to API/UI. */
export function decodeFixtureTarget(spec: AppSpec, actor: Device, ciphertext: string) {
  if (!nativePushFixtureEnabled()) return null
  try {
    const value = JSON.parse(decryptTextEnvelope(ciphertext, keys())) as {
      scope: unknown
      provider: string
      environment: string
      target: string
    }
    return canonicalAppJSON(value.scope) === canonicalAppJSON(scope(spec, actor)) &&
      value.environment === 'fixture' &&
      ['fcm', 'apns'].includes(value.provider)
      ? value.target
      : null
  } catch {
    return null
  }
}
