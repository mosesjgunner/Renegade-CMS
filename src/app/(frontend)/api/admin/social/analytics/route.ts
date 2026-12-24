import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import { ingestAccountAnalytics, planAnalyticsPolls } from '@/modules/social/analytics-ingest'
import {
  analyticsReportToCsv,
  listAnalyticsReports,
  loadAnalyticsReport,
  runAnalyticsWeeklySummary,
  saveAnalyticsReport,
  updateAnalyticsSettings,
  type AnalyticsScope,
  type AnalyticsWindow,
} from '@/modules/social/analytics-report'

/**
 * SOI-09 — the analytics API (charter §7 SOI-09; gates A30–A33).
 *
 * GET returns the delivery telemetry the records actually prove
 * (kept from the ACQ-01F correction) plus the real report: the
 * persisted platform metrics per network (unavailable — never
 * zeros — where a platform reports nothing), the inbox care
 * measures with their denominators and exclusions, the labeled
 * first-party attribution section, like-for-like benchmarks and
 * the publish-time recommendations. POST dispatches the staff
 * actions: poll-now (ingest this site's accounts), save-report,
 * export-csv (the same report, same visibility), summary-now
 * (the weekly summary, on demand) and settings (weekly summary
 * toggle + the owner's X read cap). There is no send action on
 * this route: analytics reads and reports, it never acts.
 */

async function buildScope(request: Request): Promise<AnalyticsScope | NextResponse> {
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

const isScope = (value: AnalyticsScope | NextResponse): value is AnalyticsScope =>
  !(value instanceof NextResponse)

const windowFromDays = (days: number, now = new Date()): AnalyticsWindow => ({
  start: new Date(now.getTime() - days * 86_400_000).toISOString(),
  end: now.toISOString(),
})

export async function GET(request: Request) {
  const scope = await buildScope(request)
  if (!isScope(scope)) return scope
  const payload = await getPayload({ config: configPromise })
  const { searchParams } = new URL(request.url)
  const siteId = searchParams.get('siteId')
  const canonicalPostId = searchParams.get('canonicalPostId')
  const windowDays = Math.min(90, Math.max(1, Number(searchParams.get('windowDays') ?? 28) || 28))
  if (siteId && !scope.isGlobalOwner && !scope.authorizedSiteIds.includes(siteId))
    return NextResponse.json(
      { error: 'Forbidden. You do not have operator access to this site.' },
      { status: 403 },
    )
  try {
    // Delivery telemetry (ACQ-01F): what the delivery records
    // themselves prove — method and state, nothing invented.
    const siteIds = siteId ? [siteId] : scope.isGlobalOwner ? [] : scope.authorizedSiteIds
    const accounts = await payload.find({
      collection: 'social-accounts' as never,
      where: siteIds.length ? ({ site: { in: siteIds } } as never) : ({} as never),
      pagination: false,
      limit: 0,
      depth: 0,
      overrideAccess: true,
    })
    const accountIds = (accounts.docs as Array<{ id: string }>).map((doc) => String(doc.id))

    let variantIds: string[] | null = null
    if (canonicalPostId) {
      const drafts = await payload.find({
        collection: 'social-drafts' as never,
        where: { sourceContent: { equals: canonicalPostId } } as never,
        pagination: false,
        limit: 0,
        depth: 0,
        overrideAccess: true,
      })
      const draftIds = (drafts.docs as Array<{ id: string }>).map((doc) => String(doc.id))
      const variants = draftIds.length
        ? await payload.find({
            collection: 'social-network-variants' as never,
            where: { draft: { in: draftIds } } as never,
            pagination: false,
            limit: 0,
            depth: 0,
            overrideAccess: true,
          })
        : { docs: [] }
      variantIds = (variants.docs as Array<{ id: string }>).map((doc) => String(doc.id))
    }

    const externalPostsResult = accountIds.length
      ? await payload.find({
          collection: 'external-posts' as never,
          where: {
            and: [
              { account: { in: accountIds } },
              ...(variantIds ? [{ variant: { in: variantIds } }] : []),
            ],
          } as never,
          pagination: false,
          limit: 0,
          depth: 1,
          overrideAccess: true,
        })
      : { docs: [] }

    const deliveries = (externalPostsResult.docs as Array<Record<string, unknown>>).map((doc) => {
      const variant = (doc.variant ?? {}) as Record<string, unknown>
      return {
        deliveryId: String(doc.id),
        remotePostId: String(doc.remoteId || doc.id),
        network: typeof variant.network === 'string' ? variant.network : 'unknown',
        deliveryMethod: String(doc.deliveryMethod ?? ''),
        remoteState: String(doc.remoteState ?? ''),
        publishedAt: doc.publishedAt ?? null,
      }
    })

    // The SOI-09 report, per site in scope.
    const reportSiteIds = siteId
      ? [siteId]
      : scope.isGlobalOwner
        ? [
            ...new Set(
              (accounts.docs as Array<Record<string, unknown>>).map((doc) =>
                typeof doc.site === 'string'
                  ? doc.site
                  : String((doc.site as { id?: string } | null)?.id ?? ''),
              ),
            ),
          ]
            .filter(Boolean)
            .slice(0, 25)
        : scope.authorizedSiteIds
    const window = windowFromDays(windowDays)
    const reports = []
    for (const reportSiteId of reportSiteIds)
      reports.push(await loadAnalyticsReport(payload, scope, { siteId: reportSiteId, window }))
    const savedReports = siteId ? await listAnalyticsReports(payload, scope, { siteId }) : []
    const anyReported = reports.some((report) => report.platform.status === 'reported')

    return NextResponse.json({
      canonicalPostId,
      trackedDeliveriesCount: deliveries.length,
      deliveries,
      providerMetrics: anyReported
        ? {
            status: 'reported',
            note: 'Provider metrics are persisted by the SOI-09 ingestion writer and reported per network in `reports`; definitions differ per network and reach is never summed across networks.',
          }
        : {
            status: 'unavailable',
            reason:
              'The SOI-09 ingestion writer persists provider metrics, but none have been observed for this scope yet — unavailable is reported rather than zeros. First-party arrivals and conversions are measured on the telemetry dashboard.',
          },
      aggregate: null,
      window,
      reports,
      report: reports.length === 1 ? reports[0] : null,
      savedReports: savedReports.map((row) => ({
        id: String(row.id),
        label: row.label,
        config: row.config ?? {},
        lastGeneratedAt: row.lastGeneratedAt ?? null,
      })),
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to query social analytics.' },
      { status: 500 },
    )
  }
}

export async function POST(request: Request) {
  const scope = await buildScope(request)
  if (!isScope(scope)) return scope
  const payload = await getPayload({ config: configPromise })
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const action = String(body.action ?? '')
  const siteId = typeof body.siteId === 'string' ? body.siteId : ''
  if (!siteId)
    return NextResponse.json(
      { error: 'A siteId is required for analytics actions.' },
      { status: 400 },
    )
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(siteId))
    return NextResponse.json(
      { error: 'Forbidden. You do not have operator access to this site.' },
      { status: 403 },
    )
  const windowDays = Math.min(90, Math.max(1, Number(body.windowDays ?? 28) || 28))
  const window = windowFromDays(windowDays)
  try {
    switch (action) {
      case 'poll-now': {
        const accounts = await payload.find({
          collection: 'social-accounts' as never,
          where: { site: { equals: siteId } } as never,
          pagination: false,
          limit: 0,
          depth: 0,
          overrideAccess: true,
        })
        const docs = accounts.docs as Array<Record<string, unknown>>
        const plans = planAnalyticsPolls({
          accounts: docs.map((account) => ({
            id: String(account.id),
            network: String(account.network ?? ''),
            siteId,
          })),
        })
        const results = []
        for (const plan of plans) {
          if (plan.action !== 'poll') continue
          const account = docs.find((row) => String(row.id) === plan.accountId)
          results.push(await ingestAccountAnalytics(payload, account))
        }
        return NextResponse.json({ plans, results })
      }
      case 'save-report': {
        const label =
          typeof body.label === 'string' && body.label.trim()
            ? body.label.trim()
            : `Report — ${window.start.slice(0, 10)} to ${window.end.slice(0, 10)}`
        const saved = await saveAnalyticsReport(payload, scope, { siteId, label, window })
        return NextResponse.json({ id: saved.id, report: saved.report })
      }
      case 'export-csv': {
        const report = await loadAnalyticsReport(payload, scope, { siteId, window })
        return new NextResponse(analyticsReportToCsv(report), {
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="social-analytics-${siteId}.csv"`,
          },
        })
      }
      case 'summary-now': {
        const summaries = await runAnalyticsWeeklySummary(payload, { siteId })
        return NextResponse.json({ summaries })
      }
      case 'settings': {
        const settings = await updateAnalyticsSettings(payload, scope, {
          siteId,
          weeklySummaryEnabled:
            typeof body.weeklySummaryEnabled === 'boolean' ? body.weeklySummaryEnabled : undefined,
          xReadCapUsd:
            body.xReadCapUsd === null
              ? null
              : typeof body.xReadCapUsd === 'number'
                ? body.xReadCapUsd
                : undefined,
        })
        return NextResponse.json({ settings })
      }
      default:
        return NextResponse.json({ error: `Unknown analytics action: ${action}` }, { status: 400 })
    }
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Analytics action failed.' },
      { status: 500 },
    )
  }
}
