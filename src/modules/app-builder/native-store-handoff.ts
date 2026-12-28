import { createHash, createHmac, randomUUID } from 'node:crypto'
import { type Payload } from 'payload'
import { sql } from '@payloadcms/db-postgres'
import { z } from 'zod'
import { APP_PROTOCOL, canonicalAppJSON, type AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { checkNativeActor } from './native-authority'
import { nativeStoreReview } from './native-store-review'
import {
  commerceTransactionDb,
  commerceTransactionPayload,
  lockCommerceStock,
} from '../commerce/transactions'
import { loadConfig } from '../core/config'

const Input = z.strictObject({
  action: z.literal('prepare'),
  specRevision: z.number().int().positive(),
  cartId: z.string().uuid(),
  cartVersion: z.number().int().positive(),
  reviewDigest: z.string().regex(/^[a-f0-9]{64}$/),
  idempotencyKey: z.string().uuid(),
})
type Device = ActorBinding & { deviceId: string }
type Db = ReturnType<typeof commerceTransactionDb>
type Ticket = {
  id: string
  actor_id: string
  device_id: string
  session_id: string
  cart_id: string
  cart_version: number
  review_digest: string
  request_digest: string
  expires_at: string
  consumed_at: string | null
  confirmed_session_id: string | null
}
type Line = {
  title: string
  quantity: number
  currency: string
  unitPriceMinor: string
}
type Result = {
  status: number
  data?: unknown
  lines?: Line[]
  confirmed?: boolean
}
const hidden = { status: 404 },
  conflict = { status: 409 }
const hmac = (v: unknown) =>
  createHmac('sha256', loadConfig().payloadSecret).update(canonicalAppJSON(v)).digest('hex')
const path = (spec: AppSpec, id: string) =>
  '/api/native/v1/reader/' + spec.appId + '/store-confirm?handoff=' + encodeURIComponent(id)
export function nativeStoreSignInPath(spec: AppSpec, id: string) {
  return '/member-auth?next=' + encodeURIComponent(path(spec, id))
}
async function transaction(
  payload: Payload,
  spec: AppSpec,
  fn: (db: Db, scoped: Payload, id: string | number) => Promise<Result>,
): Promise<Result> {
  const id = await payload.db.beginTransaction()
  if (!id) return { status: 503 }
  try {
    const db = commerceTransactionDb(payload, id),
      scoped = commerceTransactionPayload(payload, id)
    // Same site-level serialization key as canonical cart mutations. Never hold a
    // row lock while waiting for another process's existing cart operation.
    const lock = await db.execute(
      sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${'commerce.cart.site:' + spec.siteId},0)) AS acquired`,
    )
    if (lock.rows[0]?.acquired !== true) {
      await payload.db.rollbackTransaction(id)
      return conflict
    }
    const result = await fn(db, scoped, id)
    if (result.status === 200) await payload.db.commitTransaction(id)
    else await payload.db.rollbackTransaction(id)
    return result
  } catch (e) {
    await payload.db.rollbackTransaction(id)
    throw e
  }
}
async function deviceAllowed(
  db: Db,
  scoped: Payload,
  spec: AppSpec,
  actor: Device,
  access?: string,
) {
  const row = await db.execute(sql`SELECT d.id FROM app_builder_native_devices d
  JOIN app_builder_apps a ON a.site_id=d.site_id AND a.app_id=d.app_id
  JOIN member_sessions s ON s.id=d.session_id AND s.member_id=d.actor_id
  JOIN members m ON m.id=d.actor_id
  JOIN member_site_roles r ON r.site_id=d.site_id AND r.member_id=d.actor_id
  JOIN sites site ON site.id=d.site_id
  JOIN app_builder_domain_proofs p ON p.site_id=d.site_id AND p.origin=d.origin
  WHERE d.id=${actor.deviceId}::uuid AND d.actor_id=${actor.actorId}::uuid AND d.session_id=${actor.sessionId}::uuid
  AND d.site_id=${spec.siteId}::uuid AND d.app_id=${spec.appId}::uuid AND d.revision=${spec.revision} AND d.origin=${spec.origin} AND d.audience='reader'
  AND a.latest_revision=d.revision AND d.revoked_at IS NULL AND d.access_expires_at>clock_timestamp() AND d.refresh_expires_at>clock_timestamp()
  AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND m.status='active' AND m.deletion_requested_at IS NULL
  AND site.lifecycle='active' AND p.verified_until>clock_timestamp()
  ${access ? sql`AND d.access_hash=${createHash('sha256').update(access, 'ascii').digest('hex')}` : sql``}
  FOR SHARE OF d,a,s,m,r,site,p`)
  return row.rows.length === 1 && (await checkNativeActor(scoped, spec, actor))
}
async function pinnedReview(
  original: Payload,
  scoped: Payload,
  txid: string | number,
  spec: AppSpec,
  actor: Device,
) {
  const initial = await nativeStoreReview(scoped, spec, actor)
  if (!initial || initial.state !== 'physical-review' || !('cartId' in initial)) return null
  await lockCommerceStock(
    original,
    txid,
    initial.lines.map((l) => l.productId),
    initial.cartId,
  )
  const current = await nativeStoreReview(scoped, spec, actor)
  return current?.state === 'physical-review' &&
    'cartId' in current &&
    current.reviewDigest === initial.reviewDigest
    ? current
    : null
}
const match = (
  review: NonNullable<Awaited<ReturnType<typeof pinnedReview>>>,
  row: { cartId: string; cartVersion: number; reviewDigest: string },
) =>
  review.cartId === row.cartId &&
  review.cartVersion === row.cartVersion &&
  review.reviewDigest === row.reviewDigest
function ticketResponse(
  spec: AppSpec,
  row: {
    id: string
    cart_id: string
    cart_version: number
    expires_at: string
  },
) {
  return {
    status: 200,
    data: {
      protocol: APP_PROTOCOL,
      audience: 'reader',
      siteId: spec.siteId,
      appId: spec.appId,
      origin: spec.origin,
      offlineAllowed: false,
      specRevision: spec.revision,
      state: 'review-in-browser',
      cartId: row.cart_id,
      cartVersion: row.cart_version,
      browserUrl: spec.origin + path(spec, row.id),
      expiresAt: new Date(row.expires_at).toISOString(),
    },
  }
}
/** No order creation or payment. One durable handoff per reviewed request; the
 * UUID is a reference, not a bearer credential, and can never authenticate. */
export async function nativeStorePrepare(
  payload: Payload,
  spec: AppSpec,
  actor: Device,
  access: string,
  raw: unknown,
): Promise<Result> {
  const parsed = Input.safeParse(raw)
  if (!parsed.success) return { status: 400 }
  const input = parsed.data
  if (
    spec.audience !== 'reader' ||
    actor.audience !== 'reader' ||
    !spec.features.includes('store') ||
    spec.revision !== input.specRevision ||
    !/^[A-Za-z0-9_-]{43}$/.test(access) ||
    !(await checkNativeActor(payload, spec, actor))
  )
    return hidden
  return transaction(payload, spec, async (db, scoped, txid) => {
    if (!(await deviceAllowed(db, scoped, spec, actor, access))) return hidden
    const review = await pinnedReview(payload, scoped, txid, spec, actor)
    if (!review || !match(review, input)) return conflict
    const digest = hmac([
      'store-handoff-v1',
      spec.siteId,
      spec.appId,
      spec.origin,
      spec.revision,
      actor.actorId,
      actor.deviceId,
      actor.sessionId,
      input,
    ])
    const prior = (
      await db.execute(
        sql`SELECT id,cart_id,cart_version,request_digest,expires_at,consumed_at FROM app_builder_store_handoffs WHERE device_id=${actor.deviceId}::uuid AND idempotency_key=${input.idempotencyKey}::uuid FOR UPDATE`,
      )
    ).rows[0] as Ticket | undefined
    if (prior) {
      if (prior.request_digest !== digest || !(Date.parse(prior.expires_at) > Date.now()))
        return conflict
      return ticketResponse(spec, prior)
    }
    const count = await db.execute(
      sql`SELECT count(*)::int AS total FROM app_builder_store_handoffs WHERE site_id=${spec.siteId}::uuid AND actor_id=${actor.actorId}::uuid AND created_at>clock_timestamp()-interval '24 hours'`,
    )
    if (Number(count.rows[0]?.total) >= 50) return { status: 429 }
    if (!(await deviceAllowed(db, scoped, spec, actor, access))) return hidden
    const created = (
      await db.execute(sql`INSERT INTO app_builder_store_handoffs(id,site_id,app_id,origin,spec_revision,actor_id,device_id,session_id,cart_id,cart_version,review_digest,idempotency_key,request_digest,expires_at)
  VALUES(${randomUUID()}::uuid,${spec.siteId}::uuid,${spec.appId}::uuid,${spec.origin},${spec.revision},${actor.actorId}::uuid,${actor.deviceId}::uuid,${actor.sessionId}::uuid,${input.cartId}::uuid,${input.cartVersion},${input.reviewDigest},${input.idempotencyKey}::uuid,${digest},clock_timestamp()+interval '5 minutes') RETURNING id,cart_id,cart_version,expires_at`)
    ).rows[0] as Ticket
    return ticketResponse(spec, created)
  })
}
/** Browser must independently authenticate the canonical member and explicitly
 * confirm current physical-only cart. Redirect to existing cart never grants
 * access or settles payment. Exact retries have no additional effect. */
export async function nativeStoreBrowser(
  payload: Payload,
  spec: AppSpec,
  browser: ActorBinding,
  id: string,
  confirm: boolean,
): Promise<Result> {
  if (
    spec.audience !== 'reader' ||
    browser.audience !== 'reader' ||
    !spec.features.includes('store') ||
    !z.string().uuid().safeParse(id).success ||
    !(await checkNativeActor(payload, spec, browser))
  )
    return hidden
  return transaction(payload, spec, async (db, scoped, txid) => {
    const row = (
      await db.execute(
        sql`SELECT id,actor_id,device_id,session_id,cart_id,cart_version,review_digest,request_digest,expires_at,consumed_at,confirmed_session_id FROM app_builder_store_handoffs WHERE id=${id}::uuid AND site_id=${spec.siteId}::uuid AND app_id=${spec.appId}::uuid AND spec_revision=${spec.revision} AND origin=${spec.origin} AND actor_id=${browser.actorId}::uuid AND expires_at>clock_timestamp() FOR UPDATE`,
      )
    ).rows[0] as Ticket | undefined
    if (!row) return hidden
    const actor: Device = {
      actorId: row.actor_id,
      deviceId: row.device_id,
      sessionId: row.session_id,
      audience: 'reader',
    }
    if (!(await deviceAllowed(db, scoped, spec, actor))) return hidden
    const session = await db.execute(
      sql`SELECT id FROM member_sessions WHERE id=${browser.sessionId}::uuid AND member_id=${browser.actorId}::uuid AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR SHARE`,
    )
    if (session.rows.length !== 1 || !(await checkNativeActor(scoped, spec, browser))) return hidden
    const review = await pinnedReview(payload, scoped, txid, spec, actor)
    if (
      !review ||
      !match(review, {
        cartId: row.cart_id,
        cartVersion: row.cart_version,
        reviewDigest: row.review_digest,
      })
    )
      return conflict
    if (row.consumed_at) {
      if (row.confirmed_session_id !== browser.sessionId) return hidden
      return { status: 200, confirmed: true, lines: review.lines }
    }
    if (confirm) {
      if (
        !(await deviceAllowed(db, scoped, spec, actor)) ||
        !(await checkNativeActor(scoped, spec, browser))
      )
        return hidden
      const changed = await db.execute(
        sql`UPDATE app_builder_store_handoffs SET consumed_at=clock_timestamp(),confirmed_session_id=${browser.sessionId}::uuid WHERE id=${id}::uuid AND consumed_at IS NULL AND expires_at>clock_timestamp() RETURNING id`,
      )
      if (changed.rows.length !== 1) return conflict
    }
    return { status: 200, confirmed: confirm, lines: review.lines }
  })
}
