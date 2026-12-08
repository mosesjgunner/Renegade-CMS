import config from '@payload-config'
import { getPayload } from 'payload'
import {
  actionsForTarget,
  reviewActions,
  type ReviewAction,
} from '@/modules/community/moderation-review'
import { verifyCsrf } from '@/modules/identity/member-identity'
import { publicSiteForHost, samePublicOrigin } from '@/modules/public/site-scope'
import { resolveCommunityActor, CommunityError } from '@/modules/community/service'
import {
  applyModerationAction,
  ModerationActionError,
  verifyCommunityAuditChain,
} from '@/modules/community/moderation-actions'

export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const publicSiteId = await publicSiteForHost(payload, request.headers.get('host'))
  if (!publicSiteId) {
    return Response.json({ error: 'Publication site is unavailable.' }, { status: 404 })
  }

  if (!(await samePublicOrigin(payload, request))) {
    return Response.json({ error: 'Cross-origin request denied.' }, { status: 403 })
  }

  if (!verifyCsrf(request.headers)) {
    return Response.json({ error: 'Invalid CSRF token' }, { status: 403 })
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  if (body.siteId && String(body.siteId) !== publicSiteId) {
    return Response.json({ error: 'Site access denied.' }, { status: 404 })
  }
  const siteId = publicSiteId

  const actor = await resolveCommunityActor(payload, request.headers, siteId)
  if (!actor.isStaff && !actor.isModerator) {
    return Response.json({ error: 'Moderation privileges required' }, { status: 403 })
  }

  const action = body.action as never
  const targetType = String(body.targetType ?? '')
  const targetId = body.targetId ? String(body.targetId) : ''
  const reason = body.reason ? String(body.reason) : ''
  const caseId = body.caseId ? String(body.caseId) : ''
  const details = (body.details as Record<string, unknown>) ?? undefined
  const actorId = actor.memberId ?? actor.userId

  if (!action || !targetType || !targetId || !reason || !caseId || !actorId) {
    return Response.json(
      { error: 'caseId, action, targetType, targetId, and reason are required' },
      { status: 400 },
    )
  }

  // RC2-DEBT-24: a member sanction (suspend_posting / ban_member) submitted
  // without a scope used to default to 'object' with the profile as its
  // object, which matches nothing in the posting gate — the action returned
  // success while restricting nothing site-wide. Member sanctions now
  // default to site_global, and the applied scope is echoed in the response
  // so a caller can never silently believe a narrower sanction landed.
  const memberSanction = action === 'suspend_posting' || action === 'ban_member'
  const appliedScope = String(body.scope ?? (memberSanction ? 'site_global' : 'object'))
  const appliedScopeId = body.scopeId
    ? String(body.scopeId)
    : appliedScope === 'object'
      ? targetId
      : null

  const reviewed = body.reviewed === true
  if (reviewed && !request.headers.get('origin'))
    return Response.json(
      { error: 'A same-origin moderation request is required.' },
      { status: 403 },
    )
  if (
    reviewed &&
    (!actionsForTarget(targetType).includes(action as ReviewAction) ||
      reviewActions[action as ReviewAction].scope !== appliedScope ||
      appliedScopeId !== (appliedScope === 'object' ? targetId : null) ||
      reason.trim().length > 500)
  )
    return Response.json(
      { error: 'The reviewed action or scope is invalid for this report.' },
      { status: 422 },
    )

  try {
    const result = await applyModerationAction(payload, {
      siteId,
      caseId,
      actorMemberId: actorId,
      targetType,
      targetId,
      action,
      scope: appliedScope as never,
      scopeId: appliedScopeId,
      expiresAt: body.expiresAt ? String(body.expiresAt) : null,
      reason,
      details,
      requireOpenCase: reviewed,
    })
    return Response.json(
      {
        success: true,
        actionId: result.actionId,
        action,
        scope: appliedScope,
        scopeId: appliedScopeId,
        data: result,
      },
      { status: 200 },
    )
  } catch (err: unknown) {
    if (err instanceof CommunityError || err instanceof ModerationActionError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Moderation action failed' }, { status: 500 })
  }
}

export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const publicSiteId = await publicSiteForHost(payload, request.headers.get('host'))
  if (!publicSiteId) {
    return Response.json({ error: 'Publication site is unavailable.' }, { status: 404 })
  }

  const url = new URL(request.url)
  const querySiteId = url.searchParams.get('siteId')
  if (querySiteId && querySiteId !== publicSiteId) {
    return Response.json({ error: 'Site access denied.' }, { status: 404 })
  }
  const siteId = publicSiteId

  const actor = await resolveCommunityActor(payload, request.headers, siteId)
  if (!actor.isStaff && !actor.isModerator) {
    return Response.json({ error: 'Moderation privileges required' }, { status: 403 })
  }

  try {
    const pool = (payload.db as any).pool
    const query = pool?.query?.bind(pool)
    if (!query) {
      return Response.json({ error: 'Database access unavailable' }, { status: 500 })
    }

    const actionsRes = await query(
      `SELECT a.id, a.site_id AS "siteId", a.case_id AS "caseId", a.actor, a.target_type AS "targetType",
              a.target_id AS "targetId", a.action, a.reason, a.details, a.created_at AS "createdAt"
       FROM moderation_actions a
       WHERE a.site_id = $1
       ORDER BY a.created_at DESC
       LIMIT 50`,
      [siteId],
    )

    const auditRes = await query(
      `SELECT l.id, l.site_id AS "siteId", l.event_type AS "eventType", l.event_payload AS "payload",
              l.record_hash AS "hash", l.created_at AS "createdAt"
       FROM community_audit_log l
       WHERE l.site_id = $1
       ORDER BY l.created_at DESC
       LIMIT 50`,
      [siteId],
    )

    let auditValid: boolean | null = null
    try {
      auditValid = await verifyCommunityAuditChain(payload, siteId)
    } catch {
      // If no records yet or uninitialized
    }

    if (url.searchParams.get('view') === 'center')
      return Response.json(
        {
          actions: actionsRes.rows.map(
            ({
              id,
              targetType,
              action,
              reason,
              createdAt,
            }: {
              id: string
              targetType: string
              action: string
              reason: string
              createdAt: string
            }) => ({ id, targetType, action, reason, createdAt }),
          ),
          auditLog: auditRes.rows.map(
            ({
              id,
              eventType,
              hash,
              createdAt,
            }: {
              id: string
              eventType: string
              hash: string
              createdAt: string
            }) => ({ id, eventType, hash, createdAt }),
          ),
          auditValid,
        },
        { headers: { 'cache-control': 'private, no-store' } },
      )

    return Response.json({
      actions: actionsRes.rows,
      auditLog: auditRes.rows,
      auditValid,
    })
  } catch (err: unknown) {
    return Response.json({ error: 'Failed to fetch moderation data' }, { status: 500 })
  }
}
