/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-15 — area #90: the Unified CMoS coordination chain, on ONE world.
 *
 * One buildRc2World, one site (site A), every leg asserting persisted
 * state on that same site/world before the next leg starts:
 *
 *   Install → Publish → Audience → Community → Sell → Deliver →
 *   Analytics → Backup
 *
 * Leg notes and boundaries:
 * - Install: the world stands in for a completed install — fresh-
 *   install proof itself is rc404-starter-journey's. This leg asserts
 *   the installation substrate the world sits on: the installation
 *   module's readiness (getInstallationReadiness, the state reader
 *   installation.integration.test.ts exercises via ensureBootstrap)
 *   reports a connected database with all migrations applied and no
 *   pending migrations, the installation owner exists as a global
 *   owner, and site A is active. It deliberately does NOT assert the
 *   installation_state singleton equals 'complete': sibling suites
 *   (installation.integration.test.ts) delete and recreate that row as
 *   part of their own proofs, so its value is not stable across a
 *   serial suite run; readiness + the world are the stable evidence.
 * - Publish: createEditorialArticle → review → publish, modeled on
 *   rc404-publishing-journeys; readback via loadPublishedArticleByPath.
 * - Audience: POST /api/subscribers/subscribe → confirm, modeled on
 *   aud-public-subscription-journey (confirmation token recovered from
 *   the delivered confirmation email in the local mail sink, exactly
 *   as that file does — the stored token is hashed and unrecoverable).
 * - Community: the service layer from src/modules/community/service.ts
 *   (route-level community proof is a separate RC4-15 file): the
 *   world's member joins in (real magic-link session) and posts a
 *   forum thread on the same site.
 * - Sell + failure/retry: modeled exactly on rc320-shop-journey /
 *   rc409-commerce-integrity — cart → proposal → checkout methods →
 *   initiate → test/confirm → settle via processPaymentEventTask. The
 *   failure/retry is rc409's own abandon→retry sequence, composed into
 *   this flow: the first checkout attempt (single-unit product) is
 *   abandoned, the abandon task expires the session and releases the
 *   reservation, and the purchase completes on the second attempt —
 *   exactly one paid order, no leaked reservation.
 * - Deliver: the paid order's manual fulfillment package is shipped
 *   through POST /api/admin/fulfillment (the leg rc409's loop proves
 *   for this physical fixture product), and the buyer-visible status
 *   route then reports the order fulfilled.
 * - Analytics: POST /api/analytics/consent + POST /api/analytics/collect
 *   (modeled on rc319-campaign-journey) for events on the same site →
 *   the analytics-rollup-aggregation task runs → readback through the
 *   REAL route GET /api/analytics/report?siteId=... (staff cookie;
 *   that route is exercised by no vitest file before this one). Note
 *   the report route reads retained analytics-events directly, so the
 *   collected events appear in it; the rollup task aggregates the
 *   previous UTC day, so its completion — not a same-day rollup row —
 *   is what this leg asserts about it.
 * - Backup: queue + run the operations-backup job for the install
 *   (same mechanism as rc415-composite-migration-hosting Part B:
 *   POST /api/operations/backup-run, then payload.jobs.runByID — the
 *   mechanism used) and assert the backup set verifies with checksums
 *   and format readers. Restore is deliberately NOT in this file —
 *   wiping the shared DB is unsafe; the restore→replay leg is
 *   RC4-15's separate scratch-DB proof.
 */
import { execFile } from 'node:child_process'
import { access, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import {
  buildRc2World,
  teardownRc2World,
  operatorSession,
  loginAsMember,
  actorOn,
  type Rc2World,
} from '../fixtures/rc2-world'
import { getInstallationReadiness } from '../../src/modules/operations/installation'
import {
  createEditorialArticle,
  decideEditorialReview,
  loadPublishedArticleByPath,
  publishScheduledArticle,
  requestEditorialReview,
  scheduleEditorialPublication,
} from '../../src/modules/editorial/persistence'
import { POST as subscribeRoute } from '../../src/app/(frontend)/api/subscribers/subscribe/route'
import { POST as confirmSubscriberRoute } from '../../src/app/(frontend)/api/subscribers/confirm/route'
import { emailDeliveryTask } from '../../src/modules/audience/tasks'
import { localMailSinkReceipts, resetLocalMailSink } from '../../src/modules/email/delivery'
import { createForumThread } from '../../src/modules/community/service'
import { POST as cartRoute } from '../../src/app/(frontend)/api/commerce/cart/route'
import { POST as proposalRoute } from '../../src/app/(frontend)/api/commerce/proposal/route'
import { GET as methodsRoute } from '../../src/app/(frontend)/api/commerce/checkout/methods/route'
import { POST as initiateRoute } from '../../src/app/(frontend)/api/commerce/checkout/initiate/route'
import { POST as confirmPaymentRoute } from '../../src/app/(frontend)/api/commerce/checkout/test/confirm/route'
import { GET as checkoutStatusRoute } from '../../src/app/(frontend)/api/commerce/checkout/status/route'
import { abandonCheckoutTask, processPaymentEventTask } from '../../src/modules/commerce/tasks'
import { reviewCatalogFixture } from '../helpers/review-catalog-fixture'
import { POST as fulfillmentRoute } from '../../src/app/(frontend)/api/admin/fulfillment/route'
import { POST as analyticsConsentRoute } from '../../src/app/(frontend)/api/analytics/consent/route'
import { POST as analyticsCollectRoute } from '../../src/app/(frontend)/api/analytics/collect/route'
import { GET as analyticsReportRoute } from '../../src/app/(frontend)/api/analytics/report/route'
import { analyticsRollupTask } from '../../src/modules/analytics/tasks'
import { POST as backupRunRoute } from '../../src/app/(frontend)/api/operations/backup-run/route'
import { verifyOperationalBackupWithFormatReaders } from '../../src/modules/operations/backup'
import { saveBackupDestinationConfig } from '../../src/modules/operations/guided-operations'

const runProcess = promisify(execFile)
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)'

let payload: Payload
let world: Rc2World
let siteId = ''
let host = ''
let origin = ''
let backupParent = ''
let savedPrivacy: unknown
let savedAdminExperience: unknown

const rel = (value: any): string =>
  String(value && typeof value === 'object' ? value.id : (value ?? ''))

const jsonRequest = (url: string, body: unknown, cookie?: string) =>
  new Request(url, {
    method: 'POST',
    headers: {
      host,
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })

const shippingAddress = {
  name: 'Chain Buyer',
  line1: '100 Main St',
  city: 'Austin',
  state: 'TX',
  postalCode: '78701',
  country: 'US',
}

function proposalBody(buyerEmail: string) {
  return {
    customer: { email: buyerEmail, name: 'Chain Buyer', country: 'US' },
    shippingAddress,
    billingAddress: shippingAddress,
    consents: { termsAccepted: true, privacyAccepted: true, marketingAccepted: false },
  }
}

async function guestCartWithItem(productId: string, sku: string) {
  const response = await cartRoute(
    jsonRequest(`${origin}/api/commerce/cart`, { productId, variantSku: sku, quantity: 1 }),
  )
  expect(response.status, await response.clone().text()).toBe(200)
  const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? ''
  expect(cookie).toBeTruthy()
  return cookie
}

async function guestProposal(cookie: string, buyerEmail: string) {
  return proposalRoute(
    jsonRequest(`${origin}/api/commerce/proposal`, proposalBody(buyerEmail), cookie),
  )
}

async function initiateForProposal(proposalId: string, capabilityId: string, cookie: string) {
  const methods = await methodsRoute(
    new Request(`${origin}/api/commerce/checkout/methods?proposal=${proposalId}`, {
      headers: { host, cookie },
    }),
  )
  expect(methods.status, await methods.clone().text()).toBe(200)
  const methodsBody = await methods.json()
  expect(methodsBody.methods.map((m: any) => String(m.id))).toContain(capabilityId)
  const initiated = await initiateRoute(
    jsonRequest(`${origin}/api/commerce/checkout/initiate`, { proposalId, capabilityId }, cookie),
  )
  expect(initiated.status, await initiated.clone().text()).toBe(200)
  const body = await initiated.json()
  const possession = initiated.headers.get('set-cookie')?.split(';')[0]
  expect(possession).toContain(`renegade_checkout_${body.sessionId}=`)
  return { sessionId: String(body.sessionId), actionUrl: String(body.actionUrl), possession }
}

/** Confirm a local-test payment and settle it via the real payment-event task. */
async function confirmAndSettle(sessionId: string, actionUrl: string, possession?: string) {
  const reference = actionUrl.split('/').at(-1)!
  const confirm = await confirmPaymentRoute(
    new Request(`${origin}/api/commerce/checkout/test/confirm`, {
      method: 'POST',
      headers: {
        // The local-test-checkout gate enables only for loopback
        // hosts (or the configured APP_URL host): rc409's proven
        // pattern sends 'localhost' here — the route resolves the
        // attempt by reference, not by host, so the sale still lands
        // on site A's session.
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
}

async function ordersForSession(sessionId: string) {
  const orders = await payload.find({
    collection: 'orders',
    where: { checkoutSession: { equals: sessionId } },
    depth: 0,
    overrideAccess: true,
  } as never)
  return (orders as any).docs as any[]
}

beforeAll(async () => {
  process.env.LOCAL_E2E_TEST_MODE = 'true'
  process.env.COMMERCE_LOCAL_TEST_CHECKOUT_ENABLED = 'true'
  process.env.COMMERCE_GUEST_ORDER_SECRET = 'rc415-chain-guest-order-secret-0123456789abcdef'
  process.env.COMMERCE_TEST_WEBHOOK_SECRET = 'rc415-chain-test-webhook-secret-0123456789'
  process.env.EMAIL_MODE = 'development'
  process.env.TELECOM_MODE = 'emulator'
  process.env.EMAIL_FROM = 'newsletter@renegadeparty.org'
  // The audience public routes key their rate limiter off
  // x-forwarded-for only under a declared trusted-proxy posture
  // (the aud-public-subscription-journey setup).
  process.env.PROXY_MODE = 'trusted'
  process.env.TRUSTED_PROXY_HOPS = '1'

  payload = await getPayload({ config })
  world = await buildRc2World(payload)
  siteId = world.siteA.siteId
  host = world.siteA.host
  origin = world.siteA.origin

  // Site-level switches the later legs need, merged into the existing
  // site-settings (the world's canonical origins are preserved — every
  // route in this chain addresses site A by its own unique host):
  // commerce checkout on (rc320/rc409 enableCheckout) and first-party
  // analytics collection on (rc319's operator switch).
  const settings = (await payload.findGlobal({
    slug: 'site-settings',
    overrideAccess: true,
  } as never)) as any
  savedPrivacy = settings.privacy
  savedAdminExperience = settings.adminExperience
  await payload.updateGlobal({
    slug: 'site-settings',
    data: {
      privacy: { ...((savedPrivacy as Record<string, unknown>) ?? {}), analyticsEnabled: true },
      adminExperience: {
        ...((savedAdminExperience as Record<string, unknown>) ?? {}),
        optionalCapabilities: {
          ...(((savedAdminExperience as any)?.optionalCapabilities as Record<string, unknown>) ??
            {}),
          commerceCheckout: true,
        },
      },
    },
    overrideAccess: true,
  } as never)

  // Backup leg destination (same in-test config seam as the
  // composite file): a per-run local directory.
  backupParent = await mkdtemp(path.join(os.tmpdir(), `rc415-chain-backups-${world.suffix}-`))
  await saveBackupDestinationConfig(loadConfig().storage.mediaDir, {
    kind: 'local-disk',
    localPath: backupParent,
  })

  resetLocalMailSink()
}, 180000)

afterAll(async () => {
  // Restore the site-settings fields this file changed (origins are
  // restored by teardownRc2World itself).
  if (payload) {
    await payload
      .updateGlobal({
        slug: 'site-settings',
        data: { privacy: savedPrivacy ?? {}, adminExperience: savedAdminExperience ?? {} },
        overrideAccess: true,
      } as never)
      .catch(() => undefined)
    const destinationFile = path.join(
      loadConfig().storage.mediaDir,
      '.renegade',
      'backup-destination.json',
    )
    await rm(destinationFile, { force: true }).catch(() => undefined)
  }
  if (backupParent) await rm(backupParent, { recursive: true, force: true }).catch(() => undefined)
  resetLocalMailSink()
  if (payload && world) await teardownRc2World(payload, world).catch(() => undefined)
  await payload?.db.destroy?.()
})

describe('RC4-15 area #90: Unified CMoS coordination chain on one world', () => {
  it('install → publish → audience → community → sell (abandon → retry) → deliver → analytics → backup, each leg persisted on site A before the next starts', async () => {
    const suffix = world.suffix
    const operatorHeaders = await operatorSession(payload, world.installationOwner)
    const operatorCookie = operatorHeaders.get('cookie') ?? ''

    // -----------------------------------------------------------------
    // Leg 1 — Install (the world stands in for a completed install).
    // -----------------------------------------------------------------
    const readiness = await getInstallationReadiness(payload as any, loadConfig())
    expect(readiness.ready).toBe(true)
    expect(readiness.database).toBe('connected')
    expect(readiness.migrationState).toBe('applied')
    expect(readiness.pendingMigrations).toEqual([])
    const installationOwner = (await payload.findByID({
      collection: 'users',
      id: world.installationOwner.userId!,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(installationOwner.role).toBe('owner')
    expect(installationOwner.isGlobalOwner).toBe(true)
    const site = (await payload.findByID({
      collection: 'sites',
      id: siteId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(site.lifecycle).toBe('active')
    expect(String(site.slug)).toBe(world.siteA.slug)

    // -----------------------------------------------------------------
    // Leg 2 — Publish: draft → review → publish → public readback.
    // -----------------------------------------------------------------
    const articleSlug = `rc415-chain-article-${suffix}`
    const articlePath = `/articles/${articleSlug}`
    const created = await createEditorialArticle(payload, {
      siteId,
      publicationId: world.siteA.blogPublicationId,
      title: `RC415 Chain Article ${suffix}`,
      slug: articleSlug,
      canonicalPath: articlePath,
      summary: 'The RC4-15 CMoS chain article.',
      actor: { id: 'rc415-author', role: 'author' },
      sourceMarkdown: `# Chain article\n\nChain body marker ${suffix} — published on site A.`,
    })
    const articleId = String(created.article.id)
    const draftContent = (await payload.findByID({
      collection: 'content',
      id: rel(created.content.id ?? created.content),
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(draftContent.status).toBe('draft')
    expect(rel(draftContent.site)).toBe(siteId)
    await expect(
      loadPublishedArticleByPath(payload, { siteId, path: articlePath }),
    ).rejects.toThrow(/not found/i)

    await requestEditorialReview(payload, {
      articleId,
      actor: { id: 'rc415-author', role: 'author' },
    })
    await decideEditorialReview(payload, {
      articleId,
      actor: { id: 'rc415-editor', role: 'editor' },
      approved: true,
    })
    const publishKey = `rc415-publish-${suffix}`
    await scheduleEditorialPublication(payload, {
      articleId,
      actor: { id: 'rc415-publisher', role: 'publisher' },
      scheduledFor: '2026-01-01T00:00:00.000Z',
      timeZone: 'UTC',
      idempotencyKey: publishKey,
    })
    await expect(
      publishScheduledArticle(payload, {
        articleId,
        actor: { id: 'rc415-publisher', role: 'publisher' },
        idempotencyKey: publishKey,
        now: '2026-01-01T00:01:00.000Z',
      }),
    ).resolves.toBe(true)
    const published = await loadPublishedArticleByPath(payload, { siteId, path: articlePath })
    expect(published.preview).toBe(false)
    expect(published.bodyText).toContain(`Chain body marker ${suffix}`)

    // -----------------------------------------------------------------
    // Leg 3 — Audience: subscribe → confirm on the same site.
    // -----------------------------------------------------------------
    const subscriberEmail = `rc415-subscriber-${suffix}@example.test`
    const subscribeRes = await subscribeRoute(
      new Request(`${origin}/api/subscribers/subscribe`, {
        method: 'POST',
        headers: {
          host,
          origin,
          'content-type': 'application/json',
          'x-forwarded-for': '198.51.100.41',
        },
        body: JSON.stringify({ email: subscriberEmail, siteId }),
      }),
    )
    expect(subscribeRes.status, await subscribeRes.clone().text()).toBe(202)
    const pendingSubscriber = (
      (
        await payload.find({
          collection: 'subscribers',
          where: {
            and: [{ site: { equals: siteId } }, { email: { equals: subscriberEmail } }],
          },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        } as never)
      ).docs as any[]
    )[0]
    expect(pendingSubscriber).toBeDefined()
    expect(pendingSubscriber.status).toBe('pending')

    const deliveries = await payload.find({
      collection: 'email-deliveries',
      where: { subscriber: { equals: pendingSubscriber.id } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((deliveries as any).docs.length).toBeGreaterThanOrEqual(1)
    await (emailDeliveryTask.handler as any)({
      input: { deliveryId: (deliveries as any).docs[0].id },
      req: { payload },
    })
    const receipts = localMailSinkReceipts().filter((r) => r.to === subscriberEmail)
    expect(receipts.length).toBeGreaterThanOrEqual(1)
    const tokenMatch = receipts[0].text.match(/token=([a-zA-Z0-9_-]+)/)
    expect(tokenMatch).not.toBeNull()
    const confirmRes = await confirmSubscriberRoute(
      new Request(`${origin}/api/subscribers/confirm`, {
        method: 'POST',
        headers: { host, 'content-type': 'application/json' },
        body: JSON.stringify({ token: tokenMatch![1] }),
      }),
    )
    expect(confirmRes.status, await confirmRes.clone().text()).toBe(200)
    expect((await confirmRes.json()).status).toBe('confirmed')
    const activeSubscriber = (await payload.findByID({
      collection: 'subscribers',
      id: pendingSubscriber.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(activeSubscriber.status).toBe('active')
    expect(rel(activeSubscriber.site)).toBe(siteId)

    // -----------------------------------------------------------------
    // Leg 4 — Community: the world's member posts on the same site.
    // -----------------------------------------------------------------
    expect(world.siteA.forumId).toBeTruthy()
    const memberLogin = await loginAsMember(payload, world.siteA.member)
    const actor = await actorOn(payload, memberLogin.headers, siteId)
    expect(actor.kind).toBe('member')
    expect(actor.memberId).toBe(world.siteA.member.memberId)
    const thread = await createForumThread(
      payload,
      {
        siteId,
        forumId: world.siteA.forumId!,
        authorMemberId: world.siteA.member.memberId,
        title: `RC415 chain thread ${suffix}`,
        body: `Chain community post marker ${suffix} on the published article's site.`,
      },
      { siteId, actor } as any,
    )
    expect(thread.discussion.id).toBeTruthy()
    expect(thread.firstPost.id).toBeTruthy()
    const persistedDiscussion = (await payload.findByID({
      collection: 'discussions',
      id: thread.discussion.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(rel(persistedDiscussion.site)).toBe(siteId)
    const persistedPost = (await payload.findByID({
      collection: 'discussion-posts',
      id: thread.firstPost.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(persistedPost).toBeTruthy()
    // discussion-posts carry no site field of their own: site is
    // held by the discussion and the posts collection's access rule
    // resolves through 'discussion.site' (src/collections/
    // Community.ts). The post's site binding is therefore asserted
    // transitively — it belongs to the discussion proven above to
    // sit on site A.
    expect(rel(persistedPost.discussion)).toBe(thread.discussion.id)

    // -----------------------------------------------------------------
    // Leg 5 — Sell, with rc409's abandon → retry inside the attempt.
    // A single tracked unit: attempt 1 reserves it and is abandoned;
    // attempt 2 buys it. Exactly one paid order ever results.
    // -----------------------------------------------------------------
    const merchant = (await payload.create({
      collection: 'merchant-connections',
      data: {
        site: siteId,
        label: `RC415 chain merchant ${suffix}`,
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
        railKey: `rc415-card-${suffix}`,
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
    const sku = `CHAIN-${suffix}`
    const product = (await payload.create({
      collection: 'products',
      data: {
        site: siteId,
        merchantConnection: merchant.id,
        name: `Chain Widget ${suffix}`,
        slug: `chain-widget-${suffix}`,
        canonicalPath: `/store/chain-widget-${suffix}`,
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
            inventoryQuantity: 1,
            weightGrams: 300,
            dimensionsMm: { length: 200, width: 150, height: 50 },
          },
        ],
        prices: [{ currency: 'USD', amountMinor: '2500', variantSku: sku }],
        offers: [
          {
            id: `offer-chain-${suffix}`,
            version: 1,
            status: 'active',
            variantSku: sku,
            amountMinor: '2500',
            currency: 'USD',
            taxDisplay: 'exclusive',
            segmentPolicy: { mode: 'public' },
          },
        ],
      },
      overrideAccess: true,
    } as never)) as any
    await reviewCatalogFixture(operatorCookie, String(product.id))
    const publishedProduct = (await payload.findByID({
      collection: 'products',
      id: product.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(publishedProduct.state).toBe('published')
    expect(rel(publishedProduct.site)).toBe(siteId)

    const buyerEmail = `rc415-buyer-${suffix}@example.test`

    // Attempt 1: cart → proposal → initiate, then the buyer walks away.
    const cookie1 = await guestCartWithItem(String(product.id), sku)
    const proposalRes1 = await guestProposal(cookie1, buyerEmail)
    expect(proposalRes1.status, await proposalRes1.clone().text()).toBe(200)
    const { proposal: proposal1 } = await proposalRes1.json()
    const attempt1 = await initiateForProposal(String(proposal1.id), String(capability.id), cookie1)
    // While attempt 1 holds the only unit, a second guest cannot propose.
    const cookieBlocked = await guestCartWithItem(String(product.id), sku)
    const blocked = await guestProposal(cookieBlocked, buyerEmail)
    expect(blocked.status).not.toBe(200)

    // Abandon: the session lapses and the abandon task runs (rc409).
    await payload.update({
      collection: 'checkout-sessions',
      id: attempt1.sessionId,
      data: { expiresAt: new Date(Date.now() - 60_000).toISOString() },
      overrideAccess: true,
    } as never)
    await (abandonCheckoutTask.handler as any)({ req: { payload } })
    const abandonedSession = (await payload.findByID({
      collection: 'checkout-sessions',
      id: attempt1.sessionId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(abandonedSession.state).toBe('abandoned')
    const attempt1Reservations = await payload.find({
      collection: 'inventory-reservations',
      where: { proposal: { equals: String(proposal1.id) } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((attempt1Reservations as any).docs.length).toBeGreaterThan(0)
    expect((attempt1Reservations as any).docs.every((row: any) => row.status === 'expired')).toBe(
      true,
    )
    const proposal1After = (await payload.findByID({
      collection: 'checkout-proposals',
      id: String(proposal1.id),
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(proposal1After.state).toBe('expired')
    // No order leaked out of the abandoned attempt.
    expect(await ordersForSession(attempt1.sessionId)).toHaveLength(0)

    // Attempt 2: the same buyer completes the purchase end to end.
    const cookie2 = await guestCartWithItem(String(product.id), sku)
    const proposalRes2 = await guestProposal(cookie2, buyerEmail)
    expect(proposalRes2.status, await proposalRes2.clone().text()).toBe(200)
    const { proposal: proposal2 } = await proposalRes2.json()
    const attempt2 = await initiateForProposal(String(proposal2.id), String(capability.id), cookie2)
    await confirmAndSettle(attempt2.sessionId, attempt2.actionUrl, attempt2.possession)
    const paidOrders = await ordersForSession(attempt2.sessionId)
    expect(paidOrders).toHaveLength(1)
    const order = paidOrders[0]
    expect(order.state).toBe('paid')
    expect(rel(order.site)).toBe(siteId)
    // Still exactly one order across both attempts, and the single
    // unit is gone — no double order, no leaked reservation.
    expect(await ordersForSession(attempt1.sessionId)).toHaveLength(0)
    const productAfterSale = (await payload.findByID({
      collection: 'products',
      id: product.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(Number(productAfterSale.variants[0].inventoryQuantity)).toBe(0)

    // -----------------------------------------------------------------
    // Leg 6 — Deliver: ship the paid order's manual fulfillment
    // package through the real admin route; the buyer's own status
    // readback then shows the delivered state.
    // -----------------------------------------------------------------
    const packages = await payload.find({
      collection: 'manual-fulfillment-packages',
      where: { order: { equals: String(order.id) } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((packages as any).docs).toHaveLength(1)
    const packageId = String((packages as any).docs[0].id)
    const fulfillmentHeaders = {
      host,
      origin,
      'x-site-id': siteId,
      cookie: operatorCookie,
      'content-type': 'application/json',
    }
    const acknowledge = await fulfillmentRoute(
      new Request(`${origin}/api/admin/fulfillment`, {
        method: 'POST',
        headers: fulfillmentHeaders,
        body: JSON.stringify({ action: 'acknowledge-manual', packageId }),
      }),
    )
    expect(acknowledge.status, await acknowledge.clone().text()).toBe(200)
    const ship = await fulfillmentRoute(
      new Request(`${origin}/api/admin/fulfillment`, {
        method: 'POST',
        headers: fulfillmentHeaders,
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
    const fulfilledOrder = (await payload.findByID({
      collection: 'orders',
      id: order.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(fulfilledOrder.state).toBe('fulfilled')
    const buyerStatus = await checkoutStatusRoute(
      new Request(
        `${origin}/api/commerce/checkout/status?session=${encodeURIComponent(attempt2.sessionId)}`,
        { headers: { host, cookie: attempt2.possession ?? '' } },
      ),
    )
    expect(buyerStatus.status, await buyerStatus.clone().text()).toBe(200)
    const buyerStatusBody = await buyerStatus.json()
    expect(buyerStatusBody.order.state).toBe('fulfilled')
    expect(buyerStatusBody.order.orderNumber).toBe(order.orderNumber)

    // -----------------------------------------------------------------
    // Leg 7 — Analytics: consent + collect on site A → rollup task →
    // readback through the real GET /api/analytics/report route.
    // -----------------------------------------------------------------
    const consentRes = await analyticsConsentRoute(
      new Request(`${origin}/api/analytics/consent`, {
        method: 'POST',
        headers: {
          host,
          origin,
          'content-type': 'application/json',
          'user-agent': UA,
        },
        body: JSON.stringify({ siteId, choices: { analytics: true, personalization: true } }),
      }),
    )
    expect(consentRes.status, await consentRes.clone().text()).toBe(200)
    const consentCookie = (consentRes.headers.get('set-cookie') ?? '').split(';')[0]
    expect(consentCookie).toContain('renegade-consent=')

    const eventIds = [`rc415-ev-a-${suffix}`, `rc415-ev-b-${suffix}`]
    for (const eventId of eventIds) {
      const collectRes = await analyticsCollectRoute(
        new Request(`${origin}/api/analytics/collect`, {
          method: 'POST',
          headers: {
            host,
            origin,
            cookie: consentCookie,
            'content-type': 'application/json',
            'user-agent': UA,
          },
          body: JSON.stringify({
            id: eventId,
            siteId,
            eventType: 'page_view',
            path: articlePath,
            occurredAt: new Date().toISOString(),
          }),
        }),
      )
      expect(collectRes.status, await collectRes.clone().text()).toBe(201)
      expect((await collectRes.json()).accepted).toBe(true)
    }
    // The store keys events by their dedupe key, not the raw client
    // id: the collect route maps the client id to sourceEventId, so
    // the stored eventId is `<siteId>:source:<clientId>`
    // (src/modules/analytics/contracts.ts eventDedupeKey — verified
    // against the rows this leg wrote).
    const storedIds = eventIds.map((id) => `${siteId}:source:${id}`)
    const storedEvents = await payload.find({
      collection: 'analytics-events',
      where: {
        and: [{ site: { equals: siteId } }, { eventId: { in: storedIds } }],
      },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((storedEvents as any).docs).toHaveLength(2)

    const rollupOutput = await (analyticsRollupTask.handler as any)({ req: { payload } })
    expect(rollupOutput.output.sitesProcessed).toBeGreaterThanOrEqual(1)

    const reportRes = await analyticsReportRoute(
      new Request(`${origin}/api/analytics/report?siteId=${encodeURIComponent(siteId)}`, {
        headers: { host, cookie: operatorCookie },
      }),
    )
    expect(reportRes.status, await reportRes.clone().text()).toBe(200)
    const report = await reportRes.json()
    expect(report.siteId).toBe(siteId)
    expect(report.eventCount).toBeGreaterThanOrEqual(2)
    const reportedIds = (report.recentEvents as any[]).map((event) => event.eventId)
    // The report surfaces the stored (dedupe-key) event ids.
    for (const storedId of storedIds) expect(reportedIds).toContain(storedId)
    expect(report.consentRecordCount).toBeGreaterThanOrEqual(1)

    // -----------------------------------------------------------------
    // Leg 8 — Backup: queue + run the operations-backup job for the
    // whole install (site A's world included) and verify the set.
    // Restore is NOT run here — see the header.
    // -----------------------------------------------------------------
    const backupPost = await backupRunRoute(
      new Request('http://localhost/api/operations/backup-run', {
        method: 'POST',
        headers: operatorHeaders,
      }),
    )
    expect([200, 202]).toContain(backupPost.status)
    const backupPostBody = await backupPost.json()
    const backupJobId = String(backupPostBody.backupRun.jobId)
    expect(backupJobId).toBeTruthy()
    await payload.jobs.runByID({ id: backupJobId, silent: true } as never)
    const backupJob = (await payload.findByID({
      collection: 'payload-jobs',
      id: backupJobId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(backupJob.hasError).toBe(false)
    expect(backupJob.completedAt).toBeTruthy()
    // The jobs store carries the handler's output on the job's LOG
    // entries, not as a top-level field (payload_jobs_log.output).
    const backupOutput = [...((backupJob.log ?? []) as any[])]
      .reverse()
      .find((entry) => entry?.output)?.output
    expect(backupOutput?.status).toBe('completed')
    const backupRoot = String(backupOutput?.backupRoot ?? '')
    expect(backupRoot.startsWith(backupParent)).toBe(true)
    await expect(access(path.join(backupRoot, 'database.dump'))).resolves.toBeUndefined()
    await expect(access(path.join(backupRoot, 'media.tar.gz'))).resolves.toBeUndefined()
    const manifest = await verifyOperationalBackupWithFormatReaders(backupRoot, {
      verifyDumpReadable: async (dumpPath) => {
        await runProcess('pg_restore', ['-l', dumpPath], { maxBuffer: 64 * 1024 * 1024 })
      },
      verifyMediaReadable: async (mediaPath) => {
        await runProcess('tar', ['-tzf', mediaPath], { maxBuffer: 64 * 1024 * 1024 })
      },
    })
    expect(manifest.files.map((file) => file.path)).toEqual(
      expect.arrayContaining(['database.dump', 'media.tar.gz']),
    )
    expect(manifest.totals.bytes).toBeGreaterThan(0)
  }, 900000)
})
