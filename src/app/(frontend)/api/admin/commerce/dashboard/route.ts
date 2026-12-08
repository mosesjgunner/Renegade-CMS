/* eslint-disable @typescript-eslint/no-explicit-any */
import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { financeDashboardSummary } from '@/modules/commerce/payment-operations'
import { configuredPaymentProvider } from '@/modules/commerce/payment-provider'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'

const relationId = (value: any) =>
  typeof value === 'object' && value !== null ? String(value.id ?? '') : String(value ?? '')

export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const db: any = payload
  const auth = await payload.auth({ headers: request.headers })
  const grant = await resolveOperatorGrantContext(payload, auth?.user)
  if (!grant.authorized) return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })

  const siteId = new URL(request.url).searchParams.get('siteId')
  if (siteId && !grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)) {
    return NextResponse.json(
      { error: 'Forbidden. You do not have operator access to this site.' },
      { status: 403 },
    )
  }

  const where = siteId
    ? { site: { equals: siteId } }
    : grant.isGlobalOwner
      ? undefined
      : { site: { in: grant.authorizedSiteIds } }

  const merchantWhere = siteId
    ? { site: { equals: siteId } }
    : grant.isGlobalOwner
      ? undefined
      : { site: { in: grant.authorizedSiteIds } }

  const merchantIds = (
    await db.find({
      collection: 'merchant-connections',
      where: merchantWhere,
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })
  ).docs.map((row: any) => row.id)
  const [attempts, orders, refunds, disputes, inbox, reconciliationCases] = await Promise.all([
    db.find({
      collection: 'payment-attempts',
      where,
      limit: 500,
      sort: '-createdAt',
      depth: 0,
      overrideAccess: true,
    }),
    db.find({
      collection: 'orders',
      where,
      limit: 100,
      sort: '-createdAt',
      depth: 0,
      overrideAccess: true,
    }),
    db.find({
      collection: 'commerce-refunds',
      where,
      limit: 100,
      sort: '-createdAt',
      depth: 0,
      overrideAccess: true,
    }),
    db.find({
      collection: 'commerce-disputes',
      where,
      limit: 100,
      sort: '-createdAt',
      depth: 0,
      overrideAccess: true,
    }),
    db.find({
      collection: 'payment-webhook-events',
      where:
        siteId || !grant.isGlobalOwner
          ? {
              and: [
                { processingState: { in: ['failed', 'gap'] } },
                {
                  merchantConnection: {
                    in: merchantIds.length ? merchantIds : ['00000000-0000-0000-0000-000000000000'],
                  },
                },
              ],
            }
          : { processingState: { in: ['failed', 'gap'] } },
      limit: 100,
      sort: '-verifiedAt',
      depth: 0,
      overrideAccess: true,
    }),
    db.find({
      collection: 'commerce-reconciliation-cases',
      where: where
        ? { and: [where, { status: { equals: 'quarantined' } }] }
        : { status: { equals: 'quarantined' } },
      limit: 100,
      sort: '-createdAt',
      depth: 0,
      overrideAccess: true,
    }),
  ])
  const providerKeys = [...new Set((attempts.docs as any[]).map((row) => row.providerKey))]
  const health = await Promise.all(
    providerKeys.map(async (key) => {
      try {
        const provider = configuredPaymentProvider(key)
        return { providerKey: key, mode: provider.metadata.mode, ...(await provider.readiness()) }
      } catch (error) {
        return {
          providerKey: key,
          mode: undefined,
          ready: false,
          health: 'unavailable',
          reason: error instanceof Error ? error.message : 'unavailable',
        }
      }
    }),
  )
  const siteIds = [
    ...new Set(
      [
        ...orders.docs.slice(0, 50).map((row: any) => relationId(row.site)),
        ...refunds.docs.map((row: any) => relationId(row.site)),
      ].filter(Boolean),
    ),
  ]
  const siteRows = siteIds.length
    ? await db.find({
        collection: 'sites',
        where: { id: { in: siteIds } },
        pagination: false,
        depth: 0,
        overrideAccess: false,
        user: auth.user,
      })
    : { docs: [] }
  const siteNameById = new Map<string, string>(
    siteRows.docs.map((site: any) => [String(site.id), String(site.name)]),
  )
  const orderById = new Map<string, any>(orders.docs.map((order: any) => [String(order.id), order]))
  const attemptById = new Map<string, any>(
    attempts.docs.map((attempt: any) => [String(attempt.id), attempt]),
  )
  const actorId = String(auth.user?.id ?? '')
  return NextResponse.json(
    {
      summary: financeDashboardSummary(
        (attempts.docs as any[]).map((row) => ({
          state: row.state,
          amountMinor: row.amountMinor,
          currency: row.currency,
          createdAt: row.createdAt,
          reconciledAt: row.lastReconciledAt,
        })),
      ),
      summaryScope: {
        sampled: attempts.hasNextPage,
        rows: attempts.docs.length,
        totalRows: attempts.totalDocs,
      },
      health,
      orders: (orders.docs as any[]).slice(0, 50).map((row) => ({
        id: row.id,
        orderNumber: row.orderNumber,
        siteName: siteNameById.get(relationId(row.site)) ?? null,
        state: row.state,
        amountMinor: row.amountMinor,
        currency: row.currency,
        receiptNumber: row.receipt?.receiptNumber ?? null,
        createdAt: row.createdAt,
        auditEntries: Array.isArray(row.transitionLog)
          ? row.transitionLog.map((entry: any) => String(entry?.kind ?? 'updated'))
          : [],
      })),
      pendingActions: (attempts.docs as any[])
        .filter((row) => ['unknown', 'failed', 'processing'].includes(row.state))
        .slice(0, 50)
        .map((row) => ({
          id: row.id,
          state: row.state,
          amountMinor: row.amountMinor,
          currency: row.currency,
          createdAt: row.createdAt,
          safeActions: row.state === 'unknown' ? ['reconcile'] : [],
        })),
      refunds: (refunds.docs as any[]).map((row) => {
        const orderId = relationId(row.order)
        const order = orderById.get(orderId)
        const attempt = attemptById.get(relationId(row.paymentAttempt))
        const provider = health.find((value) => value.providerKey === attempt?.providerKey)
        return {
          id: row.id,
          orderId,
          orderNumber: order?.orderNumber ?? null,
          siteName: siteNameById.get(relationId(row.site)) ?? null,
          state: row.state,
          amountMinor: row.amountMinor,
          currency: row.currency,
          createdAt: row.createdAt,
          kind: row.kind,
          canApprove: row.state === 'awaiting-approval' && String(row.requestedBy) !== actorId,
          needsLocalReconciliation:
            row.state === 'succeeded' && row.providerEvidence?.localReconciliationRequired === true,
          providerKey: attempt?.providerKey ?? null,
          providerMode: provider?.mode ?? null,
        }
      }),
      disputes: (disputes.docs as any[]).map((row) => ({
        id: row.id,
        state: row.state,
        amountMinor: row.amountMinor,
        currency: row.currency,
        deadlineAt: row.deadlineAt ?? null,
      })),
      webhookFailures: (inbox.docs as any[]).map((row) => ({
        id: row.id,
        state: row.processingState,
        providerKey: row.providerKey,
        verifiedAt: row.verifiedAt,
        error: row.lastError ?? null,
      })),
      reconciliationCases: (reconciliationCases.docs as any[]).map((row) => ({
        id: row.id,
        reason: row.reason,
        createdAt: row.createdAt,
        status: row.status,
      })),
      disclaimer:
        'Operational ledger totals; not certified accounting or provider settlement balances.',
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}
