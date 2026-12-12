/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-09 Commerce Core — money-integrity integration proofs.
 *
 * Covers the journeys the RC4-09 audit found unproven at the persisted,
 * over-HTTP level:
 *  - concurrent oversell: two guests race for the last unit; exactly one
 *    proposal reserves it and exactly one paid order can ever exist.
 *  - checkout recovery: the abandon task expires an abandoned session,
 *    releases its stock reservation, and a second buyer can then buy.
 *  - SHOP-UX #20 (state-level restart drill): a payment interrupted after
 *    initiation completes from durable database records alone — no
 *    in-memory checkout state is carried across the "restart".
 *  - SHOP-UX #16: refund of a fulfilled order through the admin refund
 *    route — partial refund, safe replay, and refund of the exact remainder; buyer readback agrees.
 *  - SHOP-UX #2: a 100-product storefront paginates completely with no
 *    duplicate or missing products.
 *  - POD full loop over HTTP against the loopback simulator: job created
 *    from a paid order, hold released, reconciled after a lost simulator
 *    response without resubmitting, shipped via a signed provider webhook. The tracking
 *    fields persisted by RC4-09 fix #2 are what the buyer status route
 *    renders.
 *  - F-02 recurring donations: the intent route refuses a recurring
 *    donation BEFORE creating any payment state (RC4-09 fix #6).
 *  - F-02 subscription renewal: a second invoice_paid with a new invoice
 *    reference creates exactly one renewal order; replays create none
 *    (RC4-09 fix #9).
 */
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Pool } from 'pg'
import { createServer, type Server } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import config from '../../src/payload.config'
import { buildRc2World, teardownRc2World, type Rc2World } from '../fixtures/rc2-world'
import { ensureRenegadePartyDemo } from '../helpers/renegadeparty-demo'
import { reviewCatalogFixture } from '../helpers/review-catalog-fixture'
import { POST as cartRoute } from '../../src/app/(frontend)/api/commerce/cart/route'
import { POST as proposalRoute } from '../../src/app/(frontend)/api/commerce/proposal/route'
import { GET as methodsRoute } from '../../src/app/(frontend)/api/commerce/checkout/methods/route'
import { POST as initiateRoute } from '../../src/app/(frontend)/api/commerce/checkout/initiate/route'
import { POST as confirmRoute } from '../../src/app/(frontend)/api/commerce/checkout/test/confirm/route'
import { GET as statusRoute } from '../../src/app/(frontend)/api/commerce/checkout/status/route'
import { POST as donationIntentRoute } from '../../src/app/(frontend)/api/commerce/donations/intent/route'
import { POST as refundsRoute } from '../../src/app/(frontend)/api/admin/commerce/refunds/route'
import { POST as fulfillmentRoute } from '../../src/app/(frontend)/api/admin/fulfillment/route'
import { POST as podWebhookRoute } from '../../src/app/(frontend)/api/commerce/pod/webhook/route'
import { POST as subscriptionCheckoutRoute } from '../../src/app/(frontend)/api/commerce/subscriptions/checkout/route'
import { POST as commerceWebhookRoute } from '../../src/app/(frontend)/api/commerce/webhooks/[provider]/route'
import {
  abandonCheckoutTask,
  processPaymentEventTask,
  recoverStaleCommerceJobs,
} from '../../src/modules/commerce/tasks'
import { createDeterministicPaymentAdapter } from '../../src/modules/commerce/payment-provider'
import { parseStorefrontParams, queryStorefront } from '../../src/modules/commerce/storefront'
import { EMULATOR_CAPABILITIES, PodEmulatorAdapter } from '../../src/modules/commerce/pod-emulator'
import { createPodConnection } from '../../src/modules/commerce/pod-connection'
import {
  buildFulfillmentPlan,
  createPodJobAfterPaidAcceptance,
} from '../../src/modules/commerce/fulfillment-plan'
import { freezeSoldPrintRendition } from '../../src/modules/commerce/print-renditions'
import { executePodOperatorAction } from '../../src/modules/commerce/pod-operator'
import { signGuestOrderToken } from '../../src/modules/commerce/payment-operations'
import {
  consumeMagicLink,
  issueMagicLink,
  memberSessionCookie,
} from '../../src/modules/identity/member-identity'

const rel = (value: any) =>
  String(typeof value === 'object' && value !== null ? value.id : (value ?? ''))

const jsonRequest = (
  url: string,
  body: unknown,
  cookie?: string,
  headers: Record<string, string> = {},
) =>
  new Request(url, {
    method: 'POST',
    headers: {
      host: 'localhost',
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  })

const shippingAddress = {
  name: 'Guest Buyer',
  line1: '100 Main St',
  city: 'Austin',
  state: 'TX',
  postalCode: '78701',
  country: 'US',
}

const proposalBody = () => ({
  customer: { email: 'guest@example.com', name: 'Guest Buyer', country: 'US' },
  shippingAddress,
  billingAddress: shippingAddress,
  consents: { termsAccepted: true, privacyAccepted: true, marketingAccepted: false },
})

let payload: Payload
let demo: Awaited<ReturnType<typeof ensureRenegadePartyDemo>>
let siteId = ''

async function enableCheckout() {
  const settings = (await payload.findGlobal({
    slug: 'site-settings',
    overrideAccess: true,
  } as never)) as any
  const origins = { ...((settings.canonicalOriginsBySite as Record<string, unknown> | null) ?? {}) }
  origins[siteId] = 'http://localhost'
  const experience = {
    ...((settings.adminExperience as Record<string, unknown> | null) ?? {}),
  }
  experience.optionalCapabilities = {
    ...((experience.optionalCapabilities as Record<string, unknown> | null) ?? {}),
    commerceCheckout: true,
  }
  await payload.updateGlobal({
    slug: 'site-settings',
    data: { canonicalOriginsBySite: origins, adminExperience: experience },
    overrideAccess: true,
  } as never)
}

async function createMerchantAndCapability(suffix: string, options: { recurring?: boolean } = {}) {
  const merchant = (await payload.create({
    collection: 'merchant-connections',
    data: {
      site: siteId,
      label: `RC409 merchant ${suffix}`,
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
      ...(options.recurring ? { recurring: true } : {}),
    },
    overrideAccess: true,
  } as never)) as any
  return { merchant, capability }
}

// Products are published through the real catalog transitions, mirroring
// rc320-shop-journey: draft -> request-review -> approve -> publish.
async function publishProduct(productId: string) {
  await reviewCatalogFixture(demo.cookieHeader, productId)
}

async function createPublishedProduct(
  merchantId: string,
  suffix: string,
  options: {
    priceMinor?: number
    inventoryQuantity?: number
    name?: string
  } = {},
) {
  const sku = `WIDGET-${suffix}`
  const price = String(options.priceMinor ?? 1500)
  const product = (await payload.create({
    collection: 'products',
    data: {
      site: siteId,
      merchantConnection: merchantId,
      name: options.name ?? `Widget ${suffix}`,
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
          inventoryQuantity: options.inventoryQuantity ?? 5,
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
  await publishProduct(String(product.id))
  return { product, sku }
}

async function guestCartWithItem(productId: string, sku: string, quantity = 1) {
  const response = await cartRoute(
    jsonRequest('http://localhost/api/commerce/cart', { productId, variantSku: sku, quantity }),
  )
  expect(response.status, await response.clone().text()).toBe(200)
  const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? ''
  expect(cookie).toBeTruthy()
  return cookie
}

async function guestProposal(cookie: string) {
  return proposalRoute(
    jsonRequest('http://localhost/api/commerce/proposal', proposalBody(), cookie),
  )
}

async function initiateForProposal(proposalId: string, capabilityId: string, cookie: string) {
  const methods = await methodsRoute(
    new Request(`http://localhost/api/commerce/checkout/methods?proposal=${proposalId}`, {
      headers: { host: 'localhost', cookie },
    }),
  )
  expect(methods.status, await methods.clone().text()).toBe(200)
  const initiated = await initiateRoute(
    jsonRequest(
      'http://localhost/api/commerce/checkout/initiate',
      { proposalId, capabilityId },
      cookie,
    ),
  )
  expect(initiated.status, await initiated.clone().text()).toBe(200)
  const body = await initiated.json()
  const possession = initiated.headers.get('set-cookie')?.split(';')[0]
  expect(possession).toContain(`renegade_checkout_${body.sessionId}=`)
  return { sessionId: String(body.sessionId), actionUrl: String(body.actionUrl), possession }
}

/** Confirm a local-test payment and run the settlement task (twice = replay). */
async function confirmAndSettle(sessionId: string, actionUrl: string, possession?: string) {
  const reference = actionUrl.split('/').at(-1)!
  const confirm = await confirmRoute(
    new Request('http://localhost/api/commerce/checkout/test/confirm', {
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
  return { attempt, event }
}

async function orderForSession(sessionId: string) {
  const orders = await payload.find({
    collection: 'orders',
    where: { checkoutSession: { equals: sessionId } },
    depth: 0,
    overrideAccess: true,
  } as never)
  return (orders as any).docs as any[]
}

async function guestStatus(sessionId: string, possession?: string) {
  return statusRoute(
    new Request(`http://localhost/api/commerce/checkout/status?session=${sessionId}`, {
      headers: { host: 'localhost', ...(possession ? { cookie: possession } : {}) },
    }),
  )
}

beforeAll(async () => {
  process.env.LOCAL_E2E_TEST_MODE = 'true'
  process.env.COMMERCE_LOCAL_TEST_CHECKOUT_ENABLED = 'true'
  process.env.COMMERCE_GUEST_ORDER_SECRET = 'rc409-guest-order-secret-0123456789'
  process.env.COMMERCE_TEST_WEBHOOK_SECRET = 'rc409-test-webhook-secret-0123456789'
  payload = await getPayload({ config })
  demo = await ensureRenegadePartyDemo(payload as any)
  siteId = demo.siteId
  await enableCheckout()
}, 120000)

describe('RC4-09: concurrent oversell race for the last unit', () => {
  it('admits exactly one reservation and exactly one paid order', async () => {
    const suffix = randomUUID().slice(0, 8)
    const { merchant, capability } = await createMerchantAndCapability(suffix)
    const { product, sku } = await createPublishedProduct(String(merchant.id), suffix, {
      inventoryQuantity: 1,
    })

    const cookieA = await guestCartWithItem(String(product.id), sku)
    const cookieB = await guestCartWithItem(String(product.id), sku)

    // Both guests propose at the same time for the single tracked unit.
    const [resA, resB] = await Promise.all([guestProposal(cookieA), guestProposal(cookieB)])
    const outcomes = [
      { cookie: cookieA, response: resA },
      { cookie: cookieB, response: resB },
    ]
    const winners = outcomes.filter((o) => o.response.status === 200)
    const losers = outcomes.filter((o) => o.response.status !== 200)
    expect(winners).toHaveLength(1)
    expect(losers).toHaveLength(1)
    const loserBody = await losers[0]!.response.clone().text()
    expect(loserBody).toMatch(/reserved|stock/i)

    const winner = winners[0]!
    const { proposal } = await winner.response.json()
    const { sessionId, actionUrl, possession } = await initiateForProposal(
      String(proposal.id),
      String(capability.id),
      winner.cookie,
    )
    await confirmAndSettle(sessionId, actionUrl, possession)

    const orders = await orderForSession(sessionId)
    expect(orders).toHaveLength(1)
    expect(orders[0].state).toBe('paid')

    // The loser still cannot reserve the unit after the winner has paid.
    const retry = await guestProposal(losers[0]!.cookie)
    expect(retry.status).not.toBe(200)

    const after = (await payload.findByID({
      collection: 'products',
      id: product.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(Number(after.variants[0].inventoryQuantity)).toBe(0)
  }, 120000)
})

describe('RC4-09: checkout recovery after abandonment', () => {
  it('expires the abandoned session, releases the reservation, and a second buyer completes', async () => {
    const suffix = randomUUID().slice(0, 8)
    const { merchant, capability } = await createMerchantAndCapability(suffix)
    const { product, sku } = await createPublishedProduct(String(merchant.id), suffix, {
      inventoryQuantity: 1,
    })

    const cookieA = await guestCartWithItem(String(product.id), sku)
    const proposalResA = await guestProposal(cookieA)
    expect(proposalResA.status, await proposalResA.clone().text()).toBe(200)
    const { proposal: proposalA } = await proposalResA.json()
    const { sessionId } = await initiateForProposal(
      String(proposalA.id),
      String(capability.id),
      cookieA,
    )

    // While A holds the reservation, B cannot propose for the unit.
    const cookieB = await guestCartWithItem(String(product.id), sku)
    const blocked = await guestProposal(cookieB)
    expect(blocked.status).not.toBe(200)

    // A walks away; the session lapses and the abandon task runs.
    await payload.update({
      collection: 'checkout-sessions',
      id: sessionId,
      data: { expiresAt: new Date(Date.now() - 60_000).toISOString() },
      overrideAccess: true,
    } as never)
    await (abandonCheckoutTask.handler as any)({ req: { payload } })

    const session = (await payload.findByID({
      collection: 'checkout-sessions',
      id: sessionId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(session.state).toBe('abandoned')
    const reservations = await payload.find({
      collection: 'inventory-reservations',
      where: { proposal: { equals: String(proposalA.id) } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((reservations as any).docs.length).toBeGreaterThan(0)
    expect((reservations as any).docs.every((row: any) => row.status === 'expired')).toBe(true)
    const proposalAfter = (await payload.findByID({
      collection: 'checkout-proposals',
      id: String(proposalA.id),
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(proposalAfter.state).toBe('expired')

    // B can now buy the same unit end to end.
    const proposalResB = await guestProposal(cookieB)
    expect(proposalResB.status, await proposalResB.clone().text()).toBe(200)
    const { proposal: proposalB } = await proposalResB.json()
    const checkoutB = await initiateForProposal(
      String(proposalB.id),
      String(capability.id),
      cookieB,
    )
    await confirmAndSettle(checkoutB.sessionId, checkoutB.actionUrl, checkoutB.possession)
    const orders = await orderForSession(checkoutB.sessionId)
    expect(orders).toHaveLength(1)
    expect(orders[0].state).toBe('paid')
  }, 120000)
})

describe('V1-27: negative checkout outcomes', () => {
  it.each(['failed', 'cancelled'] as const)(
    'shows a %s payment without producing an order and recovers stock on expiry',
    async (kind) => {
      const suffix = randomUUID().slice(0, 8)
      const { merchant, capability } = await createMerchantAndCapability(suffix)
      const { product, sku } = await createPublishedProduct(String(merchant.id), suffix, {
        inventoryQuantity: 1,
      })

      const firstCart = await guestCartWithItem(String(product.id), sku)
      const quote = await guestProposal(firstCart)
      expect(quote.status, await quote.clone().text()).toBe(200)
      const { proposal } = await quote.json()
      const checkout = await initiateForProposal(
        String(proposal.id),
        String(capability.id),
        firstCart,
      )
      const attempts = await payload.find({
        collection: 'payment-attempts',
        where: { checkoutSession: { equals: checkout.sessionId } },
        depth: 0,
        overrideAccess: true,
      })
      expect(attempts.docs).toHaveLength(1)
      const [attempt] = attempts.docs

      // Start at the worker's verified inbox boundary with a synthetic outcome.
      const now = new Date().toISOString()
      const eventKey = `local-test-${kind}:${attempt.id}`
      const inbox = await payload.create({
        collection: 'payment-webhook-events',
        data: {
          merchantConnection: merchant.id,
          providerKey: 'deterministic-test',
          providerEventId: eventKey,
          payloadHash: createHash('sha256').update(eventKey).digest('hex'),
          verifiedAt: now,
          occurredAt: now,
          normalizedKind: kind,
          processingState: 'received',
          attempts: 0,
          providerReference: attempt.providerReference,
          sanitizedEvidence: { attemptId: String(attempt.id) },
        },
        overrideAccess: true,
      })
      const processEvent = () =>
        (processPaymentEventTask.handler as any)({
          input: { webhookEventId: String(inbox.id) },
          req: { payload },
        })
      await processEvent()
      await processEvent()

      const status = await guestStatus(checkout.sessionId, checkout.possession)
      expect(status.status, await status.clone().text()).toBe(200)
      const body = await status.json()
      expect(body.payment.state).toBe(kind)
      expect(body.order).toBeNull()
      expect(body.downloads).toHaveLength(0)
      const [{ docs: intentRows }, processed] = await Promise.all([
        payload.find({
          collection: 'payment-intents',
          where: { checkoutSession: { equals: checkout.sessionId } },
          overrideAccess: true,
        }),
        payload.findByID({
          collection: 'payment-webhook-events',
          id: inbox.id,
          overrideAccess: true,
        }),
      ])
      expect(intentRows).toHaveLength(1)
      expect(intentRows[0].state).toBe(kind)
      expect(intentRows[0].financialEvents).toHaveLength(1)
      expect(processed.processingState).toBe('processed')
      expect(processed.attempts).toBe(1)

      const secondCart = await guestCartWithItem(String(product.id), sku)
      const whileReserved = await guestProposal(secondCart)
      expect(whileReserved.status).toBe(409)

      // These share a deadline at checkout creation. Move all three clocks
      // without changing state, as if the quote had elapsed naturally.
      const expiresAt = new Date(Date.now() - 60_000).toISOString()
      await payload.update({
        collection: 'checkout-sessions',
        id: checkout.sessionId,
        data: { expiresAt },
        overrideAccess: true,
      })
      await payload.update({
        collection: 'checkout-proposals',
        id: String(proposal.id),
        data: { expiresAt },
        overrideAccess: true,
      })
      await payload.update({
        collection: 'inventory-reservations',
        where: { proposal: { equals: String(proposal.id) } },
        data: { expiresAt },
        overrideAccess: true,
      })
      await (abandonCheckoutTask.handler as any)({ req: { payload } })

      const secondQuote = await guestProposal(secondCart)
      expect(secondQuote.status, await secondQuote.clone().text()).toBe(200)
      const { proposal: secondProposal } = await secondQuote.json()
      const second = await initiateForProposal(
        String(secondProposal.id),
        String(capability.id),
        secondCart,
      )
      await confirmAndSettle(second.sessionId, second.actionUrl, second.possession)
      const orders = await orderForSession(second.sessionId)
      expect(orders).toHaveLength(1)
      expect(orders[0].state).toBe('paid')
      expect(await orderForSession(checkout.sessionId)).toHaveLength(0)
    },
    120000,
  )
})

describe('RC4-09: SHOP-UX #20 mid-payment restart drill (state-level)', () => {
  it('completes an interrupted payment from durable records alone', async () => {
    const suffix = randomUUID().slice(0, 8)
    const { merchant, capability } = await createMerchantAndCapability(suffix)
    const { product, sku } = await createPublishedProduct(String(merchant.id), suffix, {
      inventoryQuantity: 3,
    })

    const cookie = await guestCartWithItem(String(product.id), sku)
    const proposalRes = await guestProposal(cookie)
    expect(proposalRes.status, await proposalRes.clone().text()).toBe(200)
    const { proposal } = await proposalRes.json()
    const initiated = await initiateForProposal(String(proposal.id), String(capability.id), cookie)

    // === Simulated restart: every in-memory checkout object is dropped.
    // Only durable identifiers survive (session id + the buyer's possession
    // cookie, which lives in the buyer's browser, not server memory). ===
    const sessionId = initiated.sessionId
    const possession = initiated.possession
    expect(possession).toBeTruthy()

    const session = (await payload.findByID({
      collection: 'checkout-sessions',
      id: sessionId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(['open', 'pending']).toContain(session.state)
    const attempts = await payload.find({
      collection: 'payment-attempts',
      where: { checkoutSession: { equals: sessionId } },
      depth: 0,
      overrideAccess: true,
    } as never)
    const attempt = (attempts as any).docs[0]
    expect(attempt).toBeTruthy()
    // The provider reference needed to finish the payment is a durable
    // record field, not something held in server memory.
    const reference = String(attempt.providerReference ?? '')
    expect(reference).toBeTruthy()

    const before = await guestStatus(sessionId, possession)
    expect(before.status).toBe(200)
    expect((await before.json()).order).toBeNull()

    await confirmAndSettle(sessionId, `/checkout/test/${reference}`, possession)
    const orders = await orderForSession(sessionId)
    expect(orders).toHaveLength(1)
    expect(orders[0].state).toBe('paid')

    // Replaying settlement after the restart still yields exactly one order.
    const events = await payload.find({
      collection: 'payment-webhook-events',
      where: { providerEventId: { equals: `local-test-paid:${attempt.id}` } },
      depth: 0,
      overrideAccess: true,
    } as never)
    await (processPaymentEventTask.handler as any)({
      input: { webhookEventId: String((events as any).docs[0].id) },
      req: { payload },
    })
    expect(await orderForSession(sessionId)).toHaveLength(1)
  }, 120000)
})

describe('V1-37: payment worker interruption before order commit', () => {
  it('reclaims an actually killed checkout worker without duplicate order or stock consumption', async () => {
    const suffix = randomUUID().slice(0, 8)
    const { merchant, capability } = await createMerchantAndCapability(suffix)
    const { product, sku } = await createPublishedProduct(String(merchant.id), suffix, {
      inventoryQuantity: 3,
    })
    const cookie = await guestCartWithItem(String(product.id), sku)
    const proposalRes = await guestProposal(cookie)
    expect(proposalRes.status, await proposalRes.clone().text()).toBe(200)
    const { proposal } = await proposalRes.json()
    const { sessionId, actionUrl, possession } = await initiateForProposal(
      String(proposal.id),
      String(capability.id),
      cookie,
    )
    const reference = actionUrl.split('/').at(-1)!
    const confirm = await confirmRoute(
      new Request('http://localhost/api/commerce/checkout/test/confirm', {
        method: 'POST',
        headers: {
          host: 'localhost',
          'content-type': 'application/x-www-form-urlencoded',
          cookie: possession!,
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
    })
    expect(attempts.docs).toHaveLength(1)
    const attempt = attempts.docs[0]
    const inbox = async () =>
      (
        await payload.find({
          collection: 'payment-webhook-events',
          where: { providerEventId: { equals: `local-test-paid:${attempt.id}` } },
          depth: 0,
          overrideAccess: true,
        })
      ).docs[0]
    const event = await inbox()
    expect(event).toBeTruthy()
    const jobs = async () =>
      (
        await payload.find({
          collection: 'payload-jobs',
          where: {
            and: [
              { queue: { equals: 'commerce' } },
              { taskSlug: { equals: 'commerce-process-payment-event' } },
            ],
          },
          depth: 0,
          pagination: false,
          overrideAccess: true,
        })
      ).docs.filter(
        (job) => (job.input as { webhookEventId?: string })?.webhookEventId === String(event.id),
      )
    const firstJobs = await jobs()
    expect(firstJobs).toHaveLength(1)
    const job = firstJobs[0]
    const dir = mkdtempSync(join(tmpdir(), 'renegade-v137-payment-'))
    const marker = join(dir, 'before-commit')
    const helper = 'tests/helpers/v137-payment-worker.ts'
    const worker = spawn(
      process.execPath,
      ['--import', 'tsx', helper, String(job.id), sessionId, marker],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    )
    const exited = once(worker, 'exit')
    let stderr = ''
    worker.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    try {
      for (let i = 0; i < 600 && !existsSync(marker) && worker.exitCode == null; i++)
        await delay(50)
      expect(existsSync(marker), stderr).toBe(true)
      expect((await jobs())[0].processing).toBe(true)
      expect((await inbox()).processingState).toBe('processing')
      expect(await orderForSession(sessionId)).toHaveLength(0)
      worker.kill('SIGKILL')
      expect((await exited)[1]).toBe('SIGKILL')
    } finally {
      if (worker.exitCode == null && worker.signalCode == null) worker.kill('SIGKILL')
      await exited
      rmSync(dir, { recursive: true, force: true })
    }
    expect(await orderForSession(sessionId)).toHaveLength(0)
    const pool = new Pool({ connectionString: process.env.DATABASE_URL })
    try {
      await pool.query(
        "UPDATE payload_jobs SET updated_at = now() - interval '1 hour' WHERE id = $1",
        [job.id],
      )
      await pool.query(
        "UPDATE payment_webhook_events SET updated_at = now() - interval '1 hour' WHERE id = $1",
        [event.id],
      )
    } finally {
      await pool.end()
    }

    expect(await recoverStaleCommerceJobs(payload)).toBeGreaterThanOrEqual(2)
    const recoveredJobs = await jobs()
    expect(recoveredJobs.find(({ id }) => id === job.id)?.processing).toBe(false)
    const freshWorker = () =>
      promisify(execFile)(
        process.execPath,
        ['--import', 'tsx', helper, recoveredJobs.map(({ id }) => id).join(','), sessionId],
        { timeout: 45_000 },
      )
    await freshWorker()
    expect((await inbox()).processingState).toBe('processed')
    const orders = await orderForSession(sessionId)
    expect(orders).toHaveLength(1)
    expect(orders[0].state).toBe('paid')
    const readback = await guestStatus(sessionId, possession)
    expect(readback.status).toBe(200)
    expect((await readback.json()).order).not.toBeNull()
    await delay(1_100)
    await freshWorker()
    expect(await orderForSession(sessionId)).toHaveLength(1)
    const persistedProduct = await payload.findByID({
      collection: 'products',
      id: product.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(
      persistedProduct.variants?.find((variant) => variant.sku === sku)?.inventoryQuantity,
    ).toBe(2)
  }, 150000)
})

describe('RC4-09: SHOP-UX #16 refund of a fulfilled order', () => {
  it('fulfills, refunds partially, replays safely, and refunds the exact remainder', async () => {
    const suffix = randomUUID().slice(0, 8)
    const { merchant, capability } = await createMerchantAndCapability(suffix)
    const { product, sku } = await createPublishedProduct(String(merchant.id), suffix, {
      inventoryQuantity: 5,
    })

    const cookie = await guestCartWithItem(String(product.id), sku)
    const proposalRes = await guestProposal(cookie)
    expect(proposalRes.status, await proposalRes.clone().text()).toBe(200)
    const { proposal } = await proposalRes.json()
    const initiated = await initiateForProposal(String(proposal.id), String(capability.id), cookie)
    await confirmAndSettle(initiated.sessionId, initiated.actionUrl, initiated.possession)
    const [order] = await orderForSession(initiated.sessionId)
    expect(order.state).toBe('paid')

    // Settlement created a manual fulfillment package; drive it through the
    // real operator route: acknowledge -> ship -> order fulfilled.
    const packages = await payload.find({
      collection: 'manual-fulfillment-packages',
      where: { order: { equals: String(order.id) } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((packages as any).docs).toHaveLength(1)
    const packageId = String((packages as any).docs[0].id)
    const operatorHeaders = {
      host: 'localhost',
      origin: 'http://localhost',
      'x-site-id': siteId,
      cookie: demo.cookieHeader,
      'content-type': 'application/json',
    }
    const acknowledge = await fulfillmentRoute(
      new Request('http://localhost/api/admin/fulfillment', {
        method: 'POST',
        headers: operatorHeaders,
        body: JSON.stringify({ action: 'acknowledge-manual', packageId }),
      }),
    )
    expect(acknowledge.status, await acknowledge.clone().text()).toBe(200)
    const ship = await fulfillmentRoute(
      new Request('http://localhost/api/admin/fulfillment', {
        method: 'POST',
        headers: operatorHeaders,
        body: JSON.stringify({
          action: 'ship-manual',
          packageId,
          carrier: 'USPS',
          trackingNumber: '9400111899223456789012',
          trackingUrl:
            'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223456789012',
        }),
      }),
    )
    expect(ship.status, await ship.clone().text()).toBe(200)
    const fulfilled = (await payload.findByID({
      collection: 'orders',
      id: order.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(fulfilled.state).toBe('fulfilled')

    const refundRequest = (body: Record<string, unknown>) =>
      refundsRoute(
        new Request('http://localhost/api/admin/commerce/refunds', {
          method: 'POST',
          headers: operatorHeaders,
          body: JSON.stringify({ orderId: String(order.id), ...body }),
        }),
      )
    const previewRefundRequest = async (amountMinor: string, reason: string) => {
      const response = await refundRequest({ action: 'preview', amountMinor, reason })
      expect(response.status, await response.clone().text()).toBe(200)
      const { reviewToken } = await response.json()
      expect(typeof reviewToken).toBe('string')
      return { action: 'request', amountMinor, reason, reviewToken }
    }
    const partialAmount = '500'
    const captured = BigInt(order.amountMinor)
    const remainder = (captured - BigInt(partialAmount)).toString()
    const partialRequest = await previewRefundRequest(partialAmount, 'Adjust a fulfilled order')
    const partial = await refundRequest(partialRequest)
    expect(partial.status, await partial.clone().text()).toBe(200)
    const partialBody = await partial.json()
    expect(partialBody.refund.state).toBe('succeeded')

    const replay = await refundRequest(partialRequest)
    expect(replay.status, await replay.clone().text()).toBe(200)
    const replayBody = await replay.json()
    expect(replayBody.replay).toBe(true)
    expect(replayBody.refund.id).toBe(partialBody.refund.id)

    const partlyRefunded = (await payload.findByID({
      collection: 'orders',
      id: order.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(partlyRefunded.state).toBe('fulfilled')
    expect(partlyRefunded.refundExtension.state).toBe('partial')
    expect(String(partlyRefunded.refundExtension.refundedAmountMinor)).toBe(partialAmount)

    const tooMuch = await refundRequest({
      action: 'preview',
      amountMinor: (BigInt(remainder) + 1n).toString(),
      reason: 'Check the remaining balance',
    })
    expect(tooMuch.status, await tooMuch.clone().text()).toBe(422)
    const finalRequest = await previewRefundRequest(remainder, 'Return the remaining balance')
    const refund = await refundRequest(finalRequest)
    expect(refund.status, await refund.clone().text()).toBe(200)
    const refundBody = await refund.json()
    expect(refundBody.refund.state).toBe('succeeded')

    const refunds = await payload.find({
      collection: 'commerce-refunds',
      where: { order: { equals: order.id } },
      depth: 0,
      overrideAccess: true,
    })
    expect(refunds.totalDocs).toBe(2)
    expect(refunds.docs.reduce((total, row) => total + BigInt(row.amountMinor), 0n)).toBe(captured)

    const after = (await payload.findByID({
      collection: 'orders',
      id: order.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(after.state).toBe('refunded')
    expect(after.refundExtension.state).toBe('full')
    expect(String(after.refundExtension.refundedAmountMinor)).toBe(String(order.amountMinor))

    // The buyer's own status readback agrees: refunded, not paid.
    const status = await guestStatus(initiated.sessionId, initiated.possession)
    expect(status.status).toBe(200)
    const statusBody = await status.json()
    expect(statusBody.order.state).toBe('refunded')
  }, 120000)
})

describe('RC4-09: SHOP-UX #2 hundred-product storefront pagination', () => {
  it('walks all pages with no duplicates and no misses', async () => {
    const suffix = randomUUID().slice(0, 8)
    const { merchant } = await createMerchantAndCapability(suffix)
    const token = `RC409Bulk${suffix}`
    // Products may only be published through the catalog workflow (a hook
    // rejects direct published creates), so each fixture goes through the
    // real draft -> review -> approve -> publish transitions.
    for (let i = 0; i < 100; i += 1) {
      await createPublishedProduct(String(merchant.id), `${suffix}-${String(i).padStart(3, '0')}`, {
        name: `${token} item ${i}`,
        priceMinor: 900,
        inventoryQuantity: 10,
      })
    }

    const paramsFor = (page: number) =>
      parseStorefrontParams({ q: token, page: String(page) }, 'USD')
    const first = await queryStorefront(payload as any, siteId, paramsFor(1), 0)
    expect(first.totalDocs).toBe(100)
    expect(first.docs).toHaveLength(24)

    const seen = new Set<string>()
    let totalPages = 0
    for (let page = 1; page <= 10; page += 1) {
      const result = await queryStorefront(payload as any, siteId, paramsFor(page), 0)
      totalPages = result.totalPages
      for (const product of result.docs) {
        expect(seen.has(String(product.id))).toBe(false)
        seen.add(String(product.id))
      }
      if (page >= result.totalPages) break
    }
    expect(totalPages).toBe(5)
    expect(seen.size).toBe(100)
  }, 600000)
})

describe('RC4-09: POD full loop over HTTP against the loopback simulator', () => {
  const simulatorToken = 'rc409-pod-simulator-token'
  let server: Server
  let emulator: PodEmulatorAdapter
  const storedOrders = new Map<string, any>()
  let createRequests = 0
  let loseNextCreateResponse = false

  beforeAll(async () => {
    emulator = new PodEmulatorAdapter()
    server = createServer(async (req, res) => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body ?? null))
      }
      try {
        if (req.headers.authorization !== `Bearer ${simulatorToken}`)
          return send(401, { code: 'unauthorized', retryable: false, outcomeKnown: true })
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk as Buffer)
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        const match = /^\/adapter\/([^/]+)\/([^/]+)\/([a-z-]+)$/.exec(req.url ?? '')
        if (!match) return send(404, { code: 'not-found', retryable: false, outcomeKnown: true })
        const [, provider, connection, operation] = match
        const key = `${provider}:${connection}:${body.idempotencyKey ?? ''}`
        switch (operation) {
          case 'health':
            return send(200, await emulator.health())
          case 'catalog':
            return send(200, await emulator.getCatalog())
          case 'variants':
            return send(200, await emulator.getVariants(body.productId))
          case 'templates':
            return send(200, await emulator.getTemplates(body.variantId))
          case 'preflight': {
            const result = await emulator.preflight(body)
            return send(200, {
              ...result,
              mockupUrl: undefined,
              provenance: { ...result.provenance, source: 'publisher' },
              evidenceClass: 'local-simulator',
            })
          }
          case 'create': {
            createRequests++
            if (!storedOrders.has(key)) {
              const result = await emulator.createOrder(body)
              storedOrders.set(key, result)
              storedOrders.set(`ext:${result.externalOrderId}`, result)
            }
            if (loseNextCreateResponse) {
              loseNextCreateResponse = false
              res.destroy()
              return
            }
            return send(200, storedOrders.get(key))
          }
          case 'find':
            return send(200, storedOrders.get(key) ?? null)
          case 'get': {
            const found = storedOrders.get(`ext:${body.externalOrderId}`)
            if (!found)
              return send(404, { code: 'not-found', retryable: false, outcomeKnown: true })
            return send(200, found)
          }
          case 'cancel':
            return send(200, {
              cancelled: false,
              reason: 'Simulator cancellation requires explicit lifecycle control.',
            })
          default:
            return send(400, { code: 'invalid-request', retryable: false, outcomeKnown: true })
        }
      } catch (error: any) {
        return send(422, {
          code: error?.code ?? 'provider-error',
          retryable: Boolean(error?.retryable),
          outcomeKnown: error?.outcomeKnown ?? true,
          message: error?.message,
        })
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as { port: number }
    process.env.RENEGADE_POD_SIMULATOR_ENABLED = 'true'
    process.env.RENEGADE_POD_SIMULATOR_URL = `http://127.0.0.1:${address.port}`
    process.env.RENEGADE_POD_SIMULATOR_TOKEN = simulatorToken
  })

  afterAll(async () => {
    delete process.env.RENEGADE_POD_SIMULATOR_ENABLED
    delete process.env.RENEGADE_POD_SIMULATOR_URL
    delete process.env.RENEGADE_POD_SIMULATOR_TOKEN
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it('recovers a lost fulfillment response without sending twice, then shows tracking', async () => {
    const suffix = randomUUID().slice(0, 8)
    const { merchant, capability } = await createMerchantAndCapability(suffix)

    const webhookSecret = 'emu_webhook_secret_67890'
    const connectionRecord = createPodConnection({
      id: `conn-rc409-${suffix}`,
      siteId,
      providerKey: 'pod-emulator',
      label: 'RC4-09 loopback simulator connection',
      apiKey: 'emu_api_key_12345',
      webhookSecret,
      capabilities: EMULATOR_CAPABILITIES,
    })
    const connection = (await payload.create({
      collection: 'pod-connections',
      data: {
        site: siteId,
        merchantConnection: merchant.id,
        providerKey: 'pod-emulator',
        label: connectionRecord.label,
        encryptedApiKey: connectionRecord.encryptedApiKey,
        encryptedWebhookSecret: connectionRecord.encryptedWebhookSecret,
        status: 'active',
        capabilities: EMULATOR_CAPABILITIES,
      },
      overrideAccess: true,
    } as never)) as any

    // A paid order + completed guest session for the buyer readback.
    const cart = (await payload.create({
      collection: 'carts',
      data: { site: siteId, currency: 'USD', items: [] },
      overrideAccess: true,
    } as never)) as any
    const session = (await payload.create({
      collection: 'checkout-sessions',
      data: {
        site: siteId,
        cart: cart.id,
        merchantConnection: merchant.id,
        currency: 'USD',
        amountMinor: '3200',
        state: 'completed',
      },
      overrideAccess: true,
    } as never)) as any
    const order = (await payload.create({
      collection: 'orders',
      data: {
        site: siteId,
        checkoutSession: session.id,
        merchantConnection: merchant.id,
        orderNumber: `RC409-POD-${suffix}`,
        state: 'paid',
        currency: 'USD',
        amountMinor: '3200',
        items: [],
        addressSnapshot: {
          shipping: {
            name: 'Jordan Miller',
            line1: '789 Congress Ave',
            city: 'Austin',
            state: 'TX',
            postalCode: '78701',
            country: 'US',
          },
        },
        downstreamInstructions: [],
        transitionLog: [],
        receipt: {
          state: 'issued',
          receiptNumber: `RC409-POD-RCPT-${suffix}`,
          issuedAt: new Date().toISOString(),
        },
      },
      overrideAccess: true,
    } as never)) as any
    // The settled payment evidence the fulfillment eligibility gate demands:
    // a paid intent for this session with a succeeded financial event.
    await payload.create({
      collection: 'payment-intents',
      data: {
        site: siteId,
        checkoutSession: session.id,
        merchantConnection: merchant.id,
        capabilityId: String(capability.id),
        providerKey: 'deterministic-test',
        providerReference: `det_pi_rc409_${suffix}`,
        amountMinor: '3200',
        currency: 'USD',
        state: 'paid',
        financialEvents: [
          {
            kind: 'succeeded',
            resultingState: 'succeeded',
            amountMinor: '3200',
            currency: 'USD',
            occurredAt: new Date().toISOString(),
          },
        ],
        orderLines: [],
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      },
      overrideAccess: true,
    } as never)

    // Build the POD job exactly the way settlement persistence does.
    const rendition = {
      id: `rend-rc409-${suffix}`,
      mediaAssetId: `asset-rc409-${suffix}`,
      revision: 1,
      hash: 'a'.repeat(64),
      filename: 'renegade-skull-300dpi.png',
      mimeType: 'image/png',
      sizeBytes: 4 * 1024 * 1024,
      widthPx: 3600,
      heightPx: 4800,
      dpi: 300,
      colorProfile: 'sRGB',
      hasTransparency: true,
      rightsStatus: 'approved',
      rightsExpiresAt: new Date(Date.now() + 365 * 86400000).toISOString(),
      malwareStatus: 'clean',
      publicOriginal: false,
      reviewStatus: 'approved',
      approvedBy: 'art_director',
      approvedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    const mapping = {
      id: `map-rc409-${suffix}`,
      siteId,
      productId: 'prod-heavy-tee',
      variantSku: 'TEE-M-BLK',
      optionValues: { size: 'm', color: 'black' },
      providerKey: 'pod-emulator',
      providerMode: 'deterministic-emulator',
      remoteProductId: 'emu-tee-101',
      remoteVariantId: 'emu-tee-m-blk',
      printAreas: [
        {
          area: 'front',
          artworkRenditionId: rendition.id,
          artworkHash: rendition.hash,
          artworkRevision: 1,
          placement: { topMm: 50, leftMm: 50, widthMm: 280, heightMm: 380 },
        },
      ],
      pinnedArtworkHash: rendition.hash,
      artworkRevisionId: 'rev-front-1',
      mockupProvenance: {
        source: 'provider',
        generatedAt: new Date().toISOString(),
        url: 'https://emulator.renegade.internal/mockups/tee.png',
      },
      snapshot: {
        costMinor: '1250',
        currency: 'USD',
        available: true,
        observedAt: new Date().toISOString(),
      },
      reviewStatus: 'approved',
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    const lineItem = {
      id: `line-pod-${suffix}`,
      productId: 'prod-heavy-tee',
      variantSku: 'TEE-M-BLK',
      title: 'Renegade Heavyweight Tee - M / Black',
      quantity: 1,
      unitPriceMinor: '3200',
      lineAmountMinor: '3200',
      kind: 'pod',
      podMapping: mapping,
      soldRenditions: [
        freezeSoldPrintRendition(rendition as any, mapping.printAreas[0]!.placement, 'front'),
      ],
    }
    const plan = buildFulfillmentPlan({
      orderId: String(order.id),
      siteId,
      currency: 'USD',
      recipientAddress: {
        name: 'Jordan Miller',
        address1: '789 Congress Ave',
        city: 'Austin',
        state: 'TX',
        postalCode: '78701',
        country: 'US',
      },
      items: [lineItem as any],
      connectionsByProviderKey: new Map([['pod-emulator', connectionRecord as any]]),
    })
    expect(plan.providerJobs).toHaveLength(1)
    const podJob = createPodJobAfterPaidAcceptance({
      plan,
      packageIndex: 0,
      orderPaymentState: 'paid',
      holdWindowMs: 3600000,
    })
    expect(podJob.state).toBe('on_hold')
    const job = (await payload.create({
      collection: 'pod-jobs',
      data: {
        site: siteId,
        order: order.id,
        connection: connection.id,
        providerKey: 'pod-emulator',
        packageIndex: 0,
        idempotencyKey: podJob.idempotencyKey,
        payloadHash: podJob.payloadHash,
        state: podJob.state,
        addressPolicy: podJob.addressPolicy,
        recipientSnapshot: podJob.recipientSnapshot,
        itemsSnapshot: podJob.itemsSnapshot,
        costSnapshot: {
          ...(podJob.costSnapshot as any),
          basis: 'observed-item-estimate',
          shipping: 'unquoted',
          providerQuote: false,
          providerMode: 'deterministic-emulator',
        },
        attemptCount: 0,
        holdExpiresAt: podJob.holdExpiresAt,
        auditTrail: podJob.auditTrail,
      },
      overrideAccess: true,
    } as never)) as any

    const actor = { userId: String(demo.userId), email: 'founder@renegadeparty.org' }
    const assertSiteAccess = async () => {}
    const released = await executePodOperatorAction(
      payload as any,
      String(job.id),
      'release-pod-hold',
      actor as any,
      assertSiteAccess as any,
    )
    expect(released).toBeTruthy()
    loseNextCreateResponse = true
    const submitted = await executePodOperatorAction(
      payload,
      String(job.id),
      'submit-pod-job',
      String(demo.userId),
      (site) => expect(site).toBe(siteId),
    )
    expect(submitted.success).toBe(false)
    expect(submitted.retryable).toBe(false)
    expect(submitted.job.state).toBe('exception')
    expect(submitted.job.externalOrderId).toBeFalsy()
    expect(createRequests).toBe(1)

    // The provider accepted the order; the operator must reconcile, not resend.
    const duplicate = await executePodOperatorAction(
      payload,
      String(job.id),
      'submit-pod-job',
      String(demo.userId),
      (site) => expect(site).toBe(siteId),
    )
    expect(duplicate.success).toBe(false)
    expect(createRequests).toBe(1)

    const recovered = await executePodOperatorAction(
      payload,
      String(job.id),
      'reconcile-pod-job',
      String(demo.userId),
      (site) => expect(site).toBe(siteId),
    )
    expect(recovered.success).toBe(true)
    expect(recovered.job.attemptCount).toBe(1)
    expect(createRequests).toBe(1)
    const submittedJob = (await payload.findByID({
      collection: 'pod-jobs',
      id: job.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(submittedJob.state).toBe('submitted')
    expect(submittedJob.externalOrderId).toBeTruthy()

    // The provider reports shipment through the signed webhook route.
    const trackingNumber = '9400111899223456789012'
    const event = {
      providerEventId: `evt_rc409_ship_${suffix}`,
      providerKey: 'pod-emulator',
      externalOrderId: String(submittedJob.externalOrderId),
      kind: 'shipped',
      occurredAt: new Date().toISOString(),
      fulfillments: [
        {
          fulfillmentId: `ful_rc409_${suffix}`,
          status: 'shipped',
          carrier: 'USPS',
          trackingNumber,
          trackingUrl: `https://tools.usps.com/go/TrackConfirmAction?tLabels=${trackingNumber}`,
          lineIndices: [0],
          shippedAt: new Date().toISOString(),
        },
      ],
    }
    const { rawBody, signature } = new PodEmulatorAdapter().generateSignedWebhook(
      webhookSecret,
      event as any,
    )
    const webhookResponse = await podWebhookRoute(
      new Request(`http://localhost/api/commerce/pod/webhook?connectionId=${connection.id}`, {
        method: 'POST',
        headers: {
          host: 'localhost',
          'content-type': 'application/json',
          'x-pod-signature': signature,
        },
        body: rawBody,
      }),
    )
    expect(webhookResponse.status, await webhookResponse.clone().text()).toBe(200)

    const shippedJob = (await payload.findByID({
      collection: 'pod-jobs',
      id: job.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(shippedJob.state).toBe('shipped')
    // RC4-09 fix #2: the tracking fields are real persisted columns now.
    expect(shippedJob.trackingCarrier).toBe('USPS')
    expect(shippedJob.trackingNumber).toBe(trackingNumber)
    expect(shippedJob.trackingUrl).toContain(trackingNumber)
    expect(shippedJob.shippedAt).toBeTruthy()

    const fulfilledOrder = (await payload.findByID({
      collection: 'orders',
      id: order.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(fulfilledOrder.state).toBe('fulfilled')

    // A duplicate delivery changes nothing.
    const auditLength = (shippedJob.auditTrail ?? []).length
    const replay = await podWebhookRoute(
      new Request(`http://localhost/api/commerce/pod/webhook?connectionId=${connection.id}`, {
        method: 'POST',
        headers: {
          host: 'localhost',
          'content-type': 'application/json',
          'x-pod-signature': signature,
        },
        body: rawBody,
      }),
    )
    expect(replay.status).toBe(200)
    const afterReplay = (await payload.findByID({
      collection: 'pod-jobs',
      id: job.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect((afterReplay.auditTrail ?? []).length).toBe(auditLength)

    // The buyer sees the tracking through the guest status route.
    const token = signGuestOrderToken(
      {
        orderId: String(session.id),
        checkoutSessionId: String(session.id),
        siteId,
        exp: Date.now() + 3600000,
      },
      process.env.COMMERCE_GUEST_ORDER_SECRET!,
    )
    const status = await statusRoute(
      new Request(`http://localhost/api/commerce/checkout/status?session=${session.id}`, {
        headers: {
          host: 'localhost',
          cookie: `renegade_checkout_${session.id}=${token}`,
        },
      }),
    )
    expect(status.status, await status.clone().text()).toBe(200)
    const statusBody = await status.json()
    expect(statusBody.order.state).toBe('fulfilled')
    const shipments = statusBody.order.fulfillment.shipments
    expect(shipments).toHaveLength(1)
    expect(shipments[0].label).toContain('Made-to-order')
    expect(shipments[0].carrier).toBe('USPS')
    expect(shipments[0].trackingNumber).toBe(trackingNumber)
    expect(shipments[0].status).toBe('shipped')
  }, 180000)
})

describe('RC4-09: F-02 recurring donation refusal', () => {
  it('refuses a recurring donation before creating any payment state', async () => {
    const suffix = randomUUID().slice(0, 8)
    const { capability } = await createMerchantAndCapability(suffix, { recurring: true })
    void capability
    const campaign = (await payload.create({
      collection: 'donation-campaigns',
      data: {
        site: siteId,
        campaignKey: `rc409-giving-${suffix}`,
        version: 1,
        title: 'RC4-09 giving',
        purpose: 'Prove the recurring-donation refusal.',
        allowedAmounts: ['500', '1000'],
        currency: 'USD',
        recurrence: ['one-time', 'recurring'],
        privacyDefault: 'anonymous',
        disclosures: ['No tax status or deductibility is represented.'],
        lifecycle: 'draft',
      },
      overrideAccess: true,
    } as never)) as any
    await payload.update({
      collection: 'donation-campaigns',
      id: campaign.id,
      data: { lifecycle: 'active' },
      overrideAccess: true,
    } as never)

    const key = `rc409-donation-${suffix}`
    const response = await donationIntentRoute(
      new Request('http://localhost/api/commerce/donations/intent', {
        method: 'POST',
        headers: {
          host: 'localhost',
          'content-type': 'application/json',
          'idempotency-key': key,
        },
        body: JSON.stringify({
          campaignId: String(campaign.id),
          currency: 'USD',
          amountMinor: '1000',
          recurrence: 'recurring',
          recognition: 'anonymous',
          email: 'donor@example.com',
        }),
      }),
    )
    // RC4-09 fix #6: an honest refusal, not a one-time charge wearing a
    // "Recurring donation" label.
    expect(response.status).toBe(503)
    const body = await response.json()
    expect(String(body.error)).toContain('Recurring donations are not available yet')

    // The route's first write on the success path is a donation-intents row
    // keyed by sha256(site|campaign|supplied key); the refusal must precede
    // it — and no donation may exist for this fresh campaign either.
    const derivedKey = createHash('sha256').update(`${siteId}|${campaign.id}|${key}`).digest('hex')
    const intents = await payload.find({
      collection: 'donation-intents',
      where: { idempotencyKey: { equals: derivedKey } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((intents as any).docs).toHaveLength(0)
    const donations = await payload.find({
      collection: 'donations',
      where: { campaign: { equals: String(campaign.id) } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((donations as any).docs).toHaveLength(0)
  }, 120000)
})

describe('RC4-09: F-02 subscription renewal orders', () => {
  let world: Rc2World
  let fixture: ReturnType<typeof createDeterministicPaymentAdapter>
  let hostA = ''
  let planId = ''
  const sessions = new Map<string, string>()
  const CSRF = 'rc409-csrf-token'
  const FIXTURE_SECRET = 'rc409-deterministic-fixture-secret-0123456789'
  let clock = Date.now()
  const nextTs = () => new Date((clock += 1000)).toISOString()

  const memberHeaders = (host: string, memberId: string, extra: Record<string, string> = {}) =>
    new Headers({
      host,
      'content-type': 'application/json',
      cookie: `${memberSessionCookie(sessions.get(memberId)!, false)}; renegade-member-csrf=${CSRF}`,
      'x-member-csrf': CSRF,
      ...extra,
    })

  const sendEvent = async (event: any) => {
    const scoped = { ...event, providerEventId: `det_${world.suffix}_${event.providerEventId}` }
    const { raw, signature } = (fixture as any).signSubscriptionEvent(scoped)
    return commerceWebhookRoute(
      new Request('https://hooks.example.test/api/commerce/webhooks/deterministic-test', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-commerce-signature': signature },
        body: raw,
      }),
      { params: Promise.resolve({ provider: 'deterministic-test' }) },
    )
  }

  beforeAll(async () => {
    process.env.COMMERCE_TEST_WEBHOOK_SECRET = FIXTURE_SECRET
    world = await buildRc2World(payload as any)
    fixture = createDeterministicPaymentAdapter({ secret: FIXTURE_SECRET })
    hostA = `a409-${world.suffix}.test`
    const settings = (await payload.findGlobal({
      slug: 'site-settings',
      overrideAccess: true,
    } as never)) as any
    await payload.updateGlobal({
      slug: 'site-settings',
      data: {
        canonicalOriginsBySite: {
          ...((settings.canonicalOriginsBySite as Record<string, unknown> | null) ?? {}),
          [world.siteA.siteId]: `https://${hostA}`,
          [world.siteB.siteId]: `https://b409-${world.suffix}.test`,
        },
      },
      overrideAccess: true,
    } as never)
    await payload.create({
      collection: 'merchant-connections',
      data: {
        site: world.siteA.siteId,
        label: `RC409 merchant ${world.suffix}`,
        providerKey: 'deterministic-test',
        merchantCountry: 'US',
        status: 'active',
      },
      overrideAccess: true,
    } as never)
    const plan = (await payload.create({
      collection: 'plan-revisions',
      data: {
        site: world.siteA.siteId,
        planKey: `members-${world.suffix}`,
        revision: 1,
        name: 'Members',
        lifecycle: 'published',
        interval: 'month',
        intervalCount: 1,
        amountMinor: '1200',
        currency: 'USD',
        trialDays: 0,
        trialEligibility: 'none',
        entitlements: [
          {
            resource: 'members-lounge',
            capability: 'read',
            siteId: world.siteA.siteId,
            term: 'subscription',
          },
        ],
        cancelPolicy: 'period_end',
        changePolicy: 'period_end',
        taxPolicy: 'provider',
        providerMappings: { 'deterministic-test': 'det_price_rc409_a' },
        publishedAt: new Date().toISOString(),
      },
      overrideAccess: true,
    } as never)) as any
    planId = String(plan.id)
    const issued = await issueMagicLink(payload as never, world.siteA.member.email)
    const consumed = await consumeMagicLink(payload as never, issued.token!)
    expect(consumed?.memberId).toBe(world.siteA.member.memberId)
    sessions.set(world.siteA.member.memberId, consumed!.sessionToken)
  }, 240000)

  afterAll(async () => {
    await teardownRc2World(payload as any, world)
  })

  it('creates exactly one renewal order for a second paid invoice, replay-safe', async () => {
    const memberId = world.siteA.member.memberId
    const purchase = await subscriptionCheckoutRoute(
      new Request(`https://${hostA}/api/commerce/subscriptions/checkout`, {
        method: 'POST',
        headers: memberHeaders(hostA, memberId, { 'idempotency-key': 'rc409-buy-1' }),
        body: JSON.stringify({ planRevisionId: planId }),
      }),
    )
    expect(purchase.status, await purchase.clone().text()).toBe(201)
    const purchaseBody = await purchase.json()
    const subscriptionId = String(purchaseBody.subscriptionId)
    const subscriptionRow = (await payload.findByID({
      collection: 'subscriptions',
      id: subscriptionId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    const subscriptionRef = String(subscriptionRow.providerSubscriptionReference)
    expect(subscriptionRef).toBeTruthy()
    ;(fixture as any).setSubscriptionState(subscriptionRef, { state: 'active' })

    const activated = await sendEvent({
      providerEventId: 'evt_r409_activated',
      subscriptionReference: subscriptionRef,
      kind: 'activated',
      occurredAt: nextTs(),
      sequence: 1,
      evidence: {},
    })
    expect(activated.status).toBe(202)

    const firstPaid = await sendEvent({
      providerEventId: 'evt_r409_paid_1',
      subscriptionReference: subscriptionRef,
      kind: 'invoice_paid',
      occurredAt: nextTs(),
      sequence: 2,
      invoiceReference: 'det_in_r409_1',
      evidence: { invoiceReference: 'det_in_r409_1', amountMinor: '1200', currency: 'USD' },
    })
    expect(firstPaid.status).toBe(202)
    const ordersAfterFirst = await payload.find({
      collection: 'orders',
      where: { orderNumber: { like: `SUB-${subscriptionId}` } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((ordersAfterFirst as any).docs.filter((o: any) => o.state === 'paid')).toHaveLength(1)

    // The renewal: a later invoice_paid with a NEW invoice reference must
    // produce exactly one renewal order (RC4-09 fix #9).
    const renewalEvent = {
      providerEventId: 'evt_r409_paid_2',
      subscriptionReference: subscriptionRef,
      kind: 'invoice_paid',
      occurredAt: nextTs(),
      sequence: 3,
      invoiceReference: 'det_in_r409_2',
      evidence: { invoiceReference: 'det_in_r409_2', amountMinor: '1200', currency: 'USD' },
    }
    const renewed = await sendEvent(renewalEvent)
    expect(renewed.status).toBe(202)
    const renewalOrders = await payload.find({
      collection: 'orders',
      where: { orderNumber: { equals: `SUB-${subscriptionId}-INV-det_in_r409_2` } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((renewalOrders as any).docs).toHaveLength(1)
    expect((renewalOrders as any).docs[0].state).toBe('paid')

    // Replaying the renewal event mints no second renewal order.
    const replay = await sendEvent(renewalEvent)
    expect(replay.status).toBe(200)
    expect((await replay.json()).replay).toBe(true)
    const afterReplay = await payload.find({
      collection: 'orders',
      where: { orderNumber: { equals: `SUB-${subscriptionId}-INV-det_in_r409_2` } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((afterReplay as any).docs).toHaveLength(1)

    // Replaying the FIRST invoice must not mint a renewal either: its
    // reference is already recorded on the initial order.
    const firstReplay = await sendEvent({
      providerEventId: 'evt_r409_paid_1',
      subscriptionReference: subscriptionRef,
      kind: 'invoice_paid',
      occurredAt: nextTs(),
      sequence: 2,
      invoiceReference: 'det_in_r409_1',
      evidence: { invoiceReference: 'det_in_r409_1', amountMinor: '1200', currency: 'USD' },
    })
    expect(firstReplay.status).toBe(200)
    const stray = await payload.find({
      collection: 'orders',
      where: { orderNumber: { equals: `SUB-${subscriptionId}-INV-det_in_r409_1` } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((stray as any).docs).toHaveLength(0)
  }, 180000)
})
