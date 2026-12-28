import { createHash, createHmac, randomUUID } from 'node:crypto'
import { createLocalReq, type Payload } from 'payload'
import { sql } from '@payloadcms/db-postgres'
import { z } from 'zod'
import { APP_PROTOCOL, canonicalAppJSON, type AppSpec } from './contracts'
import { type ActorBinding } from './native-grants'
import { appNativePool, checkNativeActor, resolveNativeApp } from './native-authority'
import {
  currentStaffGrant,
  effectiveEditorialActions,
  eligibleStaff,
} from './native-staff-dashboard'
import { transactionPayload } from '../core/transaction-payload'
import { loadConfig } from '../core/config'
import { publishReleaseArticleInTransaction } from '../editorial/persistence'
import { produceLocalFindings } from '../quality/service'
import { staffPublishOriginSupported, staffPublishSignInPath } from './native-staff-publish'
import {
  executeWorkflowActionInTransaction,
  getWorkflowItemForArticle,
  getWorkflowTemplate,
} from '../editorial/cmos-persistence'
import { WorkflowPermissionError, WorkflowStateError } from '../editorial/cmos-workflow'

import {
  ChangeProposalError,
  decideChangeProposalInTransaction,
} from '../editorial/change-proposals'

const base = {
  articleId: z.string().uuid(),
  permissionRevision: z.number().int().positive(),
  specRevision: z.number().int().positive(),
}
const Revision = {
  revisionId: z.string().uuid(),
  revisionHash: z.string().min(1).max(150),
  reviewDigest: z.string().regex(/^[0-9a-f]{64}$/),
  idempotencyKey: z.string().uuid(),
}
const Input = z.discriminatedUnion('action', [
  z.strictObject({ ...base, action: z.literal('read') }),
  z.strictObject({
    ...base,
    action: z.literal('proposal-read'),
    proposalId: z.string().uuid().optional(),
  }),
  z.strictObject({
    ...base,
    ...Revision,
    action: z.literal('proposal-decide'),
    proposalId: z.string().uuid(),
    proposalDigest: z.string().regex(/^[0-9a-f]{64}$/),
    decision: z.enum(['accepted', 'rejected']),
  }),
  z.strictObject({ ...base, ...Revision, action: z.literal('publish-prepare') }),
  z.strictObject({
    ...base,
    ...Revision,
    action: z.literal('publish'),
    intentId: z.string().uuid(),
  }),
  z.strictObject({ ...base, ...Revision, action: z.literal('submit') }),
  z.strictObject({
    ...base,
    ...Revision,
    action: z.literal('approve'),
    comment: z.string().trim().max(1000).optional(),
  }),
])
type ContentRow = {
  id: string
  family_id: string
  title: string
  status: string
  revision_id: string
  revision_hash: string
  published_id: string | null
  body: string | null
  snapshot_digest: string
  document: unknown | null
}

/** Canonical review actions, not generic workflow execution. The app permission epoch
 * and canonical actor, session, site and current document are locked in the same
 * transaction as the canonical workflow and the bounded idempotency receipt. */
export async function nativeStaffEditorial(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding & { deviceId: string },
  access: string,
  raw: unknown,
) {
  const parsed = Input.safeParse(raw)
  if (!parsed.success) return { status: 400 }
  const input = parsed.data
  const publishing = input.action === 'publish-prepare' || input.action === 'publish'
  if (
    spec.audience !== 'staff' ||
    actor.audience !== 'staff' ||
    input.specRevision !== spec.revision ||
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
    {
      user: { id: actor.actorId, collection: 'users' } as never,
      context: { editorialWorkflowAction: true },
    },
    payload,
  )
  req.transactionID = transactionID
  const tx = transactionPayload(payload, req)
  const rollback = async (status: number) => {
    await payload.db.rollbackTransaction(transactionID)
    return { status }
  }
  try {
    const valid = await db.execute(sql`
      SELECT d.id FROM app_builder_native_devices d
      JOIN app_builder_apps a ON a.site_id=d.site_id AND a.app_id=d.app_id
      JOIN admin_sessions s ON s.id=d.session_id AND s.user_id=d.actor_id
      JOIN users u ON u.id=d.actor_id
      JOIN sites site ON site.id=d.site_id
      JOIN app_builder_domain_proofs p ON p.site_id=d.site_id AND p.origin=d.origin
      WHERE d.id=${actor.deviceId}::uuid AND d.site_id=${spec.siteId}::uuid AND d.app_id=${spec.appId}::uuid AND d.revision=${spec.revision}
      AND a.latest_revision=d.revision AND d.origin=${spec.origin} AND d.audience='staff'
      AND d.actor_id=${actor.actorId}::uuid AND d.session_id=${actor.sessionId}::uuid
      AND d.access_hash=${createHash('sha256').update(access, 'ascii').digest('hex')} AND d.access_expires_at>clock_timestamp()
      AND d.refresh_expires_at>clock_timestamp() AND d.revoked_at IS NULL AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
      AND site.lifecycle='active' AND p.verified_until>clock_timestamp() FOR UPDATE OF d FOR SHARE OF a,s,u,site,p
    `)
    if (valid.rows.length !== 1) return await rollback(404)
    // Scoped operators may resolve by canonical member relation or email. Lock both
    // the matching member and site-role rows so removal cannot race the mutation.
    await db.execute(sql`SELECT m.id FROM members m JOIN users u ON (m.id=u.member_id OR (u.member_id IS NULL AND m.email=u.email))
      WHERE u.id=${actor.actorId}::uuid FOR SHARE OF m`)
    await db.execute(sql`SELECT r.id FROM member_site_roles r JOIN members m ON m.id=r.member_id
      JOIN users u ON (m.id=u.member_id OR (u.member_id IS NULL AND m.email=u.email))
      WHERE u.id=${actor.actorId}::uuid AND r.site_id=${spec.siteId}::uuid FOR SHARE OF r`)
    const user = await eligibleStaff(tx, spec, actor.actorId)
    const grant = await currentStaffGrant(appNativePool(payload), spec, actor.actorId)
    const actions = effectiveEditorialActions(grant, spec)
    if (
      !user ||
      !grant ||
      !actions.includes('read') ||
      !actions.includes(input.action === 'publish-prepare' ? 'publish' : input.action) ||
      (publishing &&
        (!['owner', 'administrator'].includes(user.role) || !staffPublishOriginSupported(spec))) ||
      (input.action === 'proposal-decide' && !actions.includes('proposal-read'))
    )
      return await rollback(404)
    if (grant.revision !== input.permissionRevision) return await rollback(409)
    if (publishing)
      await db.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${'publication:' + input.articleId},0))`,
      )
    const found = await db.execute(sql`
      SELECT c.id,af.id AS family_id,c.title,c.status,af.current_revision_id AS revision_id,af.document_hash AS revision_hash,
      af.latest_published_revision_id AS published_id,
      encode(sha256(convert_to(to_jsonb(c)::text,'UTF8')),'hex') AS snapshot_digest,
      CASE WHEN octet_length(af.document::text)<=32768 THEN af.document ELSE NULL END AS document,
      CASE WHEN octet_length(af.plain_text_projection)<=32768 THEN af.plain_text_projection ELSE NULL END AS body
      FROM content c JOIN article_family_content af ON af.content_id=c.id
      WHERE c.id=${input.articleId}::uuid AND c.site_id=${spec.siteId}::uuid
      AND af.current_revision_id IS NOT NULL FOR UPDATE OF c FOR SHARE OF af`)
    const row = found.rows[0] as ContentRow | undefined
    if (!row) return await rollback(404)
    // Apply the normal Payload ACL as well as the exact SQL tenant fence.
    const content = await tx
      .findByID({ collection: 'content', id: row.id, depth: 0, overrideAccess: false, user })
      .catch(() => null)
    if (!content) return await rollback(404)
    const current = await getWorkflowItemForArticle(tx, row.id, actor.actorId)
    if (
      current.currentRevisionId !== row.revision_id ||
      current.currentRevisionHash !== row.revision_hash
    )
      return await rollback(409)
    const envelope = {
      protocol: APP_PROTOCOL,
      audience: 'staff' as const,
      siteId: spec.siteId,
      appId: spec.appId,
      specRevision: spec.revision,
      permissionRevision: grant.revision,
    }
    const reviewDigest = createHmac('sha256', loadConfig().payloadSecret)
      .update(
        canonicalAppJSON([
          'staff-editorial-review-v1',
          spec.siteId,
          spec.appId,
          spec.origin,
          spec.revision,
          grant.revision,
          actor.actorId,
          actor.deviceId,
          row.id,
          row.revision_id,
          row.revision_hash,
          row.snapshot_digest,
        ]),
      )
      .digest('hex')
    const stillCurrent = async () => {
      const app = await resolveNativeApp(payload, new URL(spec.origin).host, 'staff', spec.appId)
      return (
        app?.revision === spec.revision &&
        app.origin === spec.origin &&
        (await checkNativeActor(payload, spec, actor))
      )
    }
    const separateLiveDraft =
      row.status === 'updated' && !!row.published_id && row.published_id !== row.revision_id
    const reviewBlocked =
      row.status === 'archived' ||
      (row.status === 'published' && !separateLiveDraft) ||
      (row.status === 'updated' && !separateLiveDraft)
    const proposalAction = input.action === 'proposal-read' || input.action === 'proposal-decide'
    if (proposalAction && row.status === 'archived') return await rollback(409)
    const proposalRows = async () =>
      (
        await db.execute(sql`
      SELECT id,base_revision_id,base_document_hash,status,created_by,decided_by,applied_revision_id
      FROM editorial_change_sets
      WHERE site_id=${spec.siteId}::uuid AND (article_id=${row.family_id}::uuid OR (article_id=${row.id}::uuid AND NOT EXISTS (SELECT 1 FROM article_family_content x WHERE x.id=${row.id}::uuid AND x.content_id<>${row.id}::uuid)))
      ORDER BY created_at DESC,id DESC LIMIT 21
    `)
      ).rows as Array<Record<string, unknown>>
    if (input.action === 'proposal-read' && !input.proposalId) {
      const rows = await proposalRows()
      if (!(await stillCurrent())) return await rollback(404)
      await payload.db.commitTransaction(transactionID)
      return {
        status: 200,
        data: {
          ...envelope,
          id: row.id,
          revisionId: row.revision_id,
          revisionHash: row.revision_hash,
          proposals: rows.slice(0, 20),
          hasMore: rows.length > 20,
        },
      }
    }
    const proposal =
      proposalAction && input.proposalId
        ? ((
            await db.execute(sql`
        SELECT id,base_revision_id,base_document_hash,status,created_by,decided_by,applied_revision_id,
          encode(sha256(convert_to(to_jsonb(p)::text,'UTF8')),'hex') AS snapshot_digest,
          CASE WHEN octet_length(proposed_document::text)<=32768 THEN proposed_document ELSE NULL END AS document,
          CASE WHEN octet_length(diff::text)<=32768 THEN diff ELSE NULL END AS diff
        FROM editorial_change_sets p WHERE id=${input.proposalId}::uuid AND site_id=${spec.siteId}::uuid
        AND (article_id=${row.family_id}::uuid OR (article_id=${row.id}::uuid AND NOT EXISTS (SELECT 1 FROM article_family_content x WHERE x.id=${row.id}::uuid AND x.content_id<>${row.id}::uuid))) FOR UPDATE
      `)
          ).rows[0] as
            | {
                id: string
                base_revision_id: string
                base_document_hash: string
                status: string
                created_by: string
                decided_by: string | null
                applied_revision_id: string | null
                snapshot_digest: string
                document: unknown | null
                diff: unknown | null
              }
            | undefined)
        : undefined
    if (proposalAction && !proposal) return await rollback(404)
    const proposalDigest = proposal
      ? createHmac('sha256', loadConfig().payloadSecret)
          .update(
            canonicalAppJSON([
              'staff-proposal-review-v1',
              reviewDigest,
              proposal.id,
              proposal.snapshot_digest,
            ]),
          )
          .digest('hex')
      : null
    if (input.action === 'proposal-read' && proposal) {
      const visibleProposal = {
        id: proposal.id,
        base_revision_id: proposal.base_revision_id,
        base_document_hash: proposal.base_document_hash,
        status: proposal.status,
        created_by: proposal.created_by,
        decided_by: proposal.decided_by,
        applied_revision_id: proposal.applied_revision_id,
        document: proposal.document,
        diff: proposal.diff,
      }
      const available =
        proposal.document !== null &&
        proposal.diff !== null &&
        row.document !== null &&
        row.body !== null
      if (!(await stillCurrent())) return await rollback(404)
      await payload.db.commitTransaction(transactionID)
      return {
        status: 200,
        data: {
          ...envelope,
          id: row.id,
          revisionId: row.revision_id,
          revisionHash: row.revision_hash,
          publicRevisionId: row.published_id,
          reviewDigest,
          proposalDigest,
          proposal: visibleProposal,
          reviewAvailable: available,
          canDecide:
            available &&
            proposal.status === 'proposed' &&
            actions.includes('proposal-decide') &&
            proposal.created_by !== actor.actorId &&
            proposal.base_revision_id === row.revision_id &&
            proposal.base_document_hash === row.revision_hash,
        },
      }
    }
    if (input.action === 'read') {
      if (!(await stillCurrent())) return await rollback(404)
      await payload.db.commitTransaction(transactionID)
      return {
        status: 200,
        data: {
          ...envelope,
          id: row.id,
          title: row.title,
          workflowStatus: current.status,
          revisionId: row.revision_id,
          revisionHash: row.revision_hash,
          publicRevisionId: row.published_id,
          reviewDigest,
          body: row.body,
          document: row.document,
          bodyAvailable: row.body !== null && row.document !== null,
          actions: reviewBlocked
            ? ['read']
            : actions.filter(
                (action) =>
                  action !== 'publish' ||
                  (['owner', 'administrator'].includes(user.role) &&
                    staffPublishOriginSupported(spec) &&
                    current.status === 'approved'),
              ),
          ...(reviewBlocked
            ? {
                reviewUnavailable:
                  'A separate live draft is required to review previously published content.',
              }
            : {}),
        },
      }
    }
    if (input.action === 'proposal-read') return await rollback(404)
    const digest = createHmac('sha256', loadConfig().payloadSecret)
      .update(
        canonicalAppJSON([
          'staff-editorial-v1',
          spec.siteId,
          spec.appId,
          spec.origin,
          actor.actorId,
          actor.deviceId,
          input,
        ]),
      )
      .digest('hex')
    const prior = (
      await db.execute(
        sql`SELECT digest,result FROM app_builder_staff_editorial_receipts WHERE device_id=${actor.deviceId}::uuid AND idempotency_key=${input.idempotencyKey}::uuid`,
      )
    ).rows[0] as { digest: string; result: unknown } | undefined
    if (prior) {
      if (prior.digest !== digest) return await rollback(409)
      if (!(await stillCurrent())) return await rollback(404)
      await payload.db.commitTransaction(transactionID)
      return { status: 200, data: prior.result }
    }
    if (reviewBlocked && input.action !== 'proposal-decide') return await rollback(409)
    if (
      row.revision_id !== input.revisionId ||
      row.revision_hash !== input.revisionHash ||
      reviewDigest !== input.reviewDigest ||
      row.body === null ||
      row.document === null
    )
      return await rollback(409)
    const count = (
      await db.execute(
        sql`SELECT count(*)::int AS count FROM app_builder_staff_editorial_receipts WHERE device_id=${actor.deviceId}::uuid`,
      )
    ).rows[0] as { count: number }
    if (count.count >= 1000) return await rollback(429)
    if (input.action === 'publish-prepare' || input.action === 'publish') {
      if (current.status !== 'approved' || current.qualityWaiver) return await rollback(409)
      const findings = await produceLocalFindings(tx, {
        targetType: 'document',
        targetId: row.family_id,
      })
      if (findings.some((f) => f.severity === 'publication_blocking')) return await rollback(409)
      if (!(await stillCurrent())) return await rollback(404)
      if (input.action === 'publish-prepare') {
        const id = randomUUID()
        await db.execute(sql`INSERT INTO app_builder_staff_publish_intents
        (id,device_id,actor_id,session_id,site_id,app_id,spec_revision,permission_revision,origin,article_id,revision_id,revision_hash,snapshot_digest,review_digest,expires_at)
        VALUES(${id}::uuid,${actor.deviceId}::uuid,${actor.actorId}::uuid,${actor.sessionId}::uuid,
        ${spec.siteId}::uuid,${spec.appId}::uuid,${spec.revision},${grant.revision},${spec.origin},${row.id}::uuid,
        ${row.revision_id}::uuid,${row.revision_hash},${row.snapshot_digest},${reviewDigest},clock_timestamp()+interval '5 minutes')`)
        const data = {
          ...envelope,
          id: row.id,
          revisionId: row.revision_id,
          intentId: id,
          browserUrl: spec.origin + staffPublishSignInPath(spec, id),
          publicRevisionId: row.published_id,
        }
        await db.execute(
          sql`INSERT INTO app_builder_staff_editorial_receipts(device_id,idempotency_key,digest,result) VALUES(${actor.deviceId}::uuid,${input.idempotencyKey}::uuid,${digest},${JSON.stringify(data)}::jsonb)`,
        )
        await payload.db.commitTransaction(transactionID)
        return { status: 200, data }
      }
      const proof = await db.execute(sql`SELECT i.id FROM app_builder_staff_publish_intents i
        JOIN admin_sessions s ON s.id=i.confirmed_session_id AND s.user_id=i.actor_id
        WHERE i.id=${input.intentId}::uuid AND i.device_id=${actor.deviceId}::uuid AND i.actor_id=${actor.actorId}::uuid
        AND i.session_id=${actor.sessionId}::uuid AND i.site_id=${spec.siteId}::uuid AND i.app_id=${spec.appId}::uuid
        AND i.origin=${spec.origin} AND i.spec_revision=${spec.revision} AND i.permission_revision=${grant.revision}
        AND i.article_id=${row.id}::uuid AND i.revision_id=${row.revision_id}::uuid AND i.revision_hash=${row.revision_hash}
        AND i.snapshot_digest=${row.snapshot_digest} AND i.review_digest=${reviewDigest}
        AND i.consumed_at IS NULL AND i.expires_at>clock_timestamp() AND i.confirmed_at IS NOT NULL
        AND s.id<>i.session_id AND s.authentication_method='webauthn-verified' AND s.created_at>=i.created_at
        AND s.created_at>clock_timestamp()-interval '5 minutes' AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
        FOR UPDATE OF i FOR SHARE OF s`)
      if (proof.rows.length !== 1) return await rollback(428)
      const published = await publishReleaseArticleInTransaction(payload, req, {
        articleId: row.id,
        revisionId: row.revision_id,
        actorId: actor.actorId,
        key: 'native-publish:' + input.intentId,
      })
      if (!published) return await rollback(409)
      const durable =
        await db.execute(sql`SELECT c.id FROM content c JOIN article_family_content af ON af.content_id=c.id
        WHERE c.id=${row.id}::uuid AND c.site_id=${spec.siteId}::uuid AND c.status='published'
        AND af.current_revision_id=${row.revision_id}::uuid AND af.latest_published_revision_id=${row.revision_id}::uuid
        AND af.document_hash=${row.revision_hash}`)
      if (durable.rows.length !== 1 || !(await stillCurrent())) return await rollback(409)
      const consumed = await db.execute(
        sql`UPDATE app_builder_staff_publish_intents i SET consumed_at=clock_timestamp()
        FROM admin_sessions s WHERE i.id=${input.intentId}::uuid AND s.id=i.confirmed_session_id
        AND i.consumed_at IS NULL AND i.expires_at>clock_timestamp()
        AND s.created_at>clock_timestamp()-interval '5 minutes'
        AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() RETURNING i.id`,
      )
      if (consumed.rows.length !== 1) return await rollback(428)
      const data = {
        ...envelope,
        id: row.id,
        revisionId: row.revision_id,
        revisionHash: row.revision_hash,
        publicRevisionId: row.revision_id,
        workflowStatus: 'published',
        actorId: actor.actorId,
        action: 'publish',
      }
      await db.execute(
        sql`INSERT INTO app_builder_staff_editorial_receipts(device_id,idempotency_key,digest,result) VALUES(${actor.deviceId}::uuid,${input.idempotencyKey}::uuid,${digest},${JSON.stringify(data)}::jsonb)`,
      )
      await payload.db.commitTransaction(transactionID)
      return { status: 200, data }
    }
    if (input.action === 'proposal-decide') {
      if (
        !proposal ||
        proposal.status !== 'proposed' ||
        proposalDigest !== input.proposalDigest ||
        proposal.document === null ||
        proposal.diff === null ||
        proposal.base_revision_id !== row.revision_id ||
        proposal.base_document_hash !== row.revision_hash
      )
        return await rollback(409)
      if (proposal.created_by === actor.actorId) return await rollback(403)
      const decided = await decideChangeProposalInTransaction(payload, req, {
        proposalId: input.proposalId,
        decision: input.decision,
        actor: { id: actor.actorId, role: user.role === 'staff' ? 'editor' : 'publisher' },
        actorUserId: actor.actorId,
      })
      const durable = (
        await db.execute(sql`SELECT c.status,af.current_revision_id,af.latest_published_revision_id
        FROM content c JOIN article_family_content af ON af.content_id=c.id
        WHERE c.id=${row.id}::uuid AND c.site_id=${spec.siteId}::uuid`)
      ).rows[0] as
        | {
            status: string
            current_revision_id: string
            latest_published_revision_id: string | null
          }
        | undefined
      if (
        !durable ||
        decided.status !== input.decision ||
        durable.latest_published_revision_id !== row.published_id ||
        (input.decision === 'accepted'
          ? !decided.appliedRevisionId ||
            durable.current_revision_id !== decided.appliedRevisionId ||
            durable.current_revision_id === row.revision_id ||
            !['draft', 'updated', 'correction'].includes(durable.status)
          : durable.current_revision_id !== row.revision_id || durable.status !== row.status)
      )
        return await rollback(409)
      if (!(await stillCurrent())) return await rollback(404)
      const data = {
        ...envelope,
        id: row.id,
        proposalId: decided.id,
        decision: decided.status,
        actorId: actor.actorId,
        revisionId: durable.current_revision_id,
        publicRevisionId: row.published_id,
      }
      await db.execute(
        sql`INSERT INTO app_builder_staff_editorial_receipts(device_id,idempotency_key,digest,result) VALUES(${actor.deviceId}::uuid,${input.idempotencyKey}::uuid,${digest},${JSON.stringify(data)}::jsonb)`,
      )
      await payload.db.commitTransaction(transactionID)
      return { status: 200, data }
    }
    // Require a distinct reviewer for the latest submission as well as the canonical
    // workflow template's existing owner/self-approval rules.
    if (
      input.action === 'approve' &&
      getWorkflowTemplate(current.templateId).preventSelfApproval &&
      [...current.auditTrail].reverse().find((a) => a.action === 'workflow.submitted_for_review')
        ?.actorId === actor.actorId
    )
      return await rollback(403)
    const result = await executeWorkflowActionInTransaction(payload, req, {
      articleId: row.id,
      action: input.action,
      actor: {
        id: actor.actorId,
        role: input.action === 'submit' || user.role === 'staff' ? 'editor' : 'publisher',
      },
      actorSiteId: spec.siteId,
      ...(input.action === 'approve' ? { comment: input.comment } : {}),
    })
    const durable = (
      await db.execute(sql`SELECT c.status,af.lifecycle,af.current_revision_id,af.latest_published_revision_id
      FROM content c JOIN article_family_content af ON af.content_id=c.id
      WHERE c.id=${row.id}::uuid AND c.site_id=${spec.siteId}::uuid`)
    ).rows[0] as
      | {
          status: string
          lifecycle: string
          current_revision_id: string
          latest_published_revision_id: string | null
        }
      | undefined
    if (
      !durable ||
      durable.current_revision_id !== row.revision_id ||
      durable.latest_published_revision_id !== row.published_id ||
      durable.status !== (separateLiveDraft ? 'updated' : result.status) ||
      durable.lifecycle !== result.status
    )
      return await rollback(409)
    if (!(await stillCurrent())) return await rollback(404)
    const data = {
      ...envelope,
      id: row.id,
      revisionId: row.revision_id,
      revisionHash: row.revision_hash,
      workflowStatus: result.status,
      publicRevisionId: row.published_id,
      actorId: actor.actorId,
      action: input.action,
    }
    await db.execute(
      sql`INSERT INTO app_builder_staff_editorial_receipts(device_id,idempotency_key,digest,result) VALUES(${actor.deviceId}::uuid,${input.idempotencyKey}::uuid,${digest},${JSON.stringify(data)}::jsonb)`,
    )
    await payload.db.commitTransaction(transactionID)
    return { status: 200, data }
  } catch (e) {
    await payload.db.rollbackTransaction(transactionID)
    if (e instanceof ChangeProposalError) return { status: e.status === 400 ? 409 : e.status }
    if (e instanceof WorkflowPermissionError) return { status: 403 }
    if (e instanceof WorkflowStateError) return { status: 409 }
    throw e
  }
}
