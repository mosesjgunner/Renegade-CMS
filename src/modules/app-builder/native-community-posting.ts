import { createHash, createHmac } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'
import { z } from 'zod'
import { canonicalAppJSON, type AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { checkNativeActor } from './native-authority'
import { nativeVisibleThread, nativeCommunityAllowed } from './native-community'
import { loadConfig } from '../core/config'
import { transactionPayload } from '../core/transaction-payload'
import {
  CommunityError,
  createForumThreadWithReceipt,
  replyToForumThreadWithReceipt,
  queryDb,
  type DiscussionCommandReceipt,
} from '../community/service'
import { COMMUNITY_TERMS_KEY, projectCommunityTerms, readCommunityTerms } from '../community/terms'
import type { CommunityDiscussionRecord, CommunityPostRecord } from '../community/contracts'
import { assertMemberCanPost, ModerationActionError } from '../community/moderation-actions'

const uuid = z.string().uuid()
const base = {
  idempotencyKey: uuid,
  specRevision: z.number().int().positive(),
  policyId: uuid,
  policyVersion: z.number().int().positive(),
}
const TermsInput = z.strictObject({ ...base, accept: z.literal(true) })
// Native text only; current HTTP bounded body is 4 KiB, not an upload transport.
const body = z.string().trim().min(1).max(2000)
const ThreadInput = z.strictObject({
  ...base,
  forumId: uuid,
  title: z.string().trim().min(1).max(180),
  body,
})
const ReplyInput = z.strictObject({ ...base, threadId: uuid, body })
type DeviceActor = ActorBinding & { deviceId: string }
type Input = z.infer<typeof TermsInput> | z.infer<typeof ThreadInput> | z.infer<typeof ReplyInput>
type Action = 'terms' | 'thread' | 'reply'
type Db = { execute: (q: unknown) => Promise<{ rows: unknown[] }> }
type Receipt = {
  status: number
  receipt?: {
    policyId?: string
    policyVersion?: number
    acceptedAt?: string
    threadId?: string
    postId?: string
    replayed: boolean
  }
}
type Result = NonNullable<Receipt['receipt']>
const err = (status: number): Receipt => ({ status })
const unavailable = () => new CommunityError('Community action unavailable.', 404)
function txDb(payload: Payload, id: string | number): Db {
  const db = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[
    String(id)
  ]?.db
  if (!db) throw new CommunityError('Transactional storage unavailable.', 503)
  return db
}
const ctx = (spec: AppSpec, actor: ActorBinding) => ({
  siteId: spec.siteId,
  actor: {
    kind: 'member' as const,
    memberId: actor.actorId,
    status: 'active' as const,
    isStaff: false,
    isModerator: false,
  },
})
async function lockScope(
  db: Db,
  scoped: Payload,
  spec: AppSpec,
  actor: DeviceActor,
  access: string,
  posting: boolean,
) {
  await db.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${'native-community:' + spec.siteId + ':' + actor.actorId},0))`,
  )
  const hash = createHash('sha256').update(access, 'ascii').digest('hex')
  const locked = await db.execute(sql`SELECT m.status FROM app_builder_native_devices d
    JOIN app_builder_apps a ON a.site_id=d.site_id AND a.app_id=d.app_id
    JOIN member_sessions s ON s.id=d.session_id AND s.member_id=d.actor_id
    JOIN members m ON m.id=d.actor_id
    JOIN member_site_roles r ON r.site_id=d.site_id AND r.member_id=d.actor_id
    JOIN app_builder_domain_proofs p ON p.site_id=d.site_id AND p.origin=d.origin
    WHERE d.id=${actor.deviceId}::uuid AND d.site_id=${spec.siteId}::uuid AND d.app_id=${spec.appId}::uuid
    AND d.revision=${spec.revision} AND a.latest_revision=d.revision AND d.origin=${spec.origin} AND d.audience='reader'
    AND d.actor_id=${actor.actorId}::uuid AND d.session_id=${actor.sessionId}::uuid AND d.access_hash=${hash}
    AND d.revoked_at IS NULL AND d.access_expires_at>clock_timestamp() AND d.refresh_expires_at>clock_timestamp()
    AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND m.status IN ('active','restricted')
    AND m.deletion_requested_at IS NULL AND p.verified_until>clock_timestamp() FOR SHARE OF d,a,s,m,r,p`)
  if (locked.rows.length !== 1 || !(await nativeCommunityAllowed(scoped, spec, actor)))
    throw unavailable()
  if (posting && (locked.rows[0] as { status: string }).status !== 'active')
    throw new CommunityError('Posting suspended.', 403)
}
async function currentTerms(db: Db, spec: AppSpec) {
  await db.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${'policy:' + spec.siteId + ':' + COMMUNITY_TERMS_KEY},0))`,
  )
  const row = (
    await db.execute(
      sql`SELECT id,version,policy_payload FROM community_policies WHERE site_id=${spec.siteId}::uuid AND policy_key=${COMMUNITY_TERMS_KEY} ORDER BY version DESC LIMIT 1`,
    )
  ).rows
  return projectCommunityTerms(row[0] as Parameters<typeof projectCommunityTerms>[0])
}
async function accepted(db: Db, spec: AppSpec, actor: ActorBinding, policyId: string) {
  const result = await db.execute(sql`SELECT accepted_at FROM community_terms_acceptances
    WHERE site_id=${spec.siteId}::uuid AND member_id=${actor.actorId}::uuid AND policy_id=${policyId}::uuid`)
  return result.rows[0] as { accepted_at: Date | string } | undefined
}
const digest = (spec: AppSpec, actor: DeviceActor, action: Action, input: Input) =>
  createHmac('sha256', loadConfig().payloadSecret)
    .update(canonicalAppJSON([spec.siteId, spec.appId, actor.actorId, action, input]))
    .digest('hex')
async function priorReceipt(
  db: Db,
  spec: AppSpec,
  actor: DeviceActor,
  action: Action,
  input: Input,
) {
  const row = (
    await db.execute(sql`SELECT digest,action,result FROM app_builder_community_receipts
    WHERE site_id=${spec.siteId}::uuid AND app_id=${spec.appId}::uuid AND member_id=${actor.actorId}::uuid AND idempotency_key=${input.idempotencyKey}::uuid`)
  ).rows[0] as { digest: string; action: Action; result: Omit<Result, 'replayed'> } | undefined
  if (!row) {
    const count = (
      await db.execute(
        sql`SELECT count(*)::int AS count FROM app_builder_community_receipts WHERE site_id=${spec.siteId}::uuid AND member_id=${actor.actorId}::uuid`,
      )
    ).rows[0] as { count: number }
    if (count.count >= 1000) throw new CommunityError('Receipt limit reached.', 429)
    return null
  }
  if (row.action !== action || row.digest !== digest(spec, actor, action, input))
    throw new CommunityError('Request key already used.', 409)
  return { ...row.result, replayed: true }
}
async function saveReceipt(
  db: Db,
  spec: AppSpec,
  actor: DeviceActor,
  action: Action,
  input: Input,
  result: Omit<Result, 'replayed'>,
) {
  await db.execute(sql`INSERT INTO app_builder_community_receipts(site_id,app_id,member_id,idempotency_key,digest,action,result)
    VALUES(${spec.siteId}::uuid,${spec.appId}::uuid,${actor.actorId}::uuid,${input.idempotencyKey}::uuid,${digest(spec, actor, action, input)},${action},${JSON.stringify(result)}::jsonb)`)
  return { ...result, replayed: false }
}
function requirePolicy(policy: Awaited<ReturnType<typeof currentTerms>>, input: Input) {
  if (!policy) throw new CommunityError('Community terms are not configured.', 409)
  if (policy.id !== input.policyId || policy.version !== input.policyVersion)
    throw new CommunityError('Community terms changed.', 409)
  return policy
}
export async function nativeTerms(payload: Payload, spec: AppSpec, actor: ActorBinding) {
  if (!(await nativeCommunityAllowed(payload, spec, actor))) return null
  const policy = await readCommunityTerms(payload, spec.siteId)
  const row = (
    await queryDb<{ accepted_at: Date | string }>(
      payload,
      'SELECT accepted_at FROM community_terms_acceptances WHERE site_id=$1 AND member_id=$2 AND policy_id=$3',
      [spec.siteId, actor.actorId, policy?.id ?? null],
    )
  ).rows[0]
  let moderation = 'clear'
  const member = await queryDb<{ status: string }>(
    payload,
    'SELECT status FROM members WHERE id=$1',
    [actor.actorId],
  )
  if (member.rows[0]?.status !== 'active') moderation = 'restricted'
  else
    try {
      await assertMemberCanPost(payload, { siteId: spec.siteId, memberId: actor.actorId })
    } catch (e) {
      if (e instanceof ModerationActionError && e.status === 403) moderation = 'posting-suspended'
      else throw e
    }
  if (!(await nativeCommunityAllowed(payload, spec, actor))) return null
  return {
    state: !policy ? 'not-configured' : row ? 'accepted' : 'acceptance-required',
    policy,
    acceptedAt: row ? new Date(row.accepted_at).toISOString() : null,
    moderation,
  }
}
export async function nativeForums(payload: Payload, spec: AppSpec, actor: ActorBinding) {
  if (!(await nativeCommunityAllowed(payload, spec, actor))) return null
  const rows = await queryDb<{ id: string; name: string }>(
    payload,
    'SELECT id,name FROM forums WHERE site_id=$1 ORDER BY sort_order,id LIMIT 101',
    [spec.siteId],
  )
  if (!(await nativeCommunityAllowed(payload, spec, actor))) return null
  return { forums: rows.rows.slice(0, 100), incomplete: rows.rows.length > 100 }
}
export async function acceptNativeTerms(
  payload: Payload,
  spec: AppSpec,
  actor: DeviceActor,
  access: string,
  raw: unknown,
): Promise<Receipt> {
  const parsed = TermsInput.safeParse(raw)
  if (!parsed.success) return err(400)
  const input = parsed.data
  if (input.specRevision !== spec.revision || !(await nativeCommunityAllowed(payload, spec, actor)))
    return err(404)
  const id = await payload.db.beginTransaction()
  if (!id) return err(503)
  const req = await createLocalReq({}, payload)
  req.transactionID = id
  const scoped = transactionPayload(payload, req)
  const db = txDb(payload, id)
  try {
    await lockScope(db, scoped, spec, actor, access, false)
    const prior = await priorReceipt(db, spec, actor, 'terms', input)
    if (prior) {
      if (!(await accepted(db, spec, actor, input.policyId))) throw unavailable()
      await payload.db.commitTransaction(id)
      return { status: 200, receipt: prior }
    }
    const policy = requirePolicy(await currentTerms(db, spec), input)
    await db.execute(sql`INSERT INTO community_terms_acceptances(site_id,member_id,policy_id)
      VALUES(${spec.siteId}::uuid,${actor.actorId}::uuid,${policy.id}::uuid) ON CONFLICT DO NOTHING`)
    const row = await accepted(db, spec, actor, policy.id)
    if (!row) throw unavailable()
    const receipt = await saveReceipt(db, spec, actor, 'terms', input, {
      policyId: policy.id,
      policyVersion: policy.version,
      acceptedAt: new Date(row.accepted_at).toISOString(),
    })
    await payload.db.commitTransaction(id)
    return { status: 200, receipt }
  } catch (e) {
    await payload.db.rollbackTransaction(id)
    if (e instanceof CommunityError) return err(e.status)
    throw e
  }
}
async function visiblePost(
  db: Db,
  scoped: Payload,
  spec: AppSpec,
  actor: DeviceActor,
  threadId: string,
  postId: string,
) {
  const thread = await nativeVisibleThread(scoped, spec, actor, threadId)
  if (!thread) throw unavailable()
  const post =
    await db.execute(sql`SELECT id FROM discussion_posts WHERE id=${postId}::uuid AND discussion_id=${threadId}::uuid
    AND author_member_id=${actor.actorId}::uuid AND status='published' AND moderation_state='clear' FOR SHARE`)
  if (post.rows.length !== 1) throw unavailable()
}
export async function postNativeCommunity(
  payload: Payload,
  spec: AppSpec,
  actor: DeviceActor,
  access: string,
  action: 'thread' | 'reply',
  raw: unknown,
): Promise<Receipt> {
  const parsed = (action === 'thread' ? ThreadInput : ReplyInput).safeParse(raw)
  if (!parsed.success) return err(400)
  const input = parsed.data
  if (input.specRevision !== spec.revision || !(await nativeCommunityAllowed(payload, spec, actor)))
    return err(404)
  function hooks<T>(
    project: (value: T) => { threadId: string; postId: string },
  ): DiscussionCommandReceipt<T, Result> {
    return {
      async before(scoped, id) {
        const db = txDb(payload, id)
        await lockScope(db, scoped, spec, actor, access, true)
        const prior = await priorReceipt(db, spec, actor, action, input)
        if (prior) {
          if (!prior.threadId || !prior.postId) throw unavailable()
          await visiblePost(db, scoped, spec, actor, prior.threadId, prior.postId)
          return prior
        }
        const policy = requirePolicy(await currentTerms(db, spec), input)
        if (!(await accepted(db, spec, actor, policy.id)))
          throw new CommunityError('Accept current community terms first.', 409)
        if ('forumId' in input) {
          const forum = await db.execute(
            sql`SELECT id FROM forums WHERE id=${input.forumId}::uuid AND site_id=${spec.siteId}::uuid FOR SHARE`,
          )
          if (forum.rows.length !== 1) throw unavailable()
        } else {
          const thread = await db.execute(
            sql`SELECT id FROM discussions WHERE id=${input.threadId}::uuid AND site_id=${spec.siteId}::uuid FOR SHARE`,
          )
          if (
            thread.rows.length !== 1 ||
            !(await nativeVisibleThread(scoped, spec, actor, input.threadId))
          )
            throw unavailable()
        }
        return null
      },
      async after(scoped, id, value) {
        const db = txDb(payload, id)
        const result = project(value)
        if (!(await checkNativeActor(scoped, spec, actor))) throw unavailable()
        await visiblePost(db, scoped, spec, actor, result.threadId, result.postId)
        return saveReceipt(db, spec, actor, action, input, result)
      },
    }
  }
  try {
    const common = { siteId: spec.siteId, authorMemberId: actor.actorId, body: input.body }
    const result =
      'forumId' in input
        ? await createForumThreadWithReceipt(
            payload,
            { ...common, forumId: input.forumId, title: input.title, visibility: 'public' },
            ctx(spec, actor),
            hooks<{ discussion: CommunityDiscussionRecord; firstPost: CommunityPostRecord }>(
              (value) => ({ threadId: value.discussion.id, postId: value.firstPost.id }),
            ),
          )
        : await replyToForumThreadWithReceipt(
            payload,
            { ...common, discussionId: input.threadId },
            ctx(spec, actor),
            hooks<CommunityPostRecord>((value) => ({ threadId: input.threadId, postId: value.id })),
          )
    return { status: result.replayed ? 200 : 201, receipt: result }
  } catch (e) {
    if (e instanceof CommunityError) return err(e.status)
    throw e
  }
}
