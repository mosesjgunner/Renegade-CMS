import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'
import { z } from 'zod'
import type { AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { nativeInboxAuthority } from './native-inbox'
import { nativePushFixtureEnabled, decodeFixtureTarget } from './native-push-consent'
import { transactionPayload } from '../core/transaction-payload'
import { getMemberNotifications } from '../community/service'
import { appNativePool } from './native-authority'

type Device = ActorBinding & { deviceId: string }
type Topic = 'replies' | 'account'
type State =
  | 'pending'
  | 'retry'
  | 'delivered'
  | 'suppressed'
  | 'invalid'
  | 'uncertain'
  | 'exhausted'
type Job = {
  consent_revision: number
  topic: Topic
  state: State
  attempts: number
  due: boolean
  fresh: boolean
}
type Preference = {
  revision: number
  replies: boolean
  account: boolean
  target_ciphertext: string | null
  provider: string | null
  environment: string | null
}
type Db = { execute: (q: unknown) => Promise<{ rows: unknown[] }> }
type Context = { tx: Payload; db: Db; pref: Preference | null }
const uuid = z.string().uuid()
const result = (
  state: State | 'unavailable' | 'capacity' | 'not-eligible' | 'not-due',
  attempts = 0,
) => ({ state, attempts })
// Deliberate allow-list: no inferred account/marketing kinds or message text.
export function nativePushTopic(kind: unknown): Topic | null {
  if (kind === 'thread.reply' || kind === 'comment.reply') return 'replies'
  if (kind === 'moderation_warning' || kind === 'sanction_issued') return 'account'
  return null
}

/** Fixture-only transaction; production has no enabled transport. Lock device first,
 * matching the consent/revocation lock order. Push targets are never returned. */
async function withDevice<T>(
  payload: Payload,
  spec: AppSpec,
  actor: Device,
  work: (ctx: Context) => Promise<T>,
): Promise<T | null> {
  if (
    !nativePushFixtureEnabled() ||
    !uuid.safeParse(actor.deviceId).success ||
    !(await nativeInboxAuthority(payload, spec, actor))
  )
    return null
  const txId = await payload.db.beginTransaction()
  if (!txId) return null
  const req = await createLocalReq({}, payload)
  req.transactionID = txId
  const db = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[txId].db
  const tx = transactionPayload(payload, req)
  try {
    const valid =
      await db.execute(sql`SELECT d.id FROM app_builder_native_devices d JOIN app_builder_apps a ON a.site_id=d.site_id AND a.app_id=d.app_id
      JOIN member_sessions s ON s.id=d.session_id AND s.member_id=d.actor_id JOIN members m ON m.id=d.actor_id
      JOIN member_site_roles r ON r.site_id=d.site_id AND r.member_id=d.actor_id JOIN app_builder_domain_proofs p ON p.site_id=d.site_id AND p.origin=d.origin
      WHERE d.id=${actor.deviceId}::uuid AND d.site_id=${spec.siteId}::uuid AND d.app_id=${spec.appId}::uuid
      AND d.revision=${spec.revision} AND a.latest_revision=d.revision AND d.origin=${spec.origin} AND d.audience='reader'
      AND d.actor_id=${actor.actorId}::uuid AND d.session_id=${actor.sessionId}::uuid AND d.revoked_at IS NULL
      AND d.refresh_expires_at>clock_timestamp() AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
      AND m.status IN ('active','restricted') AND m.deletion_requested_at IS NULL AND p.verified_until>clock_timestamp()
      FOR UPDATE OF d FOR SHARE OF a,s,m,r,p`)
    if (valid.rows.length !== 1 || !(await nativeInboxAuthority(tx, spec, actor))) {
      await payload.db.rollbackTransaction(txId)
      return null
    }
    const preferences = await db.execute(
      sql`SELECT revision,replies,account,target_ciphertext,provider,environment FROM app_builder_push_preferences WHERE device_id=${actor.deviceId}::uuid FOR UPDATE`,
    )
    const value = await work({
      tx,
      db,
      pref: (preferences.rows[0] as Preference | undefined) ?? null,
    })
    await payload.db.commitTransaction(txId)
    return value
  } catch (e) {
    await payload.db.rollbackTransaction(txId)
    throw e
  }
}
async function eligible(
  ctx: Context,
  spec: AppSpec,
  actor: Device,
  noticeId: string,
  requireUnread: boolean,
  admission = false,
) {
  if (
    !ctx.pref ||
    !ctx.pref.target_ciphertext ||
    ctx.pref.environment !== 'fixture' ||
    !uuid.safeParse(noticeId).success
  )
    return null
  // Lock canonical notice + event; do not enqueue pre-consent backlog.
  const found = await ctx.db
    .execute(sql`SELECT e.type FROM notifications n JOIN activity_events e ON e.id=n.activity_event_id
    JOIN app_builder_push_preferences p ON p.device_id=${actor.deviceId}::uuid WHERE n.id=${noticeId}::uuid
    AND n.recipient_member_id=${actor.actorId}::uuid AND e.site_id=${spec.siteId}::uuid
    AND (${!admission} OR n.created_at>=p.updated_at) AND (${!requireUnread} OR (n.status='unread' AND n.created_at>=clock_timestamp()-interval '24 hours'))
    FOR SHARE OF n,e`)
  const topic = nativePushTopic((found.rows[0] as { type?: string } | undefined)?.type)
  if (!topic || !ctx.pref[topic]) return null
  const [visible] = await getMemberNotifications(
    ctx.tx,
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
    noticeId,
  )
  if (
    !visible ||
    String(visible.id) !== noticeId ||
    !(await nativeInboxAuthority(ctx.tx, spec, actor))
  )
    return null
  return topic
}
async function job(db: Db, actor: Device, noticeId: string) {
  const found =
    await db.execute(sql`SELECT consent_revision,topic,state,attempts,due_at<=clock_timestamp() AS due,
      created_at>clock_timestamp()-interval '24 hours' AS fresh FROM app_builder_push_jobs
      WHERE device_id=${actor.deviceId}::uuid AND notice_id=${noticeId}::uuid FOR UPDATE`)
  return found.rows[0] as Job | undefined
}
async function enqueueLocked(ctx: Context, spec: AppSpec, actor: Device, noticeId: string) {
  const existing = await job(ctx.db, actor, noticeId)
  if (existing) return result(existing.state, existing.attempts)
  const topic = await eligible(ctx, spec, actor, noticeId, true, true)
  if (!topic || !ctx.pref || !decodeFixtureTarget(spec, actor, ctx.pref.target_ciphertext!))
    return result('not-eligible')
  const count = await ctx.db.execute(
    sql`SELECT count(*)::int AS total,count(*) FILTER(WHERE state IN ('pending','retry'))::int AS active FROM app_builder_push_jobs WHERE device_id=${actor.deviceId}::uuid`,
  )
  const { total, active } = count.rows[0] as { total: number; active: number }
  if (total >= 1000 || active >= 100) return result('capacity')
  await ctx.db
    .execute(sql`INSERT INTO app_builder_push_jobs(device_id,notice_id,consent_revision,topic)
    VALUES(${actor.deviceId}::uuid,${noticeId}::uuid,${ctx.pref.revision},${topic})`)
  return result('pending')
}
/** Canonical notification ID only, no second inbox, no raw registration data. */
export async function enqueueNativeFixturePush(
  payload: Payload,
  spec: AppSpec,
  actor: Device,
  noticeId: string,
) {
  if (!uuid.safeParse(noticeId).success) return result('not-eligible')
  return (
    (await withDevice(payload, spec, actor, (ctx) => enqueueLocked(ctx, spec, actor, noticeId))) ??
    result('unavailable')
  )
}

/** A bounded fixture-only admission sweep over the canonical inbox.
 * Store a private cursor per device and consent generation, and wrap at end
 * so late commits or changed visibility cannot permanently strand new rows.
 * Capacity does not advance past a candidate that could not be admitted. */
export async function scanNativeFixturePush(payload: Payload, spec: AppSpec, actor: Device) {
  const empty = {
    scanned: 0,
    admitted: 0,
    skipped: 0,
    expired: 0,
    pruned: 0,
    capacity: false,
    wrapped: false,
  }
  return (
    (await withDevice(payload, spec, actor, async (ctx) => {
      const pref = ctx.pref
      if (
        !pref?.target_ciphertext ||
        pref.environment !== 'fixture' ||
        !decodeFixtureTarget(spec, actor, pref.target_ciphertext)
      )
        return empty
      // Old pending rows cannot consume capacity forever. Retain terminal dedupe
      // receipts seven days, and only prune when canonical notice is outside
      // the 24-hour admission horizon. The canonical inbox is never changed.
      const expired = await ctx.db.execute(sql`WITH old AS (
      SELECT j.notice_id FROM app_builder_push_jobs j JOIN notifications n ON n.id=j.notice_id
      WHERE j.device_id=${actor.deviceId}::uuid AND j.state IN ('pending','retry')
      AND (j.created_at<clock_timestamp()-interval '24 hours' OR n.created_at<clock_timestamp()-interval '24 hours')
      ORDER BY j.created_at,j.notice_id LIMIT 20
    ) UPDATE app_builder_push_jobs j SET state='suppressed',updated_at=now()
      FROM old WHERE j.device_id=${actor.deviceId}::uuid AND j.notice_id=old.notice_id RETURNING j.notice_id`)
      const pruned = await ctx.db.execute(sql`WITH old AS (
      SELECT j.notice_id FROM app_builder_push_jobs j JOIN notifications n ON n.id=j.notice_id
      WHERE j.device_id=${actor.deviceId}::uuid AND j.state NOT IN ('pending','retry')
      AND j.updated_at<clock_timestamp()-interval '7 days' AND n.created_at<clock_timestamp()-interval '24 hours'
      ORDER BY j.updated_at,j.notice_id LIMIT 20
    ) DELETE FROM app_builder_push_jobs j USING old
      WHERE j.device_id=${actor.deviceId}::uuid AND j.notice_id=old.notice_id RETURNING j.notice_id`)
      const cursorRows = await ctx.db
        .execute(sql`SELECT after_created_at::text AS after_created_at,after_notice_id
      FROM app_builder_push_scan WHERE device_id=${actor.deviceId}::uuid AND consent_revision=${pref.revision}`)
      const cursor = cursorRows.rows[0] as
        | { after_created_at: string | null; after_notice_id: string | null }
        | undefined
      let after = cursor?.after_created_at ?? null
      let afterId = cursor?.after_notice_id ?? null
      const candidates = await ctx.db
        .execute(sql`SELECT n.id AS notice_id,n.created_at::text AS notice_created_at
      FROM notifications n JOIN activity_events e ON e.id=n.activity_event_id
      JOIN app_builder_push_preferences p ON p.device_id=${actor.deviceId}::uuid
      WHERE n.recipient_member_id=${actor.actorId}::uuid AND e.site_id=${spec.siteId}::uuid
      AND n.status='unread' AND n.created_at>=p.updated_at AND n.created_at>=clock_timestamp()-interval '24 hours'
      AND ((p.replies AND e.type IN ('thread.reply','comment.reply')) OR (p.account AND e.type IN ('moderation_warning','sanction_issued')))
      AND (${after}::timestamptz IS NULL OR (n.created_at,n.id)>(${after}::timestamptz,${afterId}::uuid))
      AND NOT EXISTS (SELECT 1 FROM app_builder_push_jobs j WHERE j.device_id=p.device_id AND j.notice_id=n.id)
      ORDER BY n.created_at,n.id LIMIT 20`)
      const receipts = { ...empty, expired: expired.rows.length, pruned: pruned.rows.length }
      for (const row of candidates.rows as Array<{
        notice_id: string
        notice_created_at: string
      }>) {
        receipts.scanned++
        const admitted = await enqueueLocked(ctx, spec, actor, row.notice_id)
        if (admitted.state === 'capacity') {
          receipts.capacity = true
          break
        }
        if (admitted.state === 'pending') receipts.admitted++
        else receipts.skipped++
        after = row.notice_created_at
        afterId = row.notice_id
      }
      if (!receipts.capacity && candidates.rows.length < 20) {
        after = null
        afterId = null
        receipts.wrapped = true
      }
      await ctx.db
        .execute(sql`INSERT INTO app_builder_push_scan(device_id,consent_revision,after_created_at,after_notice_id)
      VALUES(${actor.deviceId}::uuid,${pref.revision},${after}::timestamptz,${afterId}::uuid)
      ON CONFLICT(device_id) DO UPDATE SET consent_revision=EXCLUDED.consent_revision,
      after_created_at=EXCLUDED.after_created_at,after_notice_id=EXCLUDED.after_notice_id`)
      return receipts
    })) ?? empty
  )
}

type FixtureOutcome = 'accepted' | 'rate-limited' | 'invalid-target' | 'uncertain'
type FixtureTransport = (envelope: Readonly<{ noticeId: string }>, target: string) => FixtureOutcome
/** Deliberately synchronous fixture transport; no real provider or network adapter is
 * registered. Device lock fences consent/rotation while this local simulation runs. */
export async function dispatchNativeFixturePush(
  payload: Payload,
  spec: AppSpec,
  actor: Device,
  noticeId: string,
  transport: FixtureTransport,
) {
  if (!uuid.safeParse(noticeId).success) return result('not-eligible')
  return (
    (await withDevice(payload, spec, actor, async (ctx) => {
      const saved = await job(ctx.db, actor, noticeId)
      if (!saved) return result('not-eligible')
      if (!['pending', 'retry'].includes(saved.state)) return result(saved.state, saved.attempts)
      const finish = async (state: State, attempts = saved.attempts, delay = 0) => {
        await ctx.db
          .execute(sql`UPDATE app_builder_push_jobs SET state=${state},attempts=${attempts},
        due_at=clock_timestamp()+(${delay}*interval '1 second'),updated_at=now()
        WHERE device_id=${actor.deviceId}::uuid AND notice_id=${noticeId}::uuid`)
        return result(state, attempts)
      }
      if (
        !saved.fresh ||
        !ctx.pref ||
        ctx.pref.revision !== saved.consent_revision ||
        (await eligible(ctx, spec, actor, noticeId, true)) !== saved.topic
      )
        return finish('suppressed')
      if (!saved.due) return result('not-due', saved.attempts)
      const target = decodeFixtureTarget(spec, actor, ctx.pref.target_ciphertext!)
      if (!target) return finish('suppressed')
      const attempts = saved.attempts + 1
      let outcome: FixtureOutcome
      try {
        outcome = transport(Object.freeze({ noticeId }), target)
      } catch {
        outcome = 'uncertain'
      }
      if (outcome === 'accepted') return finish('delivered', attempts)
      if (outcome === 'rate-limited')
        return finish(attempts >= 3 ? 'exhausted' : 'retry', attempts, 30 * 2 ** (attempts - 1))
      if (outcome === 'invalid-target') {
        await ctx.db
          .execute(sql`UPDATE app_builder_push_preferences SET revision=revision+1,provider=NULL,environment=NULL,
        target_ciphertext=NULL,target_hash=NULL,updated_at=now() WHERE device_id=${actor.deviceId}::uuid AND revision=${saved.consent_revision}`)
        return finish('invalid', attempts)
      }
      return finish('uncertain', attempts)
    })) ?? result('unavailable')
  )
}
/** A local worker invocation consumes only a bounded list of due jobs. */
export async function runNativeFixturePushBatch(
  payload: Payload,
  spec: AppSpec,
  actor: Device,
  transport: FixtureTransport,
) {
  if (
    !nativePushFixtureEnabled() ||
    !uuid.safeParse(actor.deviceId).success ||
    !(await nativeInboxAuthority(payload, spec, actor))
  )
    return []
  const rows = await appNativePool(payload).query<{ notice_id: string }>(
    "SELECT j.notice_id FROM app_builder_push_jobs j JOIN app_builder_native_devices d ON d.id=j.device_id WHERE j.device_id=$1 AND d.site_id=$2 AND d.app_id=$3 AND d.revision=$4 AND d.origin=$5 AND d.actor_id=$6 AND d.session_id=$7 AND d.audience='reader' AND d.revoked_at IS NULL AND j.state IN ('pending','retry') AND j.due_at<=now() ORDER BY j.due_at,j.notice_id LIMIT 10",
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
  const receipts = []
  for (const row of rows.rows)
    receipts.push(await dispatchNativeFixturePush(payload, spec, actor, row.notice_id, transport))
  return receipts
}
/** Explicit isolated worker cycle; not registered as a production worker. */
export async function runNativeFixturePushCycle(
  payload: Payload,
  spec: AppSpec,
  actor: Device,
  transport: FixtureTransport,
) {
  const admission = await scanNativeFixturePush(payload, spec, actor)
  const deliveries = await runNativeFixturePushBatch(payload, spec, actor, transport)
  return { admission, deliveries }
}
/** Push-specific tap revalidates delivered generation and consent (ordinary inbox
 * remains usable even if push was withdrawn). Only the canonical inbox path leaves server. */
export async function nativeFixturePushTap(
  payload: Payload,
  spec: AppSpec,
  actor: Device,
  noticeId: string,
) {
  if (!uuid.safeParse(noticeId).success) return null
  return withDevice(payload, spec, actor, async (ctx) => {
    const saved = await job(ctx.db, actor, noticeId)
    if (
      !saved ||
      saved.state !== 'delivered' ||
      saved.consent_revision !== ctx.pref?.revision ||
      (await eligible(ctx, spec, actor, noticeId, false)) !== saved.topic
    )
      return null
    return { id: noticeId, detailsPath: '/notifications' }
  })
}
