import { createHmac } from 'node:crypto'
import type { Payload } from 'payload'
import { z } from 'zod'
import { APP_PROTOCOL, canonicalAppJSON, type AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { checkNativeActor, resolveNativeApp } from './native-authority'
import { loadConfig } from '../core/config'
import {
  activeCartLifetimeWhere,
  cartExpiry,
  reResolveCart,
  type CartItem,
  type CatalogProductLookup,
  type VersionedCart,
} from '../commerce/cart'
import { catalogProductFromDocument } from '../commerce/catalog'
import { commerceRelationId } from '../commerce/cart-access'
import { classifyNativeCart } from './native-storefront-policy'

const Line = z.object({
  lineId: z.string().min(1).max(150),
  productId: z.string().uuid(),
  variantSku: z.string().min(1).max(200),
  quantity: z.number().int().min(1).max(9999),
  kind: z.string(),
  displaySnapshot: z.object({
    title: z.string().max(500),
    unitPriceMinor: z.string().regex(/^\d{1,12}$/),
    currency: z.string().regex(/^[A-Z]{3}$/),
  }),
})
const Lines = z.array(Line).max(100)
/** Advertise this specifically as physical cart review, never as digital billing. */
export async function nativeStoreReviewConfigured(
  payload: Payload,
  spec: AppSpec,
): Promise<boolean> {
  if (
    spec.audience !== 'reader' ||
    !spec.features.includes('store') ||
    !payload.collections.carts ||
    !payload.collections.products ||
    !payload.collections['merchant-connections']
  )
    return false
  const settings = await payload.findGlobal({
    slug: 'site-settings',
    depth: 0,
    overrideAccess: true,
  })
  return settings.adminExperience?.optionalCapabilities?.commerceCheckout === true
}
/** Read-only review: no cart changes, no price quote/payment link and no new
 * entitlement. The browser handoff must revalidate this exact current review. */
export async function nativeStoreReview(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding & { deviceId: string },
) {
  if (
    spec.audience !== 'reader' ||
    actor.audience !== 'reader' ||
    !spec.features.includes('store') ||
    !payload.collections.carts ||
    !payload.collections.products ||
    !(await checkNativeActor(payload, spec, actor))
  )
    return null
  const envelope = {
    protocol: APP_PROTOCOL,
    audience: 'reader',
    siteId: spec.siteId,
    appId: spec.appId,
    origin: spec.origin,
    offlineAllowed: false,
    specRevision: spec.revision,
  }
  const unavailable = (reason: string) => ({
    ...envelope,
    state: 'unavailable',
    reason,
  })
  const current = async () => {
    const fresh = await resolveNativeApp(payload, new URL(spec.origin).host, 'reader', spec.appId)
    return (
      fresh?.revision === spec.revision &&
      fresh.origin === spec.origin &&
      fresh.features.includes('store') &&
      (await checkNativeActor(payload, spec, actor))
    )
  }
  if (!(await nativeStoreReviewConfigured(payload, spec)))
    return (await current()) ? unavailable('disabled') : null
  const carts = await payload.find({
    collection: 'carts',
    depth: 0,
    overrideAccess: true,
    limit: 2,
    where: {
      and: [
        { site: { equals: spec.siteId } },
        { member: { equals: actor.actorId } },
        { state: { equals: 'active' } },
        activeCartLifetimeWhere(),
      ],
    },
  })
  if (!carts.docs.length) return (await current()) ? { ...envelope, state: 'empty' } : null
  if (carts.docs.length !== 1) return (await current()) ? unavailable('unknown') : null
  const cart = carts.docs[0],
    parsed = Lines.safeParse(cart.items)
  if (
    !parsed.success ||
    !Number.isSafeInteger(cart.version) ||
    cart.version < 1 ||
    !/^[A-Z]{3}$/.test(cart.currency) ||
    !(Date.parse(cartExpiry(cart)) > Date.now())
  )
    return (await current()) ? unavailable('unknown') : null
  if (!parsed.data.length) return (await current()) ? { ...envelope, state: 'empty' } : null
  const ids = [...new Set(parsed.data.map((l) => l.productId))]
  const result = await payload.find({
    collection: 'products',
    depth: 0,
    overrideAccess: true,
    limit: ids.length,
    where: {
      and: [
        { site: { equals: spec.siteId } },
        { id: { in: ids } },
        { state: { equals: 'published' } },
      ],
    },
  })
  const products = result.docs.map((p) => ({
    id: String(p.id),
    siteId: commerceRelationId(p.site),
    state: p.state,
    kind: p.kind,
    productCapabilities: p.productCapabilities,
  }))
  const kind = classifyNativeCart(spec.siteId, parsed.data, products)
  if (kind !== 'physical') return (await current()) ? unavailable(kind) : null
  const merchant = commerceRelationId(cart.merchantConnection)
  if (!merchant || !payload.collections['merchant-connections'])
    return (await current()) ? unavailable('unknown') : null
  const merchantRow = await payload
    .findByID({
      collection: 'merchant-connections',
      id: merchant,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  if (
    !merchantRow ||
    commerceRelationId(merchantRow.site) !== spec.siteId ||
    merchantRow.status !== 'active'
  )
    return (await current()) ? unavailable('unknown') : null
  const catalog: CatalogProductLookup[] = result.docs.map((p) => ({
    id: String(p.id),
    name: p.name,
    state: p.state ?? '',
    kind: p.kind ?? '',
    merchantConnectionId: commerceRelationId(p.merchantConnection),
    productCapabilities: Array.isArray(p.productCapabilities)
      ? (p.productCapabilities as string[])
      : [],
    variants: (p.variants ?? []) as unknown as CatalogProductLookup['variants'],
    offers: catalogProductFromDocument(p as unknown as Record<string, unknown>).offers,
  }))
  const safeCart: VersionedCart = {
    id: String(cart.id),
    siteId: spec.siteId,
    customerId: actor.actorId,
    merchantConnectionId: merchant,
    currency: cart.currency,
    version: cart.version,
    items: parsed.data as CartItem[],
    appliedCouponCodes: [],
    reconciliationNotes: [],
    expiresAt: cartExpiry(cart),
    createdAt: cart.createdAt,
    updatedAt: cart.updatedAt,
  }
  let resolved: ReturnType<typeof reResolveCart>
  try {
    resolved = reResolveCart({ cart: safeCart, products: catalog })
  } catch {
    return (await current()) ? unavailable('unknown') : null
  }
  if (
    resolved.cart.items.length !== parsed.data.length ||
    resolved.cart.items.some(
      (item, i) =>
        item.lineId !== parsed.data[i].lineId ||
        item.quantity !== parsed.data[i].quantity ||
        !item.offerId ||
        !item.offerVersion,
    )
  )
    return (await current()) ? unavailable('changed') : null
  const lines = resolved.cart.items.map((item) => ({
    productId: item.productId,
    variantSku: item.variantSku,
    quantity: item.quantity,
    offerId: item.offerId,
    offerVersion: item.offerVersion,
    unitPriceMinor: item.displaySnapshot.unitPriceMinor,
    title: item.displaySnapshot.title,
    currency: item.displaySnapshot.currency,
  }))
  const digest = createHmac('sha256', loadConfig().payloadSecret)
    .update(
      canonicalAppJSON([
        'native-store-review-v1',
        spec.origin,
        spec.siteId,
        spec.appId,
        spec.revision,
        actor.actorId,
        actor.deviceId,
        actor.sessionId,
        cart.id,
        cart.version,
        cart.updatedAt,
        merchant,
        lines,
      ]),
    )
    .digest('hex')
  // Check exact cart did not change during asynchronous product resolution.
  const reread = await payload
    .findByID({
      collection: 'carts',
      id: cart.id,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  if (
    !reread ||
    reread.version !== cart.version ||
    reread.updatedAt !== cart.updatedAt ||
    reread.state !== 'active' ||
    commerceRelationId(reread.member) !== actor.actorId ||
    commerceRelationId(reread.site) !== spec.siteId
  )
    return null
  if (!(await nativeStoreReviewConfigured(payload, spec)))
    return (await current()) ? unavailable('disabled') : null
  return (await current())
    ? {
        ...envelope,
        state: 'physical-review',
        cartId: cart.id,
        cartVersion: cart.version,
        reviewDigest: digest,
        lines,
        pricingNote:
          'Line prices only; tax, shipping and discounts are confirmed in browser checkout.',
      }
    : null
}
