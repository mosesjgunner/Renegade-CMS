import { recordBrowserOutcome } from '@/modules/analytics/browser-events'
import { paidOrder } from '@/modules/analytics/operator-report'
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from 'node:crypto'
import { catalogSiteForHost } from '@/modules/commerce/site-scope'
import { deliveryGrantAvailable } from '@/modules/commerce/digital-delivery'
import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { resolveCommunityActor } from '@/modules/community/service'
import { verifyGuestOrderToken } from '@/modules/commerce/payment-operations'

const relationId = (value: any) =>
  typeof value === 'object' && value !== null ? String(value.id ?? '') : String(value ?? '')

export async function GET(request: Request) {
  const sessionId = new URL(request.url).searchParams.get('session') ?? ''
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(sessionId))
    return NextResponse.json({ error: 'A valid checkout session is required.' }, { status: 400 })
  const payload = await getPayload({ config })
  const db: any = payload
  const session: any = await payload
    .findByID({ collection: 'checkout-sessions', id: sessionId, depth: 1, overrideAccess: true })
    .catch(() => null)
  if (!session) return NextResponse.json({ error: 'Checkout not found.' }, { status: 404 })
  const siteId = relationId(session.site)
  const hostSite = await catalogSiteForHost(payload, request.headers.get('host')).catch(() => '')
  if (hostSite !== siteId)
    return NextResponse.json({ error: 'Checkout not found.' }, { status: 404 })
  const cart: any =
    typeof session.cart === 'object'
      ? session.cart
      : await payload.findByID({
          collection: 'carts',
          id: relationId(session.cart),
          depth: 0,
          overrideAccess: true,
        })
  const ownerId = relationId(cart.member ?? cart.owner)
  let authorized = false
  if (ownerId) {
    const actor = await resolveCommunityActor(payload, request.headers, siteId)
    authorized = actor.kind !== 'anonymous' && actor.memberId === ownerId
  } else {
    const cookie = request.headers.get('cookie') ?? ''
    const token = cookie
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`renegade_checkout_${sessionId}=`))
      ?.slice(`renegade_checkout_${sessionId}=`.length)
    const secret =
      process.env.COMMERCE_GUEST_ORDER_SECRET ??
      (process.env.NODE_ENV === 'production' ? '' : 'development-commerce-guest-secret-32')
    authorized = Boolean(
      token && secret && verifyGuestOrderToken(token, { orderId: sessionId, siteId }, secret),
    )
  }
  if (!authorized)
    return NextResponse.json(
      { error: 'Checkout access denied.' },
      { status: 403, headers: { 'Cache-Control': 'private, no-store' } },
    )
  const attempts = await db.find({
    collection: 'payment-attempts',
    where: { checkoutSession: { equals: sessionId } },
    sort: '-attempt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const orders = await payload.find({
    collection: 'orders',
    where: { checkoutSession: { equals: sessionId } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const attempt: any = attempts.docs[0]
  const order: any = orders.docs[0]
  if (order && paidOrder(order))
    await recordBrowserOutcome(payload, request, siteId, {
      id: String(order.id),
      collection: 'orders',
      eventType: 'payment_completed',
    })
  const downloads: Array<{ path: string; label: string }> = []
  if (order && ['paid', 'fulfilled'].includes(order.state)) {
    for (const entry of order.fulfillmentExtension?.downloads ?? []) {
      if (
        typeof entry.path !== 'string' ||
        !/^\/api\/commerce\/download\/[A-Za-z0-9_-]{43}$/.test(entry.path)
      )
        continue
      const key = entry.path.split('/').pop()
      const grants = await payload.find({
        collection: 'digital-delivery-grants',
        where: {
          and: [
            { site: { equals: siteId } },
            { grantKeyHash: { equals: createHash('sha256').update(key).digest('hex') } },
          ],
        },
        depth: 1,
        limit: 1,
        overrideAccess: true,
      })
      const grant = grants.docs[0]
      if (grant && deliveryGrantAvailable(grant))
        downloads.push({
          path: entry.path,
          label: 'Download purchased file ' + String(entry.variantSku),
        })
    }
  }
  // RC3-20 SHOP-UX Pass 06: shipment-split visibility. Groups come from the
  // order's frozen fulfillment split; shipment status and tracking come
  // from the canonical fulfillment records (manual packages and POD jobs)
  // — only facts recorded on those records are shown, never invented.
  type ShipmentView = {
    label: string
    status: string
    carrier: string | null
    trackingNumber: string | null
    trackingUrl: string | null
    shippedAt: string | null
  }
  let fulfillment: {
    groups: Array<{ kind: string; itemCount: number; state: string | null }>
    shipments: ShipmentView[]
  } | null = null
  if (order) {
    const groups = (
      Array.isArray(order.downstreamInstructions) ? order.downstreamInstructions : []
    ).map((group: any) => ({
      kind: String(group.fulfillmentKind ?? group.kind ?? 'physical'),
      itemCount: Array.isArray(group.items)
        ? group.items.reduce((sum: number, item: any) => sum + Number(item.quantity ?? 1), 0)
        : 0,
      state: group.state ? String(group.state) : null,
    }))
    const shipments: ShipmentView[] = []
    const [packages, jobs] = await Promise.all([
      payload
        .find({
          collection: 'manual-fulfillment-packages',
          where: { order: { equals: order.id } },
          sort: 'packageIndex',
          limit: 50,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => ({ docs: [] as any[] })),
      payload
        .find({
          collection: 'pod-jobs',
          where: { order: { equals: order.id } },
          sort: 'packageIndex',
          limit: 50,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => ({ docs: [] as any[] })),
    ])
    for (const pkg of packages.docs as any[]) {
      const external = pkg.externalFulfillment ?? {}
      shipments.push({
        label: `Package ${Number(pkg.packageIndex ?? 0) + 1}`,
        status: String(pkg.status ?? ''),
        carrier: external.carrier ? String(external.carrier) : null,
        trackingNumber: external.trackingNumber ? String(external.trackingNumber) : null,
        trackingUrl: external.trackingUrl ? String(external.trackingUrl) : null,
        shippedAt: external.shippedAt ? String(external.shippedAt) : null,
      })
    }
    for (const job of jobs.docs as any[]) {
      shipments.push({
        label: `Made-to-order package ${Number(job.packageIndex ?? 0) + 1}`,
        status: String(job.state ?? ''),
        carrier: job.trackingCarrier ? String(job.trackingCarrier) : null,
        trackingNumber: job.trackingNumber ? String(job.trackingNumber) : null,
        trackingUrl: job.trackingUrl ? String(job.trackingUrl) : null,
        shippedAt: job.shippedAt ? String(job.shippedAt) : null,
      })
    }
    fulfillment = { groups, shipments }
  }
  return NextResponse.json(
    {
      downloads,
      checkout: { id: session.id, state: session.state, expiresAt: session.expiresAt },
      payment: attempt
        ? {
            state: attempt.state,
            ...(attempt.failure?.code === 'booking-hold-unavailable'
              ? { bookingReviewRequired: true }
              : {}),
            amountMinor: attempt.amountMinor,
            currency: attempt.currency,
            lastReconciledAt: attempt.lastReconciledAt ?? null,
          }
        : null,
      order: order
        ? {
            id: order.id,
            orderNumber: order.orderNumber,
            state: order.state,
            amountMinor: order.amountMinor,
            currency: order.currency,
            receiptNumber: order.receipt?.receiptNumber ?? null,
            history: (order.transitionLog ?? []).map((entry: any) => ({
              kind: String(entry.kind ?? entry.to ?? 'updated'),
              at: String(entry.at ?? ''),
              amountMinor: entry.amountMinor == null ? null : String(entry.amountMinor),
            })),
            refund: order.refundExtension
              ? {
                  state: String(order.refundExtension.state),
                  amountMinor: String(order.refundExtension.refundedAmountMinor ?? '0'),
                }
              : null,
            items: Array.isArray(order.items)
              ? order.items.map((item: any) => ({
                  productId: String(item.productId ?? ''),
                  variantSku: String(item.variantSku ?? ''),
                  title: String(
                    item.title ?? item.displaySnapshot?.title ?? item.variantSku ?? 'Item',
                  ),
                  quantity: Number(item.quantity ?? 1),
                  unitAmountMinor: String(
                    item.unitAmountMinor ??
                      item.unitPriceMinor ??
                      item.displaySnapshot?.unitPriceMinor ??
                      '0',
                  ),
                  lineAmountMinor: String(
                    item.lineAmountMinor ?? item.totalAmountMinor ?? item.amountMinor ?? '0',
                  ),
                  currency: String(item.currency ?? order.currency),
                }))
              : [],
            totalsSnapshot: order.totalsSnapshot
              ? {
                  subtotalMinor: String(order.totalsSnapshot.subtotalMinor ?? order.amountMinor),
                  adjustmentsTotalMinor: String(order.totalsSnapshot.adjustmentsTotalMinor ?? '0'),
                  netShippingMinor: String(order.totalsSnapshot.netShippingMinor ?? '0'),
                  taxTotalMinor: String(order.totalsSnapshot.taxTotalMinor ?? '0'),
                  grandTotalMinor: String(
                    order.totalsSnapshot.grandTotalMinor ?? order.amountMinor,
                  ),
                  currency: String(order.totalsSnapshot.currency ?? order.currency),
                }
              : null,
            fulfillment,
          }
        : null,
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}
