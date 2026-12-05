/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-10 Marketplace (#52) — the headline journey over HTTP with two
 * real distinct shops (rc2-world sites A and B):
 *
 *  - Shop A enrolls as a HOSTED shop (Market free) in San Antonio and
 *    lists its own published product.
 *  - Shop B enrolls as a SELF-HOSTED shop in Austin with an RSA
 *    catalog key. A tampered signed catalog is rejected and recorded;
 *    the correctly signed catalog is accepted into discovery.
 *  - Discovery is local-centric: from an Austin buyer, B's listings
 *    sort before A's, with real distances.
 *  - A guest buys from each shop through that shop's OWN checkout
 *    (local-test rails). The persisted orders accrue market fees:
 *    A pays 0 (hosted-free); B pays exactly 50 + 2% of 1500 = 80.
 *    Settlement replay cannot mint a second fee.
 *  - A full refund of B's order reverses B's fee.
 *  - An operator takedown removes a listing from discovery, and B's
 *    next signed catalog cannot quietly resurrect it. Cross-site
 *    admin actions are denied.
 *  - Earn depth: B's statement carries the Market lines (gross, fees
 *    charged/reversed/outstanding) and the business rollup.
 */
import { createSign, generateKeyPairSync } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import config from '../../src/payload.config'
import { buildRc2World, teardownRc2World, type Rc2World } from '../fixtures/rc2-world'
import { reviewCatalogFixture } from '../helpers/review-catalog-fixture'
import { loadConfig } from '../../src/modules/core/config'
import { createPasskeySession } from '../../src/modules/operations/passkey-auth'
import { POST as cartRoute } from '../../src/app/(frontend)/api/commerce/cart/route'
import { POST as proposalRoute } from '../../src/app/(frontend)/api/commerce/proposal/route'
import { GET as methodsRoute } from '../../src/app/(frontend)/api/commerce/checkout/methods/route'
import { POST as initiateRoute } from '../../src/app/(frontend)/api/commerce/checkout/initiate/route'
import { POST as confirmRoute } from '../../src/app/(frontend)/api/commerce/checkout/test/confirm/route'
import { POST as refundsRoute } from '../../src/app/(frontend)/api/admin/commerce/refunds/route'
import { POST as catalogRoute } from '../../src/app/(frontend)/api/marketplace/catalog/route'
import { GET as discoverRoute } from '../../src/app/(frontend)/api/marketplace/discover/route'
import { POST as sellersRoute } from '../../src/app/(frontend)/api/admin/marketplace/sellers/route'
import { POST as listingsRoute } from '../../src/app/(frontend)/api/admin/marketplace/listings/route'
import { processPaymentEventTask } from '../../src/modules/commerce/tasks'
import { accrueMarketFeeForOrder } from '../../src/modules/marketplace/service'
import { canonicalCatalogPayload } from '../../src/modules/marketplace/contracts'
import { statementForSite } from '../../src/modules/monetization/earn-service'

let payload: Payload
let world: Rc2World
let cookieA = ''
let cookieB = ''
let sellerAId = ''
let sellerBId = ''
let productAId = ''
let capabilityAId = ''
let productBId = ''
let skuB = ''
let orderAId = ''
let orderBId = ''
let orderBGross = ''
let orderAGross = ''
let expectedFeeB = ''
let bPrivateKeyPem = ''
let bPublicKeyPem = ''

const catalogItems = [
  {
    externalRef: 'b-widget',
    title: 'Austin Widget',
    priceAmountMinor: '1500',
    currency: 'USD',
    stockingMode: 'own-inventory',
  },
  {
    externalRef: 'b-drop',
    title: 'Austin Dropship Gadget',
    priceAmountMinor: '4200',
    currency: 'USD',
    stockingMode: 'dropship',
  },
]

function jsonRequest(
  url: string,
  host: string,
  body: unknown,
  cookie?: string,
  extraHeaders: Record<string, string> = {},
) {
  return new Request(url, {
    method: 'POST',
    headers: {
      host,
      // Commerce routes accept an origin matching the URL origin or
      // the request's own protocol//host pair.
      origin: `http://${host}`,
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  })
}

async function operatorCookie(user: { id: string; email: string }): Promise<string> {
  const appConfig = loadConfig()
  const session = await createPasskeySession(
    { id: String(user.id), email: String(user.email) },
    appConfig.payloadSecret,
    async (sessionId, expiresAt) => {
      await (payload as any).db.pool.query(
        'INSERT INTO admin_sessions (id, user_id, expires_at) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING',
        [sessionId, user.id, expiresAt],
      )
    },
  )
  return `renegade-passkey=${session.token}`
}

async function createMerchantAndCapability(siteId: string, suffix: string) {
  const merchant = (await payload.create({
    collection: 'merchant-connections',
    data: {
      site: siteId,
      label: `RC410 merchant ${suffix}`,
      providerKey: 'deterministic-test',
      merchantCountry: 'US',
      status: 'active',
    },
    overrideAccess: true,
  } as never)) as any
  const capability = (await payload.create({
    collection: 'payment-method-capabilities',
    data: {
      site: siteId,
      merchantConnection: merchant.id,
      providerKey: 'deterministic-test',
      railKey: `card-usd-${suffix}`,
      family: 'card',
      flow: 'hosted',
      merchantCountries: ['US'],
      buyerCountries: ['US'],
      presentmentCurrencies: ['USD'],
      settlementCurrencies: ['USD'],
      enabled: true,
      health: 'healthy',
    },
    overrideAccess: true,
  } as never)) as any
  return { merchant, capability }
}

async function createPublishedProduct(
  siteId: string,
  merchantId: string,
  suffix: string,
  priceMinor: number,
  publisherCookie: string,
) {
  const sku = `WIDGET-${suffix}`
  const price = String(priceMinor)
  const product = (await payload.create({
    collection: 'products',
    data: {
      site: siteId,
      merchantConnection: merchantId,
      name: `Widget ${suffix}`,
      slug: `widget-${suffix}`,
      canonicalPath: `/store/widget-${suffix}`,
      kind: 'physical',
      state: 'draft',
      productCapabilities: ['shippable'],
      optionDimensions: [{ key: 'size', label: 'Size', values: ['Standard'] }],
      variants: [
        {
          sku,
          title: 'Standard',
          status: 'active',
          optionValues: { size: 'Standard' },
          inventoryPolicy: 'tracked',
          inventoryQuantity: 5,
          weightGrams: 300,
          dimensionsMm: { length: 200, width: 150, height: 50 },
        },
      ],
      prices: [{ currency: 'USD', amountMinor: price, variantSku: sku }],
      offers: [
        {
          id: `offer-widget-${suffix}`,
          version: 1,
          status: 'active',
          variantSku: sku,
          amountMinor: price,
          currency: 'USD',
          taxDisplay: 'exclusive',
          segmentPolicy: { mode: 'public' },
        },
      ],
    },
    overrideAccess: true,
  } as never)) as any
  await reviewCatalogFixture(publisherCookie, String(product.id))
  return { product, sku }
}

/** The full guest purchase through one shop's own checkout. */
async function guestBuys(host: string, productId: string, sku: string, capabilityId: string) {
  const shippingAddress = {
    name: 'Guest Buyer',
    line1: '100 Main St',
    city: 'Austin',
    state: 'TX',
    postalCode: '78701',
    country: 'US',
  }
  const cart = await cartRoute(
    jsonRequest(`http://${host}/api/commerce/cart`, host, {
      productId,
      variantSku: sku,
      quantity: 1,
    }),
  )
  expect(cart.status, await cart.clone().text()).toBe(200)
  const cartCookie = cart.headers.get('set-cookie')?.split(';')[0] ?? ''
  expect(cartCookie).toBeTruthy()
  const proposal = await proposalRoute(
    jsonRequest(
      `http://${host}/api/commerce/proposal`,
      host,
      {
        customer: { email: 'guest@example.com', name: 'Guest Buyer', country: 'US' },
        shippingAddress,
        billingAddress: shippingAddress,
        consents: { termsAccepted: true, privacyAccepted: true, marketingAccepted: false },
      },
      cartCookie,
    ),
  )
  expect(proposal.status, await proposal.clone().text()).toBe(200)
  const proposalId = String((await proposal.json()).proposal.id)
  const methods = await methodsRoute(
    new Request(`http://${host}/api/commerce/checkout/methods?proposal=${proposalId}`, {
      headers: { host, cookie: cartCookie },
    }),
  )
  expect(methods.status, await methods.clone().text()).toBe(200)
  const initiated = await initiateRoute(
    jsonRequest(
      `http://${host}/api/commerce/checkout/initiate`,
      host,
      { proposalId, capabilityId },
      cartCookie,
    ),
  )
  expect(initiated.status, await initiated.clone().text()).toBe(200)
  const initiatedBody = await initiated.json()
  const sessionId = String(initiatedBody.sessionId)
  const possession = initiated.headers.get('set-cookie')?.split(';')[0]
  const reference = String(initiatedBody.actionUrl).split('/').at(-1)!
  // The local-test confirm route enables loopback hosts only and
  // resolves the shop from the payment attempt itself — the same
  // shape RC4-09's journeys use.
  const confirm = await confirmRoute(
    new Request(`http://localhost/api/commerce/checkout/test/confirm`, {
      method: 'POST',
      headers: {
        host: 'localhost',
        'content-type': 'application/x-www-form-urlencoded',
        ...(possession ? { cookie: possession } : {}),
      },
      body: `reference=${encodeURIComponent(reference)}`,
    }),
  )
  expect(confirm.status, await confirm.clone().text()).toBe(303)
  const attempts = await payload.find({
    collection: 'payment-attempts',
    where: { checkoutSession: { equals: sessionId } },
    depth: 0,
    overrideAccess: true,
  } as never)
  const attempt = (attempts as any).docs[0]
  expect(attempt).toBeTruthy()
  const events = await payload.find({
    collection: 'payment-webhook-events',
    where: { providerEventId: { equals: `local-test-paid:${attempt.id}` } },
    depth: 0,
    overrideAccess: true,
  } as never)
  const event = (events as any).docs[0]
  expect(event).toBeTruthy()
  await (processPaymentEventTask.handler as any)({
    input: { webhookEventId: String(event.id) },
    req: { payload },
  })
  const orders = await payload.find({
    collection: 'orders',
    where: { checkoutSession: { equals: sessionId } },
    depth: 0,
    overrideAccess: true,
  } as never)
  const order = (orders as any).docs[0]
  expect(order?.state).toBe('paid')
  return { order, event }
}

async function feesForOrder(orderId: string) {
  const fees = await payload.find({
    collection: 'market-fees',
    where: { order: { equals: orderId } },
    depth: 0,
    overrideAccess: true,
  } as never)
  return (fees as any).docs as any[]
}

async function discovery(params: Record<string, string> = {}) {
  const qs = new URLSearchParams(params).toString()
  const response = await discoverRoute(
    new Request(`http://localhost/api/marketplace/discover${qs ? `?${qs}` : ''}`, {
      headers: { host: 'localhost' },
    }),
  )
  expect(response.status).toBe(200)
  return (await response.json()).listings as any[]
}

function signCatalog(items: readonly any[], keyId: string): string {
  const canonical = canonicalCatalogPayload({ sellerKeyId: keyId, items: items as any })
  const signer = createSign('RSA-SHA256')
  signer.update(canonical, 'utf8')
  signer.end()
  return signer.sign(bPrivateKeyPem, 'base64')
}

beforeAll(async () => {
  process.env.LOCAL_E2E_TEST_MODE = 'true'
  process.env.COMMERCE_LOCAL_TEST_CHECKOUT_ENABLED = 'true'
  process.env.COMMERCE_GUEST_ORDER_SECRET = 'rc410-guest-order-secret-0123456789'
  process.env.COMMERCE_TEST_WEBHOOK_SECRET = 'rc410-test-webhook-secret-0123456789'
  payload = await getPayload({ config })
  world = await buildRc2World(payload)
  // Enable the checkout capability globally (origins per site are
  // already mapped by the world builder); teardown restores settings.
  const settings = (await payload.findGlobal({
    slug: 'site-settings',
    overrideAccess: true,
  } as never)) as any
  const experience = { ...((settings.adminExperience as Record<string, unknown> | null) ?? {}) }
  experience.optionalCapabilities = {
    ...((experience.optionalCapabilities as Record<string, unknown> | null) ?? {}),
    commerceCheckout: true,
  }
  await payload.updateGlobal({
    slug: 'site-settings',
    data: { adminExperience: experience },
    overrideAccess: true,
  } as never)
  cookieA = await operatorCookie(world.siteA.owner.user)
  cookieB = await operatorCookie(world.siteB.owner.user)
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
  bPublicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  bPrivateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
}, 240000)

afterAll(async () => {
  // The rc2 teardown only tracks its own fixture rows; the market
  // records this suite created are removed here so a re-run on the
  // same database starts from a clean Market.
  for (const siteId of [world?.siteA.siteId, world?.siteB.siteId]) {
    if (!siteId) continue
    for (const collection of [
      'market-fees',
      'market-listings',
      'market-catalog-submissions',
      'market-sellers',
    ]) {
      const found = await payload.find({
        collection: collection as never,
        where: { site: { equals: siteId } },
        limit: 200,
        depth: 0,
        overrideAccess: true,
      } as never)
      for (const doc of (found as any).docs)
        await payload.delete({
          collection: collection as never,
          id: String((doc as any).id),
          overrideAccess: true,
        } as never)
    }
  }
  if (world) await teardownRc2World(payload, world)
})

describe('RC4-10 marketplace: enrollment', () => {
  it('enrolls shop A (hosted) and shop B (self-hosted) through the admin route', async () => {
    const enrollA = await sellersRoute(
      jsonRequest(
        'http://localhost/api/admin/marketplace/sellers',
        'localhost',
        {
          action: 'enroll',
          siteId: world.siteA.siteId,
          displayName: 'San Antonio Sourdough Co.',
          hostingMode: 'hosted',
          stockingModes: ['own-inventory'],
          city: 'San Antonio',
          region: 'TX',
          country: 'US',
          latitude: 29.4241,
          longitude: -98.4936,
        },
        cookieA,
      ),
    )
    expect(enrollA.status, await enrollA.clone().text()).toBe(200)
    sellerAId = String((await enrollA.json()).seller.id)

    const enrollB = await sellersRoute(
      jsonRequest(
        'http://localhost/api/admin/marketplace/sellers',
        'localhost',
        {
          action: 'enroll',
          siteId: world.siteB.siteId,
          displayName: 'Austin Widget Works',
          hostingMode: 'self-hosted',
          stockingModes: ['own-inventory', 'dropship'],
          city: 'Austin',
          region: 'TX',
          country: 'US',
          latitude: 30.2672,
          longitude: -97.7431,
          catalogKeyId: 'b-catalog-2026',
          catalogPublicKeyPem: bPublicKeyPem,
        },
        cookieB,
      ),
    )
    expect(enrollB.status, await enrollB.clone().text()).toBe(200)
    sellerBId = String((await enrollB.json()).seller.id)
  })

  it('denies enrolling a seller for a site outside the operator grant', async () => {
    const denied = await sellersRoute(
      jsonRequest(
        'http://localhost/api/admin/marketplace/sellers',
        'localhost',
        {
          action: 'enroll',
          siteId: world.siteA.siteId,
          displayName: 'Hostile Takeover Shop',
          hostingMode: 'hosted',
          stockingModes: ['own-inventory'],
        },
        cookieB,
      ),
    )
    expect(denied.status).toBe(403)
  })
})

describe('RC4-10 marketplace: signed catalog discovery', () => {
  it('rejects a tampered catalog and records the rejection', async () => {
    const good = signCatalog(catalogItems, 'b-catalog-2026')
    const tampered = `${good.slice(0, -4)}AAAA`
    const response = await catalogRoute(
      jsonRequest('http://localhost/api/marketplace/catalog', 'localhost', {
        sellerId: sellerBId,
        items: catalogItems,
        signature: tampered,
      }),
    )
    expect(response.status, await response.clone().text()).toBe(422)
    const body = await response.json()
    expect(body.accepted).toBe(false)
    expect(body.rejectionReason).toMatch(/signature/i)
    const submissions = await payload.find({
      collection: 'market-catalog-submissions',
      where: { seller: { equals: sellerBId } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((submissions as any).docs.some((s: any) => s.status === 'rejected')).toBe(true)
    const listings = await payload.find({
      collection: 'market-listings',
      where: { seller: { equals: sellerBId } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((listings as any).docs).toHaveLength(0)
  })

  it('accepts the correctly signed catalog into discovery', async () => {
    const response = await catalogRoute(
      jsonRequest('http://localhost/api/marketplace/catalog', 'localhost', {
        sellerId: sellerBId,
        items: catalogItems,
        signature: signCatalog(catalogItems, 'b-catalog-2026'),
      }),
    )
    expect(response.status, await response.clone().text()).toBe(200)
    const body = await response.json()
    expect(body.accepted).toBe(true)
    expect(body.itemCount).toBe(2)
    const listings = (await discovery()).filter((l) => l.sellerId === sellerBId)
    expect(listings.map((l) => l.externalRef).sort()).toEqual(['b-drop', 'b-widget'])
  })

  it('lists shop A’s own product and orders discovery nearest-first', async () => {
    const { merchant, capability } = await createMerchantAndCapability(world.siteA.siteId, 'a410')
    capabilityAId = String(capability.id)
    const { product } = await createPublishedProduct(
      world.siteA.siteId,
      String(merchant.id),
      'a410',
      2000,
      cookieA,
    )
    productAId = String(product.id)
    const listed = await listingsRoute(
      jsonRequest(
        'http://localhost/api/admin/marketplace/listings',
        'localhost',
        {
          action: 'list-product',
          sellerId: sellerAId,
          productId: productAId,
        },
        cookieA,
      ),
    )
    expect(listed.status, await listed.clone().text()).toBe(200)

    const fromAustin = (await discovery({ lat: '30.30', lng: '-97.70' })).filter((l) =>
      [sellerAId, sellerBId].includes(l.sellerId),
    )
    expect(fromAustin.length).toBe(3)
    // Austin's own listings (distance ~5 km) precede San Antonio's (~115 km).
    expect(fromAustin[0].sellerId).toBe(sellerBId)
    expect(fromAustin[1].sellerId).toBe(sellerBId)
    expect(fromAustin[2].sellerId).toBe(sellerAId)
    expect(fromAustin[0].distanceKm).toBeLessThan(fromAustin[2].distanceKm)
    expect(fromAustin[2].productPath).toBe(`/store/widget-a410`)
  })
})

describe('RC4-10 marketplace: real orders through real distinct shops', () => {
  it('accrues a zero fee for the hosted shop and the exact fee for the self-hosted shop', async () => {
    const boughtA = await guestBuys(world.siteA.host, productAId, 'WIDGET-a410', capabilityAId)
    orderAId = String(boughtA.order.id)
    orderAGross = String(boughtA.order.amountMinor)
    const feesA = await feesForOrder(orderAId)
    expect(feesA).toHaveLength(1)
    expect(feesA[0].basis).toBe('hosted-free')
    expect(feesA[0].feeAmountMinor).toBe('0')
    // The fee gross is the order's own persisted total (price +
    // shipping as quoted by the seller's checkout), never a figure
    // the buyer or the Market supplied.
    expect(feesA[0].grossAmountMinor).toBe(String(boughtA.order.amountMinor))

    const { merchant: merchantB, capability: capabilityB } = await createMerchantAndCapability(
      world.siteB.siteId,
      'b410',
    )
    const { product } = await createPublishedProduct(
      world.siteB.siteId,
      String(merchantB.id),
      'b410',
      1500,
      cookieB,
    )
    productBId = String(product.id)
    skuB = 'WIDGET-b410'
    // B lists its install product as well: the signed catalog is its
    // external discovery feed, and fee attribution keys on the
    // seller's listed products — an unlisted product is not a Market
    // sale and accrues nothing.
    const listedB = await listingsRoute(
      jsonRequest(
        'http://localhost/api/admin/marketplace/listings',
        'localhost',
        {
          action: 'list-product',
          sellerId: sellerBId,
          productId: productBId,
        },
        cookieB,
      ),
    )
    expect(listedB.status, await listedB.clone().text()).toBe(200)
    const boughtB = await guestBuys(world.siteB.host, productBId, skuB, String(capabilityB.id))
    orderBId = String(boughtB.order.id)
    orderBGross = String(boughtB.order.amountMinor)
    // Independent arithmetic: 50 flat + 2% of the persisted gross,
    // percent rounded half-up, integer minor units.
    const gross = BigInt(orderBGross)
    const expectedFee = (50n + (gross * 2n + 50n) / 100n).toString()
    expectedFeeB = expectedFee
    const feesB = await feesForOrder(orderBId)
    expect(feesB).toHaveLength(1)
    expect(feesB[0].basis).toBe('flat-plus-percent')
    expect(feesB[0].feeAmountMinor).toBe(expectedFee)
    expect(feesB[0].grossAmountMinor).toBe(orderBGross)
    expect(feesB[0].explanation).toContain(`50 minor flat + 2% of gross ${orderBGross}`)

    // Settlement replay + a direct re-accrual cannot mint a second fee.
    await (processPaymentEventTask.handler as any)({
      input: { webhookEventId: String(boughtB.event.id) },
      req: { payload },
    })
    const again = await accrueMarketFeeForOrder(payload as any, orderBId)
    expect(String(again.id)).toBe(String(feesB[0].id))
    expect(await feesForOrder(orderBId)).toHaveLength(1)
  }, 180000)

  it('reverses the fee when the order is refunded in full', async () => {
    const refund = await refundsRoute(
      new Request('http://localhost/api/admin/commerce/refunds', {
        method: 'POST',
        headers: {
          host: 'localhost',
          origin: 'http://localhost',
          'x-site-id': world.siteB.siteId,
          cookie: cookieB,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          action: 'request',
          orderId: orderBId,
          amountMinor: orderBGross,
          reason: 'RC4-10: buyer changed their mind',
        }),
      }),
    )
    expect(refund.status, await refund.clone().text()).toBe(200)
    const order = (await payload.findByID({
      collection: 'orders',
      id: orderBId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(order.state).toBe('refunded')
    const fees = await feesForOrder(orderBId)
    expect(fees).toHaveLength(1)
    expect(fees[0].status).toBe('reversed')
    expect(fees[0].reversalReason).toBeTruthy()
  })

  it('surfaces the Market lines and business rollup in the Earn statement', async () => {
    const statementB: any = await statementForSite(payload as any, world.siteB.siteId)
    const marketB = statementB.market.find((b: any) => b.currency === 'USD')
    expect(marketB).toBeTruthy()
    expect(marketB.grossMarketSalesMinor).toBe(orderBGross)
    expect(marketB.feesAccruedMinor).toBe(expectedFeeB)
    expect(marketB.feesReversedMinor).toBe(expectedFeeB)
    expect(marketB.feesOutstandingMinor).toBe('0')
    const businessB = statementB.business.find((b: any) => b.currency === 'USD')
    expect(businessB.marketFeesOutstandingMinor).toBe('0')
    expect(statementB.businessNotes.join(' ')).toMatch(/not recorded in this ledger/)

    const statementA: any = await statementForSite(payload as any, world.siteA.siteId)
    const marketA = statementA.market.find((b: any) => b.currency === 'USD')
    expect(marketA.grossMarketSalesMinor).toBe(orderAGross)
    expect(marketA.feesOutstandingMinor).toBe('0')
  })
})

describe('RC4-10 marketplace: takedown', () => {
  it('removes the listing from discovery and a re-submitted catalog cannot resurrect it', async () => {
    const listings = await payload.find({
      collection: 'market-listings',
      where: {
        and: [{ seller: { equals: sellerBId } }, { externalRef: { equals: 'b-drop' } }],
      },
      depth: 0,
      overrideAccess: true,
    } as never)
    const drop = (listings as any).docs[0]
    expect(drop).toBeTruthy()

    // Cross-site takedown attempt is denied first.
    const denied = await listingsRoute(
      jsonRequest(
        'http://localhost/api/admin/marketplace/listings',
        'localhost',
        {
          action: 'takedown',
          listingId: String(drop.id),
          reason: 'not my shop',
        },
        cookieA,
      ),
    )
    expect(denied.status).toBe(403)

    const taken = await listingsRoute(
      jsonRequest(
        'http://localhost/api/admin/marketplace/listings',
        'localhost',
        {
          action: 'takedown',
          listingId: String(drop.id),
          reason: 'Counterfeit claim under review',
        },
        cookieB,
      ),
    )
    expect(taken.status, await taken.clone().text()).toBe(200)
    expect((await taken.json()).listing.status).toBe('taken-down')

    const visible = (await discovery()).filter((l) => l.sellerId === sellerBId)
    expect(visible.map((l) => l.externalRef)).not.toContain('b-drop')

    // B re-submits the same signed catalog: facts refresh, takedown stands.
    const resubmitted = await catalogRoute(
      jsonRequest('http://localhost/api/marketplace/catalog', 'localhost', {
        sellerId: sellerBId,
        items: catalogItems,
        signature: signCatalog(catalogItems, 'b-catalog-2026'),
      }),
    )
    expect(resubmitted.status).toBe(200)
    const after = (await payload.findByID({
      collection: 'market-listings',
      id: String(drop.id),
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(after.status).toBe('taken-down')
    expect(after.takedownReason).toBe('Counterfeit claim under review')
    const visibleAfter = (await discovery()).filter((l) => l.sellerId === sellerBId)
    expect(visibleAfter.map((l) => l.externalRef)).not.toContain('b-drop')
  })
})
