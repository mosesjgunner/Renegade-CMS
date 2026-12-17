import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'

const relationId = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : String((value as { id?: string } | null | undefined)?.id ?? '')

/**
 * Social delivery telemetry — and an honest stop where provider
 * metrics begin.
 *
 * ACQ-01F correction: this route previously aggregated a `metrics`
 * field (and a `network` field, and a `canonicalPostId` filter) that
 * the external-posts collection has never had. No writer writes
 * provider metrics onto delivery rows, so the route aggregated zeros
 * and presented them as measurements — the SOI-01 audit's named
 * defect. The route now reports what the delivery records actually
 * prove (the deliveries themselves, their method and state) and
 * marks provider engagement metrics unavailable until an ingestion
 * writer exists (the collector in modules/social/analytics has no
 * production caller; wiring it is SOI-09's seam, not a number this
 * route may invent).
 */
export async function GET(request: Request) {
  try {
    const payload = await getPayload({ config: configPromise })
    const auth = await payload.auth({ headers: request.headers })
    const grant = await resolveOperatorGrantContext(payload, auth?.user)
    if (!grant.authorized) {
      return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const canonicalPostId = searchParams.get('canonicalPostId')
    const siteId = searchParams.get('siteId')
    if (siteId && !grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator access to this site.' },
        { status: 403 },
      )
    }

    // external-posts carries no site field; site scope is reached
    // through the delivery accounts, as everywhere else in social.
    const siteIds = siteId ? [siteId] : grant.isGlobalOwner ? [] : grant.authorizedSiteIds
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

    return NextResponse.json({
      canonicalPostId,
      trackedDeliveriesCount: deliveries.length,
      deliveries,
      providerMetrics: {
        status: 'unavailable',
        reason:
          'No ingestion writer persists provider engagement metrics for delivery records yet, so impressions, reach and engagement are not reported here rather than reported as zeros. First-party arrivals and conversions are measured on the telemetry dashboard.',
      },
      aggregate: null,
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to query social analytics.' },
      { status: 500 },
    )
  }
}
