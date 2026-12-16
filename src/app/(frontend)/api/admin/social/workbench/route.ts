import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import { SocialEnqueueError } from '@/modules/social/enqueue'
import { assessDraftPlacements, type PlacementFormat } from '@/modules/social/placement'
import { prepareRepurposeWorkbench, previewRepurposeWorkbench } from '@/modules/social/workbench'

/**
 * ACQ-01B — the repurpose workbench mount (charter §5: the operator
 * action from the Social Command Center). Thin route over
 * `src/modules/social/workbench.ts`:
 *
 *   GET  ?siteId&sourceType&sourceId[&accountIds]  → candidate preview
 *        (zero writes)
 *   POST { action: 'preview' | 'prepare', ... }   → preview, or the
 *        full prepare (campaign adoption/creation + canonical
 *        enqueue + candidate application)
 *   POST { action: 'assess-draft', siteId, draftId } → ACQ-01D:
 *        (re)assess every variant's placement for the draft and
 *        persist the claim pair — the re-review action the dispatch
 *        gate points operators at after an account change.
 *
 * Authorization mirrors the social drafts route: an operator grant
 * is required, and a scoped operator may only touch their own sites.
 * All distribution writes go through the canonical enqueue service;
 * this route creates no queue, approves nothing, and calls no
 * provider.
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

/** The drafts route's active-site cookie fallback, mirrored. */
function cookieSiteId(request: Request): string {
  const match = (request.headers.get('cookie') || '').match(/renegade-active-site=([^;]+)/)
  return match ? match[1].trim() : ''
}

function errorResponse(error: unknown) {
  if (error instanceof SocialEnqueueError) {
    const status = error.code.endsWith('_NOT_FOUND')
      ? 404
      : error.code.endsWith('_SITE_MISMATCH')
        ? 403
        : 400
    return NextResponse.json({ error: error.message, code: error.code }, { status })
  }
  return NextResponse.json(
    { error: error instanceof Error ? error.message : 'The workbench request failed.' },
    { status: 500 },
  )
}

export async function GET(request: Request) {
  try {
    const gate = await authorize(request)
    if ('error' in gate) return NextResponse.json({ error: gate.error }, { status: gate.status })
    const { searchParams } = new URL(request.url)
    const siteId = searchParams.get('siteId') || cookieSiteId(request)
    const sourceType = searchParams.get('sourceType') ?? ''
    const sourceId = searchParams.get('sourceId') ?? ''
    if (!siteId || !sourceType || !sourceId) {
      return NextResponse.json(
        { error: 'siteId, sourceType and sourceId are required.' },
        { status: 400 },
      )
    }
    if (siteForbidden(gate.grant, siteId)) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator access to this site.' },
        { status: 403 },
      )
    }
    const accountIds = searchParams.get('accountIds')?.split(',').filter(Boolean)
    const preview = await previewRepurposeWorkbench(gate.payload as never, {
      siteId,
      sourceType,
      sourceId,
      accountIds: accountIds?.length ? accountIds : undefined,
    })
    return NextResponse.json(preview)
  } catch (error) {
    return errorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const gate = await authorize(request)
    if ('error' in gate) return NextResponse.json({ error: gate.error }, { status: gate.status })
    const body = (await request.json()) as {
      action?: 'preview' | 'prepare' | 'assess-draft'
      siteId?: string
      sourceType?: string
      sourceId?: string
      draftId?: string
      format?: PlacementFormat
      accountIds?: string[]
      goalKind?: string
      destinationType?: string
      destinationRef?: string
      locale?: string
    }
    const siteId = body.siteId || cookieSiteId(request)
    if (body.action === 'assess-draft') {
      if (!siteId || !body.draftId) {
        return NextResponse.json({ error: 'siteId and draftId are required.' }, { status: 400 })
      }
      if (siteForbidden(gate.grant, siteId)) {
        return NextResponse.json(
          { error: 'Forbidden. You do not have operator access to this site.' },
          { status: 403 },
        )
      }
      const assessments = await assessDraftPlacements(gate.payload as never, {
        siteId,
        draftId: body.draftId,
        format: body.format ?? null,
      })
      return NextResponse.json({ draftId: body.draftId, assessments })
    }
    const sourceType = body.sourceType ?? ''
    const sourceId = body.sourceId ?? ''
    if (!siteId || !sourceType || !sourceId) {
      return NextResponse.json(
        { error: 'siteId, sourceType and sourceId are required.' },
        { status: 400 },
      )
    }
    if (siteForbidden(gate.grant, siteId)) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator access to this site.' },
        { status: 403 },
      )
    }
    if ((body.action ?? 'prepare') === 'preview') {
      const preview = await previewRepurposeWorkbench(gate.payload as never, {
        siteId,
        sourceType,
        sourceId,
        accountIds: body.accountIds,
      })
      return NextResponse.json(preview)
    }
    const prepared = await prepareRepurposeWorkbench(gate.payload as never, {
      siteId,
      sourceType,
      sourceId,
      accountIds: body.accountIds,
      goalKind: body.goalKind,
      destinationType: body.destinationType,
      destinationRef: body.destinationRef,
      locale: body.locale,
      createdById: gate.grant.user.id || undefined,
    })
    return NextResponse.json(prepared)
  } catch (error) {
    return errorResponse(error)
  }
}
