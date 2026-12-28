import { createHash, createHmac } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'
import { z } from 'zod'
import type { AppSpec } from './contracts'
import { canonicalAppJSON } from './contracts'
import type { ActorBinding } from './native-grants'
import { checkNativeActor } from './native-authority'
import { nativeThread, nativePostSafetyTarget } from './native-community'
import { loadConfig } from '../core/config'
import { transactionPayload } from '../core/transaction-payload'
import { findSiteStanding } from '../community/site-standing'
import { setMemberRelation, ProfileAccessError, relationId } from '../community/profile-projection'
import { CommunityError, enforceCommunityWriteRateLimit } from '../community/service'
import {
  ingestModerationReport,
  type ModerationReportReceipt,
} from '../community/moderation-reports'

type DeviceActor = ActorBinding & { deviceId: string }
const uuid = z.string().uuid()
const rev = z.string().regex(/^[a-f0-9]{64}$/)
const base = { idempotencyKey: uuid, specRevision: z.number().int().positive() }
const postTarget = z.strictObject({
  threadId: uuid,
  postId: uuid,
  page: z.number().int().min(1).max(100),
})
const selector = z
  .strictObject({
    targetMemberId: uuid.optional(),
    post: postTarget.optional(),
    relationId: uuid.optional(),
  })
  .refine((v) => Number(!!v.targetMemberId) + Number(!!v.post) + Number(!!v.relationId) === 1)
export const NativeRelationInput = z
  .strictObject({
    ...base,
    targetMemberId: uuid.optional(),
    post: postTarget.optional(),
    relationId: uuid.optional(),
    kind: z.enum(['block', 'mute']),
    active: z.boolean(),
    expectedRevision: rev,
  })
  .refine(
    (v) =>
      selector.safeParse({
        targetMemberId: v.targetMemberId,
        post: v.post,
        relationId: v.relationId,
      }).success,
  )
export const NativeReportInput = z.strictObject({
  ...base,
  threadId: uuid,
  postId: uuid.optional(),
  page: z.number().int().min(1).max(100),
  reason: z.string().trim().min(1).max(120),
  details: z.string().trim().max(1000).optional(),
})
const hmac = (value: unknown) =>
  createHmac('sha256', loadConfig().payloadSecret).update(canonicalAppJSON(value)).digest('hex')
const hashToken = (value: string) => createHash('sha256').update(value, 'ascii').digest('hex')
const gate = (spec: AppSpec, actor: ActorBinding) =>
  spec.audience === 'reader' && actor.audience === 'reader' && spec.features.includes('community')
const error = (status: number) => ({ status })
const context = (spec: AppSpec, actor: ActorBinding) => ({
  siteId: spec.siteId,
  actor: {
    kind: 'member' as const,
    memberId: actor.actorId,
    status: 'active' as const,
    isStaff: false,
    isModerator: false,
  },
})
type RelationState = { targetMemberId: string; blocked: boolean; muted: boolean; revision: string }

async function relationState(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  targetId: string,
): Promise<RelationState | null> {
  if (
    !uuid.safeParse(targetId).success ||
    targetId === actor.actorId ||
    !(await findSiteStanding(payload, spec.siteId, targetId))
  )
    return null
  const found = await payload.find({
    collection: 'relationships',
    where: {
      and: [
        { site: { equals: spec.siteId } },
        { subject: { equals: actor.actorId } },
        { kind: { in: ['block', 'mute'] } },
        {
          pairKey: {
            in: ['block', 'mute'].flatMap((kind) => [
              kind + ':' + spec.siteId + ':' + actor.actorId + ':' + targetId,
              kind + ':' + actor.actorId + ':' + targetId,
            ]),
          },
        },
      ],
    },
    limit: 4,
    depth: 0,
    sort: 'id',
    overrideAccess: true,
  })
  if (found.hasNextPage) return null
  const rows = found.docs.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: row.status,
    updatedAt: row.updatedAt,
  }))
  return {
    targetMemberId: targetId,
    blocked: rows.some((r) => r.kind === 'block' && r.status === 'active'),
    muted: rows.some((r) => r.kind === 'mute' && r.status === 'active'),
    revision: hmac([spec.siteId, spec.appId, actor.actorId, targetId, rows]),
  }
}
type SafetySelector = z.infer<typeof selector>
async function safetyTarget(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  target: SafetySelector,
) {
  if (target.targetMemberId) return target.targetMemberId
  if (target.post)
    return nativePostSafetyTarget(
      payload,
      spec,
      actor,
      target.post.threadId,
      target.post.postId,
      target.post.page,
    )
  if (!target.relationId) return null
  const row = await payload
    .findByID({
      collection: 'relationships',
      id: target.relationId,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  if (
    !row ||
    relationId(row.site) !== spec.siteId ||
    relationId(row.subject) !== actor.actorId ||
    !['block', 'mute'].includes(row.kind ?? '')
  )
    return null
  return relationId(row.object)
}
function safetyProjection(state: RelationState, target: SafetySelector) {
  return target.targetMemberId
    ? state
    : { blocked: state.blocked, muted: state.muted, revision: state.revision }
}
export async function nativeCommunitySafety(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  raw: unknown,
) {
  const parsed = selector.safeParse(raw)
  if (!parsed.success || !gate(spec, actor) || !(await checkNativeActor(payload, spec, actor)))
    return null
  const target = await safetyTarget(payload, spec, actor, parsed.data)
  const state = target && (await relationState(payload, spec, actor, target))
  if (!state || !(await checkNativeActor(payload, spec, actor))) return null
  return safetyProjection(state, parsed.data)
}
export async function nativeCommunityRelation(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
  targetId: string,
) {
  if (!gate(spec, actor) || !(await checkNativeActor(payload, spec, actor))) return null
  return relationState(payload, spec, actor, targetId)
}
export async function nativeCommunityRelations(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding,
) {
  if (!gate(spec, actor) || !(await checkNativeActor(payload, spec, actor))) return null
  const found = await payload.find({
    collection: 'relationships',
    where: {
      and: [
        { site: { equals: spec.siteId } },
        { subject: { equals: actor.actorId } },
        { kind: { in: ['block', 'mute'] } },
        { status: { equals: 'active' } },
      ],
    },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  const targets = new Map<string, string>()
  for (const row of found.docs) {
    const target = relationId(row.object)
    if (target && !targets.has(target)) targets.set(target, String(row.id))
  }
  const states = await Promise.all(
    [...targets].map(async ([target, relationId]) => {
      const state = await relationState(payload, spec, actor, target)
      return state ? { relationId, ...safetyProjection(state, { relationId }) } : null
    }),
  )
  if (!(await checkNativeActor(payload, spec, actor))) return null
  return { relationships: states.filter(Boolean), incomplete: found.hasNextPage }
}

/** Device-bound canonical relation mutation + receipt committed in one Payload transaction.
 * Receipt stores only resulting booleans and opaque version, never personal content. */
export async function updateNativeCommunityRelation(
  payload: Payload,
  spec: AppSpec,
  actor: DeviceActor,
  access: string,
  raw: unknown,
) {
  const parsed = NativeRelationInput.safeParse(raw)
  if (!parsed.success) return error(400)
  if (
    !gate(spec, actor) ||
    parsed.data.specRevision !== spec.revision ||
    !/^[A-Za-z0-9_-]{43}$/.test(access)
  )
    return error(404)
  const txId = await payload.db.beginTransaction()
  if (!txId) return error(503)
  const req = await createLocalReq({}, payload)
  req.transactionID = txId
  const db = (
    payload.db as unknown as {
      sessions: Record<string, { db: { execute: (q: unknown) => Promise<{ rows: unknown[] }> } }>
    }
  ).sessions[txId].db
  const tx = transactionPayload(payload, req)
  const input = parsed.data
  const digest = hmac([spec.siteId, spec.appId, actor.actorId, 'relationship', input])
  try {
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${'native-community:' + spec.siteId + ':' + actor.actorId},0))`,
    )
    const valid =
      await db.execute(sql`SELECT d.id FROM app_builder_native_devices d JOIN app_builder_apps a ON a.site_id=d.site_id AND a.app_id=d.app_id
      JOIN member_sessions s ON s.id=d.session_id AND s.member_id=d.actor_id
      JOIN members m ON m.id=d.actor_id
      JOIN member_site_roles r ON r.site_id=d.site_id AND r.member_id=d.actor_id
      JOIN app_builder_domain_proofs p ON p.site_id=d.site_id AND p.origin=d.origin
      WHERE d.id=${actor.deviceId}::uuid AND d.site_id=${spec.siteId}::uuid AND d.app_id=${spec.appId}::uuid
      AND d.revision=${spec.revision} AND a.latest_revision=d.revision AND d.origin=${spec.origin} AND d.audience='reader'
      AND d.actor_id=${actor.actorId}::uuid AND d.session_id=${actor.sessionId}::uuid
      AND d.access_hash=${hashToken(access)} AND d.access_expires_at>clock_timestamp()
      AND d.refresh_expires_at>clock_timestamp() AND d.revoked_at IS NULL
      AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND m.status IN ('active','restricted')
      AND m.deletion_requested_at IS NULL AND p.verified_until>clock_timestamp() FOR SHARE OF d,a,s,m,r,p`)
    if (valid.rows.length !== 1 || !(await checkNativeActor(tx, spec, actor))) {
      await payload.db.rollbackTransaction(txId)
      return error(404)
    }
    const prior =
      await db.execute(sql`SELECT digest,action,result FROM app_builder_community_receipts
      WHERE site_id=${spec.siteId}::uuid AND app_id=${spec.appId}::uuid AND member_id=${actor.actorId}::uuid AND idempotency_key=${input.idempotencyKey}::uuid`)
    if (prior.rows.length) {
      const p = prior.rows[0] as { digest: string; action: string; result: RelationState }
      await payload.db.commitTransaction(txId)
      return p.digest === digest && p.action === 'relationship'
        ? { status: 200, receipt: { ...p.result, replayed: true } }
        : error(409)
    }
    const target = await safetyTarget(tx, spec, actor, input)
    const state = target && (await relationState(tx, spec, actor, target))
    if (!target || !state || !(await checkNativeActor(tx, spec, actor))) {
      await payload.db.rollbackTransaction(txId)
      return error(404)
    }
    if (state.revision !== input.expectedRevision) {
      await payload.db.rollbackTransaction(txId)
      return error(409)
    }
    // Bound and preserve replay receipts rather than silently allowing old retries to write again.
    const count = await db.execute(
      sql`SELECT count(*)::int AS count FROM app_builder_community_receipts WHERE site_id=${spec.siteId}::uuid AND member_id=${actor.actorId}::uuid`,
    )
    if (Number((count.rows[0] as { count: number }).count) >= 1000) {
      await payload.db.rollbackTransaction(txId)
      return error(429)
    }
    await setMemberRelation(tx, {
      siteId: spec.siteId,
      subjectId: actor.actorId,
      targetId: target,
      kind: input.kind,
      active: input.active,
    })
    const stateAfter = await relationState(tx, spec, actor, target)
    if (!stateAfter || !(await checkNativeActor(tx, spec, actor))) {
      await payload.db.rollbackTransaction(txId)
      return error(404)
    }
    const result = safetyProjection(stateAfter, input)
    await db.execute(sql`INSERT INTO app_builder_community_receipts(site_id,app_id,member_id,idempotency_key,digest,action,result)
      VALUES(${spec.siteId}::uuid,${spec.appId}::uuid,${actor.actorId}::uuid,${input.idempotencyKey}::uuid,${digest},'relationship',${JSON.stringify(result)}::jsonb)`)
    await payload.db.commitTransaction(txId)
    return { status: 200, receipt: { ...result, replayed: false } }
  } catch (e) {
    await payload.db.rollbackTransaction(txId)
    if (e instanceof ProfileAccessError) return error(e.status)
    throw e
  }
}

/** A report only targets a visible canonical thread or post. Its scoped receipt
 * is written by the existing moderation ingestion transaction, not separately. */
export async function reportNativeCommunity(
  payload: Payload,
  spec: AppSpec,
  actor: DeviceActor,
  access: string,
  raw: unknown,
) {
  const parsed = NativeReportInput.safeParse(raw)
  if (!parsed.success) return error(400)
  const input = parsed.data
  if (
    !gate(spec, actor) ||
    input.specRevision !== spec.revision ||
    !/^[A-Za-z0-9_-]{43}$/.test(access) ||
    !(await checkNativeActor(payload, spec, actor))
  )
    return error(404)
  const thread = await nativeThread(payload, spec, actor, input.threadId, input.page)
  if (!thread || (input.postId && !thread.posts.some((p) => p.id === input.postId)))
    return error(404)
  const digest = hmac([spec.siteId, spec.appId, actor.actorId, 'report', input])
  let replayed = false
  const receipt: ModerationReportReceipt = {
    async before(query) {
      await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        'native-community:' + spec.siteId + ':' + actor.actorId,
      ])
      const device = (
        await query<{ id: string }>(
          `SELECT d.id FROM app_builder_native_devices d
        JOIN app_builder_apps a ON a.site_id=d.site_id AND a.app_id=d.app_id
        JOIN member_sessions s ON s.id=d.session_id AND s.member_id=d.actor_id
        JOIN members m ON m.id=d.actor_id
        JOIN member_site_roles r ON r.site_id=d.site_id AND r.member_id=d.actor_id
        JOIN app_builder_domain_proofs p ON p.site_id=d.site_id AND p.origin=d.origin
        WHERE d.id=$1 AND d.site_id=$2 AND d.app_id=$3 AND d.revision=$4 AND a.latest_revision=d.revision AND d.origin=$5
        AND d.audience='reader' AND d.actor_id=$6 AND d.session_id=$7 AND d.access_hash=$8
        AND d.revoked_at IS NULL AND d.access_expires_at>clock_timestamp() AND d.refresh_expires_at>clock_timestamp()
        AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND m.status IN ('active','restricted')
        AND m.deletion_requested_at IS NULL AND p.verified_until>clock_timestamp()
        FOR SHARE OF d,a,s,m,r,p`,
          [
            actor.deviceId,
            spec.siteId,
            spec.appId,
            spec.revision,
            spec.origin,
            actor.actorId,
            actor.sessionId,
            hashToken(access),
          ],
        )
      ).rows[0]
      if (!device) throw new CommunityError('Report unavailable.', 404)
      const prior = (
        await query<{ digest: string; action: string; result: { reportId: string } }>(
          'SELECT digest,action,result FROM app_builder_community_receipts WHERE site_id=$1 AND app_id=$2 AND member_id=$3 AND idempotency_key=$4',
          [spec.siteId, spec.appId, actor.actorId, input.idempotencyKey],
        )
      ).rows[0]
      if (prior) {
        if (prior.digest !== digest || prior.action !== 'report')
          throw new CommunityError('Request key already used.', 409)
        const existing = (
          await query<{ reportId: string; caseId: string; targetSnapshotHash: string }>(
            'SELECT id AS "reportId",parent_case_id AS "caseId",target_snapshot_hash AS "targetSnapshotHash" FROM community_reports WHERE id=$1 AND site_id=$2 AND reporter_id=$3',
            [prior.result.reportId, spec.siteId, actor.actorId],
          )
        ).rows[0]
        if (!existing) throw new CommunityError('Report unavailable.', 404)
        replayed = true
        return existing
      }
      const count = (
        await query<{ count: number }>(
          'SELECT count(*)::int AS count FROM app_builder_community_receipts WHERE site_id=$1 AND member_id=$2',
          [spec.siteId, actor.actorId],
        )
      ).rows[0]
      if (Number(count.count) >= 1000)
        throw new CommunityError('The request receipt limit is reached.', 429)
      enforceCommunityWriteRateLimit(context(spec, actor), 'report')
      return null
    },
    async after(query, result) {
      await query(
        "INSERT INTO app_builder_community_receipts(site_id,app_id,member_id,idempotency_key,digest,action,result) VALUES($1,$2,$3,$4,$5,'report',$6::jsonb)",
        [
          spec.siteId,
          spec.appId,
          actor.actorId,
          input.idempotencyKey,
          digest,
          JSON.stringify({ reportId: result.reportId }),
        ],
      )
    },
  }
  try {
    const result = await ingestModerationReport(
      payload,
      {
        siteId: spec.siteId,
        reporterId: actor.actorId,
        targetType: input.postId ? 'post' : 'discussion',
        targetId: input.postId ?? input.threadId,
        reason: input.reason,
        details: input.details,
      },
      receipt,
    )
    return { status: replayed ? 200 : 201, receipt: { reportId: result.reportId, replayed } }
  } catch (e) {
    if (e instanceof CommunityError) return error(e.status)
    throw e
  }
}
