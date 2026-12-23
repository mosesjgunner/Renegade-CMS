import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import {
  createListeningStream,
  getListeningCoverage,
  getListeningStreamInScope,
  ingestXNotificationEmail,
  listListeningAlerts,
  listListeningObservations,
  listListeningStreams,
  promoteListeningObservation,
  syncListeningStream,
  updateListeningStream,
  type ListeningScope,
} from '@/modules/social/listening'

/**
 * SOI-07 — the listening API (charter §7 SOI-07; gates A23–A26).
 *
 * GET returns the operator's streams with their coverage rows
 * (source, last sync, retrieval status — `no-results` distinct
 * from `unavailable`), plus observations and alerts when a
 * `streamId` is named. POST dispatches the staff actions: create
 * and update streams, sync-now (runs the one-stream sync inline
 * and returns its recorded outcome), ingest one X notification
 * email into its stream (allowlist-gated, unverified-candidate),
 * and promote an observation — which only LINKS to an inbox item
 * that is already genuinely replyable. There is no send action
 * on this route and there never will be: listening is read-only.
 */

async function buildScope(request: Request): Promise<ListeningScope | NextResponse> {
  const payload = await getPayload({ config: configPromise })
  const auth = await payload.auth({ headers: request.headers })
  const grant = await resolveOperatorGrantContext(payload, auth?.user)
  if (!grant.authorized || !auth?.user)
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })
  return {
    actorId: String(auth.user.id),
    isGlobalOwner: Boolean(grant.isGlobalOwner),
    authorizedSiteIds: (grant.authorizedSiteIds ?? []).map(String),
  }
}

const isScope = (value: ListeningScope | NextResponse): value is ListeningScope =>
  !(value instanceof NextResponse)

export async function GET(request: Request) {
  const scope = await buildScope(request)
  if (!isScope(scope)) return scope
  const payload = await getPayload({ config: configPromise })
  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId') ?? undefined
  const streamId = url.searchParams.get('streamId') ?? undefined
  try {
    const [streams, coverage] = await Promise.all([
      listListeningStreams(payload, scope, { siteId }),
      getListeningCoverage(payload, scope, { siteId }),
    ])
    const body: Record<string, unknown> = { streams, coverage }
    if (streamId) {
      body.observations = await listListeningObservations(payload, scope, { streamId, limit: 50 })
      body.alerts = await listListeningAlerts(payload, scope, { streamId, limit: 25 })
    }
    return NextResponse.json(body)
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Listening read failed.' },
      { status: 400 },
    )
  }
}

export async function POST(request: Request) {
  const scope = await buildScope(request)
  if (!isScope(scope)) return scope
  const payload = await getPayload({ config: configPromise })
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body.action !== 'string')
    return NextResponse.json({ error: 'An action is required.' }, { status: 400 })
  try {
    switch (body.action) {
      case 'create-stream': {
        const stream = await createListeningStream(payload, scope, {
          siteId: String(body.siteId ?? ''),
          label: String(body.label ?? ''),
          kind: body.kind as never,
          accountId: body.accountId ? String(body.accountId) : undefined,
          network: body.network ? String(body.network) : undefined,
          query: body.query,
          sourceConfig: body.sourceConfig,
          cadenceMinutes: typeof body.cadenceMinutes === 'number' ? body.cadenceMinutes : undefined,
          alertConfig: body.alertConfig,
          monthlyCostCapUsd:
            typeof body.monthlyCostCapUsd === 'number' ? body.monthlyCostCapUsd : undefined,
        })
        return NextResponse.json({ stream })
      }
      case 'update-stream': {
        const stream = await updateListeningStream(payload, scope, String(body.streamId ?? ''), {
          label: body.label !== undefined ? String(body.label) : undefined,
          status: body.status as never,
          query: body.query,
          sourceConfig: body.sourceConfig,
          cadenceMinutes: typeof body.cadenceMinutes === 'number' ? body.cadenceMinutes : undefined,
          alertConfig: body.alertConfig,
          monthlyCostCapUsd:
            body.monthlyCostCapUsd === null
              ? null
              : typeof body.monthlyCostCapUsd === 'number'
                ? body.monthlyCostCapUsd
                : undefined,
        })
        return NextResponse.json({ stream })
      }
      case 'sync-now': {
        const streamId = String(body.streamId ?? '')
        await getListeningStreamInScope(payload, scope, streamId)
        const result = await syncListeningStream(payload, streamId)
        return NextResponse.json({ result })
      }
      case 'ingest-x-email': {
        const email = (body.email ?? {}) as Record<string, unknown>
        const result = await ingestXNotificationEmail(payload, scope, String(body.streamId ?? ''), {
          from: String(email.from ?? ''),
          subject: String(email.subject ?? ''),
          body: String(email.body ?? ''),
        })
        return NextResponse.json({ result })
      }
      case 'promote': {
        const result = await promoteListeningObservation(
          payload,
          scope,
          String(body.observationId ?? ''),
        )
        return NextResponse.json({ result })
      }
      default:
        return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 })
    }
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Listening action failed.' },
      { status: 400 },
    )
  }
}
