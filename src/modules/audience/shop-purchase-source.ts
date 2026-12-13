import type { Payload } from 'payload'
import { COMMERCE_EVENT_TRIGGER, PAID_SHOP_ORDER_EVENT } from './automation-sources'
import { triggerAutomations } from './automation-executor'

function id(value: unknown): string {
  if (value && typeof value === 'object' && 'id' in value) return String(value.id ?? '')
  return typeof value === 'string' ? value : ''
}

export async function dispatchPaidShopOrder(payload: Payload, orderId: string) {
  if (!payload.collections.subscribers || !payload.collections['automation-definitions']) return
  const read = { depth: 0, overrideAccess: true, disableErrors: true } as const
  const order = await payload.findByID({ collection: 'orders', id: orderId, ...read })
  const siteId = id(order?.site)
  const sessionId = id(order?.checkoutSession)
  const source = order?.sourceSnapshot as {
    paymentIntentId?: string
    checkoutSessionId?: string
  } | null
  const receipt = order?.receipt as {
    state?: string
    paymentIntentId?: string
    amountMinor?: string
    currency?: string
    verifiedAt?: string
  } | null
  const productIds = (Array.isArray(order?.items) ? order.items : [])
    .map((item: unknown) =>
      item && typeof item === 'object' && 'productId' in item ? id(item.productId) : '',
    )
    .filter(Boolean)
  if (
    !order ||
    !siteId ||
    !sessionId ||
    !['paid', 'fulfilling', 'fulfilled'].includes(order.state) ||
    !productIds.length ||
    !source?.paymentIntentId ||
    source.checkoutSessionId !== sessionId ||
    receipt?.state !== 'issued' ||
    receipt.paymentIntentId !== source.paymentIntentId ||
    receipt.amountMinor !== order.amountMinor ||
    receipt.currency !== order.currency ||
    !/^[1-9][0-9]*$/.test(receipt.amountMinor ?? '') ||
    !receipt.verifiedAt ||
    !Number.isFinite(Date.parse(receipt.verifiedAt))
  )
    return
  const session = await payload.findByID({
    collection: 'checkout-sessions',
    id: sessionId,
    ...read,
  })
  if (!session || id(session.site) !== siteId) return
  const cartId = id(session.cart)
  if (!cartId) return
  const cart = await payload.findByID({ collection: 'carts', id: cartId, ...read })
  const memberId = id(cart?.member)
  // Customer-entered email is not proof of identity or permission.
  if (!memberId || id(cart?.site) !== siteId) return

  const found = await payload.find({
    collection: 'subscribers',
    where: {
      and: [
        { site: { equals: siteId } },
        { member: { equals: memberId } },
        { status: { equals: 'active' } },
      ],
    },
    limit: 2,
    depth: 0,
    overrideAccess: true,
  })
  if (found.docs.length !== 1) return
  await triggerAutomations(payload, {
    siteId,
    subscriberId: id(found.docs[0].id),
    triggerType: COMMERCE_EVENT_TRIGGER,
    sourceEventId: `${PAID_SHOP_ORDER_EVENT}:${orderId}`,
    shopPurchase: { productIds, paidAt: receipt.verifiedAt },
  })
}
