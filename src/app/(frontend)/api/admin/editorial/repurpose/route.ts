import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import {
  RepurposeError,
  createRepurposeDraft,
  decideRepurposeDraft,
  listRepurposeDrafts,
  type RepurposeDraftStatus,
  type RepurposeTargetKind,
} from '@/modules/editorial/repurpose'

/**
 * ACQ-01B — the HTTP mount for the RC3-14 repurpose staging
 * (baseline row 4: the workflow existed with NO route and NO UI;
 * this is the route half of the mount).
 *
 *   GET  ?siteId[&status]                       → staged drafts
 *   POST { action: 'create', siteId, sourceContentId, targetKind }
 *   POST { action: 'decide', siteId, draftId, decision }
 *
 * Two authorization layers, by design: the route requires an
 * operator grant for the site (the admin boundary every social
 * route uses), and the service itself asserts the actor's
 * community-manager standing from their linked member record (the
 * repurpose module's own rule). An operator with no linked member
 * cannot stage or decide — the service's staff assertion is the
 * authority, not this route.
 */

async function authorize(request: Request) {
  const payload = await getPayload({ config: configPromise })
  const auth = await payload.auth({ headers: request.headers })
  const grant = await resolveOperatorGrantContext(payload, auth?.user)
  if (!grant.authorized) return { error: 'Unauthorized.', status: 403 as const }
  return { payload, grant }
}

function siteForbidden(
  grant: Awaited<ReturnType<typeof resolveOperatorGrantContext>>,
  siteId: string,
) {
  return !grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)
}

function errorResponse(error: unknown) {
  if (error instanceof RepurposeError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
  }
  return NextResponse.json(
    { error: error instanceof Error ? error.message : 'The repurpose request failed.' },
    { status: 500 },
  )
}

export async function GET(request: Request) {
  try {
    const gate = await authorize(request)
    if ('error' in gate) return NextResponse.json({ error: gate.error }, { status: gate.status })
    const { searchParams } = new URL(request.url)
    const siteId = searchParams.get('siteId') ?? ''
    if (!siteId) return NextResponse.json({ error: 'siteId is required.' }, { status: 400 })
    if (siteForbidden(gate.grant, siteId)) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator access to this site.' },
        { status: 403 },
      )
    }
    const status = searchParams.get('status') as RepurposeDraftStatus | null
    const drafts = await listRepurposeDrafts(gate.payload, {
      siteId,
      status: status ?? undefined,
    })
    return NextResponse.json({ drafts })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const gate = await authorize(request)
    if ('error' in gate) return NextResponse.json({ error: gate.error }, { status: gate.status })
    const body = (await request.json()) as {
      action?: 'create' | 'decide'
      siteId?: string
      sourceContentId?: string
      targetKind?: RepurposeTargetKind
      draftId?: string
      decision?: 'approve' | 'reject'
    }
    const siteId = body.siteId ?? ''
    if (!siteId) return NextResponse.json({ error: 'siteId is required.' }, { status: 400 })
    if (siteForbidden(gate.grant, siteId)) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator access to this site.' },
        { status: 403 },
      )
    }
    const actorMemberId = gate.grant.user.member
    if (!actorMemberId) {
      return NextResponse.json(
        {
          error: 'The operator has no linked member record; repurposing requires member standing.',
          code: 'REPURPOSE_NO_STANDING',
        },
        { status: 403 },
      )
    }
    if ((body.action ?? 'create') === 'create') {
      if (!body.sourceContentId || !body.targetKind) {
        return NextResponse.json(
          { error: 'sourceContentId and targetKind are required.' },
          { status: 400 },
        )
      }
      const draft = await createRepurposeDraft(gate.payload, {
        siteId,
        actorMemberId,
        sourceContentId: body.sourceContentId,
        targetKind: body.targetKind,
      })
      return NextResponse.json({ draft })
    }
    if (!body.draftId || !body.decision) {
      return NextResponse.json({ error: 'draftId and decision are required.' }, { status: 400 })
    }
    const draft = await decideRepurposeDraft(gate.payload, {
      siteId,
      actorMemberId,
      draftId: body.draftId,
      decision: body.decision,
    })
    return NextResponse.json({ draft })
  } catch (error) {
    return errorResponse(error)
  }
}
