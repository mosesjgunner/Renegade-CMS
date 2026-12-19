import type { Pool } from 'pg'
import { createHmac, randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import config from '../../src/payload.config'
import { getPayload } from 'payload'
import { ensureRenegadePartyDemo } from '../helpers/renegadeparty-demo'
import { reviewCatalogFixture } from '../helpers/review-catalog-fixture'
import { GET as getCart, POST as cartRoute } from '../../src/app/(frontend)/api/commerce/cart/route'
import { POST as proposalRoute } from '../../src/app/(frontend)/api/commerce/proposal/route'
import { GET as methodsRoute } from '../../src/app/(frontend)/api/commerce/checkout/methods/route'
import { POST as initiateRoute } from '../../src/app/(frontend)/api/commerce/checkout/initiate/route'
import { POST as confirmRoute } from '../../src/app/(frontend)/api/commerce/checkout/test/confirm/route'
import {
  GET as readLoyaltySettings,
  PUT as writeLoyaltySettings,
} from '../../src/app/(frontend)/api/admin/commerce/loyalty/route'
import { createPasskeySession } from '../../src/modules/operations/passkey-auth'
import { GET as loyaltyRoute } from '../../src/app/(frontend)/api/commerce/loyalty/route'
import { memberLoyaltyView } from '../../src/modules/commerce/member-loyalty'
import { GET as statusRoute } from '../../src/app/(frontend)/api/commerce/checkout/status/route'
import { POST as ingestCheckoutWebhook } from '../../src/app/(frontend)/api/commerce/webhooks/[provider]/route'
import { createSlot } from '../../src/modules/monetization/booking-service'
import { abandonCheckoutTask, processPaymentEventTask } from '../../src/modules/commerce/tasks'
import { POST as refundRoute } from '../../src/app/(frontend)/api/admin/commerce/refunds/route'
import {
  awardPoints,
  closePointsHold,
  reconcileCheckoutRefundPoints,
  reservePointsInCheckoutTransaction,
} from '../../src/modules/commerce/loyalty-points'
import { assertCheckoutLoyaltyPayment } from '../../src/modules/commerce/loyalty-payment'
import { computeProposalIntegrityHash } from '../../src/modules/commerce/proposal'
import { commerceTransactionDb } from '../../src/modules/commerce/transactions'
import { automationResumeTask } from '../../src/modules/audience/tasks'
import { audienceDigest } from '../../src/modules/audience/contracts'
import {
  consumeMagicLink,
  issueMagicLink,
  memberSessionCookie,
} from '../../src/modules/identity/member-identity'

/**
 * RC3-20 SHOP-UX definition-of-done journey, proven at the HTTP route layer on
 * synthetic data: discover -> variant -> cart -> quote with faithful consent
 * recording -> eligible payment method -> sandbox purchase through the real
 * signed-webhook settlement path -> exactly one paid order -> confirmation
 * readable only with the guest's possession token.
 *
 * The payment rail is the deterministic test provider, which settles through
 * the production webhook handler with a signed event. It is a sandbox proof,
 * not a live provider receipt.
 */

const jsonRequest = (url: string, body: unknown, cookie?: string) =>
  new Request(url, {
    method: 'POST',
    headers: {
      host: 'localhost',
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })

async function enableCheckout(payload: any, siteId: string) {
  const settings = await payload.findGlobal({ slug: 'site-settings', overrideAccess: true })
  await payload.updateGlobal({
    slug: 'site-settings',
    data: {
      canonicalOriginsBySite: {
        ...((settings.canonicalOriginsBySite as Record<string, unknown> | null) ?? {}),
        [siteId]: 'http://localhost',
      },
      adminExperience: {
        ...(settings.adminExperience ?? {}),
        optionalCapabilities: {
          ...(settings.adminExperience?.optionalCapabilities ?? {}),
          commerceCheckout: true,
        },
      },
    },
    overrideAccess: true,
  })
}

async function createMerchantAndCapability(payload: any, siteId: string, suffix: string) {
  const merchant = await payload.create({
    collection: 'merchant-connections',
    data: {
      site: siteId,
      label: `RC320 journey merchant ${suffix}`,
      providerKey: 'deterministic-test',
      merchantCountry: 'US',
      status: 'active',
    },
    overrideAccess: true,
  })
  const capability = await payload.create({
    collection: 'payment-method-capabilities',
    data: {
      site: siteId,
      merchantConnection: merchant.id,
      providerKey: 'deterministic-test',
      railKey: `rc320-card-${suffix}`,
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
  })
  return { merchant, capability }
}

async function createPublishedProduct(
  payload: any,
  demo: any,
  siteId: string,
  merchantId: string,
  suffix: string,
  overrides: Record<string, unknown> = {},
) {
  const product = await payload.create({
    collection: 'products',
    data: {
      site: siteId,
      merchantConnection: merchantId,
      name: `Journey Widget ${suffix}`,
      slug: `journey-widget-${suffix}`,
      canonicalPath: `/store/journey-widget-${suffix}`,
      kind: 'physical',
      state: 'draft',
      productCapabilities: ['shippable'],
      optionDimensions: [{ key: 'size', label: 'Size', values: ['Small', 'Large'] }],
      variants: [
        {
          sku: `WIDGET-${suffix}-S`,
          title: 'Widget Small',
          status: 'active',
          optionValues: { size: 'Small' },
          inventoryPolicy: 'tracked',
          inventoryQuantity: 5,
          weightGrams: 300,
          dimensionsMm: { length: 200, width: 150, height: 50 },
        },
        {
          sku: `WIDGET-${suffix}-L`,
          title: 'Widget Large',
          status: 'active',
          optionValues: { size: 'Large' },
          inventoryPolicy: 'tracked',
          inventoryQuantity: 5,
          weightGrams: 500,
          dimensionsMm: { length: 300, width: 200, height: 80 },
        },
      ],
      prices: [
        { currency: 'USD', amountMinor: '2500', variantSku: `WIDGET-${suffix}-S` },
        { currency: 'USD', amountMinor: '3500', variantSku: `WIDGET-${suffix}-L` },
      ],
      offers: [
        {
          id: `offer-widget-${suffix}-s`,
          version: 1,
          status: 'active',
          variantSku: `WIDGET-${suffix}-S`,
          amountMinor: '2500',
          currency: 'USD',
          taxDisplay: 'exclusive',
          segmentPolicy: { mode: 'public' },
        },
        {
          id: `offer-widget-${suffix}-l`,
          version: 1,
          status: 'active',
          variantSku: `WIDGET-${suffix}-L`,
          amountMinor: '3500',
          currency: 'USD',
          taxDisplay: 'exclusive',
          segmentPolicy: { mode: 'public' },
        },
      ],
      ...overrides,
    },
    overrideAccess: true,
  })
  await reviewCatalogFixture(demo.cookieHeader, String(product.id))
  return product
}

async function guestCartWithItem(productId: string, variantSku: string) {
  const addRes = await cartRoute(
    jsonRequest('http://localhost/api/commerce/cart', {
      productId,
      variantSku,
      quantity: 1,
    }),
  )
  expect(addRes.status, await addRes.clone().text()).toBe(200)
  const cookie = addRes.headers.get('set-cookie')!.split(';')[0]
  return cookie
}

const shippingAddress = {
  name: 'Guest Buyer',
  line1: '100 Main St',
  city: 'Austin',
  state: 'TX',
  postalCode: '78701',
  country: 'US',
}

function proposalBody(consents: Record<string, unknown>) {
  return {
    customer: { email: 'guest@example.com', name: 'Guest Buyer', country: 'US' },
    shippingAddress,
    billingAddress: shippingAddress,
    consents,
  }
}

describe('RC3-20 shop journey (definition of done)', () => {
  it('records the customer’s actual consent selections on the quote', async () => {
    process.env.LOCAL_E2E_TEST_MODE = 'true'
    const payload: any = await getPayload({ config })
    const demo = await ensureRenegadePartyDemo(payload)
    const siteId = demo.siteId
    await enableCheckout(payload, siteId)
    const suffix = randomUUID().slice(0, 8)
    const { merchant } = await createMerchantAndCapability(payload, siteId, suffix)
    const product = await createPublishedProduct(payload, demo, siteId, merchant.id, suffix)

    // Guest A opts IN to marketing: the stored record must say so.
    const cookieA = await guestCartWithItem(String(product.id), `WIDGET-${suffix}-S`)
    const resA = await proposalRoute(
      jsonRequest(
        'http://localhost/api/commerce/proposal',
        proposalBody({ termsAccepted: true, privacyAccepted: true, marketingAccepted: true }),
        cookieA,
      ),
    )
    expect(resA.status, await resA.clone().text()).toBe(200)
    const { proposal: proposalA } = await resA.json()
    expect(proposalA.consents.termsAccepted).toBe(true)
    expect(proposalA.consents.privacyAccepted).toBe(true)
    expect(proposalA.consents.marketingAccepted).toBe(true)
    expect(typeof proposalA.consents.timestamp).toBe('string')
    const storedA: any = await payload.findByID({
      collection: 'checkout-proposals',
      id: proposalA.id,
      overrideAccess: true,
    })
    expect(storedA.consents.marketingAccepted).toBe(true)

    // Guest B never sees a marketing choice made for them: absent means false,
    // and a refused required agreement is rejected outright.
    const cookieB = await guestCartWithItem(String(product.id), `WIDGET-${suffix}-S`)
    const refused = await proposalRoute(
      jsonRequest(
        'http://localhost/api/commerce/proposal',
        proposalBody({ termsAccepted: false, privacyAccepted: true }),
        cookieB,
      ),
    )
    expect(refused.status).toBe(400)
    const resB = await proposalRoute(
      jsonRequest(
        'http://localhost/api/commerce/proposal',
        proposalBody({ termsAccepted: true, privacyAccepted: true }),
        cookieB,
      ),
    )
    expect(resB.status, await resB.clone().text()).toBe(200)
    const { proposal: proposalB } = await resB.json()
    expect(proposalB.consents.marketingAccepted).toBe(false)
    const storedB: any = await payload.findByID({
      collection: 'checkout-proposals',
      id: proposalB.id,
      overrideAccess: true,
    })
    expect(storedB.consents.marketingAccepted).toBe(false)
  })

  it('keeps shop loyalty rules off by default and allows only site administrators to revise them', async () => {
    const payload = await getPayload({ config })
    const demo = await ensureRenegadePartyDemo(payload)
    const pool = (payload.db as unknown as { pool: Pool }).pool
    const email = `loyalty-admin-${randomUUID()}@example.test`
    const member = await payload.create({
      collection: 'members',
      data: { email, displayName: 'Loyalty rules operator', status: 'active' },
      overrideAccess: true,
    })
    const grant = await payload.create({
      collection: 'member-site-roles',
      data: { site: demo.siteId, member: member.id, role: 'contributor' },
      overrideAccess: true,
    })
    const user = await payload.create({
      collection: 'users',
      data: { email, role: 'administrator', member: member.id },
      overrideAccess: true,
    })
    const session = await createPasskeySession(
      user,
      process.env.PAYLOAD_SECRET!,
      async (id, expiresAt) => {
        await pool.query('INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)', [
          id,
          user.id,
          expiresAt,
        ])
      },
    )
    const cookie = `renegade-passkey=${session.token}`
    const query = (siteId = demo.siteId) =>
      `http://localhost/api/admin/commerce/loyalty?siteId=${siteId}&currency=CAD`
    const read = (siteId?: string, sessionCookie = cookie) =>
      readLoyaltySettings(new Request(query(siteId), { headers: { cookie: sessionCookie } }))
    const update = (body: object, origin = 'http://localhost') =>
      writeLoyaltySettings(
        new Request(query(), {
          method: 'PUT',
          headers: { cookie, origin, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      )
    const earning = {
      kind: 'earning',
      revision: null,
      enabled: true,
      points: 25,
      amountMinor: '1500',
    }
    try {
      expect((await read(undefined, '')).status).toBe(403)
      expect((await update(earning)).status).toBe(403)
      await payload.update({
        collection: 'member-site-roles',
        id: grant.id,
        data: { role: 'community-manager' },
        overrideAccess: true,
      })
      const defaults = await read()
      expect(defaults.status, await defaults.clone().text()).toBe(200)
      expect(defaults.headers.get('cache-control')).toBe('private, no-store')
      expect(await defaults.json()).toMatchObject({
        earning: { revision: null, enabled: false },
        reward: { revision: null, enabled: false },
      })
      expect((await read(randomUUID())).status).toBe(403)
      expect((await update(earning, 'https://unrelated.example.test')).status).toBe(403)
      expect((await update({ ...earning, points: 0 })).status).toBe(400)
      const created = await update(earning)
      expect(created.status, await created.clone().text()).toBe(200)
      const { rule } = await created.json()
      expect(rule).toMatchObject({ enabled: true, points: 25, amountMinor: '1500' })
      expect((await update(earning)).status).toBe(409)
      const reward = await update({
        kind: 'reward',
        revision: null,
        enabled: true,
        points: 70,
        amountMinor: '100',
      })
      expect(reward.status, await reward.clone().text()).toBe(200)
      const disabled = await update({ ...earning, revision: rule.revision, enabled: false })
      expect(disabled.status, await disabled.clone().text()).toBe(200)
      expect((await update({ ...earning, revision: rule.revision })).status).toBe(409)
      expect(await (await read()).json()).toMatchObject({
        earning: { enabled: false, points: 25 },
        reward: { enabled: true, points: 70, amountMinor: '100' },
      })
    } finally {
      await pool.query(
        "DELETE FROM loyalty_checkout_policies WHERE site_id=$1 AND currency='CAD'",
        [demo.siteId],
      )
      await pool.query("DELETE FROM loyalty_checkout_offers WHERE site_id=$1 AND currency='CAD'", [
        demo.siteId,
      ])
      await payload.delete({ collection: 'member-site-roles', id: grant.id, overrideAccess: true })
      await payload.delete({ collection: 'users', id: user.id, overrideAccess: true })
      await payload.delete({ collection: 'members', id: member.id, overrideAccess: true })
    }
  })

  it('starts only the approved purchase automation for the opted-in member after signed settlement', async () => {
    process.env.LOCAL_E2E_TEST_MODE = 'true'
    const payload = await getPayload({ config })
    const demo = await ensureRenegadePartyDemo(payload)
    const siteId = demo.siteId
    await enableCheckout(payload, siteId)
    const suffix = randomUUID().slice(0, 8)
    const { merchant, capability } = await createMerchantAndCapability(payload, siteId, suffix)
    const product = await createPublishedProduct(payload, demo, siteId, merchant.id, suffix)
    const email = `purchase-${suffix}@example.test`
    const member = await payload.create({
      collection: 'members',
      data: { email, displayName: 'Purchase fixture', status: 'active' },
      overrideAccess: true,
    })
    const buyerRole = await payload.create({
      collection: 'member-site-roles',
      data: { site: siteId, member: member.id, role: 'member' },
      overrideAccess: true,
    })
    const proofTime = new Date(Date.now() - 60_000).toISOString()
    const subscriber = await payload.create({
      collection: 'subscribers',
      data: {
        site: siteId,
        member: member.id,
        email,
        emailHash: audienceDigest(email),
        status: 'active',
        verifiedAt: proofTime,
      },
      overrideAccess: true,
    })
    const flow = (productId: string, approvedAt?: string, status: 'active' | 'paused' = 'active') =>
      payload.create({
        collection: 'automation-definitions',
        data: {
          site: siteId,
          name: `Purchase ${randomUUID()}`,
          version: '1',
          status,
          requiresApproval: true,
          ...(approvedAt ? { approvedAt } : {}),
          reentryPolicy: 'never',
          trigger: { type: 'commerce-event', event: 'shop-order-paid', productId },
          actions: [{ type: 'add-tag', tag: 'paid-shop-purchase' }],
        },
        overrideAccess: true,
      } as never)
    const approved = await flow(String(product.id), proofTime)
    const wrong = await flow(randomUUID(), proofTime)
    const unapproved = await flow(String(product.id))
    const optOut = await flow(String(product.id), proofTime, 'paused')

    const issued = await issueMagicLink(payload as never, email)
    const session = await consumeMagicLink(payload as never, issued.token!)
    expect(session?.memberId).toBe(member.id)
    const csrf = randomUUID()
    const cookie = `${memberSessionCookie(session!.sessionToken, false)}; renegade-member-csrf=${csrf}`
    const post = (path: string, body: unknown) => {
      const request = jsonRequest(`http://localhost${path}`, body, cookie)
      request.headers.set('origin', 'http://localhost')
      request.headers.set('x-member-csrf', csrf)
      return request
    }
    const added = await cartRoute(
      post('/api/commerce/cart', {
        productId: String(product.id),
        variantSku: `WIDGET-${suffix}-S`,
        quantity: 1,
      }),
    )
    expect(added.status, await added.clone().text()).toBe(200)
    const quoted = await proposalRoute(
      post(
        '/api/commerce/proposal',
        proposalBody({
          termsAccepted: true,
          privacyAccepted: true,
          marketingAccepted: false,
        }),
      ),
    )
    expect(quoted.status, await quoted.clone().text()).toBe(200)
    const { proposal } = await quoted.json()
    const started = await initiateRoute(
      post('/api/commerce/checkout/initiate', {
        proposalId: proposal.id,
        capabilityId: String(capability.id),
      }),
    )
    expect(started.status, await started.clone().text()).toBe(200)
    const checkout = await started.json()
    const jobs = async () =>
      (
        await payload.find({
          collection: 'payload-jobs',
          where: { taskSlug: { equals: 'audience-automation-resume' } },
          overrideAccess: true,
          pagination: false,
        })
      ).docs.filter((job: any) => Boolean(job.input?.shopPurchaseOrderId))
    const before = new Set((await jobs()).map((job) => job.id))
    const pay = () =>
      confirmRoute(
        new Request('http://localhost/api/commerce/checkout/test/confirm', {
          method: 'POST',
          headers: {
            host: 'localhost',
            origin: 'http://localhost',
            cookie,
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ reference: String(checkout.actionUrl).split('/').at(-1)! }),
        }),
      )
    const confirmed = await pay()
    expect(confirmed.status, await confirmed.clone().text()).toBe(303)
    const event = (
      await payload.find({
        collection: 'payment-webhook-events',
        where: { providerEventId: { equals: `local-test-paid:${checkout.attemptId}` } },
        overrideAccess: true,
        limit: 1,
      })
    ).docs[0]
    expect(event).toBeTruthy()
    const work = { req: { payload }, input: { webhookEventId: String(event.id) } }
    const pool = (payload.db as typeof payload.db & { pool: Pool }).pool
    const policyRevision = randomUUID()
    const awards = async () =>
      (
        await pool.query(
          'SELECT * FROM loyalty_checkout_earnings WHERE site_id=$1 AND member_id=$2',
          [siteId, member.id],
        )
      ).rows
    await pool.query(
      `INSERT INTO loyalty_checkout_policies
      (site_id,currency,revision,enabled,points_per_order,minimum_paid_minor)
      VALUES ($1,'USD',$2,true,37,1)`,
      [siteId, policyRevision],
    )
    try {
      // A verified event alone is not a paid order until the real handler settles it.
      expect(await awards()).toHaveLength(0)
      await (processPaymentEventTask.handler as any)(work)
      await pool.query(
        'UPDATE loyalty_checkout_policies SET revision=$2, points_per_order=91 WHERE site_id=$1',
        [siteId, randomUUID()],
      )
      await (processPaymentEventTask.handler as any)(work)
    } finally {
      await pool.query('DELETE FROM loyalty_checkout_policies WHERE site_id=$1', [siteId])
    }
    const matching = (await jobs()).filter((job) => !before.has(job.id))
    expect(matching).toHaveLength(1)
    const [job] = matching
    const orderId = (job.input as { shopPurchaseOrderId: string }).shopPurchaseOrderId
    const order = await payload.findByID({
      collection: 'orders',
      id: orderId,
      overrideAccess: true,
      depth: 0,
    })
    expect(order.state).toBe('paid')
    expect(String(order.checkoutSession)).toBe(String(checkout.sessionId))
    expect(await awards()).toMatchObject([
      {
        order_id: orderId,
        policy_revision: policyRevision,
        captured_minor: order.amountMinor,
        currency: 'USD',
        points: 37,
      },
    ])
    expect(
      (
        await pool.query(
          'SELECT units FROM loyalty_point_awards WHERE site_id=$1 AND member_id=$2 AND source_key=$3',
          [siteId, member.id, `checkout-order:${orderId}`],
        )
      ).rows,
    ).toEqual([{ units: 37 }])
    const run = { req: { payload }, input: job.input }
    await (automationResumeTask.handler as any)(run)
    await (automationResumeTask.handler as any)(run)
    const count = async (definition: string) =>
      (
        await payload.count({
          collection: 'automation-runs',
          where: { definition: { equals: definition } },
          overrideAccess: true,
        })
      ).totalDocs
    const completed = await payload.find({
      collection: 'automation-runs',
      where: { definition: { equals: approved.id } },
      overrideAccess: true,
      limit: 2,
    })
    expect(completed.docs).toMatchObject([
      { status: 'completed', outcome: { steps: [{ type: 'add-tag' }] } },
    ])
    expect(await count(String(wrong.id))).toBe(0)
    expect(await count(String(unapproved.id))).toBe(0)

    await payload.update({
      collection: 'subscribers',
      id: subscriber.id,
      data: { status: 'unsubscribed', globalUnsubscribedAt: new Date().toISOString() },
      overrideAccess: true,
    })
    await payload.update({
      collection: 'automation-definitions',
      id: optOut.id,
      data: { status: 'active' },
      overrideAccess: true,
    })
    await (automationResumeTask.handler as any)(run)
    expect(await count(String(optOut.id))).toBe(0)

    // Already-issued payment and subsequent refunds run through the actual
    // Commerce routes, with only the payment rail in local-test mode.
    const wallet = { siteId, memberId: String(member.id) }
    const nextCart = await cartRoute(
      post('/api/commerce/cart', {
        productId: String(product.id),
        variantSku: `WIDGET-${suffix}-S`,
        quantity: 1,
      }),
    )
    expect(nextCart.status, await nextCart.clone().text()).toBe(200)
    const quoteWithPoints = (fields: Record<string, unknown> = {}) =>
      proposalRoute(
        post('/api/commerce/proposal', {
          ...proposalBody({ termsAccepted: true, privacyAccepted: true }),
          redeemPoints: true,
          ...fields,
        }),
      )
    const offerRevision = randomUUID()
    await pool.query(
      `INSERT INTO loyalty_checkout_offers (site_id,currency,revision,points,discount_minor)
       VALUES ($1,'USD',$2,38,100)`,
      [siteId, offerRevision],
    )
    const holdStateForQuote = async (proposalId: string) =>
      (
        await pool.query(
          'SELECT state,units FROM loyalty_point_holds WHERE site_id=$1 AND member_id=$2 AND hold_key=$3',
          [siteId, member.id, `checkout-proposal:${proposalId}`],
        )
      ).rows[0]
    let pendingRewardQuoteId: string | undefined
    try {
      expect((await quoteWithPoints()).status).toBe(409) // Disabled by default.
      expect((await quoteWithPoints({ discountMinor: '99999' })).status).toBe(400)
      await pool.query('UPDATE loyalty_checkout_offers SET enabled=true WHERE site_id=$1', [siteId])
      expect((await quoteWithPoints()).status).toBe(409) // Only 37 points available.
      await pool.query('UPDATE loyalty_checkout_offers SET points=37 WHERE site_id=$1', [siteId])
      const quote = await quoteWithPoints()
      expect(quote.status, await quote.clone().text()).toBe(200)
      const first = (await quote.json()).proposal
      expect(first.pricingSnapshot.loyaltyReward).toEqual({
        siteId,
        memberId: member.id,
        currency: 'USD',
        revision: offerRevision,
        points: 37,
        discountMinor: '100',
      })
      expect(await holdStateForQuote(first.id)).toEqual({ state: 'reserved', units: 37 })
      const replacement = await quoteWithPoints()
      expect(replacement.status, await replacement.clone().text()).toBe(200)
      const latest = (await replacement.json()).proposal
      expect(latest.id).not.toBe(first.id)
      expect(latest.pricingSnapshot.grandTotalMinor).toBe(first.pricingSnapshot.grandTotalMinor)
      expect(await holdStateForQuote(first.id)).toEqual({ state: 'released', units: 37 })
      expect(await holdStateForQuote(latest.id)).toEqual({ state: 'reserved', units: 37 })
      pendingRewardQuoteId = latest.id
    } finally {
      await pool.query('DELETE FROM loyalty_checkout_offers WHERE site_id=$1', [siteId])
    }
    const nextQuote = await proposalRoute(
      post(
        '/api/commerce/proposal',
        proposalBody({
          termsAccepted: true,
          privacyAccepted: true,
          marketingAccepted: false,
        }),
      ),
    )
    expect(nextQuote.status, await nextQuote.clone().text()).toBe(200)
    expect(await holdStateForQuote(pendingRewardQuoteId!)).toEqual({ state: 'released', units: 37 })
    const { proposal: redeemQuote } = await nextQuote.json()
    const storedQuote = await payload.findByID({
      collection: 'checkout-proposals',
      id: redeemQuote.id,
      depth: 0,
      overrideAccess: true,
    })
    const storedCart = await payload.findByID({
      collection: 'carts',
      id: String(storedQuote.cart),
      depth: 0,
      overrideAccess: true,
    })
    const reward = {
      siteId,
      memberId: String(member.id),
      currency: 'USD',
      revision: randomUUID(),
      points: 37,
      discountMinor: '100',
    }
    const oldPrice = storedQuote.pricingSnapshot as {
      grandTotalMinor: string
      taxTotalMinor: string
      netShippingMinor: string
    }
    const price = {
      ...oldPrice,
      loyaltyReward: reward,
      grandTotalMinor: String(BigInt(oldPrice.grandTotalMinor) - 100n),
    }
    const proposalLocation = storedQuote.shippingAddress as
      | { normalized?: { postalCode?: string } }
      | undefined
    const customer = storedQuote.customer as { email: string; country?: string }
    const integrityHash = computeProposalIntegrityHash({
      id: String(storedQuote.id),
      cartId: String(storedCart.id),
      cartVersion: Number(storedQuote.cartVersion),
      siteId,
      currency: 'USD',
      ...price,
      customerEmail: customer.email,
      buyerCountry: customer.country,
      shippingPostalCode: proposalLocation?.normalized?.postalCode,
      items: (
        storedCart.items as {
          productId: string
          variantSku: string
          quantity: number
          displaySnapshot: { unitPriceMinor: string }
        }[]
      ).map((item) => ({
        productId: item.productId,
        variantSku: item.variantSku,
        quantity: item.quantity,
        unitPriceMinor: item.displaySnapshot.unitPriceMinor,
      })),
    })
    await payload.update({
      collection: 'checkout-proposals',
      id: redeemQuote.id,
      overrideAccess: true,
      data: { pricingSnapshot: price, integrityHash },
    })
    const boundReward = {
      proposalId: String(redeemQuote.id),
      amountMinor: price.grandTotalMinor,
      integrityHash,
      reward,
    }
    const verifyReward = async (input = boundReward) => {
      const tx = await payload.db.beginTransaction()
      if (!tx) throw new Error('Test requires transactional storage')
      try {
        await assertCheckoutLoyaltyPayment(commerceTransactionDb(payload, tx), input)
      } finally {
        await payload.db.rollbackTransaction(tx)
      }
    }
    const startRewardPayment = () =>
      initiateRoute(
        post('/api/commerce/checkout/initiate', {
          proposalId: redeemQuote.id,
          capabilityId: String(capability.id),
        }),
      )
    await expect(verifyReward()).rejects.toThrow('points reward cannot be used')
    const unheld = await startRewardPayment()
    expect(unheld.status).toBe(409)
    expect(await unheld.json()).toMatchObject({
      error: expect.stringContaining('points reward cannot be used'),
    })
    // Fund this redemption separately; the original earning remains available
    // for the proportional refund checks below.
    await awardPoints(pool, wallet, {
      sourceKey: 'reward-settlement-fixture',
      units: reward.points,
      availableAt: new Date(Date.now() - 60_000),
      expiresAt: new Date(Date.now() + 3_600_000),
    })
    const holdKey = `checkout-proposal:${redeemQuote.id}`
    await expect(
      reservePointsInCheckoutTransaction(payload, 'missing-checkout-transaction', wallet, {
        proposalId: redeemQuote.id,
        units: 37,
      }),
    ).rejects.toThrow('Transactional inventory storage is unavailable')

    const tx = await payload.db.beginTransaction()
    try {
      await expect(
        reservePointsInCheckoutTransaction(payload, tx!, wallet, {
          proposalId: redeemQuote.id,
          units: 37,
        }),
      ).resolves.toBe('reserved')
    } finally {
      await payload.db.rollbackTransaction(tx!)
    }
    const storedHolds = () =>
      pool.query<{ expires_at: Date }>(
        'SELECT expires_at FROM loyalty_point_holds WHERE site_id=$1 AND member_id=$2 AND hold_key=$3',
        [siteId, member.id, holdKey],
      )
    expect((await storedHolds()).rowCount).toBe(0)
    const tx2 = await payload.db.beginTransaction()
    try {
      await expect(
        reservePointsInCheckoutTransaction(
          payload,
          tx2!,
          { ...wallet, siteId: randomUUID() },
          { proposalId: redeemQuote.id, units: 37 },
        ),
      ).rejects.toThrow('Points quote unavailable')
      await expect(
        reservePointsInCheckoutTransaction(payload, tx2!, wallet, {
          proposalId: redeemQuote.id,
          units: 37,
        }),
      ).resolves.toBe('reserved')
      await expect(
        reservePointsInCheckoutTransaction(payload, tx2!, wallet, {
          proposalId: redeemQuote.id,
          units: 37,
        }),
      ).resolves.toBe('reserved')
      await expect(
        reservePointsInCheckoutTransaction(payload, tx2!, wallet, {
          proposalId: redeemQuote.id,
          units: 36,
        }),
      ).rejects.toThrow('Conflicting points hold replay')
      await payload.db.commitTransaction(tx2!)
    } catch (error) {
      await payload.db.rollbackTransaction(tx2!)
      throw error
    }
    const {
      rows: [storedHold],
    } = await storedHolds()
    expect(storedHold.expires_at.getTime()).toBeLessThanOrEqual(Date.parse(redeemQuote.expiresAt))
    await expect(verifyReward()).resolves.toBeUndefined()
    await expect(verifyReward({ ...boundReward, amountMinor: '1' })).rejects.toThrow(
      'points reward cannot be used',
    )
    await expect(
      verifyReward({ ...boundReward, reward: { ...reward, siteId: randomUUID() } }),
    ).rejects.toThrow('points reward cannot be used')
    const gated = await startRewardPayment()
    expect(gated.status).toBe(409)
    expect(await gated.json()).toEqual({
      error: expect.stringContaining('points reward cannot be used'),
    })
    expect(
      (
        await payload.count({
          collection: 'checkout-sessions',
          where: { proposal: { equals: redeemQuote.id } },
          overrideAccess: true,
        })
      ).totalDocs,
    ).toBe(0)

    await pool.query(
      'UPDATE loyalty_point_holds SET expires_at=clock_timestamp() WHERE site_id=$1 AND member_id=$2 AND hold_key=$3',
      [siteId, member.id, holdKey],
    )
    try {
      await expect(verifyReward()).rejects.toThrow('points reward cannot be used')
    } finally {
      await pool.query(
        'UPDATE loyalty_point_holds SET expires_at=$4 WHERE site_id=$1 AND member_id=$2 AND hold_key=$3',
        [siteId, member.id, holdKey, storedHold.expires_at],
      )
    }
    const rewardSession = await payload.create({
      collection: 'checkout-sessions',
      overrideAccess: true,
      data: {
        site: siteId,
        cart: storedCart.id,
        proposal: storedQuote.id,
        merchantConnection: merchant.id,
        currency: 'USD',
        buyerCountry: 'US',
        amountMinor: price.grandTotalMinor,
        attempt: 1,
        state: 'open',
        expiresAt: storedQuote.expiresAt,
      },
    })
    const retryReward = await initiateRoute(
      post('/api/commerce/checkout/initiate', {
        sessionId: String(rewardSession.id),
        capabilityId: String(capability.id),
      }),
    )
    expect(retryReward.status, await retryReward.clone().text()).toBe(409)
    expect(await retryReward.json()).toEqual({
      error: expect.stringContaining('points reward cannot be used'),
    })
    expect(
      (
        await payload.count({
          collection: 'payment-intents',
          where: { checkoutSession: { equals: rewardSession.id } },
          overrideAccess: true,
        })
      ).totalDocs,
    ).toBe(0)
    // Seed the server's handoff while public reward initiation remains disabled.
    const seedRewardAttempt = async (fixtureSession: typeof rewardSession) => {
      const reference = `det_cs_${randomUUID().replaceAll('-', '').slice(0, 24)}`
      const intent = await payload.create({
        collection: 'payment-intents',
        overrideAccess: true,
        data: {
          site: siteId,
          checkoutSession: fixtureSession.id,
          merchantConnection: merchant.id,
          capabilityId: String(capability.id),
          providerKey: 'deterministic-test',
          providerReference: reference,
          amountMinor: price.grandTotalMinor,
          currency: 'USD',
          state: 'requires-action',
          expiresAt: storedQuote.expiresAt,
          orderLines: [],
        },
      })
      const attempt = await payload.create({
        collection: 'payment-attempts',
        overrideAccess: true,
        data: {
          site: siteId,
          checkoutSession: fixtureSession.id,
          paymentIntent: intent.id,
          proposal:
            typeof fixtureSession.proposal === 'object'
              ? fixtureSession.proposal?.id
              : fixtureSession.proposal,
          merchantConnection: merchant.id,
          providerReference: reference,
          attempt: 1,
          idempotencyKey: `checkout:${fixtureSession.id}:1`,
          providerKey: 'deterministic-test',
          providerContractVersion: '1',
          providerImplementationVersion: '1',
          providerApiVersion: '1',
          amountMinor: price.grandTotalMinor,
          currency: 'USD',
          state: 'action-required',
          refundedAmountMinor: '0',
          expiresAt: storedQuote.expiresAt,
        },
      })
      return { attempt, reference }
    }
    const settleRewardFixture = async (fixtureSession: typeof rewardSession) => {
      const { attempt, reference } = await seedRewardAttempt(fixtureSession)
      const response = await confirmRoute(
        new Request('http://localhost/api/commerce/checkout/test/confirm', {
          method: 'POST',
          headers: {
            host: 'localhost',
            origin: 'http://localhost',
            cookie,
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ reference }),
        }),
      )
      expect(response.status, await response.clone().text()).toBe(303)
      const receiptEvent = (
        await payload.find({
          collection: 'payment-webhook-events',
          where: { providerEventId: { equals: `local-test-paid:${attempt.id}` } },
          overrideAccess: true,
          limit: 1,
        })
      ).docs[0]
      expect(receiptEvent).toBeTruthy()
      const task = { req: { payload }, input: { webhookEventId: String(receiptEvent.id) } }
      await (processPaymentEventTask.handler as any)(task)
      await (processPaymentEventTask.handler as any)(task)
      return payload.findByID({
        collection: 'payment-webhook-events',
        id: receiptEvent.id,
        overrideAccess: true,
      })
    }
    const makeOtherRewardSession = (proposalId = storedQuote.id) =>
      payload.create({
        collection: 'checkout-sessions',
        overrideAccess: true,
        data: {
          site: siteId,
          cart: storedCart.id,
          proposal: proposalId,
          merchantConnection: merchant.id,
          currency: 'USD',
          buyerCountry: 'US',
          amountMinor: price.grandTotalMinor,
          attempt: 1,
          state: 'open',
          expiresAt: storedQuote.expiresAt,
        },
      })
    const orderRows = async (sessionId: string) =>
      (await pool.query('SELECT id, state FROM orders WHERE checkout_session_id=$1', [sessionId]))
        .rows
    const readDebit = async () =>
      (
        await pool.query(
          'SELECT state, checkout_order_id FROM loyalty_point_holds WHERE site_id=$1 AND member_id=$2 AND hold_key=$3',
          [siteId, member.id, holdKey],
        )
      ).rows[0]
    const expiredSession = await makeOtherRewardSession()
    await pool.query(
      'UPDATE loyalty_point_holds SET expires_at=clock_timestamp() WHERE site_id=$1 AND member_id=$2 AND hold_key=$3',
      [siteId, member.id, holdKey],
    )
    try {
      const late = await settleRewardFixture(expiredSession)
      expect(late.outcome).toMatchObject({
        state: 'review-required',
        reason: 'loyalty-settlement-unavailable',
      })
      expect(await orderRows(String(expiredSession.id))).toEqual([])
      expect(await readDebit()).toEqual({ state: 'reserved', checkout_order_id: null })
    } finally {
      await pool.query(
        'UPDATE loyalty_point_holds SET expires_at=$4 WHERE site_id=$1 AND member_id=$2 AND hold_key=$3',
        [siteId, member.id, holdKey, storedHold.expires_at],
      )
    }
    const failureQuote = await payload.create({
      collection: 'checkout-proposals',
      overrideAccess: true,
      data: {
        site: siteId,
        cart: storedCart.id,
        cartVersion: Number(storedQuote.cartVersion),
        merchantConnection: merchant.id,
        currency: 'USD',
        customer: storedQuote.customer,
        pricingSnapshot: price,
        consents: storedQuote.consents,
        fulfillmentSplit: storedQuote.fulfillmentSplit,
        integrityHash,
        state: 'active',
        expiresAt: storedQuote.expiresAt,
      },
    })
    await awardPoints(pool, wallet, {
      sourceKey: 'reward-failure-fixture',
      units: reward.points,
      availableAt: new Date(Date.now() - 60_000),
      expiresAt: new Date(Date.now() + 3_600_000),
    })
    const failureTx = await payload.db.beginTransaction()
    try {
      expect(
        await reservePointsInCheckoutTransaction(payload, failureTx!, wallet, {
          proposalId: failureQuote.id,
          units: reward.points,
        }),
      ).toBe('reserved')
      await payload.db.commitTransaction(failureTx!)
    } catch (error) {
      await payload.db.rollbackTransaction(failureTx!)
      throw error
    }
    const firstSession = await makeOtherRewardSession(failureQuote.id)
    const lastSession = await makeOtherRewardSession(failureQuote.id)
    const firstAttempt = await seedRewardAttempt(firstSession)
    const lastAttempt = await seedRewardAttempt(lastSession)
    const failureState = async () =>
      (
        await pool.query(
          'SELECT state FROM loyalty_point_holds WHERE site_id=$1 AND member_id=$2 AND hold_key=$3',
          [siteId, member.id, `checkout-proposal:${failureQuote.id}`],
        )
      ).rows[0]?.state
    const sendFixturePayment = async (
      fixture: typeof firstAttempt,
      kind: 'processing' | 'failed' | 'succeeded',
      amountMinor = price.grandTotalMinor,
    ) => {
      const providerEventId = randomUUID()
      const raw = JSON.stringify({
        providerEventId,
        kind,
        amountMinor,
        currency: 'USD',
        providerReference: fixture.reference,
        occurredAt: new Date().toISOString(),
        sanitizedEvidence: { attemptId: fixture.attempt.id },
      })
      const signature = createHmac(
        'sha256',
        process.env.COMMERCE_TEST_WEBHOOK_SECRET ?? 'development-only',
      )
        .update(raw)
        .digest('hex')
      const response = await ingestCheckoutWebhook(
        new Request('http://localhost/api/commerce/webhooks/deterministic-test', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-commerce-signature': signature },
          body: raw,
        }),
        { params: Promise.resolve({ provider: 'deterministic-test' }) },
      )
      expect(response.ok, await response.clone().text()).toBe(true)
      const event = (
        await payload.find({
          collection: 'payment-webhook-events',
          where: { providerEventId: { equals: providerEventId } },
          limit: 1,
          overrideAccess: true,
        })
      ).docs[0]
      expect(event).toBeTruthy()
      const task = { req: { payload }, input: { webhookEventId: String(event.id) } }
      await (processPaymentEventTask.handler as any)(task)
      await (processPaymentEventTask.handler as any)(task)
    }
    await sendFixturePayment(firstAttempt, 'failed')
    expect(await failureState()).toBe('reserved') // Another checkout can still pay.
    await sendFixturePayment(lastAttempt, 'processing')
    expect(await failureState()).toBe('reserved')
    await sendFixturePayment(lastAttempt, 'failed', '1')
    expect(await failureState()).toBe('reserved') // Wrong amount is not proof.
    await sendFixturePayment(lastAttempt, 'failed')
    expect(await failureState()).toBe('released')
    await sendFixturePayment(lastAttempt, 'succeeded')
    expect(await failureState()).toBe('released')
    expect(await orderRows(String(lastSession.id))).toEqual([])

    const duplicateSession = await makeOtherRewardSession()
    await settleRewardFixture(rewardSession)
    const [rewardOrder] = await orderRows(String(rewardSession.id))
    expect(rewardOrder).toMatchObject({ state: 'paid' })
    expect(await readDebit()).toEqual({ state: 'settled', checkout_order_id: rewardOrder.id })
    const duplicate = await settleRewardFixture(duplicateSession)
    expect(duplicate.outcome).toMatchObject({
      state: 'review-required',
      reason: 'loyalty-settlement-unavailable',
    })
    expect(await orderRows(String(duplicateSession.id))).toEqual([])
    expect(await readDebit()).toEqual({ state: 'settled', checkout_order_id: rewardOrder.id })
    const refund = (body: Record<string, unknown>) =>
      refundRoute(
        new Request('http://localhost/api/admin/commerce/refunds', {
          method: 'POST',
          headers: {
            host: 'localhost',
            origin: 'http://localhost',
            'x-site-id': siteId,
            cookie: demo.cookieHeader,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ orderId, ...body }),
        }),
      )
    const issueRefund = async (amountMinor: bigint) => {
      const common = { amountMinor: String(amountMinor), reason: 'Return fixture purchase' }
      const preview = await refund({ action: 'preview', ...common })
      expect(preview.status, await preview.clone().text()).toBe(200)
      const { reviewToken } = await preview.json()
      const body = { action: 'request', ...common, reviewToken }
      const response = await refund(body)
      expect(response.status, await response.clone().text()).toBe(200)
      const { refund: result } = await response.json()
      expect(result.state).toBe('succeeded')
      expect(result.providerEvidence.localReconciliationRequired).toBe(false)
      return result.id
    }
    const applied = async () =>
      (
        await pool.query(
          `SELECT requested_units, applied_units FROM loyalty_point_reversals
        WHERE site_id=$1 AND member_id=$2 AND source_key=$3 ORDER BY requested_units`,
          [siteId, member.id, `checkout-order:${orderId}`],
        )
      ).rows
    const captured = BigInt(order.amountMinor)
    const summaryId = randomUUID()
    await pool.query(
      `INSERT INTO commerce_refunds (
        id,site_id,order_id,payment_attempt_id,idempotency_key,amount_minor,currency,
        kind,state,reason,requested_by,provider_refund_reference,provider_evidence
      ) VALUES ($1::uuid,$2,$3,$4,$1::uuid::text,$5,'USD','partial','succeeded','test summary',
        'provider',$1::uuid::text,'{"eventType":"charge.refunded"}'::jsonb)`,
      [summaryId, siteId, orderId, checkout.attemptId, String(captured)],
    )
    try {
      await reconcileCheckoutRefundPoints(pool, orderId)
      expect(await applied()).toHaveLength(0)
    } finally {
      await pool.query('DELETE FROM commerce_refunds WHERE id=$1', [summaryId])
    }
    const half = captured / 2n
    const firstTarget = Number((half * 37n) / captured)
    const first = await issueRefund(half)
    expect(await applied()).toEqual([{ requested_units: firstTarget, applied_units: firstTarget }])
    await expect(closePointsHold(pool, wallet, holdKey, 'settled')).resolves.toBe('settled')

    const replayRefund = await refund({ action: 'reconcile', refundId: first })
    expect(replayRefund.status, await replayRefund.clone().text()).toBe(200)
    expect(await applied()).toHaveLength(1)
    // A separate real quote now reaches the signed local provider without a seeded attempt.
    const addRewardItem = await cartRoute(
      post('/api/commerce/cart', {
        productId: String(product.id),
        variantSku: `WIDGET-${suffix}-S`,
        quantity: 1,
      }),
    )
    expect(addRewardItem.status, await addRewardItem.clone().text()).toBe(200)
    const savedOffer = await writeLoyaltySettings(
      new Request(`http://localhost/api/admin/commerce/loyalty?siteId=${siteId}&currency=USD`, {
        method: 'PUT',
        headers: {
          cookie: demo.cookieHeader,
          origin: 'http://localhost',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          kind: 'reward',
          revision: null,
          points: 37,
          amountMinor: '100',
          enabled: true,
        }),
      }),
    )
    expect(savedOffer.status, await savedOffer.clone().text()).toBe(200)
    try {
      const openCart = () =>
        getCart(
          new Request('http://localhost/api/commerce/cart', {
            headers: { host: 'localhost', cookie },
          }),
        )
      const withReward = await openCart()
      expect(withReward.status, await withReward.clone().text()).toBe(200)
      expect(await withReward.json()).toMatchObject({
        loyalty: { points: 37, discountMinor: '100' },
      })
      await payload.update({
        collection: 'payment-method-capabilities',
        id: capability.id,
        data: { enabled: false },
        overrideAccess: true,
      })
      try {
        const withoutRail = await openCart()
        expect(withoutRail.status, await withoutRail.clone().text()).toBe(200)
        expect(await withoutRail.json()).toMatchObject({ loyalty: null })
        expect((await quoteWithPoints()).status).toBe(409)
      } finally {
        await payload.update({
          collection: 'payment-method-capabilities',
          id: capability.id,
          data: { enabled: true },
          overrideAccess: true,
        })
      }
      const localMode = process.env.LOCAL_E2E_TEST_MODE
      process.env.LOCAL_E2E_TEST_MODE = 'false'
      try {
        expect(await (await openCart()).json()).toMatchObject({ loyalty: null })
        expect((await quoteWithPoints()).status).toBe(409)
      } finally {
        process.env.LOCAL_E2E_TEST_MODE = localMode
      }
      const response = await quoteWithPoints()
      expect(response.status, await response.clone().text()).toBe(200)
      const { proposal: payable } = await response.json()
      const checkoutMethod = await methodsRoute(
        new Request(`http://localhost/api/commerce/checkout/methods?proposal=${payable.id}`, {
          headers: { host: 'localhost', cookie },
        }),
      )
      expect(checkoutMethod.status, await checkoutMethod.clone().text()).toBe(200)
      expect(
        (await checkoutMethod.json()).methods.map((method: { id: string }) => method.id),
      ).toEqual([String(capability.id)])
      const start = (body: { proposalId: string } | { sessionId: string }) =>
        initiateRoute(
          post('/api/commerce/checkout/initiate', {
            ...body,
            capabilityId: String(capability.id),
          }),
        )
      const startedReward = await start({ proposalId: payable.id })
      expect(startedReward.status, await startedReward.clone().text()).toBe(200)
      const payment = await startedReward.json()
      expect(payment.actionUrl).toBeTruthy()
      const [byQuote, bySession] = await Promise.all([
        start({ proposalId: payable.id }),
        start({ sessionId: payment.sessionId }),
      ])
      for (const replay of [byQuote, bySession]) {
        expect(replay.status, await replay.clone().text()).toBe(200)
        expect(await replay.json()).toMatchObject({
          sessionId: payment.sessionId,
          intentId: payment.intentId,
          attemptId: payment.attemptId,
          actionUrl: payment.actionUrl,
          replay: true,
        })
      }
      const held = await holdStateForQuote(payable.id)
      expect(held).toEqual({ state: 'reserved', units: 37 })
      const openPoints = () =>
        loyaltyRoute(
          new Request('http://localhost/api/commerce/loyalty', {
            headers: { host: 'localhost', cookie },
          }),
        )
      const guestPoints = await loyaltyRoute(
        new Request('http://localhost/api/commerce/loyalty', {
          headers: { host: 'localhost' },
        }),
      )
      expect(guestPoints.status).toBe(401)
      const pointsResponse = await openPoints()
      expect(pointsResponse.status, await pointsResponse.clone().text()).toBe(200)
      expect(pointsResponse.headers.get('cache-control')).toBe('private, no-store')
      const { loyalty: beforePayment } = await pointsResponse.json()
      expect(beforePayment).toMatchObject({ reserved: '37' })
      expect(
        await memberLoyaltyView(payload, { siteId: randomUUID(), memberId: member.id }),
      ).toBeNull()
      expect(await memberLoyaltyView(payload, { siteId, memberId: randomUUID() })).toBeNull()
      const confirm = await confirmRoute(
        new Request('http://localhost/api/commerce/checkout/test/confirm', {
          method: 'POST',
          headers: {
            host: 'localhost',
            origin: 'http://localhost',
            cookie,
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ reference: String(payment.actionUrl).split('/').at(-1)! }),
        }),
      )
      expect(confirm.status, await confirm.clone().text()).toBe(303)
      const event = (
        await payload.find({
          collection: 'payment-webhook-events',
          where: { providerEventId: { equals: `local-test-paid:${payment.attemptId}` } },
          limit: 1,
          overrideAccess: true,
        })
      ).docs[0]
      expect(event).toBeTruthy()
      const paidTask = { req: { payload }, input: { webhookEventId: String(event.id) } }
      await (processPaymentEventTask.handler as any)(paidTask)
      await (processPaymentEventTask.handler as any)(paidTask)
      expect(await holdStateForQuote(payable.id)).toEqual({ state: 'settled', units: 37 })
      const order = await pool.query(
        'SELECT amount_minor,state FROM orders WHERE checkout_session_id=$1',
        [payment.sessionId],
      )
      expect(order.rows).toEqual([
        { state: 'paid', amount_minor: payable.pricingSnapshot.grandTotalMinor },
      ])
      // The completed order converts the cart; it can no longer start a payment.
      expect((await start({ sessionId: payment.sessionId })).status).toBe(403)
      const attempts = await pool.query(
        'SELECT id FROM payment_attempts WHERE checkout_session_id=$1',
        [payment.sessionId],
      )
      expect(attempts.rows).toEqual([{ id: payment.attemptId }])
      const { loyalty: paidPoints } = await (await openPoints()).json()
      expect(paidPoints).toMatchObject({ available: beforePayment.available, reserved: '0' })
      expect(paidPoints.history).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'redeemed', units: '-37' }),
          expect.objectContaining({ kind: 'earned', units: '37' }),
        ]),
      )
      expect(
        paidPoints.history.every(
          (entry: object) => Object.keys(entry).sort().join(',') === 'at,kind,units',
        ),
      ).toBe(true)
    } finally {
      await pool.query('DELETE FROM loyalty_checkout_offers WHERE site_id=$1', [siteId])
    }

    await payload.delete({
      collection: 'member-site-roles',
      id: buyerRole.id,
      overrideAccess: true,
    })
    await issueRefund(captured - half)
    expect(await applied()).toEqual([
      { requested_units: firstTarget, applied_units: firstTarget },
      { requested_units: 37 - firstTarget, applied_units: 37 - firstTarget },
    ])
  })

  it('processes bound Stripe test expiry evidence without treating it as final payment status', async () => {
    process.env.LOCAL_E2E_TEST_MODE = 'true'
    const payload = await getPayload({ config })
    const demo = await ensureRenegadePartyDemo(payload)
    const siteId = demo.siteId
    const suffix = randomUUID().slice(0, 8)
    await enableCheckout(payload, siteId)
    const { merchant, capability } = await createMerchantAndCapability(payload, siteId, suffix)
    const product = await createPublishedProduct(payload, demo, siteId, merchant.id, suffix)
    const cookie = await guestCartWithItem(String(product.id), `WIDGET-${suffix}-S`)
    const quote = await proposalRoute(
      jsonRequest(
        'http://localhost/api/commerce/proposal',
        proposalBody({ termsAccepted: true, privacyAccepted: true }),
        cookie,
      ),
    )
    expect(quote.status, await quote.clone().text()).toBe(200)
    const { proposal } = await quote.json()
    const started = await initiateRoute(
      jsonRequest(
        'http://localhost/api/commerce/checkout/initiate',
        { proposalId: proposal.id, capabilityId: capability.id },
        cookie,
      ),
    )
    expect(started.status, await started.clone().text()).toBe(200)
    const checkout = await started.json()
    const reference = 'cs_test_fixture_' + suffix
    const access = { depth: 0, overrideAccess: true } as const
    // Exercise real webhook ingress with a locally bound hosted-attempt fixture.
    // No network call to Stripe is required for signature/receipt persistence.
    const attempt = await payload.update({
      collection: 'payment-attempts',
      id: checkout.attemptId,
      data: { providerKey: 'stripe-test', providerReference: reference },
      ...access,
    })
    const webhookSecret = 'whsec_fixture_' + suffix
    vi.stubEnv('COMMERCE_STRIPE_TEST_ENABLED', 'true')
    vi.stubEnv('COMMERCE_STRIPE_TEST_SECRET_KEY', 'sk_test_local_fixture')
    vi.stubEnv('COMMERCE_STRIPE_TEST_WEBHOOK_SECRET', webhookSecret)
    try {
      const timestamp = Math.floor(Date.now() / 1000)
      const post = (
        id: string,
        object: Record<string, unknown> = {},
        type = 'checkout.session.expired',
      ) => {
        const raw = JSON.stringify({
          id,
          type,
          created: timestamp,
          livemode: false,
          data: {
            object: {
              id: reference,
              object: 'checkout.session',
              mode: 'payment',
              status: 'expired',
              payment_status: 'unpaid',
              amount_total: Number(attempt.amountMinor),
              currency: attempt.currency.toLowerCase(),
              metadata: { renegade_attempt_id: attempt.id },
              ...object,
            },
          },
        })
        const signature = createHmac('sha256', webhookSecret)
          .update(`${timestamp}.${raw}`)
          .digest('hex')
        return ingestCheckoutWebhook(
          new Request('http://localhost/api/commerce/webhooks/stripe-test', {
            method: 'POST',
            headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` },
            body: raw,
          }),
          { params: Promise.resolve({ provider: 'stripe-test' }) },
        )
      }
      const eventId = (kind: string) => `evt_expiry_${suffix}_${kind}`
      const inbox = (id: string) =>
        payload.find({
          collection: 'payment-webhook-events',
          where: { providerEventId: { equals: id } },
          ...access,
        })
      const valid = eventId('bound')
      const accepted = await post(valid)
      expect(accepted.status, await accepted.clone().text()).toBe(202)
      const replay = await post(valid)
      expect(replay.status).toBe(200)
      expect(await replay.json()).toMatchObject({ replay: true })
      expect((await inbox(valid)).docs).toMatchObject([
        {
          normalizedKind: 'cancelled',
          providerKey: 'stripe-test',
          processingState: 'received',
          sanitizedEvidence: {
            attemptId: attempt.id,
            objectId: reference,
            verifiedUnpaidHostedExpiry: true,
          },
        },
      ])
      for (const [kind, object] of [
        ['no-confirmation', { payment_status: null }],
        ['paid', { payment_status: 'paid' }],
      ] as const) {
        const id = eventId(kind)
        const response = await post(id, object)
        expect(response.status, await response.clone().text()).toBe(202)
        const { docs } = await inbox(id)
        expect(docs).toHaveLength(1)
        expect(docs[0].sanitizedEvidence).not.toHaveProperty('verifiedUnpaidHostedExpiry')
        expect(docs[0].sanitizedEvidence).not.toHaveProperty('unpaidHostedExpiry')
      }
      for (const [kind, object] of [
        ['different-quote', { amount_total: Number(attempt.amountMinor) + 1 }],
        ['different-session', { id: 'cs_test_other_fixture' }],
      ] as const) {
        const id = eventId(kind)
        const response = await post(id, object)
        expect(response.status).toBe(409)
        expect((await inbox(id)).docs).toHaveLength(0)
      }
      const processEvent = async (id: string) => {
        const { docs } = await inbox(id)
        expect(docs).toHaveLength(1)
        await (processPaymentEventTask.handler as any)({
          input: { webhookEventId: docs[0].id },
          req: { payload },
        })
        return (await inbox(id)).docs[0]
      }
      expect(await processEvent(valid)).toMatchObject({
        processingState: 'processed',
        outcome: { paymentAttemptId: attempt.id, state: 'cancelled' },
      })
      expect(await processEvent(valid)).toMatchObject({ attempts: 1 })
      const readAttempt = () =>
        payload.findByID({ collection: 'payment-attempts', id: attempt.id, ...access })
      expect(await readAttempt()).toMatchObject({
        state: 'cancelled',
        processedEventIds: [valid],
      })
      const readSession = () =>
        payload.findByID({ collection: 'checkout-sessions', id: checkout.sessionId, ...access })
      expect(await readSession()).toMatchObject({ state: 'cancelled' })

      // An old, processed unpaid receipt is historical evidence, not a
      // statement about the current checkout after an inconsistent later event.
      const late = eventId('later-success')
      const lateResponse = await post(
        late,
        { status: 'complete', payment_status: 'paid' },
        'checkout.session.completed',
      )
      expect(lateResponse.status, await lateResponse.clone().text()).toBe(202)
      expect(await processEvent(late)).toMatchObject({
        processingState: 'processed',
        outcome: { paymentAttemptId: attempt.id, state: 'unknown' },
      })
      expect((await inbox(valid)).docs[0]).toMatchObject({
        processingState: 'processed',
        sanitizedEvidence: { verifiedUnpaidHostedExpiry: true },
      })
      expect(await readAttempt()).toMatchObject({
        state: 'unknown',
        processedEventIds: [valid, late],
      })
      expect(await readSession()).toMatchObject({ state: 'pending' })
      expect(
        (
          await payload.find({
            collection: 'orders',
            where: { checkoutSession: { equals: checkout.sessionId } },
            ...access,
          })
        ).docs,
      ).toHaveLength(0)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('commits stale checkout and reservation expiry together without replacing a completed checkout', async () => {
    process.env.LOCAL_E2E_TEST_MODE = 'true'
    const payload = await getPayload({ config })
    const demo = await ensureRenegadePartyDemo(payload)
    const siteId = demo.siteId
    const suffix = randomUUID().slice(0, 8)
    await enableCheckout(payload, siteId)
    const { merchant, capability } = await createMerchantAndCapability(payload, siteId, suffix)
    const product = await createPublishedProduct(payload, demo, siteId, merchant.id, suffix)
    const email = `expiry-${suffix}@example.test`
    const member = await payload.create({
      collection: 'members',
      data: { email, displayName: 'Expiry fixture', status: 'active' },
      overrideAccess: true,
    })
    const role = await payload.create({
      collection: 'member-site-roles',
      data: { site: siteId, member: member.id, role: 'member' },
      overrideAccess: true,
    })
    const issued = await issueMagicLink(payload as never, email)
    const login = await consumeMagicLink(payload as never, issued.token!)
    expect(login?.memberId).toBe(member.id)
    const csrf = randomUUID()
    const memberCookie = `${memberSessionCookie(login!.sessionToken, false)}; renegade-member-csrf=${csrf}`
    const pool = (payload.db as typeof payload.db & { pool: Pool }).pool
    const wallet = { siteId, memberId: String(member.id) }
    await awardPoints(pool, wallet, {
      sourceKey: 'expiry-fixture',
      units: 30,
      availableAt: new Date(Date.now() - 60_000),
    })
    const createCheckout = async (memberCheckout = false) => {
      const cookie = memberCheckout
        ? memberCookie
        : await guestCartWithItem(String(product.id), `WIDGET-${suffix}-S`)
      const post = (url: string, body: unknown) => {
        const req = jsonRequest(url, body, cookie)
        if (memberCheckout) {
          req.headers.set('origin', 'http://localhost')
          req.headers.set('x-member-csrf', csrf)
        }
        return req
      }
      if (memberCheckout) {
        const added = await cartRoute(
          post('http://localhost/api/commerce/cart', {
            productId: String(product.id),
            variantSku: `WIDGET-${suffix}-S`,
            quantity: 1,
          }),
        )
        expect(added.status, await added.clone().text()).toBe(200)
      }
      const quote = await proposalRoute(
        post(
          'http://localhost/api/commerce/proposal',
          proposalBody({ termsAccepted: true, privacyAccepted: true }),
        ),
      )
      expect(quote.status, await quote.clone().text()).toBe(200)
      const { proposal } = await quote.json()
      if (memberCheckout) {
        const transactionID = await payload.db.beginTransaction()
        if (!transactionID) throw new Error('Test requires a transaction')
        try {
          expect(
            await reservePointsInCheckoutTransaction(payload, transactionID, wallet, {
              proposalId: String(proposal.id),
              units: 20,
            }),
          ).toBe('reserved')
          await payload.db.commitTransaction(transactionID)
        } catch (error) {
          await payload.db.rollbackTransaction(transactionID)
          throw error
        }
      }
      const started = await initiateRoute(
        post('http://localhost/api/commerce/checkout/initiate', {
          proposalId: proposal.id,
          capabilityId: capability.id,
        }),
      )
      expect(started.status, await started.clone().text()).toBe(200)
      const { sessionId } = await started.json()
      return { sessionId: String(sessionId), proposalId: String(proposal.id) }
    }
    const concurrent = await createCheckout()
    const expired = await createCheckout(true)
    const holdState = async () =>
      (
        await pool.query<{ state: string }>(
          'SELECT state FROM loyalty_point_holds WHERE site_id=$1 AND member_id=$2 AND hold_key=$3',
          [siteId, member.id, `checkout-proposal:${expired.proposalId}`],
        )
      ).rows[0]?.state
    await payload.delete({ collection: 'member-site-roles', id: role.id, overrideAccess: true })
    const access = { depth: 0, overrideAccess: true } as const
    const markStale = async (id: string) =>
      payload.update({
        collection: 'checkout-sessions',
        id,
        data: { expiresAt: new Date(Date.now() - 60_000).toISOString() },
        ...access,
      })
    await markStale(concurrent.sessionId)
    await markStale(expired.sessionId)
    const session = (id: string) =>
      payload.findByID({ collection: 'checkout-sessions', id, ...access })
    const quote = (id: string) =>
      payload.findByID({ collection: 'checkout-proposals', id, ...access })
    const reservations = async (proposalId: string) =>
      (
        await payload.find({
          collection: 'inventory-reservations',
          where: { proposal: { equals: proposalId } },
          ...access,
        })
      ).docs
    const run = async (afterScan?: () => Promise<unknown>) => {
      const find = payload.find.bind(payload)
      const scan = vi.spyOn(payload, 'find').mockImplementationOnce((async (
        options: Parameters<typeof payload.find>[0],
      ) => {
        const result = await find({
          ...options,
          where: {
            and: [options.where ?? {}, { id: { in: [concurrent.sessionId, expired.sessionId] } }],
          },
        })
        await afterScan?.()
        return result
      }) as typeof payload.find)
      try {
        return await (abandonCheckoutTask.handler as any)({ req: { payload } })
      } finally {
        scan.mockRestore()
      }
    }

    const beforeConcurrent = await quote(concurrent.proposalId)
    // Force the abort on one eligible checkout, not the concurrent fixture.
    await payload.update({
      collection: 'checkout-sessions',
      id: concurrent.sessionId,
      data: { state: 'completed' },
      ...access,
    })
    const failure = vi
      .spyOn(payload.db, 'commitTransaction')
      .mockRejectedValueOnce(new Error('expiry restart before commit'))
    try {
      await expect(run()).rejects.toThrow('expiry restart before commit')
    } finally {
      failure.mockRestore()
    }
    expect(await holdState()).toBe('reserved')
    expect((await session(expired.sessionId)).state).toBe('open')
    expect((await quote(expired.proposalId)).state).toBe('consumed')
    expect(await reservations(expired.proposalId)).toMatchObject([{ status: 'active' }])

    await payload.update({
      collection: 'checkout-sessions',
      id: concurrent.sessionId,
      data: { state: 'open' },
      ...access,
    })
    // Emulate a settlement writer winning after the real stale-candidate scan.
    await run(() =>
      payload.update({
        collection: 'checkout-sessions',
        id: concurrent.sessionId,
        data: { state: 'completed' },
        ...access,
      }),
    )
    expect((await session(concurrent.sessionId)).state).toBe('completed')
    expect((await quote(concurrent.proposalId)).state).toBe(beforeConcurrent.state)
    expect(await reservations(concurrent.proposalId)).toMatchObject([{ status: 'active' }])
    expect((await session(expired.sessionId)).state).toBe('abandoned')
    expect((await quote(expired.proposalId)).state).toBe('expired')
    expect(await reservations(expired.proposalId)).toMatchObject([{ status: 'expired' }])
    expect(await holdState()).toBe('released')
    await run()
    expect(await holdState()).toBe('released')
    expect((await session(expired.sessionId)).state).toBe('abandoned')
    expect(await reservations(expired.proposalId)).toMatchObject([{ status: 'expired' }])
  })

  it('guest discovers, buys once, and reads the confirmation with the possession token', async () => {
    process.env.LOCAL_E2E_TEST_MODE = 'true'
    const payload: any = await getPayload({ config })
    const demo = await ensureRenegadePartyDemo(payload)
    const siteId = demo.siteId
    await enableCheckout(payload, siteId)
    const suffix = randomUUID().slice(0, 8)
    const { merchant, capability } = await createMerchantAndCapability(payload, siteId, suffix)
    const product = await createPublishedProduct(payload, demo, siteId, merchant.id, suffix)

    // Discover: the storefront query shape (published, this site) finds it.
    const discovered = await payload.find({
      collection: 'products',
      where: {
        and: [
          { state: { equals: 'published' } },
          { site: { equals: siteId } },
          { name: { like: 'Journey Widget' } },
        ],
      },
      limit: 24,
      overrideAccess: true,
    })
    expect(discovered.docs.some((doc: any) => String(doc.id) === String(product.id))).toBe(true)

    // Variant -> cart -> quote.
    const cookie = await guestCartWithItem(String(product.id), `WIDGET-${suffix}-L`)
    const proposalRes = await proposalRoute(
      jsonRequest(
        'http://localhost/api/commerce/proposal',
        proposalBody({ termsAccepted: true, privacyAccepted: true, marketingAccepted: false }),
        cookie,
      ),
    )
    expect(proposalRes.status, await proposalRes.clone().text()).toBe(200)
    const { proposal } = await proposalRes.json()
    expect(proposal.pricingSnapshot.subtotalMinor).toBe('3500')

    // Eligible payment methods for the quote.
    const methodsRes = await methodsRoute(
      new Request(
        `http://localhost/api/commerce/checkout/methods?proposal=${encodeURIComponent(proposal.id)}`,
        { headers: { host: 'localhost', cookie } },
      ),
    )
    expect(methodsRes.status, await methodsRes.clone().text()).toBe(200)
    const { methods } = await methodsRes.json()
    expect(methods).toHaveLength(1)
    expect(methods[0].id).toBe(String(capability.id))

    // Initiate, then initiate again: one intent, replayed — never two charges.
    const initiateBody = { proposalId: proposal.id, capabilityId: String(capability.id) }
    const initRes = await initiateRoute(
      jsonRequest('http://localhost/api/commerce/checkout/initiate', initiateBody, cookie),
    )
    expect(initRes.status, await initRes.clone().text()).toBe(200)
    const checkout = await initRes.json()
    expect(checkout.actionUrl).toMatch(/^\/checkout\/test\//)
    const orderCookie = initRes.headers.get('set-cookie')!.split(';')[0]
    expect(orderCookie).toContain(`renegade_checkout_${checkout.sessionId}=`)

    const replayRes = await initiateRoute(
      jsonRequest('http://localhost/api/commerce/checkout/initiate', initiateBody, cookie),
    )
    expect(replayRes.status, await replayRes.clone().text()).toBe(200)
    const replay = await replayRes.json()
    expect(replay.intentId).toBe(checkout.intentId)
    expect(replay.replay).toBe(true)
    const intents = await payload.find({
      collection: 'payment-intents',
      where: { checkoutSession: { equals: checkout.sessionId } },
      overrideAccess: true,
    })
    expect(intents.docs).toHaveLength(1)

    // Sandbox payment through the real signed-webhook settlement path.
    const reference = String(checkout.actionUrl).split('/').at(-1)!
    const confirmRes = await confirmRoute(
      new Request('http://localhost/api/commerce/checkout/test/confirm', {
        method: 'POST',
        headers: {
          host: 'localhost',
          cookie: orderCookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: `reference=${encodeURIComponent(reference)}`,
      }),
    )
    expect(confirmRes.status).toBe(303)
    const inbox = await payload.find({
      collection: 'payment-webhook-events',
      where: { providerEventId: { equals: `local-test-paid:${checkout.attemptId}` } },
      limit: 1,
      overrideAccess: true,
    })
    expect(inbox.docs).toHaveLength(1)
    const pool = (payload.db as typeof payload.db & { pool: Pool }).pool
    await pool.query(
      `INSERT INTO loyalty_checkout_policies
      (site_id,currency,revision,enabled,points_per_order,minimum_paid_minor)
      VALUES ($1,'USD',$2,true,37,1)`,
      [siteId, randomUUID()],
    )
    try {
      const work = { input: { webhookEventId: String(inbox.docs[0].id) }, req: { payload } }
      await (processPaymentEventTask.handler as any)(work)
      await (processPaymentEventTask.handler as any)(work)
    } finally {
      await pool.query('DELETE FROM loyalty_checkout_policies WHERE site_id=$1', [siteId])
    }

    const orders = await payload.find({
      collection: 'orders',
      where: { checkoutSession: { equals: checkout.sessionId } },
      overrideAccess: true,
    })
    expect(orders.docs).toHaveLength(1)
    expect(orders.docs[0].state).toBe('paid')
    expect((orders.docs[0].receipt as any)?.state).toBe('issued')
    expect(
      (
        await pool.query('SELECT 1 FROM loyalty_checkout_earnings WHERE order_id=$1', [
          orders.docs[0].id,
        ])
      ).rowCount,
    ).toBe(0)

    // Confirmation: readable with the possession token, denied without it.
    const statusUrl = `http://localhost/api/commerce/checkout/status?session=${encodeURIComponent(checkout.sessionId)}`
    const denied = await statusRoute(new Request(statusUrl, { headers: { host: 'localhost' } }))
    expect(denied.status).toBe(403)
    const statusRes = await statusRoute(
      new Request(statusUrl, { headers: { host: 'localhost', cookie: orderCookie } }),
    )
    expect(statusRes.status, await statusRes.clone().text()).toBe(200)
    const status = await statusRes.json()
    expect(status.payment.state).toBe('succeeded')
    expect(status.order.orderNumber).toBeTruthy()
    expect(status.order.receiptNumber).toBeTruthy()
    expect(status.order.items).toHaveLength(1)
    expect(status.order.items[0].variantSku).toBe(`WIDGET-${suffix}-L`)
    expect(status.order.totalsSnapshot.grandTotalMinor).toBe(
      proposal.pricingSnapshot.grandTotalMinor,
    )
  })

  it('links paid service checkout to its seat and sends late payment to review', async () => {
    process.env.LOCAL_E2E_TEST_MODE = 'true'
    const payload: any = await getPayload({ config })
    const demo = await ensureRenegadePartyDemo(payload)
    const siteId = demo.siteId
    await enableCheckout(payload, siteId)
    const suffix = randomUUID().slice(0, 8)
    const { merchant, capability } = await createMerchantAndCapability(payload, siteId, suffix)
    const product = await createPublishedProduct(payload, demo, siteId, merchant.id, suffix, {
      kind: 'service',
    })
    for (const late of [false, true]) {
      const slot = await createSlot(payload, siteId, {
        product: String(product.id),
        capacity: 1,
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      })
      const cookie = await guestCartWithItem(String(product.id), `WIDGET-${suffix}-S`)
      const cartView = await getCart(
        new Request('http://localhost/api/commerce/cart', {
          headers: { host: 'localhost', cookie },
        }),
      )
      expect(cartView.status).toBe(200)
      expect(
        (await cartView.json()).booking.slots.some(
          (time: { id: string }) => time.id === String(slot.id),
        ),
      ).toBe(true)
      const missingTime = await proposalRoute(
        jsonRequest(
          'http://localhost/api/commerce/proposal',
          proposalBody({ termsAccepted: true, privacyAccepted: true }),
          cookie,
        ),
      )
      expect(missingTime.status).toBe(400)
      const quoted = await proposalRoute(
        jsonRequest(
          'http://localhost/api/commerce/proposal',
          {
            ...proposalBody({ termsAccepted: true, privacyAccepted: true }),
            bookingSlotId: String(slot.id),
          },
          cookie,
        ),
      )
      expect(quoted.status, await quoted.clone().text()).toBe(200)
      const { proposal } = await quoted.json()
      expect(proposal.bookingSelection).toEqual({
        slotId: String(slot.id),
        productId: String(product.id),
        seats: 1,
      })
      const competingCookie = await guestCartWithItem(String(product.id), `WIDGET-${suffix}-S`)
      const competingQuote = await proposalRoute(
        jsonRequest(
          'http://localhost/api/commerce/proposal',
          {
            ...proposalBody({ termsAccepted: true, privacyAccepted: true }),
            bookingSlotId: String(slot.id),
          },
          competingCookie,
        ),
      )
      expect(competingQuote.status).toBe(409)

      const start = await initiateRoute(
        jsonRequest(
          'http://localhost/api/commerce/checkout/initiate',
          {
            proposalId: proposal.id,
            capabilityId: String(capability.id),
          },
          cookie,
        ),
      )
      expect(start.status, await start.clone().text()).toBe(200)
      const checkout = await start.json()
      const orderCookie = start.headers.get('set-cookie')!.split(';')[0]
      const reference = String(checkout.actionUrl).split('/').at(-1)!
      if (late)
        await payload.db.pool.query(
          "UPDATE service_booking_holds SET expires_at = now() - interval '1 minute' WHERE proposal_id = $1",
          [proposal.id],
        )
      const confirmed = await confirmRoute(
        new Request('http://localhost/api/commerce/checkout/test/confirm', {
          method: 'POST',
          headers: {
            host: 'localhost',
            cookie: orderCookie,
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: `reference=${encodeURIComponent(reference)}`,
        }),
      )
      expect(confirmed.status).toBe(303)
      const inbox = await payload.find({
        collection: 'payment-webhook-events',
        where: { providerEventId: { equals: `local-test-paid:${checkout.attemptId}` } },
        limit: 1,
        overrideAccess: true,
      })
      expect(inbox.docs).toHaveLength(1)
      for (let replay = 0; replay < 2; replay++)
        await (processPaymentEventTask.handler as any)({
          input: { webhookEventId: String(inbox.docs[0].id) },
          req: { payload },
        })
      const [order, bookings, session] = await Promise.all([
        payload.find({
          collection: 'orders',
          where: { checkoutSession: { equals: checkout.sessionId } },
          overrideAccess: true,
        }),
        payload.find({
          collection: 'service-bookings',
          where: { slot: { equals: slot.id } },
          overrideAccess: true,
        }),
        payload.findByID({
          collection: 'checkout-sessions',
          id: checkout.sessionId,
          depth: 0,
          overrideAccess: true,
        }),
      ])
      if (late) {
        expect(order.docs).toHaveLength(0)
        expect(bookings.docs).toHaveLength(0)
        expect(session.state).not.toBe('completed')
        const status = await statusRoute(
          new Request(
            `http://localhost/api/commerce/checkout/status?session=${checkout.sessionId}`,
            { headers: { host: 'localhost', cookie: orderCookie } },
          ),
        )
        expect((await status.json()).payment.bookingReviewRequired).toBe(true)
        const receipt = await payload.findByID({
          collection: 'payment-webhook-events',
          id: inbox.docs[0].id,
          overrideAccess: true,
        })
        expect(receipt.outcome).toMatchObject({
          state: 'review-required',
          reason: 'booking-hold-unavailable',
        })
      } else {
        expect(order.docs).toHaveLength(1)
        expect(order.docs[0].state).toBe('paid')
        expect(bookings.docs).toHaveLength(1)
        expect(bookings.docs[0].state).toBe('confirmed')
        expect(String(bookings.docs[0].order.id)).toBe(String(order.docs[0].id))
        expect(session.state).toBe('completed')
      }
    }
  }, 60_000)

  it('storefront search and pagination data path scopes to published on-site products', async () => {
    const payload: any = await getPayload({ config })
    const demo = await ensureRenegadePartyDemo(payload)
    const siteId = demo.siteId
    const suffix = randomUUID().slice(0, 8)
    const { merchant } = await createMerchantAndCapability(payload, siteId, suffix)
    const token = `Pagination Gadget ${suffix}`
    for (const label of ['One', 'Two', 'Three']) {
      await createPublishedProduct(payload, demo, siteId, merchant.id, `${suffix}${label}`, {
        name: `${token} ${label}`,
        slug: `pagination-gadget-${suffix}-${label.toLowerCase()}`,
        canonicalPath: `/store/pagination-gadget-${suffix}-${label.toLowerCase()}`,
      })
    }
    // A draft with the same name token must never surface in the storefront.
    const draft = await createPublishedProduct(payload, demo, siteId, merchant.id, `${suffix}D`, {
      name: `${token} Draft`,
      slug: `pagination-gadget-${suffix}-draft`,
      canonicalPath: `/store/pagination-gadget-${suffix}-draft`,
    })
    await payload.update({
      collection: 'products',
      id: draft.id,
      data: { state: 'draft' },
      overrideAccess: true,
    })

    const where = {
      and: [
        { state: { equals: 'published' } },
        { site: { equals: siteId } },
        { name: { like: token } },
      ],
    }
    const page1 = await payload.find({
      collection: 'products',
      where,
      limit: 2,
      page: 1,
      overrideAccess: true,
    })
    expect(page1.totalDocs).toBe(3)
    expect(page1.totalPages).toBe(2)
    expect(page1.docs).toHaveLength(2)
    const page2 = await payload.find({
      collection: 'products',
      where,
      limit: 2,
      page: 2,
      overrideAccess: true,
    })
    expect(page2.docs).toHaveLength(1)
    const seen = [...page1.docs, ...page2.docs].map((doc: any) => String(doc.id))
    expect(new Set(seen).size).toBe(3)
    expect(seen).not.toContain(String(draft.id))
  })
})
