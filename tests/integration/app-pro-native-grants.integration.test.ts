import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Pool } from 'pg'
import { getPayload, type Payload } from 'payload'
import config from '@payload-config'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'
import { type AppSettingsPool } from '@/modules/app-builder/settings'
import { AppSpecSchema, canonicalAppJSON, type AppSpec } from '@/modules/app-builder/contracts'
import readerFixture from '../fixtures/app-pro-v1/reader-a.json'
import staffFixture from '../fixtures/app-pro-v1/staff-b.json'
import { fixtureRichText } from '../helpers/fixture-rich-text'
import { NativeAuthorizationStore, type ActorBinding } from '@/modules/app-builder/native-grants'

let payload: Payload
let db: Pool
let store: NativeAuthorizationStore
let spec: AppSpec
let other: AppSpec
const fixtureSpecs: AppSpec[] = []
const actor: ActorBinding = { actorId: randomUUID(), sessionId: randomUUID(), audience: 'reader' }
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
const challenge = createHash('sha256').update(verifier).digest('base64url')
const state = 's'.repeat(43)
const now = new Date()
let active = true
const validate = async (binding: ActorBinding) =>
  active &&
  binding.actorId === actor.actorId &&
  binding.sessionId === actor.sessionId &&
  binding.audience === actor.audience
const input = (s = spec) => ({
  platform: 'android' as const,
  returnUri: s.androidId + ':/oauth2redirect',
  state,
  challenge,
  method: 'S256' as const,
})

const make = async (suffix: string, storeEnabled = false) => {
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: 'Native ' + suffix,
      slug: 'native-' + suffix,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up'],
    },
    overrideAccess: true,
  })
  const s = AppSpecSchema.parse({
    ...readerFixture,
    features: [...readerFixture.features, 'membership', ...(storeEnabled ? ['store'] : [])],
    siteId: String(site.id),
    appId: randomUUID(),
    revision: 1,
    origin: 'https://' + suffix + '.example.test',
    androidId: 'com.example.' + suffix,
    iosId: 'com.example.' + suffix,
  })
  await db.query(
    'INSERT INTO app_builder_apps(site_id,app_id,audience,latest_revision,android_id,version_code) VALUES($1,$2,$3,1,$4,1)',
    [s.siteId, s.appId, s.audience, s.androidId],
  )
  const digest = createHash('sha256').update(canonicalAppJSON(s)).digest('hex')
  await db.query(
    'INSERT INTO app_builder_revisions(site_id,app_id,revision,spec,spec_digest,request_digest,idempotency_key,actor_id) VALUES($1,$2,1,$3,$4,$4,$5,$6)',
    [s.siteId, s.appId, JSON.stringify(s), digest, randomUUID(), actor.actorId],
  )
  fixtureSpecs.push(s)
  return s
}

beforeAll(async () => {
  const url = process.env.INTEGRATION_DATABASE_URL ?? process.env.DATABASE_URL
  assertFixtureSafeDatabase(url)
  payload = await getPayload({ config })
  db = new Pool({ connectionString: url })
  store = new NativeAuthorizationStore(db as unknown as AppSettingsPool)
  spec = await make('a' + randomUUID().replaceAll('-', '').slice(0, 10))
  other = await make('b' + randomUUID().replaceAll('-', '').slice(0, 10))
})
afterAll(async () => {
  for (const s of fixtureSpecs) {
    await db.query('DELETE FROM app_builder_native_devices WHERE site_id=$1', [s.siteId])
    await db.query('DELETE FROM app_builder_native_requests WHERE site_id=$1', [s.siteId])
    await db.query('DELETE FROM app_builder_staff_grants WHERE site_id=$1', [s.siteId])
    await db.query('DELETE FROM app_builder_revisions WHERE site_id=$1', [s.siteId])
    await db.query('DELETE FROM app_builder_apps WHERE site_id=$1', [s.siteId])
    // Site creation provisions default publications. Leave synthetic site rows in
    // this explicitly disposable acceptance database; do not bypass hierarchy guards.
  }
  await db?.end()
  await payload?.destroy()
})
describe('native app authorization durable PostgreSQL boundary', () => {
  it('requires exact verified scope, one browser approval and correct S256 proof; one exchange wins', async () => {
    const req = await store.begin(spec, input(), now)
    expect(await store.inspect(other, req, now)).toBeNull()
    expect(await store.approve(other, req, actor, validate, now)).toBeNull()
    expect(
      await store.approve(spec, req, { ...actor, audience: 'staff' }, validate, now),
    ).toBeNull()
    const approval = await store.approve(spec, req, actor, validate, now)
    expect(approval?.state).toBe(state)
    expect(approval?.returnUri).toBe(input().returnUri)
    expect(await store.approve(spec, req, actor, validate, now)).toBeNull()
    const code = approval!.code
    expect(
      await store.exchange(
        other,
        { code, verifier, state, returnUri: input().returnUri },
        validate,
        now,
      ),
    ).toBeNull()
    expect(
      await store.exchange(
        spec,
        { code, verifier: 'x'.repeat(43), state, returnUri: input().returnUri },
        validate,
        now,
      ),
    ).toBeNull()
    expect(
      await store.exchange(
        spec,
        { code, verifier, state: 'x'.repeat(43), returnUri: input().returnUri },
        validate,
        now,
      ),
    ).toBeNull()
    const calls = await Promise.all([
      store.exchange(spec, { code, verifier, state, returnUri: input().returnUri }, validate, now),
      store.exchange(spec, { code, verifier, state, returnUri: input().returnUri }, validate, now),
    ])
    expect(calls.filter(Boolean)).toHaveLength(1)
    const tokens = calls.find(Boolean)!
    expect(await store.authenticate(spec, tokens.accessToken, validate, now)).toMatchObject({
      actorId: actor.actorId,
    })
    expect(await store.authenticate(other, tokens.accessToken, validate, now)).toBeNull()
    const reopened = new NativeAuthorizationStore(db as unknown as AppSettingsPool)
    const refresh = await Promise.all([
      reopened.refresh(spec, tokens.refreshToken, validate, now),
      store.refresh(spec, tokens.refreshToken, validate, now),
    ])
    expect(refresh.filter(Boolean)).toHaveLength(1)
    expect(await store.authenticate(spec, tokens.accessToken, validate, now)).toBeNull()
    const rotated = refresh.find(Boolean)!
    expect(await store.authenticate(spec, rotated.accessToken, validate, now)).toBeTruthy()
    active = false
    expect(await store.authenticate(spec, rotated.accessToken, validate, now)).toBeNull()
    expect(await store.refresh(spec, rotated.refreshToken, validate, now)).toBeNull()
    active = true
    expect(await store.revoke(spec, rotated.accessToken, validate, now)).toBe(true)
    expect(await store.authenticate(spec, rotated.accessToken, validate, now)).toBeNull()
    const persisted = JSON.stringify(
      (await db.query('SELECT * FROM app_builder_native_devices WHERE site_id=$1', [spec.siteId]))
        .rows,
    )
    for (const token of [
      tokens.accessToken,
      tokens.refreshToken,
      rotated.accessToken,
      rotated.refreshToken,
      code,
      verifier,
    ])
      expect(persisted).not.toContain(token)
  })
  it('rejects expiry and revision drift before browser grant or device use', async () => {
    const req = await store.begin(spec, input(), now)
    expect(await store.inspect({ ...spec, revision: 2 }, req, now)).toBeNull()
    expect(await store.approve(spec, req, actor, validate, new Date(+now + 6 * 60_000))).toBeNull()
  })
})

describe('APP-01B real native HTTP handlers and canonical web authority', () => {
  it('APP-04C native store review re-resolves actual canonical physical cart and hides mixed or crossed carts', async () => {
    const app = await make('shop' + randomUUID().replaceAll('-', '').slice(0, 10), true)
    const { GET, POST } = await import(
      '../../src/app/(frontend)/api/native/v1/[audience]/[appId]/[action]/route'
    )
    const { checkNativeActor } = await import('@/modules/app-builder/native-authority')
    const { digest } = await import('@/modules/identity/member-identity')
    const settings = await payload.findGlobal({
      slug: 'site-settings',
      depth: 0,
      overrideAccess: true,
    })
    const oldOrigins = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
    await payload.updateGlobal({
      slug: 'site-settings',
      overrideAccess: true,
      data: {
        canonicalOriginsBySite: { ...oldOrigins, [app.siteId]: app.origin },
        adminExperience: {
          ...settings.adminExperience,
          optionalCapabilities: {
            ...settings.adminExperience?.optionalCapabilities,
            commerceCheckout: true,
          },
        },
      },
    })
    await db.query(
      'INSERT INTO app_builder_domain_proofs(site_id,origin,challenge_hash,challenge_expires,verified_until) VALUES($1,$2,$3,$4,$4)',
      [app.siteId, app.origin, 'a'.repeat(64), new Date(Date.now() + 3600_000)],
    )
    const buyer = await payload.create({
      collection: 'members',
      overrideAccess: true,
      data: {
        displayName: 'Store shopper',
        email: randomUUID() + '@example.test',
        status: 'active',
      },
    })
    await payload.create({
      collection: 'member-site-roles',
      overrideAccess: true,
      data: { site: app.siteId, member: buyer.id, role: 'member' },
    })
    const browserToken = randomUUID()
    const session = await payload.create({
      collection: 'member-sessions',
      overrideAccess: true,
      data: {
        member: buyer.id,
        tokenHash: digest(browserToken),
        createdFrom: 'passkey',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      },
    })
    const binding: ActorBinding = {
      actorId: String(buyer.id),
      sessionId: String(session.id),
      audience: 'reader',
    }
    const valid = (a: ActorBinding) => checkNativeActor(payload, app, a)
    const requestId = await store.begin(app, input(app)),
      approval = await store.approve(app, requestId, binding, valid)
    expect(approval).toBeTruthy()
    const tokens = await store.exchange(
      app,
      { code: approval!.code, verifier, state, returnUri: input(app).returnUri },
      valid,
    )
    expect(tokens).toBeTruthy()
    const read = (query = '', access = tokens!.accessToken) =>
      GET(
        new Request(app.origin + '/api/native/v1/reader/' + app.appId + '/store-review' + query, {
          headers: { host: new URL(app.origin).host, authorization: 'Bearer ' + access },
        }),
        {
          params: Promise.resolve({ audience: 'reader', appId: app.appId, action: 'store-review' }),
        },
      )
    const merchant = await payload.create({
      collection: 'merchant-connections',
      overrideAccess: true,
      data: {
        site: app.siteId,
        label: 'Fixture merchant',
        providerKey: 'deterministic-test',
        merchantCountry: 'US',
        status: 'active',
        configuration: {},
      },
    })
    const makeProduct = async (siteId: string, kind: 'physical' | 'membership') => {
      const label = 'native-store-' + randomUUID().slice(0, 8)
      return payload.create({
        collection: 'products',
        overrideAccess: true,
        context: { catalogWorkflow: true },
        data: {
          site: siteId,
          merchantConnection: siteId === app.siteId ? merchant.id : undefined,
          name: label,
          slug: label,
          canonicalPath: '/store/' + label,
          kind,
          state: 'published',
          publishedAt: new Date().toISOString(),
          productCapabilities: kind === 'physical' ? ['shippable'] : ['subscription'],
          optionDimensions: [],
          variants: [
            {
              sku: 'standard',
              title: 'Standard',
              status: 'active',
              inventoryPolicy: 'untracked',
              weightGrams: 500,
              dimensionsMm: { length: 200, width: 100, height: 30 },
            },
          ],
          offers: [
            {
              id: 'offer-' + label,
              version: 1,
              status: 'active',
              variantSku: 'standard',
              amountMinor: '4500',
              currency: 'USD',
              taxDisplay: 'exclusive',
              segmentPolicy: { mode: 'public' },
              ...(kind === 'membership'
                ? { recurring: { interval: 'month', intervalCount: 1 } }
                : {}),
            },
          ],
        } as never,
      })
    }
    const [physical, digital, foreign] = await Promise.all([
      makeProduct(app.siteId, 'physical'),
      makeProduct(app.siteId, 'membership'),
      makeProduct(other.siteId, 'physical'),
    ])
    const line = (productId: string) => ({
      lineId: 'line-' + productId,
      productId,
      variantSku: 'standard',
      quantity: 1,
      kind: 'physical',
      displaySnapshot: { title: 'untrusted stale price', unitPriceMinor: '1', currency: 'USD' },
    })
    try {
      const caps = () =>
        GET(
          new Request(app.origin + '/api/native/v1/reader/' + app.appId + '/capabilities', {
            headers: { host: new URL(app.origin).host },
          }),
          {
            params: Promise.resolve({
              audience: 'reader',
              appId: app.appId,
              action: 'capabilities',
            }),
          },
        )
      const readyCaps = await (await caps()).json()
      expect(readyCaps.features).toContainEqual({ key: 'store', enabled: true, reason: 'ready' })
      expect(readyCaps.storefront).toMatchObject({
        physicalCartReview: true,
        digitalPurchases: false,
      })
      const empty = await read()
      expect(empty.status).toBe(200)
      expect(await empty.json()).toMatchObject({ state: 'empty' })
      const cart = await payload.create({
        collection: 'carts',
        overrideAccess: true,
        data: {
          site: app.siteId,
          member: buyer.id,
          merchantConnection: merchant.id,
          state: 'active',
          version: 1,
          currency: 'USD',
          items: [line(String(physical.id))],
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
      })
      const response = await read()
      expect(response.status).toBe(200)
      const review = await response.json()
      expect(review).toMatchObject({
        state: 'physical-review',
        cartId: cart.id,
        cartVersion: 1,
        lines: [{ productId: physical.id, quantity: 1, unitPriceMinor: '4500', offerVersion: 1 }],
      })
      expect(JSON.stringify(review)).not.toContain('untrusted stale price')
      expect(review).toMatchObject({ origin: app.origin, offlineAllowed: false })
      expect(review).not.toHaveProperty('browserUrl')
      const base = app.origin + '/api/native/v1/reader/' + app.appId + '/'
      const ctx = (action: string) => ({
        params: Promise.resolve({ audience: 'reader', appId: app.appId, action }),
      })
      const prepare = (body: unknown) =>
        POST(
          new Request(base + 'store-handoff', {
            method: 'POST',
            headers: {
              host: new URL(app.origin).host,
              'content-type': 'application/json',
              authorization: 'Bearer ' + tokens!.accessToken,
            },
            body: JSON.stringify(body),
          }),
          ctx('store-handoff'),
        )
      const command = {
        action: 'prepare',
        cartId: cart.id,
        cartVersion: 1,
        specRevision: app.revision,
        reviewDigest: review.reviewDigest,
        idempotencyKey: randomUUID(),
      }
      const denied = await prepare({ ...command, cartId: foreign.id })
      expect(denied.status).toBe(409)
      const made = await prepare(command)
      expect(made.status).toBe(200)
      const ticket = await made.json()
      expect(ticket).toMatchObject({ state: 'review-in-browser', cartId: cart.id })
      expect(await (await prepare(command)).json()).toEqual(ticket)
      const url = new URL(ticket.browserUrl)
      expect(url.origin).toBe(app.origin)
      expect(url.pathname).toBe(new URL(base + 'store-confirm').pathname)
      const handoffId = url.searchParams.get('handoff')!
      const browser = { host: new URL(app.origin).host, cookie: 'renegade-member=' + browserToken }
      const page = await GET(new Request(url, { headers: browser }), ctx('store-confirm'))
      expect(page.status).toBe(200)
      expect(await page.text()).toContain('Review physical cart')
      const confirm = (origin = app.origin, cookie = browser.cookie, id = handoffId) =>
        POST(
          new Request(base + 'store-confirm', {
            method: 'POST',
            headers: {
              ...browser,
              origin,
              cookie,
              'content-type': 'application/x-www-form-urlencoded',
            },
            body: new URLSearchParams({ handoff: id }),
          }),
          ctx('store-confirm'),
        )
      expect((await confirm('https://wrong.example.test')).status).toBe(404)
      expect((await confirm(app.origin, 'renegade-member=wrong')).status).toBe(404)
      const accepted = await confirm()
      expect(accepted.status).toBe(303)
      expect(accepted.headers.get('location')).toBe('/cart')
      expect((await confirm()).status).toBe(303)
      const audit = await db.query(
        'SELECT consumed_at,actor_id,cart_id FROM app_builder_store_handoffs WHERE id=$1',
        [handoffId],
      )
      expect(audit.rows).toHaveLength(1)
      expect(audit.rows[0]).toMatchObject({ actor_id: buyer.id, cart_id: cart.id })
      expect(audit.rows[0].consumed_at).toBeTruthy()
      const stale = await prepare({ ...command, idempotencyKey: randomUUID() })
      expect(stale.status).toBe(200)
      const staleId = new URL((await stale.json()).browserUrl).searchParams.get('handoff')!
      const ordersBefore = await payload.count({
        collection: 'orders',
        overrideAccess: true,
        where: { site: { equals: app.siteId } },
      })
      const { GET: getCart } = await import('@/app/(frontend)/api/commerce/cart/route')
      const openCart = () =>
        getCart(new Request(app.origin + '/api/commerce/cart', { headers: browser }))
      const opened = await openCart()
      expect(opened.status).toBe(200)
      const canonical = (await opened.json()).cart
      expect(canonical.id).toBe(cart.id)
      expect(canonical.items).toHaveLength(1)
      expect(canonical.items[0]).toMatchObject({
        productId: physical.id,
        quantity: 1,
        displaySnapshot: { unitPriceMinor: '4500' },
      })
      const reopened = await openCart()
      expect(reopened.status).toBe(200)
      const repeatedCart = (await reopened.json()).cart
      expect(repeatedCart.items).toEqual(canonical.items)
      expect(repeatedCart.version).toBe(canonical.version)
      expect(
        (
          await payload.count({
            collection: 'orders',
            overrideAccess: true,
            where: { site: { equals: app.siteId } },
          })
        ).totalDocs,
      ).toBe(ordersBefore.totalDocs)
      expect((await confirm(app.origin, browser.cookie, staleId)).status).toBe(409)
      const freshReview = await (await read()).json()
      expect(freshReview.cartVersion).toBe(canonical.version)
      const freshCommand = {
        ...command,
        cartVersion: freshReview.cartVersion,
        reviewDigest: freshReview.reviewDigest,
        idempotencyKey: randomUUID(),
      }
      const freshTicket = await prepare(freshCommand)
      expect(freshTicket.status).toBe(200)
      const mixedId = new URL((await freshTicket.json()).browserUrl).searchParams.get('handoff')!
      expect(
        (await payload.findByID({ collection: 'carts', id: cart.id, overrideAccess: true }))
          .version,
      ).toBe(canonical.version)
      await payload.update({
        collection: 'carts',
        id: cart.id,
        overrideAccess: true,
        data: {
          items: [line(String(physical.id)), line(String(digital.id))],
          version: canonical.version + 1,
        },
      })
      const mixed = await read()
      expect(mixed.status).toBe(200)
      expect(await mixed.json()).toMatchObject({ state: 'unavailable', reason: 'mixed' })
      expect((await confirm(app.origin, browser.cookie, mixedId)).status).toBe(409)
      expect((await prepare({ ...command, idempotencyKey: randomUUID() })).status).toBe(409)
      await payload.update({
        collection: 'carts',
        id: cart.id,
        overrideAccess: true,
        data: { items: [line(String(foreign.id))], version: canonical.version + 2 },
      })
      const crossed = await read()
      expect(crossed.status).toBe(200)
      expect(await crossed.json()).toMatchObject({ state: 'unavailable', reason: 'unknown' })
      expect((await read('?cartId=' + cart.id)).status).toBe(400)
      expect((await read('', 'x'.repeat(43))).status).toBe(404)
      // Complete CAP48 through the existing ordinary browser checkout using only
      // the deterministic local adapter, static shipping/tax and synthetic data.
      await payload.update({
        collection: 'merchant-connections',
        id: merchant.id,
        overrideAccess: true,
        data: {
          configuration: {
            shipping: {
              standardRateMinor: '700',
              freeShippingThresholdMinor: null,
              enableLocalPickup: false,
            },
            tax: { ratesBps: { 'US:TX': 625 } },
            policies: [
              {
                type: 'terms',
                version: '1',
                title: 'Fixture terms',
                body: 'Synthetic local testing only.',
              },
              {
                type: 'privacy',
                version: '1',
                title: 'Fixture privacy',
                body: 'No real customer data.',
              },
            ],
          },
        },
      })
      const paymentCapability = await payload.create({
        collection: 'payment-method-capabilities',
        overrideAccess: true,
        data: {
          site: app.siteId,
          merchantConnection: merchant.id,
          providerKey: 'deterministic-test',
          railKey: 'fixture-store-' + randomUUID(),
          family: 'card',
          flow: 'hosted',
          merchantCountries: ['US'],
          buyerCountries: ['US'],
          presentmentCurrencies: ['USD'],
          settlementCurrencies: ['USD'],
          enabled: true,
          health: 'healthy',
        },
      })
      await payload.update({
        collection: 'carts',
        id: cart.id,
        overrideAccess: true,
        data: { items: [line(String(physical.id))], version: canonical.version + 3 },
      })
      const payableReview = await (await read()).json()
      expect(payableReview.state).toBe('physical-review')
      const payableTicket = await prepare({
        ...command,
        cartVersion: payableReview.cartVersion,
        reviewDigest: payableReview.reviewDigest,
        idempotencyKey: randomUUID(),
      })
      expect(payableTicket.status).toBe(200)
      expect(
        (
          await confirm(
            app.origin,
            browser.cookie,
            new URL((await payableTicket.json()).browserUrl).searchParams.get('handoff')!,
          )
        ).status,
      ).toBe(303)
      const payableCart = await openCart()
      expect(payableCart.status).toBe(200)
      expect((await payableCart.json()).cart.items[0].displaySnapshot.unitPriceMinor).toBe('4500')
      const { POST: quote } = await import('@/app/(frontend)/api/commerce/proposal/route')
      const { POST: initiate } = await import(
        '@/app/(frontend)/api/commerce/checkout/initiate/route'
      )
      const { POST: webhook } = await import(
        '@/app/(frontend)/api/commerce/webhooks/[provider]/route'
      )
      const { signedLocalPaymentEvent } = await import('@/modules/commerce/local-test-checkout')
      const { runJobByIdOnce } = await import('@/modules/operations/job-runner')
      const csrf = randomUUID(),
        checkoutHeaders = {
          ...browser,
          cookie: browser.cookie + '; renegade-member-csrf=' + csrf,
          origin: app.origin,
          'x-member-csrf': csrf,
          'content-type': 'application/json',
        }
      const postCheckout = (path: string, body: unknown) =>
        new Request(app.origin + path, {
          method: 'POST',
          headers: checkoutHeaders,
          body: JSON.stringify(body),
        })
      const address = {
        name: 'Fixture Buyer',
        line1: '100 Test Street',
        city: 'Austin',
        state: 'TX',
        postalCode: '78701',
        country: 'US',
      }
      const quoteRes = await quote(
        postCheckout('/api/commerce/proposal', {
          customer: { email: buyer.email, name: 'Fixture Buyer', country: 'US' },
          shippingAddress: address,
          billingAddress: address,
          consents: { termsAccepted: true, privacyAccepted: true, marketingAccepted: false },
        }),
      )
      expect(quoteRes.status, await quoteRes.clone().text()).toBe(200)
      const proposal = (await quoteRes.json()).proposal
      const oldSecret = process.env.COMMERCE_TEST_WEBHOOK_SECRET,
        checkoutSecret = 'native-fixture-' + randomUUID()
      process.env.COMMERCE_TEST_WEBHOOK_SECRET = checkoutSecret
      try {
        const started = await initiate(
          postCheckout('/api/commerce/checkout/initiate', {
            proposalId: proposal.id,
            capabilityId: paymentCapability.id,
          }),
        )
        expect(started.status, await started.clone().text()).toBe(200)
        const checkout = await started.json(),
          attempt = await payload.findByID({
            collection: 'payment-attempts',
            id: checkout.attemptId,
            depth: 0,
            overrideAccess: true,
          })
        const payEvent = signedLocalPaymentEvent({
          attemptId: String(attempt.id),
          providerReference: String(attempt.providerReference),
          amountMinor: String(attempt.amountMinor),
          currency: attempt.currency,
          secret: checkoutSecret,
        })
        const sendPayment = () =>
          webhook(
            new Request(
              'https://fixture-hooks.example.test/api/commerce/webhooks/deterministic-test',
              {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  'x-commerce-signature': payEvent.signature,
                },
                body: payEvent.raw,
              },
            ),
            { params: Promise.resolve({ provider: 'deterministic-test' }) },
          )
        expect((await sendPayment()).ok).toBe(true)
        const inbox = (
          await payload.find({
            collection: 'payment-webhook-events',
            where: { providerEventId: { equals: 'local-test-paid:' + attempt.id } },
            limit: 1,
            depth: 0,
            overrideAccess: true,
          })
        ).docs[0]
        expect(inbox).toBeTruthy()
        const job = (
          await payload.find({
            collection: 'payload-jobs',
            where: {
              and: [
                { taskSlug: { equals: 'commerce-process-payment-event' } },
                { 'input.webhookEventId': { equals: inbox.id } },
              ],
            },
            limit: 1,
            depth: 0,
            overrideAccess: true,
          })
        ).docs[0]
        expect(job).toBeTruthy()
        expect(await runJobByIdOnce(payload, job.id)).toMatchObject({ ran: true })
        expect((await sendPayment()).ok).toBe(true)
        const actualOrders = await payload.find({
          collection: 'orders',
          where: {
            and: [
              { site: { equals: app.siteId } },
              { checkoutSession: { equals: checkout.sessionId } },
            ],
          },
          depth: 0,
          limit: 10,
          overrideAccess: true,
        })
        expect(actualOrders.docs).toHaveLength(1)
        expect(actualOrders.docs[0]).toMatchObject({ state: 'paid' })
        const landed = await payload.findByID({
          collection: 'payment-webhook-events',
          id: inbox.id,
          overrideAccess: true,
          depth: 0,
        })
        expect(landed.processingState).toBe('processed')
      } finally {
        if (oldSecret === undefined) delete process.env.COMMERCE_TEST_WEBHOOK_SECRET
        else process.env.COMMERCE_TEST_WEBHOOK_SECRET = oldSecret
      }
      // CAP49: a cryptographically signed synthetic store receipt must traverse
      // the same canonical subscription event, order and entitlement ledger.
      const { acceptFixtureStoreEvidence, fixtureStoreProvider, fixtureStoreIds } = await import(
        '@/modules/app-builder/native-store-fixture-evidence'
      )
      const { catalogProductFromDocument } = await import('@/modules/commerce/catalog')
      const { hasEntitlement } = await import('@/modules/commerce/subscription-service')
      const provider = fixtureStoreProvider('android'),
        storeProductId = 'fixture-members-' + randomUUID().slice(0, 8),
        accountToken = randomUUID(),
        originalTransactionId = randomUUID(),
        transactionId = randomUUID()
      const t0 = Date.now() - 30_000
      const baseReceipt = {
        environment: 'fixture' as const,
        platform: 'android' as const,
        packageId: app.androidId!,
        siteId: app.siteId,
        appId: app.appId,
        specRevision: app.revision,
        territory: 'US',
        storeProductId,
        accountToken,
        originalTransactionId,
        transactionId,
        eventId: randomUUID(),
        sequence: 1,
        kind: 'pending' as const,
        occurredAt: new Date(t0).toISOString(),
        currentPeriodStart: new Date(t0 - 3600_000).toISOString(),
        currentPeriodEnd: new Date(t0 + 30 * 86400_000).toISOString(),
        amountMinor: '0',
        currency: 'USD',
      }
      const keys = fixtureStoreIds(baseReceipt),
        policy = {
          resource: 'fixture-members-' + randomUUID(),
          capability: 'read',
          siteId: app.siteId,
          term: 'subscription',
        }
      const plan = await payload.create({
        collection: 'plan-revisions',
        overrideAccess: true,
        data: {
          site: app.siteId,
          planKey: 'store-fixture-' + randomUUID(),
          revision: 1,
          name: 'Fixture store membership',
          lifecycle: 'published',
          interval: 'month',
          intervalCount: 1,
          amountMinor: '4500',
          currency: 'USD',
          trialDays: 0,
          trialEligibility: 'none',
          entitlements: [policy],
          cancelPolicy: 'period_end',
          changePolicy: 'period_end',
          taxPolicy: 'provider',
          providerMappings: {
            [provider]: storeProductId,
            [fixtureStoreProvider('ios')]: storeProductId,
          },
          publishedAt: new Date(t0).toISOString(),
        },
      })
      const supporter = await payload.create({
        collection: 'supporters',
        overrideAccess: true,
        data: {
          site: app.siteId,
          member: buyer.id,
          displayName: 'Fixture store supporter',
          visibilityPreference: 'private',
        },
      })
      const sub = await payload.create({
        collection: 'subscriptions',
        overrideAccess: true,
        data: {
          site: app.siteId,
          owner: buyer.id,
          supporter: supporter.id,
          planRevision: plan.id,
          planSnapshot: { ...plan, id: plan.id },
          providerKey: provider,
          providerCustomerReference: 'fixture-account:' + keys.account,
          providerSubscriptionReference: 'fixture-sub:' + keys.original,
          state: 'incomplete',
          source: 'provider',
          currentPeriodStart: baseReceipt.currentPeriodStart,
          currentPeriodEnd: baseReceipt.currentPeriodEnd,
          version: 1,
          cancelAtPeriodEnd: false,
        },
      })
      const offer = catalogProductFromDocument(digital as unknown as Record<string, unknown>)
        .offers[0]
      const mapping = randomUUID(),
        link = randomUUID()
      await db.query(
        `INSERT INTO app_builder_store_fixture_mappings(id,site_id,app_id,spec_revision,platform,package_id,environment,territory,store_product_id,product_id,offer_id,offer_version,plan_revision_id,merchant_id) VALUES($1,$2,$3,$4,'android',$5,'fixture','US',$6,$7,$8,$9,$10,$11)`,
        [
          mapping,
          app.siteId,
          app.appId,
          app.revision,
          app.androidId,
          storeProductId,
          digital.id,
          offer.id,
          offer.version,
          plan.id,
          merchant.id,
        ],
      )
      await db.query(
        `INSERT INTO app_builder_store_fixture_links(id,mapping_id,provider_key,original_digest,account_digest,member_id,subscription_id) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [link, mapping, provider, keys.original, keys.account, buyer.id, sub.id],
      )
      const keyPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      const signed = (value: unknown) => {
        const raw = JSON.stringify(value)
        return {
          raw,
          signature: sign('sha256', Buffer.from(raw), {
            key: keyPair.privateKey,
            dsaEncoding: 'ieee-p1363',
          }).toString('base64url'),
        }
      }
      const send = (value: unknown) => {
        const s = signed(value)
        return acceptFixtureStoreEvidence(payload, keyPair.publicKey, s.raw, s.signature)
      }
      const makeEvent = (
        sequence: number,
        kind: string,
        overrides: Record<string, unknown> = {},
      ) => ({
        ...baseReceipt,
        eventId: randomUUID(),
        sequence,
        kind,
        occurredAt: new Date(t0 + sequence * 1000).toISOString(),
        amountMinor: ['paid', 'restored', 'refunded'].includes(kind) ? '4500' : '0',
        ...overrides,
      })
      const entitled = () =>
        hasEntitlement(payload, {
          subjectId: String(buyer.id),
          siteId: app.siteId,
          resource: policy.resource,
          capability: 'read',
        })
      const getSub = () =>
        payload.findByID({
          collection: 'subscriptions',
          id: sub.id,
          overrideAccess: true,
          depth: 0,
        })
      const getOrders = () =>
        payload.find({
          collection: 'orders',
          where: {
            and: [{ site: { equals: app.siteId } }, { orderNumber: { contains: 'SUB-' + sub.id } }],
          },
          overrideAccess: true,
          depth: 0,
          limit: 20,
        })
      const editorial = await import('@/modules/editorial/persistence')
      const pubs = await payload.find({
        collection: 'publications',
        where: { site: { equals: app.siteId } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
      const articleSlug = 'store-entitlement-' + randomUUID().slice(0, 8),
        articlePath = '/articles/' + articleSlug
      const article = await editorial.createEditorialArticle(payload, {
        siteId: app.siteId,
        publicationId: String(pubs.docs[0].id),
        title: 'Fixture premium article',
        slug: articleSlug,
        canonicalPath: articlePath,
        summary: 'Synthetic store entitlement',
        actor: { id: 'fixture-author', role: 'author' },
        sourceMarkdown: '# Premium fixture\n\nVerified store membership body.',
      })
      const articleId = String(article.article.id),
        pubKey = randomUUID()
      await editorial.requestEditorialReview(payload, {
        articleId,
        actor: { id: 'fixture-author', role: 'author' },
      })
      await editorial.decideEditorialReview(payload, {
        articleId,
        actor: { id: 'fixture-editor', role: 'editor' },
        approved: true,
      })
      await editorial.scheduleEditorialPublication(payload, {
        articleId,
        actor: { id: 'fixture-publisher', role: 'publisher' },
        scheduledFor: '2026-01-01T00:00:00.000Z',
        timeZone: 'UTC',
        idempotencyKey: pubKey,
      })
      expect(
        await editorial.publishScheduledArticle(payload, {
          articleId,
          actor: { id: 'fixture-publisher', role: 'publisher' },
          idempotencyKey: pubKey,
          now: '2026-01-01T00:01:00.000Z',
        }),
      ).toBe(true)
      await payload.update({
        collection: 'content',
        id: String(article.content.id),
        data: { requiredEntitlement: { resource: policy.resource, capability: 'read' } },
        overrideAccess: true,
      })
      const articleRead = () =>
        GET(
          new Request(base + 'protected-article?path=' + encodeURIComponent(articlePath), {
            headers: {
              host: new URL(app.origin).host,
              authorization: 'Bearer ' + tokens!.accessToken,
            },
          }),
          ctx('protected-article'),
        )
      expect(await entitled()).toBe(false)
      expect((await articleRead()).status).toBe(404)
      expect((await send(baseReceipt)).status).toBe(202)
      expect(await entitled()).toBe(false)
      expect((await getOrders()).totalDocs).toBe(0)
      const paid = makeEvent(3, 'paid'),
        validPaid = signed(paid)
      expect(
        (
          await acceptFixtureStoreEvidence(
            payload,
            keyPair.publicKey,
            validPaid.raw,
            'x'.repeat(86),
          )
        ).status,
      ).toBe(401)
      expect((await send({ ...paid, accountToken: 'different-account' })).status).toBe(404)
      expect((await send({ ...paid, packageId: app.androidId + '.foreign' })).status).toBe(404)
      expect((await send({ ...paid, territory: 'DE' })).status).toBe(404)
      expect((await send({ ...paid, platform: 'ios' })).status).toBe(404)
      expect((await send({ ...paid, amountMinor: '1' })).status).toBe(409)
      expect((await send(paid)).status).toBe(202)
      expect(await entitled()).toBe(true)
      expect((await getSub()).state).toBe('active')
      const protectedArticle = await articleRead()
      expect(protectedArticle.status).toBe(200)
      expect(JSON.stringify(await protectedArticle.json())).toContain(
        'Verified store membership body.',
      )
      const orders = await getOrders()
      expect(orders.totalDocs).toBe(1)
      expect(orders.docs[0]).toMatchObject({
        state: 'paid',
        receipt: { amountMinor: '4500', currency: 'USD' },
      })
      expect((await send(paid)).status).toBe(200)
      expect((await getOrders()).totalDocs).toBe(1)
      expect((await send({ ...paid, occurredAt: new Date(t0 + 3500).toISOString() })).status).toBe(
        409,
      )
      expect((await send(makeEvent(4, 'restored'))).status).toBe(202)
      expect((await getOrders()).totalDocs).toBe(1)
      expect((await send(makeEvent(5, 'grace'))).status).toBe(202)
      expect((await getSub()).state).toBe('grace')
      expect(await entitled()).toBe(true)
      expect((await send(makeEvent(6, 'cancel-scheduled'))).status).toBe(202)
      expect((await getSub()).state).toBe('cancel_at_period_end')
      expect(await entitled()).toBe(true)
      const toggleCommerce = async (enabled: boolean) => {
        const current = await payload.findGlobal({
          slug: 'site-settings',
          depth: 0,
          overrideAccess: true,
        })
        await payload.updateGlobal({
          slug: 'site-settings',
          overrideAccess: true,
          data: {
            adminExperience: {
              ...current.adminExperience,
              optionalCapabilities: {
                ...current.adminExperience?.optionalCapabilities,
                commerceCheckout: enabled,
              },
            },
          },
        })
      }
      await toggleCommerce(false)
      const closedCaps = await (await caps()).json()
      expect(closedCaps.features).toContainEqual({
        key: 'store',
        enabled: false,
        reason: 'configuration-required',
      })
      expect(closedCaps.storefront).toMatchObject({
        physicalCartReview: false,
        digitalPurchases: false,
      })
      expect(await (await read()).json()).toMatchObject({
        state: 'unavailable',
        reason: 'disabled',
      })
      await payload.update({
        collection: 'merchant-connections',
        id: merchant.id,
        overrideAccess: true,
        data: { status: 'disabled' },
      })
      expect((await send(makeEvent(8, 'refunded'))).status).toBe(202)
      expect((await getSub()).state).toBe('paused')
      expect(await entitled()).toBe(false)
      expect((await articleRead()).status).toBe(404)
      expect((await send(makeEvent(7, 'paid', { eventId: randomUUID() }))).status).toBe(202)
      expect((await getSub()).state).toBe('paused')
      expect((await send(makeEvent(9, 'restored'))).status).toBe(409)
      expect(await entitled()).toBe(false)
      expect((await send(makeEvent(10, 'paid', { transactionId: randomUUID() }))).status).toBe(202)
      expect(await entitled()).toBe(true)
      expect((await getOrders()).totalDocs).toBe(2)
      expect((await send(makeEvent(11, 'canceled'))).status).toBe(202)
      expect(await entitled()).toBe(false)
      expect((await getSub()).state).toBe('canceled')
      await toggleCommerce(true)
      await payload.update({
        collection: 'merchant-connections',
        id: merchant.id,
        overrideAccess: true,
        data: { status: 'active' },
      })
      const receipts = await db.query(
        'SELECT kind,disposition,evidence_digest FROM app_builder_store_fixture_receipts WHERE link_id=$1 ORDER BY sequence',
        [link],
      )
      expect(receipts.rows).toHaveLength(9)
      expect(receipts.rows[0]).toMatchObject({ kind: 'pending', disposition: 'pending' })
      expect(JSON.stringify(receipts.rows)).not.toContain(accountToken)
      // A separate iOS synthetic installation shares canonical commerce but not provider transaction identity.
      const iosReceipt = {
        ...baseReceipt,
        platform: 'ios' as const,
        packageId: app.iosId!,
        originalTransactionId: randomUUID(),
        transactionId: randomUUID(),
        eventId: randomUUID(),
        accountToken: randomUUID(),
        sequence: 1,
        kind: 'paid' as const,
        amountMinor: '4500',
      }
      const iosKeys = fixtureStoreIds(iosReceipt),
        iosProvider = fixtureStoreProvider('ios'),
        iosMap = randomUUID(),
        iosLink = randomUUID()
      const iosSub = await payload.create({
        collection: 'subscriptions',
        overrideAccess: true,
        data: {
          site: app.siteId,
          owner: buyer.id,
          supporter: supporter.id,
          planRevision: plan.id,
          planSnapshot: { ...plan, id: plan.id },
          providerKey: iosProvider,
          providerCustomerReference: 'fixture-account:' + iosKeys.account,
          providerSubscriptionReference: 'fixture-sub:' + iosKeys.original,
          state: 'incomplete',
          source: 'provider',
          currentPeriodStart: iosReceipt.currentPeriodStart,
          currentPeriodEnd: iosReceipt.currentPeriodEnd,
          version: 1,
          cancelAtPeriodEnd: false,
        },
      })
      await db.query(
        `INSERT INTO app_builder_store_fixture_mappings(id,site_id,app_id,spec_revision,platform,package_id,environment,territory,store_product_id,product_id,offer_id,offer_version,plan_revision_id,merchant_id) VALUES($1,$2,$3,$4,'ios',$5,'fixture','US',$6,$7,$8,$9,$10,$11)`,
        [
          iosMap,
          app.siteId,
          app.appId,
          app.revision,
          app.iosId,
          storeProductId,
          digital.id,
          offer.id,
          offer.version,
          plan.id,
          merchant.id,
        ],
      )
      await db.query(
        `INSERT INTO app_builder_store_fixture_links(id,mapping_id,provider_key,original_digest,account_digest,member_id,subscription_id) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [iosLink, iosMap, iosProvider, iosKeys.original, iosKeys.account, buyer.id, iosSub.id],
      )
      expect((await send({ ...iosReceipt, platform: 'android' })).status).toBe(404)
      expect((await send(iosReceipt)).status).toBe(202)
      expect(await entitled()).toBe(true)
      expect((await articleRead()).status).toBe(200)
      expect((await send(iosReceipt)).status).toBe(200)
      const revisedApp = AppSpecSchema.parse({
        ...app,
        revision: 2,
        features: app.features.filter((f) => f !== 'store'),
        navigation: app.navigation.filter((f) => f !== 'store'),
        versionCode: 2,
      })
      const revisedDigest = createHash('sha256').update(canonicalAppJSON(revisedApp)).digest('hex')
      await db.query(
        'INSERT INTO app_builder_revisions(site_id,app_id,revision,spec,spec_digest,request_digest,idempotency_key,actor_id) VALUES($1,$2,2,$3,$4,$4,$5,$6)',
        [app.siteId, app.appId, JSON.stringify(revisedApp), revisedDigest, randomUUID(), buyer.id],
      )
      await db.query(
        'UPDATE app_builder_apps SET latest_revision=2,version_code=2 WHERE site_id=$1 AND app_id=$2',
        [app.siteId, app.appId],
      )
      expect(
        (
          await send({
            ...iosReceipt,
            eventId: randomUUID(),
            sequence: 2,
            kind: 'refunded',
            occurredAt: new Date(t0 + 1000).toISOString(),
          })
        ).status,
      ).toBe(202)
      expect(await entitled()).toBe(false)
      expect((await articleRead()).status).toBe(404)
      await payload.update({
        collection: 'member-sessions',
        id: session.id,
        overrideAccess: true,
        data: { revokedAt: new Date().toISOString() },
      })
      expect((await read()).status).toBe(404)
    } finally {
      await payload.updateGlobal({
        slug: 'site-settings',
        overrideAccess: true,
        data: { canonicalOriginsBySite: oldOrigins, adminExperience: settings.adminExperience },
      })
    }
  })
  it('discovers only exact verified host; consents with real member session; rejects CSRF, replay and revoked web session', async () => {
    const { GET, POST } = await import(
      '../../src/app/(frontend)/api/native/v1/[audience]/[appId]/[action]/route'
    )
    const { digest } = await import('@/modules/identity/member-identity')
    const settings = await payload.findGlobal({
      slug: 'site-settings',
      depth: 0,
      overrideAccess: true,
    })
    const oldOrigins = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
    await payload.updateGlobal({
      slug: 'site-settings',
      data: {
        canonicalOriginsBySite: {
          ...oldOrigins,
          [spec.siteId]: spec.origin,
          [other.siteId]: other.origin,
        },
      },
      overrideAccess: true,
    })
    const proof = createHash('sha256').update('fixture-only').digest('hex')
    await db.query(
      'INSERT INTO app_builder_domain_proofs(site_id,origin,challenge_hash,challenge_expires,verified_until) VALUES($1,$2,$3,$4,$4)',
      [spec.siteId, spec.origin, proof, new Date(Date.now() + 60 * 60_000)],
    )
    const member = await payload.create({
      collection: 'members',
      data: {
        displayName: 'Native fixture',
        email: 'native-' + randomUUID() + '@example.test',
        status: 'active',
      },
      overrideAccess: true,
    })
    const role = await payload.create({
      collection: 'member-site-roles',
      data: { site: spec.siteId, member: member.id, role: 'member' },
      overrideAccess: true,
    })
    const cookie = randomUUID()
    const session = await payload.create({
      collection: 'member-sessions',
      data: {
        member: member.id,
        tokenHash: digest(cookie),
        createdFrom: 'passkey',
        expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      },
      overrideAccess: true,
    })
    const base = '/api/native/v1/reader/' + spec.appId + '/'
    const context = (action: string, appId = spec.appId) => ({
      params: Promise.resolve({ audience: 'reader', appId, action }),
    })
    const req = (
      action: string,
      method = 'GET',
      body?: unknown,
      extra: Record<string, string> = {},
    ) =>
      new Request(spec.origin + base + action, {
        method,
        headers: {
          host: new URL(spec.origin).host,
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
          ...extra,
        },
        ...(body !== undefined
          ? { body: typeof body === 'string' ? body : JSON.stringify(body) }
          : {}),
      })
    const browserHeaders = {
      cookie: 'renegade-member=' + cookie,
      'content-type': 'application/x-www-form-urlencoded',
      origin: spec.origin,
    }
    try {
      expect((await GET(req('capabilities'), context('capabilities'))).status).toBe(200)
      expect(
        (
          await GET(
            req('capabilities', 'GET', undefined, { host: 'wrong.example.test' }),
            context('capabilities'),
          )
        ).status,
      ).toBe(404)
      expect((await GET(req('capabilities'), context('capabilities', other.appId))).status).toBe(
        404,
      )
      const contentIds: string[] = []
      for (const [siteId, visibility, label] of [
        [spec.siteId, 'public', 'visible'],
        [spec.siteId, 'private', 'hidden'],
        [other.siteId, 'public', 'foreign'],
      ] as const) {
        const row = await payload.create({
          collection: 'content',
          data: {
            site: siteId,
            contentType: 'article',
            title: 'Native ' + label,
            slug: 'native-' + label + '-' + randomUUID().slice(0, 8),
            status: 'published',
            visibility,
            publishedAt: new Date(Date.now() - 60_000).toISOString(),
            body: { root: { ...fixtureRichText().root, direction: null, format: '', indent: 0 } },
          },
          overrideAccess: true,
        } as never)
        contentIds.push(String(row.id))
      }
      const listing = await GET(req('articles'), context('articles'))
      expect(listing.status).toBe(200)
      const articleIds = (await listing.json()).articles.map(
        (article: { resourceId: string }) => article.resourceId,
      )
      expect(articleIds).toContain(contentIds[0])
      expect(articleIds).not.toContain(contentIds[1])
      expect(articleIds).not.toContain(contentIds[2])
      const detail = await GET(req('article?id=' + contentIds[0]), context('article'))
      expect(detail.status).toBe(200)
      const etag = detail.headers.get('etag')
      expect(etag).toMatch(/^"[a-f0-9]{64}"$/)
      const published = await detail.json()
      expect(published.resourceId).toBe(contentIds[0])
      expect(published.blocks.length).toBeGreaterThan(0)
      expect(
        (await GET(req('article?path=' + encodeURIComponent(published.path)), context('article')))
          .status,
      ).toBe(200)
      expect((await GET(req('article?id=' + contentIds[1]), context('article'))).status).toBe(404)
      expect((await GET(req('article?id=' + contentIds[2]), context('article'))).status).toBe(404)
      expect(
        (await GET(req('article?id=' + contentIds[0] + '&preview=true'), context('article')))
          .status,
      ).toBe(400)
      expect(
        (
          await GET(
            req('article?id=' + contentIds[0], 'GET', undefined, { 'if-none-match': etag! }),
            context('article'),
          )
        ).status,
      ).toBe(304)
      // Live visibility denial takes priority over an old ETag/tombstone.
      await payload.update({
        collection: 'content',
        id: contentIds[0],
        data: { visibility: 'private' },
        overrideAccess: true,
      })
      expect(
        (
          await GET(
            req('article?id=' + contentIds[0], 'GET', undefined, { 'if-none-match': etag! }),
            context('article'),
          )
        ).status,
      ).toBe(404)

      // Canonical editorial workflow: publish revision A, save a newer draft,
      // and prove the native detail never returns the draft body.
      const editorial = await import('@/modules/editorial/persistence')
      const { importMarkdownToRichText } = await import('@/modules/editorial/markdown')
      const pubs = await payload.find({
        collection: 'publications',
        where: { site: { equals: spec.siteId } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
      const slug = 'native-editorial-' + randomUUID().slice(0, 8)
      const created = await editorial.createEditorialArticle(payload, {
        siteId: spec.siteId,
        publicationId: String(pubs.docs[0].id),
        title: 'Native editorial proof',
        slug,
        canonicalPath: '/articles/' + slug,
        summary: 'Published revision fixture',
        actor: { id: 'native-author', role: 'author' },
        sourceMarkdown: '# First published\n\nPublic immutable body.',
      })
      const editorialId = String(created.article.id)
      await editorial.requestEditorialReview(payload, {
        articleId: editorialId,
        actor: { id: 'native-author', role: 'author' },
      })
      await editorial.decideEditorialReview(payload, {
        articleId: editorialId,
        actor: { id: 'native-editor', role: 'editor' },
        approved: true,
      })
      const publishKey = randomUUID()
      await editorial.scheduleEditorialPublication(payload, {
        articleId: editorialId,
        actor: { id: 'native-publisher', role: 'publisher' },
        scheduledFor: '2026-01-01T00:00:00.000Z',
        timeZone: 'UTC',
        idempotencyKey: publishKey,
      })
      expect(
        await editorial.publishScheduledArticle(payload, {
          articleId: editorialId,
          actor: { id: 'native-publisher', role: 'publisher' },
          idempotencyKey: publishKey,
          now: '2026-01-01T00:01:00.000Z',
        }),
      ).toBe(true)
      const publishedBundle = await editorial.loadBundleByArticleId(payload, editorialId)
      const currentRevision = publishedBundle.article.currentRevision
      const baseRevisionId =
        typeof currentRevision === 'string'
          ? currentRevision
          : String((currentRevision as { id: unknown }).id)
      const publishedId = String(created.content.id)
      const first = await GET(req('article?id=' + publishedId), context('article'))
      expect(first.status).toBe(200)
      expect(JSON.stringify(await first.json())).toContain('Public immutable body.')
      await editorial.saveEditorialDraft(payload, {
        articleId: editorialId,
        actor: { id: 'native-author', role: 'author' },
        document: importMarkdownToRichText('# New draft\n\nNever show this draft body.').document,
        baseRevisionId,
        mutationId: randomUUID(),
      })
      const afterDraft = await GET(req('article?id=' + publishedId), context('article'))
      expect(afterDraft.status).toBe(200)
      const visibleBody = JSON.stringify(await afterDraft.json())
      expect(visibleBody).toContain('Public immutable body.')
      expect(visibleBody).not.toContain('Never show this draft body.')
      const search = await GET(
        req('search?q=' + encodeURIComponent('Native editorial')),
        context('search'),
      )
      expect(search.status).toBe(200)
      expect((await search.json()).items).toContainEqual(
        expect.objectContaining({ resourceId: publishedId }),
      )
      const draftSearch = await GET(
        req('search?q=' + encodeURIComponent('Never show this draft body')),
        context('search'),
      )
      expect(draftSearch.status).toBe(200)
      expect((await draftSearch.json()).items).not.toContainEqual(
        expect.objectContaining({ resourceId: publishedId }),
      )

      const response = await POST(req('authorize', 'POST', input()), context('authorize'))
      expect(response.status).toBe(201)
      const url = new URL((await response.json()).browserUrl)
      const id = url.searchParams.get('request')!
      const anonymous = await GET(req('consent?request=' + id), context('consent'))
      expect(await anonymous.text()).toContain('Sign in')
      expect(
        (
          await GET(
            req('consent?request=' + id, 'GET', undefined, { cookie: browserHeaders.cookie }),
            context('consent'),
          )
        ).status,
      ).toBe(200)
      const form = 'request=' + id
      expect(
        (
          await POST(
            req('confirm', 'POST', form, { ...browserHeaders, origin: other.origin }),
            context('confirm'),
          )
        ).status,
      ).toBe(404)
      const approved = await POST(req('confirm', 'POST', form, browserHeaders), context('confirm'))
      expect(approved.status).toBe(303)
      expect(approved.headers.get('cache-control')).toContain('no-store')
      const callback = new URL(approved.headers.get('location')!)
      expect(callback.searchParams.get('state')).toBe(state)
      expect(callback.searchParams.has('accessToken')).toBe(false)
      const code = callback.searchParams.get('code')!
      expect(
        (await POST(req('confirm', 'POST', form, browserHeaders), context('confirm'))).status,
      ).toBe(404)
      const exchange = { code, verifier, state, returnUri: input().returnUri }
      const response2 = await POST(req('exchange', 'POST', exchange), context('exchange'))
      expect(response2.status).toBe(200)
      const credentials = await response2.json()
      expect((await POST(req('exchange', 'POST', exchange), context('exchange'))).status).toBe(404)
      const auth = { authorization: 'Bearer ' + credentials.accessToken }
      expect((await GET(req('session', 'GET', undefined, auth), context('session'))).status).toBe(
        200,
      )
      const entitlementPolicy = {
        resource: 'publication:' + String(pubs.docs[0].id),
        capability: 'read',
      }
      await payload.update({
        collection: 'content',
        id: publishedId,
        data: { requiredEntitlement: entitlementPolicy },
        overrideAccess: true,
      })
      const protectedPath = 'protected-article?path=' + encodeURIComponent('/articles/' + slug)
      const protectedGet = (headers: Record<string, string> = auth) =>
        GET(req(protectedPath, 'GET', undefined, headers), context('protected-article'))
      expect((await protectedGet({})).status).toBe(404)
      expect((await protectedGet()).status).toBe(404)
      expect((await GET(req('article?id=' + publishedId), context('article'))).status).toBe(404)
      const gatedList = await GET(req('articles'), context('articles'))
      expect((await gatedList.json()).articles).not.toContainEqual(
        expect.objectContaining({ resourceId: publishedId }),
      )
      const gatedSearch = await GET(
        req('search?q=' + encodeURIComponent('Native editorial')),
        context('search'),
      )
      expect((await gatedSearch.json()).items).not.toContainEqual(
        expect.objectContaining({ resourceId: publishedId }),
      )

      const supporter = await payload.create({
        collection: 'supporters',
        data: {
          site: spec.siteId,
          member: member.id,
          displayName: 'Native fixture supporter',
          visibilityPreference: 'private',
        },
        overrideAccess: true,
      })
      const grant = await payload.create({
        collection: 'entitlements',
        data: {
          site: spec.siteId,
          supporter: supporter.id,
          entitlement: entitlementPolicy.resource + '.read',
          source: 'native-fixture',
          startsAt: new Date(Date.now() - 3600000).toISOString(),
          ...entitlementPolicy,
          grantKey: randomUUID(),
        },
        overrideAccess: true,
      })
      try {
        const allowed = await protectedGet({ ...auth, 'if-none-match': '"previous-public"' })
        expect(allowed.status).toBe(200)
        expect(allowed.headers.get('cache-control')).toContain('no-store')
        expect(allowed.headers.get('etag')).toBeNull()
        const gatedBody = await allowed.json()
        expect(gatedBody).toMatchObject({
          offlineAllowed: false,
          visibility: 'entitlement-restricted',
        })
        expect(JSON.stringify(gatedBody)).toContain('Public immutable body.')
        expect(JSON.stringify(gatedBody)).not.toContain('Never show this draft body.')
        const { ReaderArticleSchema, ReaderProtectedArticleSchema } = await import(
          '@/modules/app-builder/reader-contract'
        )
        expect(ReaderProtectedArticleSchema.safeParse(gatedBody).success).toBe(true)
        expect(ReaderArticleSchema.safeParse(gatedBody).success).toBe(false)

        expect((await protectedGet({ ...auth, host: new URL(other.origin).host })).status).toBe(404)
        await payload.update({
          collection: 'entitlements',
          id: grant.id,
          data: { endsAt: new Date(Date.now() - 1000).toISOString() },
          overrideAccess: true,
        })
        expect((await protectedGet()).status).toBe(404)
        await payload.update({
          collection: 'entitlements',
          id: grant.id,
          data: { endsAt: null, revokedAt: new Date().toISOString() },
          overrideAccess: true,
        })
        expect((await protectedGet()).status).toBe(404)
      } finally {
        await payload.delete({ collection: 'entitlements', id: grant.id, overrideAccess: true })
        await payload.delete({ collection: 'supporters', id: supporter.id, overrideAccess: true })
        await payload.update({
          collection: 'content',
          id: publishedId,
          data: { requiredEntitlement: null },
          overrideAccess: true,
        })
      }
      const profile = await payload.create({
        collection: 'profiles',
        data: {
          member: member.id,
          handle: 'native-' + randomUUID().slice(0, 12),
          displayName: 'Native profile',
          visibility: 'private',
          bio: 'Private self bio',
          preferences: { privateFixture: 'never serialized' },
        },
        overrideAccess: true,
      })
      try {
        expect((await GET(req('profile'), context('profile'))).status).toBe(404)
        expect(
          (
            await GET(
              req('profile', 'GET', undefined, { cookie: browserHeaders.cookie }),
              context('profile'),
            )
          ).status,
        ).toBe(404)
        const current = await GET(req('profile', 'GET', undefined, auth), context('profile'))
        expect(current.status).toBe(200)
        expect(current.headers.get('cache-control')).toContain('no-store')
        const self = await current.json()
        expect(self).toMatchObject({
          scope: 'installation-profile',
          profileId: profile.id,
          bio: 'Private self bio',
          visibility: 'private',
        })
        expect(JSON.stringify(self)).not.toContain('never serialized')
        expect(
          (
            await GET(
              req('profile?memberId=' + actor.actorId, 'GET', undefined, auth),
              context('profile'),
            )
          ).status,
        ).toBe(400)
        expect(
          (
            await GET(
              req('profile', 'GET', undefined, { ...auth, host: new URL(other.origin).host }),
              context('profile', other.appId),
            )
          ).status,
        ).toBe(404)
        const mutation = {
          idempotencyKey: randomUUID(),
          expectedRevision: self.revision,
          changes: { displayName: 'Native changed' },
        }
        const update = (body: unknown) =>
          POST(req('profile', 'POST', body, auth), context('profile'))
        expect((await update({ ...mutation, changes: { memberId: actor.actorId } })).status).toBe(
          400,
        )
        const contender = {
          ...mutation,
          idempotencyKey: randomUUID(),
          changes: { displayName: 'Competing edit' },
        }
        const contenders = [mutation, contender]
        const race = await Promise.all(contenders.map(update))
        expect(race.map((r) => r.status).sort()).toEqual([200, 409])
        const winningIndex = race.findIndex((r) => r.status === 200)
        const winning = contenders[winningIndex]
        const receipt = await race[winningIndex].json()
        const retry = await update(winning)
        expect(retry.status).toBe(200)
        expect(await retry.json()).toMatchObject({ revision: receipt.revision, replayed: true })
        expect(
          (await update({ ...winning, changes: { displayName: 'Changed replay' } })).status,
        ).toBe(409)
        expect((await update({ ...mutation, idempotencyKey: randomUUID() })).status).toBe(409)
        const final = await GET(req('profile', 'GET', undefined, auth), context('profile'))
        expect((await final.json()).displayName).toBe(
          winningIndex === 0 ? 'Native changed' : 'Competing edit',
        )
      } finally {
        await payload.delete({ collection: 'profiles', id: profile.id, overrideAccess: true })
      }
      if (process.env.APP_PRO_NATIVE_LOAD_FILE) {
        // Actual authenticated native route handlers on disposable PostgreSQL;
        // no transport, proxy, production traffic or reference VPS claim.
        const latencies: number[] = []
        const started = performance.now(),
          cpu = process.cpuUsage()
        let rss = process.memoryUsage().rss
        await Promise.all(
          Array.from({ length: 10 }, async () => {
            for (let i = 0; i < 100; i++) {
              const start = performance.now()
              const result = await GET(req('session', 'GET', undefined, auth), context('session'))
              expect(result.status).toBe(200)
              latencies.push(performance.now() - start)
              rss = Math.max(rss, process.memoryUsage().rss)
            }
          }),
        )
        latencies.sort((a, b) => a - b)
        const receipt = {
          reads: latencies.length,
          concurrency: 10,
          scope: 'real native route handler, disposable PostgreSQL',
          p95Ms: latencies[949],
          elapsedMs: performance.now() - started,
          cpu: process.cpuUsage(cpu),
          peakObservedRssBytes: rss,
        }
        writeFileSync(process.env.APP_PRO_NATIVE_LOAD_FILE, JSON.stringify(receipt, null, 2) + '\n')
        expect(receipt.p95Ms).toBeLessThan(1000)
      }
      const listed = await GET(
        req('devices', 'GET', undefined, { cookie: browserHeaders.cookie }),
        context('devices'),
      )
      expect(listed.status).toBe(200)
      const devices = await listed.json()
      expect(devices.devices).toContainEqual(
        expect.objectContaining({ deviceId: credentials.deviceId, revoked: false }),
      )
      expect(JSON.stringify(devices)).not.toContain(credentials.accessToken)
      expect(
        (
          await POST(
            req(
              'revoke-device',
              'POST',
              { deviceId: credentials.deviceId },
              { cookie: browserHeaders.cookie, origin: other.origin },
            ),
            context('revoke-device'),
          )
        ).status,
      ).toBe(404)
      await payload.update({
        collection: 'member-sessions',
        id: session.id,
        data: { revokedAt: new Date().toISOString() },
        overrideAccess: true,
      })
      expect((await GET(req('session', 'GET', undefined, auth), context('session'))).status).toBe(
        404,
      )
      expect(
        (
          await POST(
            req('refresh', 'POST', { refreshToken: credentials.refreshToken }),
            context('refresh'),
          )
        ).status,
      ).toBe(404)
    } finally {
      await payload.updateGlobal({
        slug: 'site-settings',
        data: { canonicalOriginsBySite: oldOrigins },
        overrideAccess: true,
      })
      await db.query('DELETE FROM app_builder_domain_proofs WHERE site_id=$1', [spec.siteId])
      await payload.delete({ collection: 'member-sessions', id: session.id, overrideAccess: true })
      await payload.delete({ collection: 'member-site-roles', id: role.id, overrideAccess: true })
      await payload.delete({ collection: 'members', id: member.id, overrideAccess: true })
    }
  })
  it('lists only public same-site podcast audio and serves a bounded byte range through canonical media', async () => {
    // Separate synthetic tenant preserves the production per-site write throttle.
    spec = await make('p' + randomUUID().replaceAll('-', '').slice(0, 10))
    const { GET, POST } = await import(
      '../../src/app/(frontend)/api/native/v1/[audience]/[appId]/[action]/route'
    )
    const { GET: mediaGet, HEAD: mediaHead } = await import(
      '../../src/app/(frontend)/media/[id]/route'
    )
    const { mediaStorage } = await import('@/modules/media/storage')
    const { loadConfig } = await import('@/modules/core/config')
    const { recordEpisodeApproval, publishEpisode } = await import(
      '@/modules/podcast-studio/production'
    )
    const settings = await payload.findGlobal({
      slug: 'site-settings',
      depth: 0,
      overrideAccess: true,
    })
    const oldOrigins = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: { ...oldOrigins, [spec.siteId]: spec.origin } },
      overrideAccess: true,
    })
    await db.query(
      'INSERT INTO app_builder_domain_proofs(site_id,origin,challenge_hash,challenge_expires,verified_until) VALUES($1,$2,$3,$4,$4)',
      [spec.siteId, spec.origin, 'a'.repeat(64), new Date(Date.now() + 3600_000)],
    )
    const storage = mediaStorage(loadConfig())
    const createdKeys: string[] = []
    const fixture = async (siteId: string, visibility: 'public' | 'members', label: number) => {
      const bytes = Buffer.alloc(44 + 1600)
      bytes.write('RIFF', 0)
      bytes.writeUInt32LE(bytes.length - 8, 4)
      bytes.write('WAVEfmt ', 8)
      bytes.writeUInt32LE(16, 16)
      bytes.writeUInt16LE(1, 20)
      bytes.writeUInt16LE(1, 22)
      bytes.writeUInt32LE(8000, 24)
      bytes.writeUInt32LE(16000, 28)
      bytes.writeUInt16LE(2, 32)
      bytes.writeUInt16LE(16, 34)
      bytes.write('data', 36)
      bytes.writeUInt32LE(1600, 40)
      bytes.writeInt16LE(label, 44)
      const key = siteId + '/' + randomUUID() + '.wav'
      createdKeys.push(key)
      await storage.put(key, bytes, 'audio/wav')
      const checksum =
        'sha256:' +
        createHash('sha256').update(bytes).digest('hex') +
        ':' +
        randomUUID().slice(0, 8)
      const blob = await payload.create({
        collection: 'media-blobs',
        data: {
          site: siteId,
          storageKey: key,
          storageProvider: 'local',
          mimeType: 'audio/wav',
          sizeBytes: bytes.length,
          checksum,
          state: 'ready',
        },
        overrideAccess: true,
      })
      const asset = await payload.create({
        collection: 'media-assets',
        data: {
          site: siteId,
          title: 'Native sample ' + label,
          kind: 'audio',
          storageProvider: 'local',
          originalBlob: blob.id,
          storageLocation: key,
          mimeType: 'audio/wav',
          sizeBytes: bytes.length,
          checksum,
          durationSeconds: 1,
          publicPolicy: visibility === 'public' ? 'published-use' : 'private',
        },
        overrideAccess: true,
      } as never)
      const show = await payload.create({
        collection: 'podcast-shows',
        data: {
          site: siteId,
          title: 'Native show ' + label,
          slug: 'native-show-' + randomUUID().slice(0, 8),
          description: 'Synthetic silence fixture',
          rssEnabled: true,
          feedVisibility: visibility,
          status: 'published',
          publishedAt: new Date(Date.now() - 3600_000).toISOString(),
        },
        overrideAccess: true,
      } as never)
      const ep = await payload.create({
        collection: 'podcast-episodes',
        data: {
          site: siteId,
          show: show.id,
          title: 'Native episode ' + label,
          slug: 'native-ep-' + randomUUID().slice(0, 8),
          audio: asset.id,
          enclosureBytes: bytes.length,
          enclosureMimeType: 'audio/wav',
          status: 'draft',
          productionState: 'review',
          membersOnly: visibility === 'members',
        },
        overrideAccess: true,
      } as never)
      await recordEpisodeApproval(payload as never, {
        episodeId: String(ep.id),
        approver: 'native-fixture',
        decision: 'approved',
      })
      await publishEpisode(payload as never, String(ep.id), {})
      return { id: String(ep.id), showId: String(show.id), assetId: String(asset.id), bytes }
    }
    try {
      const visible = await fixture(spec.siteId, 'public', 1),
        privateEp = await fixture(spec.siteId, 'members', 2),
        foreign = await fixture(other.siteId, 'public', 3)
      const host = new URL(spec.origin).host
      const response = await GET(
        new Request(spec.origin + '/api/native/v1/reader/' + spec.appId + '/podcasts', {
          headers: { host },
        }),
        { params: Promise.resolve({ audience: 'reader', appId: spec.appId, action: 'podcasts' }) },
      )
      expect(response.status).toBe(200)
      const items = await response.json()
      expect(items.some((item: { resourceId: string }) => item.resourceId === visible.id)).toBe(
        true,
      )
      expect(
        items.some((item: { resourceId: string }) =>
          [privateEp.id, foreign.id].includes(item.resourceId),
        ),
      ).toBe(false)
      const range = await mediaGet(
        new Request(spec.origin + '/media/' + visible.assetId, {
          headers: { range: 'bytes=0-31', host },
        }),
        { params: Promise.resolve({ id: visible.assetId }) },
      )
      expect(range.status).toBe(206)
      expect(Buffer.from(await range.arrayBuffer())).toEqual(visible.bytes.subarray(0, 32))
      expect(range.headers.get('Content-Length')).toBe('32')
      expect(range.headers.get('Content-Range')).toBe(`bytes 0-31/${visible.bytes.length}`)
      const head = await mediaHead(
        new Request(spec.origin + '/media/' + visible.assetId, {
          method: 'HEAD',
          headers: { host },
        }),
        { params: Promise.resolve({ id: visible.assetId }) },
      )
      expect(head.status).toBe(200)
      expect(head.headers.get('Content-Length')).toBe(String(visible.bytes.length))
      expect(head.body).toBeNull()
      const cached = await mediaGet(
        new Request(spec.origin + '/media/' + visible.assetId, {
          headers: { host, range: 'bytes=0-31', 'if-none-match': range.headers.get('etag')! },
        }),
        { params: Promise.resolve({ id: visible.assetId }) },
      )
      expect(cached.status).toBe(304)
      const deniedRange = await mediaGet(
        new Request(spec.origin + '/media/' + privateEp.assetId, {
          headers: { host, range: 'bytes=0-31' },
        }),
        { params: Promise.resolve({ id: privateEp.assetId }) },
      )
      expect(deniedRange.status).toBe(404)
      const { checkNativeActor } = await import('@/modules/app-builder/native-authority')
      const { digest } = await import('@/modules/identity/member-identity')
      const member = await payload.create({
        collection: 'members',
        data: {
          displayName: 'Protected audio fixture',
          email: 'audio-' + randomUUID() + '@example.test',
          status: 'active',
        },
        overrideAccess: true,
      })
      const role = await payload.create({
        collection: 'member-site-roles',
        data: { site: spec.siteId, member: member.id, role: 'member' },
        overrideAccess: true,
      })
      const oldToken = randomUUID()
      const session = await payload.create({
        collection: 'member-sessions',
        data: {
          member: member.id,
          tokenHash: digest(oldToken),
          createdFrom: 'passkey',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
        overrideAccess: true,
      })
      const supporter = await payload.create({
        collection: 'supporters',
        data: {
          site: spec.siteId,
          member: member.id,
          displayName: 'Protected audio fixture',
          visibilityPreference: 'private',
        },
        overrideAccess: true,
      })
      const binding: ActorBinding = {
        actorId: String(member.id),
        sessionId: String(session.id),
        audience: 'reader',
      }
      const authorize = (actor: ActorBinding) => checkNativeActor(payload, spec, actor)
      const requestId = await store.begin(spec, input())
      const approval = await store.approve(spec, requestId, binding, authorize)
      expect(approval).not.toBeNull()
      const credentials = await store.exchange(
        spec,
        { code: approval!.code, verifier, state, returnUri: input().returnUri },
        authorize,
      )
      expect(credentials).not.toBeNull()
      const native = (
        action: string,
        query = '',
        extra: Record<string, string> = {},
        signed = true,
      ) =>
        GET(
          new Request(spec.origin + '/api/native/v1/reader/' + spec.appId + '/' + action + query, {
            headers: {
              host,
              ...(signed ? { authorization: 'Bearer ' + credentials!.accessToken } : {}),
              ...extra,
            },
          }),
          { params: Promise.resolve({ audience: 'reader', appId: spec.appId, action }) },
        )
      const nativePost = (action: string, body: unknown, signed = true) =>
        POST(
          new Request(spec.origin + '/api/native/v1/reader/' + spec.appId + '/' + action, {
            method: 'POST',
            headers: {
              host,
              'content-type': 'application/json',
              ...(signed ? { authorization: 'Bearer ' + credentials!.accessToken } : {}),
            },
            body: JSON.stringify(body),
          }),
          { params: Promise.resolve({ audience: 'reader', appId: spec.appId, action }) },
        )
      const audio = (id = privateEp.id, extra: Record<string, string> = {}, signed = true) =>
        native('protected-podcast-audio', '?id=' + id, { range: 'bytes=0-31', ...extra }, signed)
      expect((await audio(privateEp.id, {}, false)).status).toBe(404)
      expect((await audio()).status).toBe(404)
      expect((await native('protected-podcasts', '', {}, false)).status).toBe(404)
      expect(await (await native('protected-podcasts')).json()).toMatchObject({
        episodes: [],
        offlineAllowed: false,
      })
      expect(await (await native('membership')).json()).toMatchObject({
        state: 'no-effective-access',
        effective: [],
      })
      const grant = await payload.create({
        collection: 'entitlements',
        data: {
          site: spec.siteId,
          supporter: supporter.id,
          entitlement: 'podcast-show:' + privateEp.showId + '.listen',
          source: 'native-audio-fixture',
          startsAt: new Date(Date.now() - 3600000).toISOString(),
          resource: 'podcast-show:' + privateEp.showId,
          capability: 'listen',
          grantKey: randomUUID(),
        },
        overrideAccess: true,
      })
      try {
        // Read-only native community uses canonical web/room domain records.
        const { createForumThread, replyToForumThread } = await import(
          '@/modules/community/service'
        )
        const { moderateDiscussionPost } = await import('@/modules/community/discussion-operations')
        const { createRoom } = await import('@/modules/community/rooms')
        const { sendConversationMessage } = await import(
          '@/modules/community/conversation-composer'
        )
        const moderator = await payload.create({
          collection: 'members',
          data: {
            displayName: 'Fixture moderator',
            email: 'mod-' + randomUUID() + '@example.test',
            status: 'active',
          },
          overrideAccess: true,
        })
        const moderatorId = String(moderator.id)
        await payload.create({
          collection: 'member-site-roles',
          data: { site: spec.siteId, member: moderator.id, role: 'moderator' },
          overrideAccess: true,
        })
        const moderatorContext = {
          siteId: spec.siteId,
          actor: {
            kind: 'member' as const,
            memberId: moderatorId,
            status: 'active' as const,
            isStaff: false,
            isModerator: true,
          },
        }
        const memberContext = {
          siteId: spec.siteId,
          actor: {
            kind: 'member' as const,
            memberId: String(member.id),
            status: 'active' as const,
            isStaff: false,
            isModerator: false,
          },
        }
        const suffix = randomUUID().slice(0, 8)
        const section = await payload.create({
          collection: 'forum-sections',
          data: {
            site: spec.siteId,
            name: 'Native fixture section',
            slug: 'native-section-' + suffix,
          },
          overrideAccess: true,
        })
        const forum = await payload.create({
          collection: 'forums',
          data: {
            site: spec.siteId,
            section: section.id,
            name: 'Native forum',
            slug: 'native-forum-' + suffix,
          },
          overrideAccess: true,
        })
        const thread = await createForumThread(
          payload,
          {
            siteId: spec.siteId,
            forumId: String(forum.id),
            authorMemberId: String(member.id),
            title: 'Native thread ' + suffix,
            body: 'First public fixture post',
          },
          memberContext,
        )
        const reply = await replyToForumThread(
          payload,
          {
            siteId: spec.siteId,
            discussionId: thread.discussion.id,
            authorMemberId: moderatorId,
            body: 'Fixture reply to be removed',
          },
          moderatorContext,
        )
        const query = '?id=' + thread.discussion.id
        expect((await native('community-thread', query, {}, false)).status).toBe(404)
        const threadList = await native('community-threads')
        expect(threadList.status).toBe(200)
        expect((await threadList.json()).threads).toContainEqual(
          expect.objectContaining({ id: thread.discussion.id }),
        )
        const detail = await native('community-thread', query)
        expect(detail.status).toBe(200)
        expect(detail.headers.get('cache-control')).toContain('no-store')
        expect(JSON.stringify(await detail.json())).toContain('Fixture reply to be removed')
        const { configureCommunityTerms } = await import('@/modules/community/terms')
        expect(await (await native('community-terms')).json()).toMatchObject({
          state: 'not-configured',
          policy: null,
        })
        expect((await (await native('community-forums')).json()).forums).toContainEqual(
          expect.objectContaining({ id: forum.id }),
        )
        const basePost = {
          idempotencyKey: randomUUID(),
          specRevision: spec.revision,
          policyId: randomUUID(),
          policyVersion: 1,
          forumId: forum.id,
          title: 'Native created ' + suffix,
          body: 'Native original post',
        }
        expect((await nativePost('community-thread-create', basePost)).status).toBe(409)
        const terms = await configureCommunityTerms(payload, {
          siteId: spec.siteId,
          ownerId: randomUUID(),
          expectedVersion: 0,
          idempotencyKey: randomUUID(),
          text: 'Synthetic fixture community rules.',
        })
        const command = { ...basePost, policyId: terms.id, policyVersion: terms.version }
        expect(await (await native('community-terms')).json()).toMatchObject({
          state: 'acceptance-required',
          policy: terms,
        })
        expect((await nativePost('community-thread-create', command)).status).toBe(409)
        const accept = {
          idempotencyKey: randomUUID(),
          specRevision: spec.revision,
          policyId: terms.id,
          policyVersion: terms.version,
          accept: true,
        }
        const consent = await nativePost('community-terms', accept)
        expect(consent.status).toBe(200)
        expect(await consent.json()).toMatchObject({
          policyId: terms.id,
          policyVersion: terms.version,
          replayed: false,
        })
        expect(await (await nativePost('community-terms', accept)).json()).toMatchObject({
          replayed: true,
        })
        expect(await (await native('community-terms')).json()).toMatchObject({
          state: 'accepted',
          moderation: 'clear',
        })
        const created = await Promise.all([
          nativePost('community-thread-create', command),
          nativePost('community-thread-create', command),
        ])
        expect(created.map((r) => r.status).sort()).toEqual([200, 201])
        const createdReceipts = await Promise.all(created.map((r) => r.json()))
        expect(createdReceipts[0].threadId).toBe(createdReceipts[1].threadId)
        expect(createdReceipts[0].postId).toBe(createdReceipts[1].postId)
        expect(
          (await nativePost('community-thread-create', { ...command, body: 'Changed intent' }))
            .status,
        ).toBe(409)
        const nativeThreadId = createdReceipts[0].threadId
        const response = await native('community-thread', '?id=' + nativeThreadId)
        expect(JSON.stringify(await response.json())).toContain('Native original post')
        const replyCommand = {
          idempotencyKey: randomUUID(),
          specRevision: spec.revision,
          policyId: terms.id,
          policyVersion: terms.version,
          threadId: nativeThreadId,
          body: 'Native idempotent reply',
        }
        const replies = await Promise.all([
          nativePost('community-reply', replyCommand),
          nativePost('community-reply', replyCommand),
        ])
        expect(replies.map((r) => r.status).sort()).toEqual([200, 201])
        const replyReceipts = await Promise.all(replies.map((r) => r.json()))
        expect(replyReceipts[0].postId).toBe(replyReceipts[1].postId)
        expect(
          (
            await db.query('SELECT id FROM discussion_posts WHERE discussion_id=$1 AND body=$2', [
              nativeThreadId,
              replyCommand.body,
            ])
          ).rows,
        ).toHaveLength(1)
        await moderateDiscussionPost(
          payload,
          replyReceipts[0].postId,
          'removed',
          'Synthetic fixture moderation',
          moderatorContext,
        )
        expect((await nativePost('community-reply', replyCommand)).status).toBe(404)
        const later = await configureCommunityTerms(payload, {
          siteId: spec.siteId,
          ownerId: randomUUID(),
          expectedVersion: 1,
          idempotencyKey: randomUUID(),
          text: 'Updated synthetic terms.',
        })
        expect(await (await native('community-terms')).json()).toMatchObject({
          state: 'acceptance-required',
          policy: later,
        })
        expect(
          (await nativePost('community-reply', { ...replyCommand, idempotencyKey: randomUUID() }))
            .status,
        ).toBe(409)
        expect(
          (
            await nativePost('community-reply', {
              ...replyCommand,
              idempotencyKey: randomUUID(),
              policyId: later.id,
              policyVersion: later.version,
            })
          ).status,
        ).toBe(409)
        expect(
          (
            await nativePost('community-terms', {
              ...accept,
              idempotencyKey: randomUUID(),
              policyId: later.id,
              policyVersion: later.version,
            })
          ).status,
        ).toBe(200)
        expect(
          (
            await nativePost('community-thread-create', {
              ...command,
              idempotencyKey: randomUUID(),
              policyId: later.id,
              policyVersion: later.version,
              forumId: randomUUID(),
            })
          ).status,
        ).toBe(404)
        const report = {
          idempotencyKey: randomUUID(),
          specRevision: spec.revision,
          threadId: thread.discussion.id,
          postId: reply.id,
          page: 1,
          reason: 'fixture report',
          details: 'fixture details',
        }
        expect((await nativePost('community-report', report, false)).status).toBe(404)
        const reports = await Promise.all([
          nativePost('community-report', report),
          nativePost('community-report', report),
        ])
        expect(reports.map((r) => r.status).sort()).toEqual([200, 201])
        const outcomes = await Promise.all(reports.map((r) => r.json()))
        expect(outcomes[0].reportId).toBe(outcomes[1].reportId)
        expect(outcomes.map((r) => r.replayed).sort()).toEqual([false, true])
        expect(Object.keys(outcomes[0]).sort()).toEqual(['replayed', 'reportId'])
        expect(
          (await nativePost('community-report', { ...report, reason: 'changed' })).status,
        ).toBe(409)
        const canonicalReports = await db.query(
          'SELECT id, reporter_id, target_id, parent_case_id FROM community_reports WHERE site_id=$1 AND reporter_id=$2 AND target_id=$3',
          [spec.siteId, member.id, reply.id],
        )
        expect(canonicalReports.rows).toHaveLength(1)
        expect(canonicalReports.rows[0].id).toBe(outcomes[0].reportId)
        expect(canonicalReports.rows[0].parent_case_id).toBeTruthy()
        await moderateDiscussionPost(
          payload,
          reply.id,
          'removed',
          'Fixture removal',
          moderatorContext,
        )
        expect(
          JSON.stringify(await (await native('community-thread', query)).json()),
        ).not.toContain('Fixture reply to be removed')
        const moderatorThread = await createForumThread(
          payload,
          {
            siteId: spec.siteId,
            forumId: forum.id,
            authorMemberId: moderatorId,
            title: 'Moderator thread ' + suffix,
            body: 'Synthetic target.',
          },
          moderatorContext,
        )
        const { postNativeCommunity } = await import(
          '@/modules/app-builder/native-community-posting'
        )
        const deviceActor = await store.authenticate(spec, credentials!.accessToken, authorize)
        expect(deviceActor).not.toBeNull()
        const { updateNativePushPreferences, decodeFixtureTarget, readNativePushPreferences } =
          await import('@/modules/app-builder/native-push-consent')
        const pushBase = {
          specRevision: spec.revision,
          idempotencyKey: randomUUID(),
          expectedRevision: 0,
        }
        const updatePush = (command: unknown, fixture = false) =>
          updateNativePushPreferences(
            payload,
            spec,
            deviceActor!,
            credentials!.accessToken,
            command,
            fixture,
          )
        const pushInitial = await native('push-preferences')
        expect(pushInitial.status).toBe(200)
        expect(await pushInitial.json()).toMatchObject({
          revision: 0,
          topics: { replies: false, account: false, marketing: false },
          registration: 'not-configured',
          deliveryAvailable: false,
        })
        expect((await native('push-preferences', '', {}, false)).status).toBe(404)
        const firstRegister = {
          ...pushBase,
          action: 'register',
          provider: 'fcm',
          target: 'synthetic-local-device-token-1',
        }
        expect((await updatePush(firstRegister, true)).status).toBe(409)
        expect((await nativePost('push-preferences', firstRegister)).status).toBe(503)
        const allowPush = { ...pushBase, action: 'consent', replies: true, account: true }
        const allowedPush = await nativePost('push-preferences', allowPush)
        expect(allowedPush.status).toBe(200)
        expect(await allowedPush.json()).toMatchObject({ revision: 1, replayed: false })
        expect(await updatePush(allowPush)).toMatchObject({
          status: 200,
          receipt: { revision: 1, replayed: true },
        })
        expect((await updatePush({ ...allowPush, account: false })).status).toBe(409)
        const registerPush = { ...firstRegister, idempotencyKey: randomUUID(), expectedRevision: 1 }
        expect(await updatePush(registerPush, true)).toMatchObject({
          status: 200,
          receipt: { revision: 2 },
        })
        const row = await db.query(
          'SELECT target_ciphertext,target_hash,environment FROM app_builder_push_preferences WHERE device_id=$1',
          [deviceActor!.deviceId],
        )
        expect(row.rows[0].environment).toBe('fixture')
        expect(JSON.stringify(row.rows[0])).not.toContain(firstRegister.target)
        expect(decodeFixtureTarget(spec, deviceActor!, row.rows[0].target_ciphertext)).toBe(
          firstRegister.target,
        )
        expect(decodeFixtureTarget(other, deviceActor!, row.rows[0].target_ciphertext)).toBeNull()
        expect(JSON.stringify(await (await native('push-preferences')).json())).not.toContain(
          firstRegister.target,
        )
        const rotated = {
          ...registerPush,
          idempotencyKey: randomUUID(),
          expectedRevision: 2,
          target: 'synthetic-local-device-token-2',
        }
        expect(await updatePush(rotated, true)).toMatchObject({
          status: 200,
          receipt: { revision: 3 },
        })
        const newRequest = await store.begin(spec, input())
        const newApproval = await store.approve(spec, newRequest, binding, authorize)
        const newCredentials = await store.exchange(
          spec,
          { code: newApproval!.code, verifier, state, returnUri: input().returnUri },
          authorize,
        )
        const newActor = await store.authenticate(spec, newCredentials!.accessToken, authorize)
        expect(await readNativePushPreferences(payload, spec, newActor!)).toMatchObject({
          revision: 0,
          topics: { replies: false, account: false, marketing: false },
        })
        const secondPush = (command: unknown, fixture = false) =>
          updateNativePushPreferences(
            payload,
            spec,
            newActor!,
            newCredentials!.accessToken,
            command,
            fixture,
          )
        expect(await secondPush({ ...allowPush, idempotencyKey: randomUUID() })).toMatchObject({
          status: 200,
          receipt: { revision: 1 },
        })
        expect(
          (
            await secondPush(
              { ...rotated, expectedRevision: 1, idempotencyKey: randomUUID() },
              true,
            )
          ).status,
        ).toBe(409)
        expect(
          await secondPush(
            {
              ...rotated,
              expectedRevision: 1,
              idempotencyKey: randomUUID(),
              target: 'synthetic-local-device-token-3',
            },
            true,
          ),
        ).toMatchObject({ status: 200, receipt: { revision: 2 } })
        await db.query(
          "INSERT INTO app_builder_push_receipts(device_id,idempotency_key,digest,result_revision) SELECT $1,gen_random_uuid(),repeat('a',64),2 FROM generate_series(1,498)",
          [newActor!.deviceId],
        )
        expect(
          (
            await secondPush(
              {
                ...rotated,
                expectedRevision: 2,
                idempotencyKey: randomUUID(),
                target: 'synthetic-local-device-token-4',
              },
              true,
            )
          ).status,
        ).toBe(429)
        expect(
          await secondPush({
            ...pushBase,
            expectedRevision: 2,
            idempotencyKey: randomUUID(),
            action: 'unregister',
          }),
        ).toMatchObject({ status: 200, receipt: { revision: 3 } })
        expect(
          (
            await db.query(
              'SELECT target_ciphertext,target_hash,replies,account FROM app_builder_push_preferences WHERE device_id=$1',
              [newActor!.deviceId],
            )
          ).rows[0],
        ).toEqual({ target_ciphertext: null, target_hash: null, replies: false, account: false })
        const changed = await db.query(
          'SELECT target_ciphertext,target_hash FROM app_builder_push_preferences WHERE device_id=$1',
          [deviceActor!.deviceId],
        )
        expect(changed.rows[0].target_hash).not.toBe(row.rows[0].target_hash)
        expect(decodeFixtureTarget(spec, deviceActor!, changed.rows[0].target_ciphertext)).toBe(
          rotated.target,
        )
        expect(
          await updatePush({
            ...pushBase,
            idempotencyKey: randomUUID(),
            expectedRevision: 3,
            action: 'consent',
            replies: false,
            account: true,
          }),
        ).toMatchObject({ status: 200, receipt: { revision: 4 } })
        expect(
          await updatePush({
            ...pushBase,
            idempotencyKey: randomUUID(),
            expectedRevision: 4,
            action: 'unregister',
          }),
        ).toMatchObject({ status: 200, receipt: { revision: 5 } })
        expect(
          (
            await db.query(
              'SELECT target_ciphertext,replies,account FROM app_builder_push_preferences WHERE device_id=$1',
              [deviceActor!.deviceId],
            )
          ).rows[0],
        ).toEqual({ target_ciphertext: null, replies: false, account: false })
        expect(
          await updatePush({ ...allowPush, idempotencyKey: randomUUID(), expectedRevision: 5 }),
        ).toMatchObject({ status: 200, receipt: { revision: 6 } })
        expect(
          await updatePush({ ...rotated, idempotencyKey: randomUUID(), expectedRevision: 6 }, true),
        ).toMatchObject({ status: 200, receipt: { revision: 7 } })

        const blockedReply = await replyToForumThread(
          payload,
          {
            siteId: spec.siteId,
            discussionId: thread.discussion.id,
            authorMemberId: moderatorId,
            body: 'Fixture blocked author reply',
          },
          moderatorContext,
        )
        expect(blockedReply.id).toBeTruthy()
        const inboxBefore = await native('inbox')
        expect(inboxBefore.status).toBe(200)
        expect(inboxBefore.headers.get('cache-control')).toContain('no-store')
        expect((await native('inbox', '', {}, false)).status).toBe(404)
        expect((await native('inbox-stream', '', {}, false)).status).toBe(404)
        const stream = await native('inbox-stream')
        expect(stream.status).toBe(200)
        const streamReader = stream.body!.getReader()
        expect(new TextDecoder().decode((await streamReader.read()).value)).toBe(
          'event: resync\ndata: {}\n\n',
        )
        await streamReader.cancel()
        // Reconnection after missing hints sends a generic resync, not stale data.
        const reconnect = await native('inbox-stream', '', { 'last-event-id': 'lost' })
        const reconnectReader = reconnect.body!.getReader()
        expect(new TextDecoder().decode((await reconnectReader.read()).value)).toBe(
          'event: resync\ndata: {}\n\n',
        )
        await reconnectReader.cancel()
        const privateNotice = await payload.create({
          collection: 'activity-events',
          data: {
            site: spec.siteId,
            type: 'thread.reply',
            actor: { memberId: moderatorId },
            object: { id: blockedReply.id, discussionId: thread.discussion.id },
            payload: { secret: 'NEVER_NATIVE_SNAPSHOT' },
            occurredAt: new Date().toISOString(),
          },
          overrideAccess: true,
        })
        const ownNotice = await payload.create({
          collection: 'notifications',
          data: {
            activityEvent: privateNotice.id,
            recipientMember: member.id,
            status: 'unread',
            channels: ['in-app'],
          },
          overrideAccess: true,
        })
        const {
          enqueueNativeFixturePush,
          dispatchNativeFixturePush,
          runNativeFixturePushBatch,
          nativeFixturePushTap,
          scanNativeFixturePush,
          runNativeFixturePushCycle,
        } = await import('@/modules/app-builder/native-push-jobs')
        const enqueue = (id: string) => enqueueNativeFixturePush(payload, spec, deviceActor!, id)
        const sent: string[] = []
        const acceptDelivery = (envelope: Readonly<{ noticeId: string }>, target: string) => {
          expect(Object.keys(envelope)).toEqual(['noticeId'])
          expect(target).toBe(rotated.target)
          sent.push(envelope.noticeId)
          return 'accepted' as const
        }
        const dispatch = (id: string, transport = acceptDelivery) =>
          dispatchNativeFixturePush(payload, spec, deviceActor!, id, transport)
        expect((await enqueue(ownNotice.id)).state).toBe('pending')
        expect((await enqueue(ownNotice.id)).state).toBe('pending')
        const deliveries = await Promise.all([dispatch(ownNotice.id), dispatch(ownNotice.id)])
        expect(deliveries).toEqual([
          { state: 'delivered', attempts: 1 },
          { state: 'delivered', attempts: 1 },
        ])
        expect(sent).toEqual([ownNotice.id])
        expect(await nativeFixturePushTap(payload, spec, deviceActor!, ownNotice.id)).toEqual({
          id: ownNotice.id,
          detailsPath: '/notifications',
        })
        expect((await native('push-tap', '?id=' + ownNotice.id)).status).toBe(200)
        expect((await native('push-tap', '?id=' + ownNotice.id, {}, false)).status).toBe(404)
        const extraNotice = async (
          type: string,
          activitySite = spec.siteId,
          channels: ('in-app' | 'email')[] = ['in-app'],
        ) => {
          const event = await payload.create({
            collection: 'activity-events',
            data: {
              site: activitySite,
              type,
              actor: { system: true },
              object: {},
              payload: { secret: 'never push' },
              occurredAt: new Date().toISOString(),
            },
            overrideAccess: true,
          })
          return (
            await payload.create({
              collection: 'notifications',
              data: {
                activityEvent: event.id,
                recipientMember: member.id,
                status: 'unread',
                channels,
              },
              overrideAccess: true,
            })
          ).id
        }
        const accountNotice = await extraNotice('moderation_warning')
        const retry = await enqueue(accountNotice)
        expect(retry.state).toBe('pending')
        expect(
          await dispatchNativeFixturePush(
            payload,
            spec,
            deviceActor!,
            accountNotice,
            () => 'rate-limited',
          ),
        ).toEqual({ state: 'retry', attempts: 1 })
        expect((await dispatch(accountNotice)).state).toBe('not-due')
        await db.query(
          "UPDATE app_builder_push_jobs SET due_at=now()-interval '1 second' WHERE device_id=$1 AND notice_id=$2",
          [deviceActor!.deviceId, accountNotice],
        )
        expect(
          await runNativeFixturePushBatch(payload, spec, deviceActor!, acceptDelivery),
        ).toEqual([{ state: 'delivered', attempts: 2 }])
        expect(sent).toEqual([ownNotice.id, accountNotice])
        expect((await enqueue(await extraNotice('marketing.campaign'))).state).toBe('not-eligible')
        expect((await enqueue(await extraNotice('moderation_warning', other.siteId))).state).toBe(
          'not-eligible',
        )
        const suppressedNotice = await extraNotice('moderation_warning')
        expect((await enqueue(suppressedNotice)).state).toBe('pending')
        expect(
          (
            await updatePush({
              ...allowPush,
              expectedRevision: 7,
              idempotencyKey: randomUUID(),
              account: false,
            })
          ).status,
        ).toBe(200)
        expect((await dispatch(suppressedNotice)).state).toBe('suppressed')
        expect(await nativeFixturePushTap(payload, spec, deviceActor!, ownNotice.id)).toBeNull()
        expect((await native('push-tap', '?id=' + ownNotice.id)).status).toBe(404)
        expect(sent).toHaveLength(2)
        expect(
          (await updatePush({ ...allowPush, expectedRevision: 8, idempotencyKey: randomUUID() }))
            .status,
        ).toBe(200)
        const expiredTargetNotice = await extraNotice('moderation_warning')
        expect((await enqueue(expiredTargetNotice)).state).toBe('pending')
        expect(
          await dispatchNativeFixturePush(
            payload,
            spec,
            deviceActor!,
            expiredTargetNotice,
            () => 'invalid-target',
          ),
        ).toEqual({ state: 'invalid', attempts: 1 })
        expect((await readNativePushPreferences(payload, spec, deviceActor!))?.registration).toBe(
          'not-configured',
        )
        expect(
          (
            await updatePush(
              { ...rotated, expectedRevision: 10, idempotencyKey: randomUUID() },
              true,
            )
          ).status,
        ).toBe(200)
        expect((await dispatch(expiredTargetNotice)).state).toBe('invalid')
        expect((await readNativePushPreferences(payload, spec, deviceActor!))?.registration).toBe(
          'fixture-only',
        )
        const uncertainNotice = await extraNotice('moderation_warning')
        expect((await enqueue(uncertainNotice)).state).toBe('pending')
        expect(
          await dispatchNativeFixturePush(payload, spec, deviceActor!, uncertainNotice, () => {
            throw new Error('fixture ambiguous outcome')
          }),
        ).toEqual({ state: 'uncertain', attempts: 1 })
        expect((await dispatch(uncertainNotice)).state).toBe('uncertain')
        const exhaustedNotice = await extraNotice('moderation_warning')
        expect((await enqueue(exhaustedNotice)).state).toBe('pending')
        for (let attempt = 1; attempt <= 3; attempt++) {
          expect(
            await dispatchNativeFixturePush(
              payload,
              spec,
              deviceActor!,
              exhaustedNotice,
              () => 'rate-limited',
            ),
          ).toEqual({ state: attempt === 3 ? 'exhausted' : 'retry', attempts: attempt })
          await db.query(
            "UPDATE app_builder_push_jobs SET due_at=now()-interval '1 second' WHERE device_id=$1 AND notice_id=$2",
            [deviceActor!.deviceId, exhaustedNotice],
          )
        }
        expect((await dispatch(exhaustedNotice)).state).toBe('exhausted')
        const pendingBlockedEvent = await payload.create({
          collection: 'activity-events',
          data: {
            site: spec.siteId,
            type: 'thread.reply',
            actor: { memberId: moderatorId },
            object: { id: blockedReply.id, discussionId: thread.discussion.id },
            occurredAt: new Date().toISOString(),
          },
          overrideAccess: true,
        })
        const blockedPushNotice = (
          await payload.create({
            collection: 'notifications',
            data: {
              activityEvent: pendingBlockedEvent.id,
              recipientMember: member.id,
              status: 'unread',
              channels: ['in-app'],
            },
            overrideAccess: true,
          })
        ).id
        expect((await enqueue(blockedPushNotice)).state).toBe('pending')
        const persistedJobs = await db.query(
          'SELECT * FROM app_builder_push_jobs WHERE device_id=$1',
          [deviceActor!.deviceId],
        )
        expect(JSON.stringify(persistedJobs.rows)).not.toContain(rotated.target)
        expect(JSON.stringify(persistedJobs.rows)).not.toContain('never push')
        const foreignIds: string[] = []
        for (let i = 0; i < 51; i++) {
          const event = await payload.create({
            collection: 'activity-events',
            data: {
              site: other.siteId,
              type: 'fixture.foreign',
              payload: { secret: 'FOREIGN_NOTICE' },
              occurredAt: new Date().toISOString(),
            },
            overrideAccess: true,
          })
          const notice = await payload.create({
            collection: 'notifications',
            data: {
              activityEvent: event.id,
              recipientMember: member.id,
              status: 'unread',
              channels: ['in-app'],
            },
            overrideAccess: true,
          })
          foreignIds.push(notice.id)
        }
        const visibleInbox = await (await native('inbox')).json()
        expect(visibleInbox).toMatchObject({
          siteId: spec.siteId,
          appId: spec.appId,
          offlineAllowed: false,
          completeness: 'bounded-page',
          windowLimit: 20,
        })
        expect(visibleInbox.notifications).toContainEqual(
          expect.objectContaining({ id: ownNotice.id, kind: 'reply', read: false }),
        )
        const noticeTap = await native('inbox-notice', '?id=' + ownNotice.id)
        expect(noticeTap.status).toBe(200)
        expect(await noticeTap.json()).toMatchObject({
          id: ownNotice.id,
          kind: 'reply',
          read: false,
          detailsPath: '/notifications',
          offlineAllowed: false,
        })
        expect((await native('inbox-notice', '?id=' + foreignIds[0])).status).toBe(404)
        expect((await native('inbox-notice', '?id=' + ownNotice.id, {}, false)).status).toBe(404)
        expect(JSON.stringify(visibleInbox)).not.toContain('NEVER_NATIVE_SNAPSHOT')
        expect(JSON.stringify(visibleInbox)).not.toContain('FOREIGN_NOTICE')
        expect(
          visibleInbox.notifications.some((n: { id: string }) => foreignIds.includes(n.id)),
        ).toBe(false)
        expect((await native('inbox', '?cursor=bad%20cursor')).status).toBe(404)
        // A real delayed tap can outlive the bounded recent list.
        for (let i = 0; i < 51; i++) {
          const event = await payload.create({
            collection: 'activity-events',
            data: {
              site: spec.siteId,
              type: 'fixture.local',
              occurredAt: new Date().toISOString(),
            },
            overrideAccess: true,
          })
          await payload.create({
            collection: 'notifications',
            data: {
              activityEvent: event.id,
              recipientMember: member.id,
              status: 'unread',
              channels: ['in-app'],
            },
            overrideAccess: true,
          })
        }
        expect((await (await native('inbox')).json()).notifications).not.toContainEqual(
          expect.objectContaining({ id: ownNotice.id }),
        )
        // The canonical keyset can reach an old record after more than 50
        // same-site notifications, including filtered rows; cursor is opaque.
        const { nativeInbox } = await import('@/modules/app-builder/native-inbox')
        const visited = new Set<string>()
        let cursor: string | null = null
        let pages = 0
        do {
          const page = await nativeInbox(payload, spec, deviceActor!, cursor)
          expect(page).not.toBeNull()
          for (const row of page!.notifications) {
            expect(visited.has(row.id as string)).toBe(false)
            visited.add(row.id as string)
          }
          cursor = page!.nextCursor
          if (cursor) {
            const tampered = (cursor[0] === 'A' ? 'B' : 'A') + cursor.slice(1)
            expect(await nativeInbox(payload, spec, deviceActor!, tampered)).toBeNull()
            expect(
              await nativeInbox(
                payload,
                spec,
                { ...deviceActor!, sessionId: randomUUID() },
                cursor,
              ),
            ).toBeNull()
          }
          pages++
        } while (cursor && pages < 10)
        expect(cursor).toBeNull()
        expect(pages).toBeGreaterThan(2)
        expect(visited.has(ownNotice.id)).toBe(true)
        expect(foreignIds.some((id) => visited.has(id))).toBe(false)
        expect((await native('inbox-notice', '?id=' + ownNotice.id)).status).toBe(200)
        const mark = {
          idempotencyKey: randomUUID(),
          specRevision: spec.revision,
          notificationId: ownNotice.id,
        }
        const { markNativeInboxRead } = await import('@/modules/app-builder/native-inbox-write')
        const markDirect = (body: unknown, access = credentials!.accessToken) =>
          markNativeInboxRead(payload, spec, deviceActor!, access, body)
        const marks = await Promise.all([
          nativePost('inbox-mark-read', mark),
          markDirect(mark),
        ] as const)
        expect(marks.map((r) => r.status)).toEqual([200, 200])
        const receipts = [await marks[0].json(), marks[1].receipt]
        expect(receipts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: ownNotice.id, read: true, marked: 1, replayed: false }),
            expect.objectContaining({ id: ownNotice.id, read: true, marked: 1, replayed: true }),
          ]),
        )
        expect((await markDirect({ ...mark, notificationId: foreignIds[0] })).status).toBe(404)
        expect((await markDirect(mark, '')).status).toBe(404)
        const otherNoticeId = (await (await native('inbox')).json()).notifications[0].id
        expect((await markDirect({ ...mark, notificationId: otherNoticeId })).status).toBe(409)
        const { markMemberNotificationsRead } = await import('@/modules/community/service')
        expect(
          await markMemberNotificationsRead(
            payload,
            String(member.id),
            memberContext,
            ownNotice.id,
          ),
        ).toMatchObject({ marked: 0 })
        expect(await (await native('inbox-notice', '?id=' + ownNotice.id)).json()).toMatchObject({
          id: ownNotice.id,
          read: true,
        })

        const openRoom = await createRoom(payload, {
          siteId: spec.siteId,
          creatorMemberId: moderatorId,
          title: 'Public fixture room',
          accessPolicy: 'members',
        })
        const hiddenRoom = await createRoom(payload, {
          siteId: spec.siteId,
          creatorMemberId: moderatorId,
          title: 'Hidden fixture room',
          accessPolicy: 'invite',
        })
        const rooms = await native('community-rooms')
        expect(rooms.status).toBe(200)
        const visibleRooms = (await rooms.json()).rooms
        expect(visibleRooms).toContainEqual(expect.objectContaining({ id: openRoom.id }))
        expect(visibleRooms).not.toContainEqual(expect.objectContaining({ id: hiddenRoom.id }))
        expect((await native('community-room', '?id=' + hiddenRoom.id)).status).toBe(404)
        await sendConversationMessage(payload, {
          siteId: spec.siteId,
          conversationId: openRoom.id,
          senderId: moderatorId,
          body: 'Fixture blocked room message',
          idempotencyKey: randomUUID(),
        })
        expect(
          JSON.stringify(await (await native('community-room', '?id=' + openRoom.id)).json()),
        ).toContain('Fixture blocked room message')
        const safetyPost = { threadId: thread.discussion.id, postId: blockedReply.id, page: 1 }
        const safetyQuery =
          '?threadId=' + safetyPost.threadId + '&postId=' + safetyPost.postId + '&page=1'
        const byline = (await (await native('community-thread', query)).json()).posts.find(
          (p: { id: string }) => p.id === blockedReply.id,
        )
        expect(byline).toMatchObject({ safetyAvailable: true })
        expect(byline.authorMemberId).toBeUndefined()
        const relationView = await native('community-safety', safetyQuery)
        expect(relationView.status).toBe(200)
        const relation = await relationView.json()
        expect(relation).toMatchObject({ blocked: false, muted: false })
        expect(relation.targetMemberId).toBeUndefined()
        const block = {
          idempotencyKey: randomUUID(),
          specRevision: spec.revision,
          post: safetyPost,
          kind: 'block',
          active: true,
          expectedRevision: relation.revision,
        }
        const mutations = await Promise.all([
          nativePost('community-relationship', block),
          nativePost('community-relationship', block),
        ])
        expect(mutations.map((r) => r.status)).toEqual([200, 200])
        const results = await Promise.all(mutations.map((r) => r.json()))
        expect(results.map((r) => r.replayed).sort()).toEqual([false, true])
        expect(results[0].blocked).toBe(true)
        expect(
          (await nativePost('community-relationship', { ...block, active: false })).status,
        ).toBe(409)
        expect(
          (
            await nativePost('community-relationship', {
              ...block,
              idempotencyKey: randomUUID(),
              active: false,
            })
          ).status,
        ).toBe(404)
        expect(
          (
            await nativePost('community-relationship', {
              ...block,
              idempotencyKey: report.idempotencyKey,
            })
          ).status,
        ).toBe(409)
        const relationshipList = await native('community-relationships')
        const blockedRows = (await relationshipList.json()).relationships
        expect(blockedRows).toContainEqual(
          expect.objectContaining({ relationId: expect.any(String), blocked: true }),
        )
        expect(JSON.stringify(blockedRows)).not.toContain(moderatorId)
        const relationId = blockedRows.find((r: { blocked: boolean }) => r.blocked).relationId
        expect((await native('community-safety', safetyQuery)).status).toBe(404)
        expect((await native('inbox-notice', '?id=' + ownNotice.id)).status).toBe(404)
        expect((await dispatch(blockedPushNotice)).state).toBe('suppressed')
        expect(sent).toHaveLength(2)
        expect((await markDirect(mark)).status).toBe(404)

        expect((await (await native('inbox')).json()).notifications).not.toContainEqual(
          expect.objectContaining({ id: ownNotice.id }),
        )

        expect((await native('community-safety', '?relationId=' + randomUUID())).status).toBe(404)

        expect(
          JSON.stringify(await (await native('community-room', '?id=' + openRoom.id)).json()),
        ).not.toContain('Fixture blocked room message')
        expect(
          JSON.stringify(await (await native('community-thread', query)).json()),
        ).not.toContain('Fixture blocked author reply')
        // Scope-specific service acceptance uses the actual current device bearer; the
        // outer HTTP rate limit already has its own integration coverage.
        expect(
          (
            await postNativeCommunity(
              payload,
              spec,
              deviceActor!,
              credentials!.accessToken,
              'reply',
              {
                ...replyCommand,
                idempotencyKey: randomUUID(),
                threadId: moderatorThread.discussion.id,
                policyId: later.id,
                policyVersion: later.version,
              },
            )
          ).status,
        ).toBe(404)
        const afterBlock = await (
          await native('community-safety', '?relationId=' + relationId)
        ).json()
        const unblock = {
          ...block,
          post: undefined,
          relationId,
          idempotencyKey: randomUUID(),
          active: false,
          expectedRevision: afterBlock.revision,
        }
        const unblocked = await nativePost('community-relationship', unblock)
        expect(unblocked.status).toBe(200)
        const unblockedState = await unblocked.json()
        expect(unblockedState.blocked).toBe(false)
        expect(JSON.stringify(await (await native('community-thread', query)).json())).toContain(
          'Fixture blocked author reply',
        )
        const mute = {
          ...block,
          idempotencyKey: randomUUID(),
          kind: 'mute',
          expectedRevision: unblockedState.revision,
        }
        const muted = await nativePost('community-relationship', mute)
        expect(muted.status).toBe(200)
        expect(await muted.json()).toMatchObject({ blocked: false, muted: true })
        expect(
          JSON.stringify(await (await native('community-thread', query)).json()),
        ).not.toContain('Fixture blocked author reply')
        expect(
          (
            await nativePost('community-relationship', {
              ...block,
              idempotencyKey: randomUUID(),
              post: undefined,
              targetMemberId: randomUUID(),
            })
          ).status,
        ).toBe(404)
        expect(
          (
            await nativePost('community-report', {
              ...report,
              idempotencyKey: randomUUID(),
              threadId: randomUUID(),
            })
          ).status,
        ).toBe(404)
        const { changeMemberAccountState } = await import('@/modules/identity/member-identity')
        await changeMemberAccountState(payload as never, {
          actorUserId: moderatorId,
          memberId: member.id,
          state: 'restricted',
          reason: 'Synthetic posting restriction',
        })
        expect(await (await native('community-terms')).json()).toMatchObject({
          moderation: 'restricted',
        })
        expect(
          (
            await postNativeCommunity(
              payload,
              spec,
              deviceActor!,
              credentials!.accessToken,
              'reply',
              {
                ...replyCommand,
                idempotencyKey: randomUUID(),
                policyId: later.id,
                policyVersion: later.version,
              },
            )
          ).status,
        ).toBe(403)
        await changeMemberAccountState(payload as never, {
          actorUserId: moderatorId,
          memberId: member.id,
          state: 'active',
          reason: 'Synthetic restriction ended',
        })
        const status = await native('membership')
        expect(status.status).toBe(200)
        expect(status.headers.get('cache-control')).toContain('no-store')
        expect(await status.json()).toMatchObject({
          state: 'effective-access',
          effective: [{ resource: 'podcast-show:' + privateEp.showId, capability: 'listen' }],
          accountSettingsPath: '/members/settings',
        })
        const discovery = await native('protected-podcasts')
        expect(discovery.status).toBe(200)
        expect(discovery.headers.get('cache-control')).toContain('no-store')
        expect(discovery.headers.get('etag')).toBeNull()
        const found = await discovery.json()
        expect(found).toMatchObject({
          siteId: spec.siteId,
          appId: spec.appId,
          offlineAllowed: false,
          nextPage: null,
        })
        expect(found.episodes).toHaveLength(1)
        expect(found.episodes[0]).toMatchObject({
          id: privateEp.id,
          size: privateEp.bytes.length,
          mime: 'audio/wav',
          revision: expect.stringMatching(/^[a-f0-9]{64}$/),
        })
        expect(JSON.stringify(found)).not.toContain(privateEp.assetId)
        const audioRevision = found.episodes[0].revision
        const bound = await audio(privateEp.id, {
          'x-renegade-audio-revision': audioRevision,
          range: 'bytes=32-63',
        })
        expect(bound.status).toBe(206)
        expect(bound.headers.get('x-renegade-audio-revision')).toBe(audioRevision)
        expect(Buffer.from(await bound.arrayBuffer())).toEqual(privateEp.bytes.subarray(32, 64))
        expect(
          (await audio(privateEp.id, { 'x-renegade-audio-revision': '0'.repeat(64) })).status,
        ).toBe(404)
        expect((await native('protected-podcasts', '?page=0')).status).toBe(404)
        const allowed = await audio(privateEp.id, { 'if-none-match': '"cached"' })
        expect(allowed.status).toBe(206)
        expect(allowed.headers.get('cache-control')).toContain('no-store')
        expect(allowed.headers.get('etag')).toBeNull()
        expect(allowed.headers.get('content-range')).toBe('bytes 0-31/' + privateEp.bytes.length)
        expect(Buffer.from(await allowed.arrayBuffer())).toEqual(privateEp.bytes.subarray(0, 32))
        const invalid = await audio(privateEp.id, { range: 'bytes=999999-9999999' })
        expect(invalid.status).toBe(416)
        expect(invalid.headers.get('cache-control')).toContain('no-store')
        expect((await audio(foreign.id)).status).toBe(404)
        expect((await audio(visible.id)).status).toBe(404)
        await payload.update({
          collection: 'entitlements',
          id: grant.id,
          data: { endsAt: new Date(Date.now() - 1000).toISOString() },
          overrideAccess: true,
        })
        expect((await audio()).status).toBe(404)
        expect(await (await native('protected-podcasts')).json()).toMatchObject({ episodes: [] })
        expect(await (await native('membership')).json()).toMatchObject({
          state: 'no-effective-access',
          effective: [],
        })
        await payload.update({
          collection: 'entitlements',
          id: grant.id,
          data: { endsAt: null, revokedAt: new Date().toISOString() },
          overrideAccess: true,
        })
        expect((await audio()).status).toBe(404)
        expect(await (await native('protected-podcasts')).json()).toMatchObject({ episodes: [] })
        // The fixture scanner, unlike direct enqueue, discovers canonical
        // inbox notices without a producer callback. Hidden rows must not
        // starve later eligible rows, and replays must not duplicate jobs.
        const scannedHidden: string[] = []
        for (let index = 0; index < 23; index++)
          scannedHidden.push(await extraNotice('moderation_warning', spec.siteId, ['email']))
        const autoNotice = await extraNotice('moderation_warning')
        const previousNotice = await extraNotice('moderation_warning')
        await db.query("UPDATE notifications SET created_at=now()-interval '8 days' WHERE id=$1", [
          previousNotice,
        ])
        const scan = () => scanNativeFixturePush(payload, spec, deviceActor!)
        let totalSkipped = 0
        let seenBoundedPage = false
        for (let index = 0; index < 6; index++) {
          const scanned = await scan()
          expect(scanned.scanned).toBeLessThanOrEqual(20)
          totalSkipped += scanned.skipped
          if (scanned.scanned === 20) seenBoundedPage = true
          if (scanned.wrapped) break
        }
        expect(seenBoundedPage).toBe(true)
        expect(totalSkipped).toBeGreaterThanOrEqual(23)
        const scanRows = await db.query(
          'SELECT notice_id,state FROM app_builder_push_jobs WHERE device_id=$1 AND notice_id=ANY($2::uuid[])',
          [deviceActor!.deviceId, [autoNotice, previousNotice, ...scannedHidden]],
        )
        expect(scanRows.rows).toEqual([{ notice_id: autoNotice, state: 'pending' }])
        const lateNotice = await extraNotice('moderation_warning')
        await Promise.all([scan(), scan()])
        expect(
          (
            await db.query(
              'SELECT count(*)::int AS count FROM app_builder_push_jobs WHERE device_id=$1 AND notice_id=$2',
              [deviceActor!.deviceId, lateNotice],
            )
          ).rows[0].count,
        ).toBe(1)
        expect((await dispatch(autoNotice, () => 'accepted')).state).toBe('delivered')
        // Expired fixture receipts can be pruned only outside the admission
        // horizon, while canonical notice history remains intact.
        await db.query("UPDATE notifications SET created_at=now()-interval '8 days' WHERE id=$1", [
          autoNotice,
        ])
        await db.query(
          "UPDATE app_builder_push_jobs SET updated_at=now()-interval '8 days' WHERE device_id=$1 AND notice_id=$2",
          [deviceActor!.deviceId, autoNotice],
        )
        expect((await scan()).pruned).toBeGreaterThanOrEqual(1)
        expect((await enqueue(autoNotice)).state).toBe('not-eligible')
        expect(
          (
            await db.query('SELECT count(*)::int AS count FROM notifications WHERE id=$1', [
              autoNotice,
            ])
          ).rows[0].count,
        ).toBe(1)
        expect(
          (await scanNativeFixturePush(payload, spec, { ...deviceActor!, actorId: randomUUID() }))
            .scanned,
        ).toBe(0)
        // Fill the remaining active capacity with isolated synthetic rows.
        // A valid candidate must not be advanced past when the queue is full.
        await db.query(
          `WITH slots AS (
            SELECT GREATEST(0,100-count(*) FILTER(WHERE state IN ('pending','retry')))::int AS count
            FROM app_builder_push_jobs WHERE device_id=$1
          ), events AS (
            INSERT INTO activity_events(site_id,type,actor,occurred_at)
            SELECT $2,'fixture.capacity','{"system":true}'::jsonb,now()
            FROM slots CROSS JOIN LATERAL generate_series(1,slots.count)
            RETURNING id
          ), notices AS (
            INSERT INTO notifications(activity_event_id,recipient_member_id,status,channels)
            SELECT id,$3,'unread','["in-app"]'::jsonb FROM events RETURNING id
          ) INSERT INTO app_builder_push_jobs(device_id,notice_id,consent_revision,topic,due_at)
            SELECT $1,n.id,p.revision,'account',now()+interval '1 hour'
            FROM notices n JOIN app_builder_push_preferences p ON p.device_id=$1`,
          [deviceActor!.deviceId, spec.siteId, member.id],
        )
        const capacityCandidate = await extraNotice('moderation_warning')
        let reachedCapacity = false
        for (let i = 0; i < 4; i++) {
          if ((await scan()).capacity) {
            reachedCapacity = true
            break
          }
        }
        expect(reachedCapacity).toBe(true)
        expect(
          (
            await db.query(
              'SELECT count(*)::int AS count FROM app_builder_push_jobs WHERE device_id=$1 AND notice_id=$2',
              [deviceActor!.deviceId, capacityCandidate],
            )
          ).rows[0].count,
        ).toBe(0)
        await db.query(
          `UPDATE app_builder_push_jobs SET state='suppressed'
          WHERE device_id=$1 AND notice_id=(SELECT j.notice_id FROM app_builder_push_jobs j JOIN notifications n ON n.id=j.notice_id JOIN activity_events e ON e.id=n.activity_event_id
          WHERE j.device_id=$1 AND j.state='pending' AND e.type='fixture.capacity' ORDER BY j.notice_id LIMIT 1)`,
          [deviceActor!.deviceId],
        )
        const cycled = await runNativeFixturePushCycle(
          payload,
          spec,
          deviceActor!,
          () => 'accepted',
        )
        expect(cycled.admission.admitted).toBeGreaterThanOrEqual(1)
        expect(cycled.deliveries.length).toBeLessThanOrEqual(10)
        expect(
          (
            await db.query(
              'SELECT state FROM app_builder_push_jobs WHERE device_id=$1 AND notice_id=$2',
              [deviceActor!.deviceId, capacityCandidate],
            )
          ).rows[0].state,
        ).toBe('delivered')
        expect((await native('push-tap', '?id=' + capacityCandidate)).status).toBe(200)
        // Account deletion is a web reauthentication request, not native bearer finalization.
        const { POST: deleteAccount } = await import(
          '@/app/(frontend)/api/member-auth/delete/route'
        )
        const csrf = randomUUID()
        const deleteRequest = (token: string, includeCsrf = true) =>
          new Request(spec.origin + '/api/member-auth/delete', {
            method: 'POST',
            headers: {
              cookie: 'renegade-member=' + token + '; renegade-member-csrf=' + csrf,
              ...(includeCsrf ? { 'x-member-csrf': csrf } : {}),
            },
          })
        await db.query(
          "UPDATE member_sessions SET created_at=now()-interval '10 minutes' WHERE id=$1",
          [session.id],
        )
        expect((await deleteAccount(deleteRequest(oldToken, false))).status).toBe(403)
        const stale = await deleteAccount(deleteRequest(oldToken))
        expect(stale.status).toBe(409)
        expect(stale.headers.get('cache-control')).toContain('no-store')
        expect((await native('membership')).status).toBe(200)
        const freshToken = randomUUID()
        const freshSession = await payload.create({
          collection: 'member-sessions',
          data: {
            member: member.id,
            tokenHash: digest(freshToken),
            createdFrom: 'passkey',
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
          },
          overrideAccess: true,
        })
        const deletingStream = await native('inbox-stream')
        const deletingReader = deletingStream.body!.getReader()
        expect(new TextDecoder().decode((await deletingReader.read()).value)).toBe(
          'event: resync\ndata: {}\n\n',
        )
        const deletion = await deleteAccount(deleteRequest(freshToken))
        expect(deletion.status).toBe(200)
        expect(deletion.headers.get('cache-control')).toContain('no-store')
        expect(deletion.headers.get('set-cookie')).toContain('Max-Age=0')
        const receipt = await deletion.json()
        const pending = await payload.findByID({
          collection: 'members',
          id: member.id,
          overrideAccess: true,
        })
        expect(pending.status).toBe('deletion-pending')
        expect(pending.deletionPendingAt).toBe(receipt.requestedAt)
        expect((await deleteAccount(deleteRequest(freshToken))).status).toBe(401)
        expect((await native('push-preferences')).status).toBe(404)
        expect(
          (
            await db.query(
              'SELECT count(*)::int AS count FROM app_builder_push_scan WHERE device_id=$1',
              [deviceActor!.deviceId],
            )
          ).rows[0].count,
        ).toBe(0)
        // The existing open stream must recheck the revoked device before an
        // in-process canonical hint, and release rather than emit stale data.
        await new Promise((resolve) => setTimeout(resolve, 1100))
        const { communityRealtime } = await import('@/modules/community/realtime')
        communityRealtime.emitCommunityEvent({
          type: 'community.notification_dispatched',
          siteId: spec.siteId,
          recipientMemberId: member.id,
          payload: {},
          occurredAt: new Date().toISOString(),
        })
        expect((await deletingReader.read()).done).toBe(true)
        expect((await native('inbox-stream')).status).toBe(404)
        expect(
          (
            await db.query(
              'SELECT target_ciphertext,target_hash,replies,account FROM app_builder_push_preferences WHERE device_id=$1',
              [deviceActor!.deviceId],
            )
          ).rows[0],
        ).toEqual({ target_ciphertext: null, target_hash: null, replies: false, account: false })

        expect((await native('membership')).status).toBe(404)
        expect(
          (
            await db.query(
              `SELECT revoked_at FROM app_builder_native_devices WHERE actor_id=$1 AND audience='reader'`,
              [member.id],
            )
          ).rows.every((row) => row.revoked_at),
        ).toBe(true)
        expect(
          (
            await db.query('SELECT revoked_at FROM member_sessions WHERE member_id=$1', [member.id])
          ).rows.every((row) => row.revoked_at),
        ).toBe(true)
        await payload.delete({
          collection: 'member-sessions',
          id: freshSession.id,
          overrideAccess: true,
        })
      } finally {
        await payload.delete({ collection: 'entitlements', id: grant.id, overrideAccess: true })
        await payload.delete({ collection: 'supporters', id: supporter.id, overrideAccess: true })
        await payload.delete({
          collection: 'member-sessions',
          id: session.id,
          overrideAccess: true,
        })
        await payload.delete({ collection: 'member-site-roles', id: role.id, overrideAccess: true })
        // Preserve synthetic thread/room/block history in the explicitly disposable DB.
        // Direct member deletion is not the canonical account-deletion workflow.
      }

      expect(
        (
          await mediaGet(
            new Request(spec.origin + '/media/' + privateEp.assetId, {
              headers: { range: 'bytes=0-31', host },
            }),
            { params: Promise.resolve({ id: privateEp.assetId }) },
          )
        ).status,
      ).toBe(404)
    } finally {
      await payload.updateGlobal({
        slug: 'site-settings',
        data: { canonicalOriginsBySite: oldOrigins },
        overrideAccess: true,
      })
      await db.query('DELETE FROM app_builder_domain_proofs WHERE site_id=$1', [spec.siteId])
      for (const key of createdKeys) await storage.remove(key).catch(() => undefined)
    }
  })
  it('uses revocable staff passkey session, never reader cookies or caller-supplied actor IDs', async () => {
    const { GET, POST, PUT } = await import(
      '../../src/app/(frontend)/api/native/v1/[audience]/[appId]/[action]/route'
    )
    const { createPasskeySession } = await import('@/modules/operations/passkey-auth')
    const { loadConfig } = await import('@/modules/core/config')
    const owner = await payload.create({
      collection: 'users',
      data: {
        email: 'native-staff-' + randomUUID() + '@example.test',
        role: 'owner',
        isGlobalOwner: true,
      },
      overrideAccess: true,
    })
    const staff = AppSpecSchema.parse({
      ...staffFixture,
      features: [...staffFixture.features, 'publishing', 'moderation', 'job-actions'],
      // Separate synthetic tenant keeps the production direct-mode rate limiter intact.
      siteId: other.siteId,
      appId: randomUUID(),
      revision: 1,
      origin: other.origin,
      androidId: 'com.example.staff' + randomUUID().replaceAll('-', '').slice(0, 10),
      iosId: 'com.example.staff' + randomUUID().replaceAll('-', '').slice(0, 10),
    })
    await db.query(
      'INSERT INTO app_builder_apps(site_id,app_id,audience,latest_revision,android_id,version_code) VALUES($1,$2,$3,1,$4,1)',
      [staff.siteId, staff.appId, staff.audience, staff.androidId],
    )
    const hash = createHash('sha256').update(canonicalAppJSON(staff)).digest('hex')
    await db.query(
      'INSERT INTO app_builder_revisions(site_id,app_id,revision,spec,spec_digest,request_digest,idempotency_key,actor_id) VALUES($1,$2,1,$3,$4,$4,$5,$6)',
      [staff.siteId, staff.appId, JSON.stringify(staff), hash, randomUUID(), owner.id],
    )
    const settings = await payload.findGlobal({
      slug: 'site-settings',
      depth: 0,
      overrideAccess: true,
    })
    const oldOrigins = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: { ...oldOrigins, [staff.siteId]: staff.origin } },
      overrideAccess: true,
    })
    await db.query(
      'INSERT INTO app_builder_domain_proofs(site_id,origin,challenge_hash,challenge_expires,verified_until) VALUES($1,$2,$3,$4,$4)',
      [staff.siteId, staff.origin, 'a'.repeat(64), new Date(Date.now() + 3600_000)],
    )
    const staffSession = await createPasskeySession(
      { id: String(owner.id), email: owner.email },
      loadConfig().payloadSecret,
      async (sid, expires) => {
        await db.query('INSERT INTO admin_sessions(id,user_id,expires_at) VALUES($1,$2,$3)', [
          sid,
          owner.id,
          expires,
        ])
      },
    )
    const ctx = (action: string) => ({
      params: Promise.resolve({ audience: 'staff', appId: staff.appId, action }),
    })
    const request = (
      action: string,
      method = 'GET',
      body?: unknown,
      extra: Record<string, string> = {},
    ) =>
      new Request(staff.origin + '/api/native/v1/staff/' + staff.appId + '/' + action, {
        method,
        headers: {
          host: new URL(staff.origin).host,
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
          ...extra,
        },
        ...(body !== undefined
          ? { body: typeof body === 'string' ? body : JSON.stringify(body) }
          : {}),
      })
    try {
      const cap = await GET(request('capabilities'), ctx('capabilities'))
      expect(cap.status).toBe(200)
      expect(
        (await cap.json()).features.every((feature: { enabled: boolean }) => !feature.enabled),
      ).toBe(true)
      const auth = await POST(request('authorize', 'POST', input(staff)), ctx('authorize'))
      expect(auth.status).toBe(201)
      const id = new URL((await auth.json()).browserUrl).searchParams.get('request')!
      const form = 'request=' + id
      const hdr = { origin: staff.origin, 'content-type': 'application/x-www-form-urlencoded' }
      expect(
        (
          await POST(
            request('confirm', 'POST', form, { ...hdr, cookie: 'renegade-member=fake' }),
            ctx('confirm'),
          )
        ).status,
      ).toBe(404)
      const consent = await POST(
        request('confirm', 'POST', form, {
          ...hdr,
          cookie: 'renegade-passkey=' + staffSession.token,
        }),
        ctx('confirm'),
      )
      expect(consent.status).toBe(303)
      const code = new URL(consent.headers.get('location')!).searchParams.get('code')
      const exchanged = await POST(
        request('exchange', 'POST', { code, verifier, state, returnUri: input(staff).returnUri }),
        ctx('exchange'),
      )
      expect(exchanged.status).toBe(200)
      const credentials = await exchanged.json()
      const bearer = { authorization: 'Bearer ' + credentials.accessToken }
      expect((await GET(request('session', 'GET', undefined, bearer), ctx('session'))).status).toBe(
        200,
      )
      expect(
        (await GET(request('articles', 'GET', undefined, bearer), ctx('articles'))).status,
      ).toBe(404)
      const { GET: adminGet, POST: adminPost } = await import(
        '../../src/app/(frontend)/api/admin/app-builder/route'
      )
      const command = {
        action: 'staff-dashboard-grant',
        siteId: staff.siteId,
        input: {
          appId: staff.appId,
          actorId: String(owner.id),
          specRevision: 1,
          expectedRevision: 0,
          idempotencyKey: randomUUID(),
          dashboard: true,
        },
      }
      const adminOrigin = new URL(process.env.APP_URL ?? 'http://localhost:3000').origin
      const admin = (method: string, body?: unknown, extra: Record<string, string> = {}) =>
        new Request(
          adminOrigin +
            '/api/admin/app-builder?' +
            new URLSearchParams({
              site: staff.siteId,
              audience: 'staff',
              staffActor: String(owner.id),
            }),
          {
            method,
            headers: {
              host: new URL(adminOrigin).host,
              origin: adminOrigin,
              cookie: 'renegade-passkey=' + staffSession.token,
              'content-type': 'application/json',
              ...extra,
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
          },
        )
      const dashboard = (query = '') =>
        GET(request('staff-dashboard' + query, 'GET', undefined, bearer), ctx('staff-dashboard'))
      expect((await dashboard()).status).toBe(404)
      expect((await adminGet(admin('GET'))).status).toBe(200)
      expect(
        (await adminPost(admin('POST', command, { origin: 'https://foreign.example.test' })))
          .status,
      ).toBe(404)
      expect((await adminPost(admin('POST', command, { cookie: '' }))).status).toBe(404)
      expect(
        (
          await adminPost(
            admin('POST', { ...command, input: { ...command.input, actorId: randomUUID() } }),
          )
        ).status,
      ).toBe(404)
      const accepted = await adminPost(admin('POST', command))
      expect(accepted.status).toBe(200)
      const receipt = await accepted.json()
      expect(receipt.grant).toMatchObject({ dashboard: true, permissionRevision: 1 })
      expect(await (await adminPost(admin('POST', command))).json()).toEqual(receipt)
      expect(
        (
          await adminPost(
            admin('POST', { ...command, input: { ...command.input, dashboard: false } }),
          )
        ).status,
      ).toBe(409)
      const before = await payload.count({
        collection: 'content',
        where: { and: [{ site: { equals: staff.siteId } }, { status: { equals: 'draft' } }] },
        overrideAccess: true,
      })
      for (const [siteId, title] of [
        [staff.siteId, 'same draft'],
        [spec.siteId, 'foreign draft'],
      ]) {
        await payload.create({
          collection: 'content',
          data: {
            site: siteId,
            contentType: 'article',
            title,
            slug: 'native-draft-' + randomUUID().slice(0, 8),
            status: 'draft',
            visibility: 'private',
            body: fixtureRichText(),
          },
          overrideAccess: true,
        } as never)
      }
      const result = await dashboard()
      expect(result.status).toBe(200)
      expect(result.headers.get('cache-control')).toContain('no-store')
      expect(await result.json()).toMatchObject({
        siteId: staff.siteId,
        appId: staff.appId,
        permissionRevision: 1,
        counts: { drafts: before.totalDocs + 1 },
      })
      expect((await dashboard('?permissionRevision=2')).status).toBe(409)
      expect((await dashboard('?site=' + spec.siteId)).status).toBe(400)
      expect((await GET(request('staff-dashboard'), ctx('staff-dashboard'))).status).toBe(404)
      const revoke = await adminPost(
        admin('POST', {
          ...command,
          input: {
            ...command.input,
            expectedRevision: 1,
            idempotencyKey: randomUUID(),
            dashboard: false,
          },
        }),
      )
      expect(revoke.status).toBe(200)
      expect((await revoke.json()).grant).toMatchObject({ dashboard: false, permissionRevision: 2 })
      expect((await dashboard()).status).toBe(404)
      expect((await adminPost(admin('POST', command))).status).toBe(409)
      expect(
        (
          await adminPost(
            admin('POST', {
              ...command,
              input: { ...command.input, expectedRevision: 2, idempotencyKey: randomUUID() },
            }),
          )
        ).status,
      ).toBe(200)
      expect((await dashboard('?permissionRevision=1')).status).toBe(409)
      expect((await dashboard('?permissionRevision=3')).status).toBe(200)
      const { checkNativeActor } = await import('@/modules/app-builder/native-authority')
      const { nativeStaffDashboard } = await import('@/modules/app-builder/native-staff-dashboard')
      const verifiedActor = await store.authenticate(staff, credentials.accessToken, (a) =>
        checkNativeActor(payload, staff, a),
      )
      expect(verifiedActor).not.toBeNull()
      // Revoke the mobile grant during the dashboard count's final authority check.
      expect(
        await nativeStaffDashboard(payload, staff, verifiedActor!, async () => {
          const changed = await adminPost(
            admin('POST', {
              ...command,
              input: {
                ...command.input,
                expectedRevision: 3,
                idempotencyKey: randomUUID(),
                dashboard: false,
              },
            }),
          )
          expect(changed.status).toBe(200)
          return true
        }),
      ).toBeNull()
      expect((await dashboard()).status).toBe(404)
      const member = await payload.create({
        collection: 'members',
        data: {
          displayName: 'Staff scoped fixture',
          email: 'staff-scoped-' + randomUUID() + '@example.test',
          status: 'active',
        },
        overrideAccess: true,
      })
      const staffRole = await payload.create({
        collection: 'member-site-roles',
        data: { site: staff.siteId, member: member.id, role: 'contributor' },
        overrideAccess: true,
      })
      if (!member.email) throw Error('Fixture email missing.')
      const scopedUser = await payload.create({
        collection: 'users',
        data: { email: member.email, role: 'staff', member: member.id, isGlobalOwner: false },
        overrideAccess: true,
      })
      const scopedSession = await createPasskeySession(
        { id: String(scopedUser.id), email: scopedUser.email },
        loadConfig().payloadSecret,
        async (sid, expires) => {
          await db.query('INSERT INTO admin_sessions(id,user_id,expires_at) VALUES($1,$2,$3)', [
            sid,
            scopedUser.id,
            expires,
          ])
        },
      )
      const scopedActor = {
        actorId: String(scopedUser.id),
        sessionId: scopedSession.sessionId,
        audience: 'staff' as const,
      }
      const scopedCheck = (a: ActorBinding) => checkNativeActor(payload, staff, a)
      const scopedRequest = await store.begin(staff, input(staff))
      const scopedApproval = await store.approve(staff, scopedRequest, scopedActor, scopedCheck)
      expect(scopedApproval).not.toBeNull()
      const scopedCredentials = await store.exchange(
        staff,
        { code: scopedApproval!.code, verifier, state, returnUri: input(staff).returnUri },
        scopedCheck,
      )
      expect(scopedCredentials).not.toBeNull()
      const scopedBearer = { authorization: 'Bearer ' + scopedCredentials!.accessToken }
      const scopedDash = () =>
        GET(request('staff-dashboard', 'GET', undefined, scopedBearer), ctx('staff-dashboard'))
      expect((await scopedDash()).status).toBe(404)
      const grantScoped = await adminPost(
        admin('POST', {
          ...command,
          input: { ...command.input, actorId: String(scopedUser.id), idempotencyKey: randomUUID() },
        }),
      )
      expect(grantScoped.status).toBe(200)
      expect((await scopedDash()).status).toBe(200)
      // The existing dashboard grant cannot authorize any editorial action.
      const { nativeStaffEditorial } = await import('@/modules/app-builder/native-staff-editorial')
      const scopedNative = (await store.authenticate(
        staff,
        scopedCredentials!.accessToken,
        scopedCheck,
      ))!
      const ownerNative = (await store.authenticate(staff, credentials.accessToken, scopedCheck))!
      const drafts = await payload.find({
        collection: 'content',
        where: { and: [{ site: { equals: staff.siteId } }, { title: { equals: 'same draft' } }] },
        depth: 0,
        limit: 1,
        overrideAccess: true,
      })
      const draftId = String(drafts.docs[0].id)
      const read = { action: 'read', permissionRevision: 1, specRevision: 1, articleId: draftId }
      const runScoped = (raw: unknown) =>
        nativeStaffEditorial(payload, staff, scopedNative, scopedCredentials!.accessToken, raw)
      const runOwner = (raw: unknown) =>
        nativeStaffEditorial(payload, staff, ownerNative, credentials.accessToken, raw)
      expect((await runScoped(read)).status).toBe(404)
      const browse = (query = '', token = scopedBearer) =>
        GET(request('staff-drafts' + query, 'GET', undefined, token), ctx('staff-drafts'))
      expect((await browse()).status).toBe(404)

      const { setStaffDashboardGrant } = await import(
        '@/modules/app-builder/native-staff-dashboard'
      )
      const ownerScope = {
        siteId: staff.siteId,
        actorId: String(owner.id),
        canonicalOrigin: staff.origin,
        enabled: true,
        canRead: true,
        canWrite: true,
      }
      const grantEditorial = (
        actorId: string,
        expectedRevision: number,
        editorialActions: (
          | 'read'
          | 'submit'
          | 'approve'
          | 'proposal-read'
          | 'proposal-decide'
          | 'publish'
        )[],
      ) =>
        setStaffDashboardGrant(
          payload,
          ownerScope,
          staff,
          {
            appId: staff.appId,
            actorId,
            specRevision: 1,
            expectedRevision,
            idempotencyKey: randomUUID(),
            dashboard: false,
            editorialActions,
          },
          async () => ownerScope,
        )
      await grantEditorial(String(scopedUser.id), 1, ['read', 'submit', 'approve'])
      await expect(
        grantEditorial(String(scopedUser.id), 2, ['read', 'publish']),
      ).rejects.toMatchObject({ status: 404 })
      await grantEditorial(String(owner.id), 4, ['read', 'approve', 'publish'])
      const draftList = await browse()
      expect(draftList.status).toBe(200)
      expect(draftList.headers.get('cache-control')).toContain('no-store')
      const listDto = await draftList.json()
      expect(listDto).toMatchObject({
        permissionRevision: 2,
        siteId: staff.siteId,
        appId: staff.appId,
        drafts: expect.arrayContaining([
          expect.objectContaining({ id: draftId, title: 'same draft' }),
        ]),
      })
      expect(JSON.stringify(listDto)).not.toContain('foreign draft')
      expect(JSON.stringify(listDto)).not.toContain('plainTextProjection')
      expect((await browse('?permissionRevision=1')).status).toBe(409)
      expect((await browse('?site=' + spec.siteId)).status).toBe(400)
      const { nativeStaffDrafts } = await import('@/modules/app-builder/native-staff-drafts')
      const scopeCheck = async () =>
        (await store.authenticate(staff, scopedCredentials!.accessToken, scopedCheck))?.deviceId ===
        scopedNative.deviceId
      for (let i = 0; i < 22; i++) {
        await payload.create({
          collection: 'content',
          overrideAccess: true,
          data: {
            site: staff.siteId,
            contentType: 'article',
            title: 'Paged staff draft ' + i,
            slug: 'staff-page-' + randomUUID(),
            status: 'draft',
            visibility: 'private',
            body: fixtureRichText(),
          } as never,
        })
      }
      const firstPage = await nativeStaffDrafts(
        payload,
        staff,
        scopedNative,
        { cursor: null, permissionRevision: 2 },
        scopeCheck,
      )
      expect(firstPage.status).toBe(200)
      expect(firstPage.data?.drafts).toHaveLength(20)
      expect(firstPage.data?.nextCursor).toBeTruthy()
      const cursor = firstPage.data!.nextCursor!
      const secondPage = await nativeStaffDrafts(
        payload,
        staff,
        scopedNative,
        { cursor, permissionRevision: 2 },
        scopeCheck,
      )
      expect(secondPage.status).toBe(200)
      const firstIds = new Set(firstPage.data!.drafts.map((draft) => draft.id))
      expect(secondPage.data!.drafts.every((draft) => !firstIds.has(draft.id))).toBe(true)
      expect(secondPage.data!.drafts.length).toBeGreaterThan(0)
      expect(
        [...firstPage.data!.drafts, ...secondPage.data!.drafts].filter((draft) =>
          draft.title.startsWith('Paged staff draft '),
        ),
      ).toHaveLength(22)
      expect(
        (
          await nativeStaffDrafts(
            payload,
            staff,
            ownerNative,
            { cursor, permissionRevision: 5 },
            async () => true,
          )
        ).status,
      ).toBe(404)
      expect(
        (
          await nativeStaffDrafts(
            payload,
            staff,
            scopedNative,
            {
              cursor: cursor[0] === 'A' ? 'B' + cursor.slice(1) : 'A' + cursor.slice(1),
              permissionRevision: 2,
            },
            scopeCheck,
          )
        ).status,
      ).toBe(404)
      expect(
        (
          await nativeStaffDrafts(
            payload,
            staff,
            scopedNative,
            { cursor: null, permissionRevision: 2 },
            async () => false,
          )
        ).status,
      ).toBe(404)
      const staleRead = await runScoped(read)
      expect(staleRead.status).toBe(409)
      const editor = await runScoped({ ...read, permissionRevision: 2 })
      expect(editor.status).toBe(200)
      type ReviewedRevision = {
        revisionId: string
        revisionHash: string
        reviewDigest: string
        publicRevisionId: string | null
      }
      const reviewed = editor.data as ReviewedRevision
      const reviewInput = (
        r: ReviewedRevision,
        permissionRevision: number,
        action: 'submit' | 'approve',
      ) => ({
        ...read,
        permissionRevision,
        action,
        revisionId: r.revisionId,
        revisionHash: r.revisionHash,
        reviewDigest: r.reviewDigest,
        idempotencyKey: randomUUID(),
      })
      const commandReview = reviewInput(reviewed, 2, 'submit')
      const submitted = await runScoped(commandReview)
      expect(submitted.status).toBe(200)
      expect(submitted.data).toMatchObject({ workflowStatus: 'review', publicRevisionId: null })
      expect(await runScoped(commandReview)).toEqual(submitted)
      expect((await runScoped({ ...commandReview, revisionHash: 'changed' })).status).toBe(409)
      const scopedReview = (await runScoped({ ...read, permissionRevision: 2 }))
        .data as ReviewedRevision
      expect((await runScoped(reviewInput(scopedReview, 2, 'approve'))).status).toBe(403)
      const oldOwnerReview = (await runOwner({ ...read, permissionRevision: 5 }))
        .data as ReviewedRevision
      // A real canonical web edit replaces the revision after mobile read.
      await payload.update({
        collection: 'content',
        id: draftId,
        data: { body: fixtureRichText('Updated review fixture body.') },
        user: scopedUser,
        overrideAccess: false,
      })
      expect((await runOwner(reviewInput(oldOwnerReview, 5, 'approve'))).status).toBe(409)
      const newScopedReview = (await runScoped({ ...read, permissionRevision: 2 }))
        .data as ReviewedRevision
      expect(newScopedReview.revisionId).not.toBe(reviewed.revisionId)
      expect((await runScoped(reviewInput(newScopedReview, 2, 'submit'))).status).toBe(200)
      const newOwnerReview = (await runOwner({ ...read, permissionRevision: 5 }))
        .data as ReviewedRevision
      expect(
        (
          await runOwner({
            ...reviewInput(newOwnerReview, 5, 'approve'),
            reviewDigest: '0'.repeat(64),
          })
        ).status,
      ).toBe(409)
      const approvalCommand = reviewInput(newOwnerReview, 5, 'approve')
      const [decision, throughApi] = await Promise.all([
        runOwner(approvalCommand),
        POST(request('staff-editorial', 'POST', approvalCommand, bearer), ctx('staff-editorial')),
      ])
      expect(decision.status).toBe(200)
      expect(throughApi.status).toBe(200)
      expect(await throughApi.json()).toEqual(decision.data)
      const decisions = [decision]
      expect(decisions[0].data).toMatchObject({
        workflowStatus: 'approved',
        publicRevisionId: null,
        actorId: String(owner.id),
      })
      const savedDraft = await payload.findByID({
        collection: 'content',
        id: draftId,
        depth: 0,
        overrideAccess: true,
      })
      expect(savedDraft.status).toBe('approved')
      const reviewBundle = await db.query(
        'SELECT latest_published_revision_id FROM article_family_content WHERE content_id=$1',
        [draftId],
      )
      expect(reviewBundle.rows[0].latest_published_revision_id).toBeNull()
      const privateAudit = (
        savedDraft.auditMetadata as { cmosWorkflow: { reviewDecisions: unknown[] } }
      ).cmosWorkflow
      expect(privateAudit.reviewDecisions).toHaveLength(1)
      const foreignDrafts = await payload.find({
        collection: 'content',
        where: { and: [{ site: { equals: spec.siteId } }, { title: { equals: 'foreign draft' } }] },
        depth: 0,
        limit: 1,
        overrideAccess: true,
      })
      expect(
        (
          await runOwner({
            ...read,
            permissionRevision: 5,
            articleId: String(foreignDrafts.docs[0].id),
          })
        ).status,
      ).toBe(404)
      // The API entry point returns exact reviewed scope, never an anonymous draft.
      const readPath = 'staff-editorial?id=' + draftId + '&permissionRevision=5'
      const apiRead = await GET(request(readPath, 'GET', undefined, bearer), ctx('staff-editorial'))
      expect(apiRead.status).toBe(200)
      expect(await apiRead.json()).toMatchObject({ id: draftId, workflowStatus: 'approved' })
      expect((await GET(request(readPath), ctx('staff-editorial'))).status).toBe(404)
      // Existing public content must never disappear when a new draft is reviewed.
      const publicSlug = 'staff-public-' + randomUUID().slice(0, 8)
      const published = await payload.create({
        collection: 'content',
        data: {
          site: staff.siteId,
          title: 'Existing public fixture',
          slug: publicSlug,
          contentType: 'article',
          status: 'published',
          visibility: 'public',
          body: fixtureRichText('Public revision retained.'),
        },
        overrideAccess: true,
      } as never)
      const publicId = String(published.id)
      const { nativeReaderArticle } = await import('@/modules/app-builder/native-reader')
      const originalPublic = await nativeReaderArticle(payload, other, { id: publicId })
      expect(originalPublic).not.toBeNull()
      const editorial = await import('@/modules/editorial/persistence')
      const { importMarkdownToRichText } = await import('@/modules/editorial/markdown')
      const originalBundle = await editorial.loadBundleByArticleId(payload, publicId)
      const base = originalBundle.article.currentRevision
      await editorial.saveEditorialDraft(payload, {
        articleId: publicId,
        actor: { id: String(scopedUser.id), role: 'editor' },
        actorUserId: String(scopedUser.id),
        document: importMarkdownToRichText('Updated unpublished fixture, not public.').document,
        baseRevisionId: typeof base === 'string' ? base : String(base.id),
        mutationId: randomUUID(),
      })
      const publicBeforeReview = await nativeReaderArticle(payload, other, { id: publicId })
      expect(publicBeforeReview).not.toBeNull()
      const publicReview = await runScoped({ ...read, permissionRevision: 2, articleId: publicId })
      expect(publicReview.status).toBe(200)
      expect(publicReview.data).toMatchObject({
        actions: ['approve', 'read', 'submit'],
        workflowStatus: 'updated',
        publicRevisionId: expect.any(String),
      })
      const oldPublicRevision = publicReview.data as ReviewedRevision
      expect(
        (await runScoped({ ...reviewInput(oldPublicRevision, 2, 'submit'), articleId: publicId }))
          .status,
      ).toBe(200)
      const ownerPublicReview = await runOwner({
        ...read,
        permissionRevision: 5,
        articleId: publicId,
      })
      expect(ownerPublicReview.data).toMatchObject({ workflowStatus: 'review' })
      expect(await nativeReaderArticle(payload, other, { id: publicId })).toEqual(
        publicBeforeReview,
      )
      const publicApproval = await runOwner({
        ...reviewInput(ownerPublicReview.data as ReviewedRevision, 5, 'approve'),
        articleId: publicId,
      })
      expect(publicApproval.status).toBe(200)
      expect(publicApproval.data).toMatchObject({
        workflowStatus: 'approved',
        publicRevisionId: oldPublicRevision.publicRevisionId,
      })
      expect(await nativeReaderArticle(payload, other, { id: publicId })).toEqual(
        publicBeforeReview,
      )
      const reopenedPublic = await runOwner({ ...read, permissionRevision: 5, articleId: publicId })
      expect(reopenedPublic.data).toMatchObject({ workflowStatus: 'approved' })
      const durablePublic = await db.query(
        'SELECT c.status,af.lifecycle,af.latest_published_revision_id FROM content c JOIN article_family_content af ON af.content_id=c.id WHERE c.id=$1',
        [publicId],
      )
      expect(durablePublic.rows[0]).toMatchObject({
        status: 'updated',
        lifecycle: 'approved',
        latest_published_revision_id: oldPublicRevision.publicRevisionId,
      })
      // Lexical relationship nodes carry media via value, not a mediaId key.
      const inlineAsset = await payload.create({
        collection: 'media-assets',
        overrideAccess: true,
        data: {
          site: staff.siteId,
          title: 'Scoped publication rights fixture',
          kind: 'image',
          storageProvider: 'local',
          storageLocation: 'fixture-only/' + randomUUID() + '.png',
          publicPolicy: 'published-use',
          rightsStatus: 'approved',
          rightsExpiresAt: new Date(Date.now() - 60_000).toISOString(),
        },
      } as never)
      const media = await import('@/modules/media/workflow')
      const otherSiteMedia = await payload.create({
        collection: 'media-assets',
        overrideAccess: true,
        data: {
          site: spec.siteId,
          title: 'Other site media',
          kind: 'image',
          storageProvider: 'local',
          publicPolicy: 'published-use',
          rightsStatus: 'approved',
        },
      } as never)
      const scopeInput = {
        siteId: staff.siteId,
        content: published as unknown as Record<string, unknown>,
        articleId: String(originalBundle.article.id),
      }
      await expect(
        media.assertScopedEditorialMediaPublishable(payload, {
          ...scopeInput,
          revisionDocument: {
            root: {
              children: [
                { type: 'relationship', relationTo: 'media-assets', value: otherSiteMedia.id },
              ],
            },
          },
        }),
      ).rejects.toThrow(/unavailable/i)
      await expect(
        media.assertScopedEditorialMediaPublishable(payload, {
          ...scopeInput,
          revisionDocument: {
            root: {
              children: [{ type: 'relationship', relationTo: 'media-assets', value: randomUUID() }],
            },
          },
        }),
      ).rejects.toThrow(/unavailable/i)
      await expect(
        media.assertScopedEditorialMediaPublishable(payload, {
          ...scopeInput,
          revisionDocument: {
            root: { children: [{ type: 'relationship', relationTo: 'media-assets' }] },
          },
        }),
      ).rejects.toThrow(/unavailable/i)
      const nextDocument = importMarkdownToRichText('Second revised unpublished fixture.').document
      const root = nextDocument.document.root as { children: unknown[] }
      root.children.push({
        type: 'relationship',
        version: 2,
        relationTo: 'media-assets',
        value: inlineAsset.id,
      })
      const nextDraft = await editorial.saveEditorialDraft(payload, {
        articleId: publicId,
        actor: { id: String(scopedUser.id), role: 'editor' },
        actorUserId: String(scopedUser.id),
        document: nextDocument,
        baseRevisionId: oldPublicRevision.revisionId,
        mutationId: randomUUID(),
      })
      expect(nextDraft.article.lifecycle).toBe('updated')
      await editorial.requestEditorialReview(payload, {
        articleId: publicId,
        actor: { id: String(scopedUser.id), role: 'editor' },
      })
      expect((await editorial.loadBundleByArticleId(payload, publicId)).article.lifecycle).toBe(
        'review',
      )
      expect(await nativeReaderArticle(payload, other, { id: publicId })).toEqual(
        publicBeforeReview,
      )
      await editorial.decideEditorialReview(payload, {
        articleId: publicId,
        actor: { id: String(owner.id), role: 'publisher' },
        approved: true,
      })
      expect((await editorial.loadBundleByArticleId(payload, publicId)).article.lifecycle).toBe(
        'approved',
      )
      expect(await nativeReaderArticle(payload, other, { id: publicId })).toEqual(
        publicBeforeReview,
      )
      const liveWeb = await editorial.loadPublishedArticleBySlug(payload, publicSlug)
      expect(liveWeb.bodyText).toContain('Public revision retained.')
      expect(liveWeb.bodyText).not.toContain('Second revised unpublished fixture.')
      // Only an explicit canonical publish advances the immutable public pointer.
      const nextId =
        typeof nextDraft.article.currentRevision === 'string'
          ? nextDraft.article.currentRevision
          : String(nextDraft.article.currentRevision.id)
      await expect(
        editorial.publishReleaseArticle(payload, {
          articleId: publicId,
          revisionId: nextId,
          actorId: String(owner.id),
          key: randomUUID(),
        }),
      ).rejects.toThrow(/expired/i)
      expect(await nativeReaderArticle(payload, other, { id: publicId })).toEqual(
        publicBeforeReview,
      )
      await payload.update({
        collection: 'media-assets',
        id: inlineAsset.id,
        overrideAccess: true,
        data: { rightsExpiresAt: new Date(Date.now() + 86_400_000).toISOString() },
      })
      // Inject a fixture-only failure after the canonical pointer write but before
      // the targeted DAM receipt. Neither may commit alone.
      const failureFunction = 'fixture_pub_media_' + randomUUID().replaceAll('-', '')
      const failureTrigger = failureFunction + '_tr'
      await db.query(`CREATE FUNCTION ${failureFunction}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.target_id = '${publicId}' AND NEW.usage_key LIKE 'editorial-published:%' THEN RAISE EXCEPTION 'fixture media projection failure'; END IF;
        RETURN NEW; END; $$`)
      await db.query(
        `CREATE TRIGGER ${failureTrigger} BEFORE INSERT ON media_usages FOR EACH ROW EXECUTE FUNCTION ${failureFunction}()`,
      )
      try {
        await expect(
          editorial.publishReleaseArticle(payload, {
            articleId: publicId,
            revisionId: nextId,
            actorId: String(owner.id),
            key: randomUUID(),
          }),
        ).rejects.toMatchObject({
          cause: expect.objectContaining({
            message: expect.stringContaining('fixture media projection failure'),
          }),
        })
        expect(await nativeReaderArticle(payload, other, { id: publicId })).toEqual(
          publicBeforeReview,
        )
        expect((await editorial.loadBundleByArticleId(payload, publicId)).article.lifecycle).toBe(
          'approved',
        )
      } finally {
        await db.query(`DROP TRIGGER ${failureTrigger} ON media_usages`)
        await db.query(`DROP FUNCTION ${failureFunction}()`)
      }
      expect(
        await editorial.publishReleaseArticle(payload, {
          articleId: publicId,
          revisionId: nextId,
          actorId: String(owner.id),
          key: randomUUID(),
        }),
      ).toBe(true)
      expect(await media.publicMedia(payload, String(inlineAsset.id))).toMatchObject({
        id: inlineAsset.id,
      })
      const newlyPublished = await editorial.loadPublishedArticleBySlug(payload, publicSlug)
      expect(newlyPublished.bodyText).toContain('Second revised unpublished fixture.')
      const privateDraftAsset = await payload.create({
        collection: 'media-assets',
        overrideAccess: true,
        data: {
          site: staff.siteId,
          title: 'Draft-only image',
          kind: 'image',
          storageProvider: 'local',
          publicPolicy: 'published-use',
          rightsStatus: 'approved',
        },
      } as never)
      const privateDraftDocument = importMarkdownToRichText('Third draft not published.').document
      ;(privateDraftDocument.document.root as { children: unknown[] }).children.push({
        type: 'relationship',
        version: 2,
        relationTo: 'media-assets',
        value: privateDraftAsset.id,
      })
      const withdrawalDraft = await editorial.saveEditorialDraft(payload, {
        articleId: publicId,
        actor: { id: String(scopedUser.id), role: 'editor' },
        document: privateDraftDocument,
        baseRevisionId: nextId,
        mutationId: randomUUID(),
      })
      // Even an old/materialized approved usage cannot authorize a draft-only
      // image on an already-live article; the immutable public pointer wins.
      await payload.create({
        collection: 'media-usages',
        overrideAccess: true,
        data: {
          site: staff.siteId,
          media: privateDraftAsset.id,
          usageKey: 'fixture-draft-only:' + randomUUID(),
          usedBy: { relationTo: 'content', value: publicId },
          targetType: 'content',
          targetId: publicId,
          lifecycle: 'public',
          purpose: 'inline',
          approvedForPublic: true,
        } as never,
      })
      expect(await media.publicMedia(payload, String(privateDraftAsset.id))).toBeUndefined()
      // A new draft removes the image, but the old public revision still owns its bytes.
      expect(await media.publicMedia(payload, String(inlineAsset.id))).toMatchObject({
        id: inlineAsset.id,
      })
      await editorial.requestEditorialReview(payload, {
        articleId: publicId,
        actor: { id: String(scopedUser.id), role: 'editor' },
      })
      await editorial.unpublishEditorialArticle(payload, {
        articleId: publicId,
        actor: { id: String(owner.id), role: 'publisher' },
      })
      expect(await nativeReaderArticle(payload, other, { id: publicId })).toBeNull()
      await expect(editorial.loadPublishedArticleBySlug(payload, publicSlug)).rejects.toThrow()
      expect(await media.publicMedia(payload, String(inlineAsset.id))).toBeUndefined()
      const withdrawalId =
        typeof withdrawalDraft.article.currentRevision === 'string'
          ? withdrawalDraft.article.currentRevision
          : String(withdrawalDraft.article.currentRevision.id)
      await editorial.saveEditorialDraft(payload, {
        articleId: publicId,
        actor: { id: String(scopedUser.id), role: 'editor' },
        document: importMarkdownToRichText('Fourth draft after withdrawal.').document,
        baseRevisionId: withdrawalId,
        mutationId: randomUUID(),
      })
      expect(await nativeReaderArticle(payload, other, { id: publicId })).toBeNull()
      await payload.update({
        collection: 'content',
        id: publicId,
        data: { status: 'archived' },
        overrideAccess: true,
      })
      expect(await nativeReaderArticle(payload, other, { id: publicId })).toBeNull()
      const archivedReview = await runOwner({ ...read, permissionRevision: 5, articleId: publicId })
      expect(archivedReview.data).toMatchObject({ workflowStatus: 'archived' })
      expect(
        (
          await runOwner({
            ...reviewInput(archivedReview.data as ReviewedRevision, 5, 'approve'),
            articleId: publicId,
          })
        ).status,
      ).toBe(409)
      const proposalRead = { ...read, permissionRevision: 5, action: 'proposal-read' }
      expect((await runOwner(proposalRead)).status).toBe(404)
      const { createChangeProposal, getChangeProposal } = await import(
        '@/modules/editorial/change-proposals'
      )
      const proposalBundle = await editorial.loadBundleByArticleId(payload, draftId)
      const proposal = await createChangeProposal(payload, {
        articleId: String(proposalBundle.article.id),
        actor: { id: String(scopedUser.id), role: 'editor' },
        proposedDocument: importMarkdownToRichText('Native reviewed replacement.').document,
      })
      await grantEditorial(String(owner.id), 5, ['read', 'proposal-read', 'proposal-decide'])
      const proposalQuery = { ...proposalRead, permissionRevision: 6 }
      expect((await runOwner(proposalRead)).status).toBe(409)
      expect((await runScoped({ ...proposalQuery, permissionRevision: 2 })).status).toBe(404)
      const proposalList = await runOwner(proposalQuery)
      expect(proposalList.status).toBe(200)
      expect(proposalList.data).toMatchObject({
        proposals: [{ id: proposal.id, status: 'proposed', created_by: String(scopedUser.id) }],
        hasMore: false,
      })
      expect(
        (
          await runOwner({
            ...proposalQuery,
            articleId: String(foreignDrafts.docs[0].id),
            proposalId: proposal.id,
          })
        ).status,
      ).toBe(404)
      const proposalDetailPath =
        'staff-proposals?id=' + draftId + '&permissionRevision=6&proposalId=' + proposal.id
      const detailResponse = await GET(
        request(proposalDetailPath, 'GET', undefined, bearer),
        ctx('staff-proposals'),
      )
      expect(detailResponse.status).toBe(200)
      const detail = await detailResponse.json()
      expect(detail).toMatchObject({
        reviewAvailable: true,
        canDecide: true,
        proposal: {
          id: proposal.id,
          diff: proposal.diff,
          document: proposal.proposedDocument,
          created_by: String(scopedUser.id),
        },
      })
      const proposalCommand = {
        ...proposalQuery,
        action: 'proposal-decide',
        proposalId: proposal.id,
        proposalDigest: detail.proposalDigest,
        revisionId: detail.revisionId,
        revisionHash: detail.revisionHash,
        reviewDigest: detail.reviewDigest,
        idempotencyKey: randomUUID(),
        decision: 'accepted',
      }
      expect((await runOwner({ ...proposalCommand, proposalDigest: '0'.repeat(64) })).status).toBe(
        409,
      )
      const [acceptedProposal, acceptedApi] = await Promise.all([
        runOwner(proposalCommand),
        POST(request('staff-proposals', 'POST', proposalCommand, bearer), ctx('staff-proposals')),
      ])
      expect(acceptedProposal.status).toBe(200)
      expect(acceptedApi.status).toBe(200)
      expect(await acceptedApi.json()).toEqual(acceptedProposal.data)
      expect(acceptedProposal.data).toMatchObject({
        decision: 'accepted',
        publicRevisionId: null,
        actorId: String(owner.id),
        proposalId: proposal.id,
      })
      expect((await runOwner({ ...proposalCommand, decision: 'rejected' })).status).toBe(409)
      const decided = await getChangeProposal(payload, proposal.id)
      expect(decided).toMatchObject({
        status: 'accepted',
        decidedBy: String(owner.id),
        appliedRevisionId: (acceptedProposal.data as { revisionId: string }).revisionId,
      })
      const applied = await editorial.loadBundleByArticleId(payload, draftId)
      expect(applied.article.document).toEqual(proposal.proposedDocument)
      const ownProposal = await createChangeProposal(payload, {
        articleId: String(applied.article.id),
        actor: { id: String(owner.id), role: 'publisher' },
        proposedDocument: importMarkdownToRichText('Own proposal.').document,
      })
      const ownReview = await runOwner({ ...proposalQuery, proposalId: ownProposal.id })
      expect(ownReview.data).toMatchObject({ canDecide: false })
      const ownDetail = ownReview.data as ReviewedRevision & { proposalDigest: string }
      expect(
        (
          await runOwner({
            ...proposalCommand,
            proposalId: ownProposal.id,
            revisionId: ownDetail.revisionId,
            revisionHash: ownDetail.revisionHash,
            reviewDigest: ownDetail.reviewDigest,
            proposalDigest: ownDetail.proposalDigest,
            idempotencyKey: randomUUID(),
          })
        ).status,
      ).toBe(403)
      const staleProposal = await createChangeProposal(payload, {
        articleId: String(applied.article.id),
        actor: { id: String(scopedUser.id), role: 'editor' },
        proposedDocument: importMarkdownToRichText('Stale proposal body.').document,
      })
      const staleDetail = (await runOwner({ ...proposalQuery, proposalId: staleProposal.id }))
        .data as ReviewedRevision & { proposalDigest: string }
      await editorial.saveEditorialDraft(payload, {
        articleId: draftId,
        actor: { id: String(scopedUser.id), role: 'editor' },
        document: importMarkdownToRichText('Newer canonical edit.').document,
        baseRevisionId: staleDetail.revisionId,
        mutationId: randomUUID(),
      })
      expect(
        (
          await runOwner({
            ...proposalCommand,
            proposalId: staleProposal.id,
            revisionId: staleDetail.revisionId,
            revisionHash: staleDetail.revisionHash,
            reviewDigest: staleDetail.reviewDigest,
            proposalDigest: staleDetail.proposalDigest,
            idempotencyKey: randomUUID(),
          })
        ).status,
      ).toBe(409)
      expect((await getChangeProposal(payload, staleProposal.id))?.status).toBe('proposed')
      // A fresh rejection is durable without a new revision.
      const rejectedProposal = await createChangeProposal(payload, {
        articleId: String(applied.article.id),
        actor: { id: String(scopedUser.id), role: 'editor' },
        proposedDocument: importMarkdownToRichText('Rejected proposal.').document,
      })
      const rejectedDetail = (await runOwner({ ...proposalQuery, proposalId: rejectedProposal.id }))
        .data as ReviewedRevision & { proposalDigest: string }
      const rejection = await runOwner({
        ...proposalCommand,
        proposalId: rejectedProposal.id,
        revisionId: rejectedDetail.revisionId,
        revisionHash: rejectedDetail.revisionHash,
        reviewDigest: rejectedDetail.reviewDigest,
        proposalDigest: rejectedDetail.proposalDigest,
        idempotencyKey: randomUUID(),
        decision: 'rejected',
      })
      expect(rejection.status).toBe(200)
      expect(rejection.data).toMatchObject({
        decision: 'rejected',
        revisionId: rejectedDetail.revisionId,
      })
      expect((await getChangeProposal(payload, rejectedProposal.id))?.status).toBe('rejected')
      // Native acceptance creates a separate draft even if the existing article is live.
      const liveProposalContent = await payload.create({
        collection: 'content',
        data: {
          site: staff.siteId,
          title: 'Public proposal fixture',
          slug: 'staff-proposal-live-' + randomUUID().slice(0, 8),
          contentType: 'article',
          status: 'published',
          visibility: 'public',
          body: fixtureRichText('Public before proposal.'),
        },
        overrideAccess: true,
      } as never)
      const liveProposalId = String(liveProposalContent.id)
      const liveBefore = await nativeReaderArticle(payload, other, { id: liveProposalId })
      expect(liveBefore).not.toBeNull()
      const liveBundle = await editorial.loadBundleByArticleId(payload, liveProposalId)
      const liveProposal = await createChangeProposal(payload, {
        articleId: String(liveBundle.article.id),
        actor: { id: String(scopedUser.id), role: 'editor' },
        proposedDocument: importMarkdownToRichText('Unpublished proposal replacement.').document,
      })
      expect((await runOwner({ ...proposalQuery, proposalId: liveProposal.id })).status).toBe(404)
      const liveDetail = (
        await runOwner({ ...proposalQuery, articleId: liveProposalId, proposalId: liveProposal.id })
      ).data as ReviewedRevision & { proposalDigest: string }
      const liveDecision = await runOwner({
        ...proposalCommand,
        articleId: liveProposalId,
        proposalId: liveProposal.id,
        revisionId: liveDetail.revisionId,
        revisionHash: liveDetail.revisionHash,
        reviewDigest: liveDetail.reviewDigest,
        proposalDigest: liveDetail.proposalDigest,
        idempotencyKey: randomUUID(),
      })
      expect(liveDecision.status).toBe(200)
      expect(liveDecision.data).toMatchObject({
        decision: 'accepted',
        publicRevisionId: liveDetail.publicRevisionId,
      })
      expect(await nativeReaderArticle(payload, other, { id: liveProposalId })).toEqual(liveBefore)
      expect(
        (await editorial.loadBundleByArticleId(payload, liveProposalId)).article.document,
      ).toEqual(liveProposal.proposedDocument)
      await grantEditorial(String(owner.id), 6, ['read'])
      expect((await runOwner(proposalCommand)).status).toBe(404)

      // Separate exact reviewed publication intent: browser auth alone cannot publish.
      const stepSource = await payload.create({
        collection: 'content',
        overrideAccess: true,
        data: {
          site: staff.siteId,
          contentType: 'article',
          title: 'Native publication fixture',
          slug: 'staff-publish-' + randomUUID(),
          status: 'draft',
          visibility: 'public',
          body: fixtureRichText('Reviewed content for exact passkey publication.'),
        } as never,
      })
      const stepId = String(stepSource.id)
      const stepRead = await runScoped({ ...read, articleId: stepId, permissionRevision: 2 })
      expect(stepRead.status).toBe(200)
      expect(
        (
          await runScoped({
            ...reviewInput(stepRead.data as ReviewedRevision, 2, 'submit'),
            articleId: stepId,
          })
        ).status,
      ).toBe(200)
      await grantEditorial(String(owner.id), 7, ['read', 'approve', 'publish'])
      const reviewStep = await runOwner({ ...read, articleId: stepId, permissionRevision: 8 })
      expect(
        (
          await runOwner({
            ...reviewInput(reviewStep.data as ReviewedRevision, 8, 'approve'),
            articleId: stepId,
          })
        ).status,
      ).toBe(200)
      const stepRev = (await runOwner({ ...read, articleId: stepId, permissionRevision: 8 }))
        .data as ReviewedRevision
      const prepare = {
        ...reviewInput(stepRev, 8, 'approve'),
        articleId: stepId,
        action: 'publish-prepare',
        idempotencyKey: randomUUID(),
      }
      expect((await runOwner(prepare)).status).toBe(404) // custom origin cannot weaken canonical WebAuthn
      const oldUrl = process.env.APP_URL
      const proofSessions: string[] = []
      try {
        process.env.APP_URL = staff.origin
        const prepared = await runOwner(prepare)
        expect(prepared.status).toBe(200)
        const intent = prepared.data as {
          intentId: string
          browserUrl: string
          publicRevisionId: null
        }
        expect(intent.publicRevisionId).toBeNull()
        expect(intent.browserUrl).toContain(staff.origin + '/login?reason=signin-required&next=')
        expect((await runOwner(prepare)).data).toEqual(intent)
        const command = {
          ...prepare,
          action: 'publish',
          idempotencyKey: randomUUID(),
          intentId: intent.intentId,
        }
        expect((await runOwner(command)).status).toBe(428)
        expect(await nativeReaderArticle(payload, other, { id: stepId })).toBeNull()
        const browser = await import('@/modules/app-builder/native-staff-publish')
        expect(
          (await browser.staffPublishBrowser(payload, staff, ownerNative, intent.intentId, true))
            .status,
        ).toBe(428)
        const freshSession = async (verified: boolean, actorUser = owner) => {
          const r = await createPasskeySession(
            { id: String(actorUser.id), email: actorUser.email },
            loadConfig().payloadSecret,
            async (sid, expires) => {
              await db.query(
                'INSERT INTO admin_sessions(id,user_id,expires_at,authentication_method) VALUES($1,$2,$3,$4)',
                [sid, actorUser.id, expires, verified ? 'webauthn-verified' : null],
              )
            },
          )
          proofSessions.push(r.sessionId)
          return r
        }
        const recovery = await freshSession(false)
        expect(
          (
            await browser.staffPublishBrowser(
              payload,
              staff,
              { ...ownerNative, sessionId: recovery.sessionId },
              intent.intentId,
              true,
            )
          ).status,
        ).toBe(428)
        const wrong = await freshSession(true, scopedUser)
        expect(
          (
            await browser.staffPublishBrowser(
              payload,
              staff,
              { ...scopedNative, sessionId: wrong.sessionId },
              intent.intentId,
              true,
            )
          ).status,
        ).toBe(404)
        const second = await runOwner({ ...prepare, idempotencyKey: randomUUID() })
        expect(second.status).toBe(200)
        // Real WebAuthn verification through canonical HTTP options/complete, using
        // a disposable cryptographic P-256 authenticator (not a physical handset).
        const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
        const jwk = key.publicKey.export({ format: 'jwk' })
        const credentialId = randomBytes(32).toString('base64url')
        const cose = Buffer.concat([
          Buffer.from('a5010203262001215820', 'hex'),
          Buffer.from(jwk.x!, 'base64url'),
          Buffer.from('225820', 'hex'),
          Buffer.from(jwk.y!, 'base64url'),
        ])
        await db.query(
          "INSERT INTO passkeys(user_id,credential_id,public_key,device_type) VALUES($1,$2,$3,'singleDevice')",
          [owner.id, credentialId, cose.toString('base64url')],
        )
        const passkeyOptions = (
          await import('../../src/app/(frontend)/api/auth/passkey/options/route')
        ).POST
        const passkeyComplete = (
          await import('../../src/app/(frontend)/api/auth/passkey/complete/route')
        ).POST
        const authRequest = (path: string, body: unknown) =>
          new Request(staff.origin + path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
        const optionResponse = await passkeyOptions(
          authRequest('/api/auth/passkey/options', { email: owner.email }),
        )
        expect(optionResponse.status).toBe(200)
        const options = (await optionResponse.json()).options
        const assertion = (flags: number) => {
          const client = Buffer.from(
            JSON.stringify({
              type: 'webauthn.get',
              challenge: options.challenge,
              origin: staff.origin,
              crossOrigin: false,
            }),
          )
          const auth = Buffer.alloc(37)
          createHash('sha256').update(new URL(staff.origin).hostname).digest().copy(auth)
          auth[32] = flags
          auth.writeUInt32BE(1, 33)
          const signature = sign(
            'sha256',
            Buffer.concat([auth, createHash('sha256').update(client).digest()]),
            key.privateKey,
          )
          return {
            id: credentialId,
            rawId: credentialId,
            type: 'public-key',
            clientExtensionResults: {},
            response: {
              clientDataJSON: client.toString('base64url'),
              authenticatorData: auth.toString('base64url'),
              signature: signature.toString('base64url'),
            },
          }
        }
        expect(
          (await passkeyComplete(authRequest('/api/auth/passkey/complete', assertion(1)))).status,
        ).toBe(400) // no user verification
        const verified = await passkeyComplete(
          authRequest('/api/auth/passkey/complete', assertion(5)),
        )
        expect(verified.status).toBe(200)
        expect(
          (await passkeyComplete(authRequest('/api/auth/passkey/complete', assertion(5)))).status,
        ).toBe(400) // challenge consumed
        const webCookie = { cookie: verified.headers.get('set-cookie')!.split(';')[0] }
        const { nativeBrowserActor } = await import('@/modules/app-builder/native-authority')
        const passkey = (await nativeBrowserActor(payload, staff, new Headers(webCookie)))!
        expect(passkey).not.toBeNull()
        proofSessions.push(passkey.sessionId)
        expect(
          (
            await db.query('SELECT authentication_method FROM admin_sessions WHERE id=$1', [
              passkey.sessionId,
            ])
          ).rows[0].authentication_method,
        ).toBe('webauthn-verified')
        await db.query('DELETE FROM passkeys WHERE credential_id=$1', [credentialId])

        const page = await GET(
          request('publish-confirm?intent=' + intent.intentId, 'GET', undefined, webCookie),
          ctx('publish-confirm'),
        )
        expect(page.status).toBe(200)
        expect(await page.text()).toContain('Native publication fixture')
        expect(
          (
            await POST(
              request('publish-confirm', 'POST', 'intent=' + intent.intentId, {
                ...webCookie,
                ...hdr,
                origin: 'https://foreign.example.test',
              }),
              ctx('publish-confirm'),
            )
          ).status,
        ).toBe(404)
        const confirm = await POST(
          request('publish-confirm', 'POST', 'intent=' + intent.intentId, { ...webCookie, ...hdr }),
          ctx('publish-confirm'),
        )
        expect(confirm.status).toBe(200)
        expect(await nativeReaderArticle(payload, other, { id: stepId })).toBeNull()
        // One new session cannot confirm a different intent even for the same article.
        expect(
          (
            await browser.staffPublishBrowser(
              payload,
              staff,
              { ...ownerNative, sessionId: passkey.sessionId },
              (second.data as { intentId: string }).intentId,
              true,
            )
          ).status,
        ).toBe(409)
        // A revoked proof session or expired intent cannot publish, even after confirmation.
        await db.query('UPDATE admin_sessions SET revoked_at=clock_timestamp() WHERE id=$1', [
          passkey.sessionId,
        ])
        expect((await runOwner(command)).status).toBe(428)
        await db.query('UPDATE admin_sessions SET revoked_at=NULL WHERE id=$1', [passkey.sessionId])
        await db.query(
          "UPDATE app_builder_staff_publish_intents SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
          [intent.intentId],
        )
        expect((await runOwner(command)).status).toBe(428)
        await db.query(
          "UPDATE app_builder_staff_publish_intents SET expires_at=clock_timestamp()+interval '2 minutes' WHERE id=$1",
          [intent.intentId],
        )
        // Actual PostgreSQL failure after pointer and proof transition must roll them both back.
        const failSuffix = randomUUID().replaceAll('-', '')
        const failFn = 'native_receipt_' + failSuffix
        await db.query(`CREATE FUNCTION ${failFn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.idempotency_key='${command.idempotencyKey}'::uuid THEN RAISE EXCEPTION 'native step-up receipt fixture failure'; END IF; RETURN NEW; END $$`)
        await db.query(
          `CREATE TRIGGER ${failFn} BEFORE INSERT ON app_builder_staff_editorial_receipts FOR EACH ROW EXECUTE FUNCTION ${failFn}()`,
        )
        try {
          await expect(runOwner(command)).rejects.toMatchObject({
            cause: { message: 'native step-up receipt fixture failure' },
          })
          expect(await nativeReaderArticle(payload, other, { id: stepId })).toBeNull()
          expect(
            (
              await db.query(
                'SELECT consumed_at FROM app_builder_staff_publish_intents WHERE id=$1',
                [intent.intentId],
              )
            ).rows[0].consumed_at,
          ).toBeNull()
        } finally {
          await db.query(`DROP TRIGGER ${failFn} ON app_builder_staff_editorial_receipts`)
          await db.query(`DROP FUNCTION ${failFn}()`)
        }
        const [first, replay] = await Promise.all([runOwner(command), runOwner(command)])
        expect(first.status).toBe(200)
        expect(replay.data).toEqual(first.data)
        expect(first.data).toMatchObject({
          workflowStatus: 'published',
          publicRevisionId: stepRev.revisionId,
        })
        expect(await nativeReaderArticle(payload, other, { id: stepId })).not.toBeNull()
        expect((await runOwner({ ...command, intentId: randomUUID() })).status).toBe(409)
        await db.query(
          "UPDATE app_builder_staff_publish_intents SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
          [intent.intentId],
        )
        expect((await runOwner(command)).data).toEqual(first.data)
        await grantEditorial(String(owner.id), 8, ['read'])
        expect((await runOwner(command)).status).toBe(404)
      } finally {
        if (oldUrl === undefined) delete process.env.APP_URL
        else process.env.APP_URL = oldUrl
        for (const sid of proofSessions)
          await db.query('DELETE FROM admin_sessions WHERE id=$1', [sid])
      }
      // CAP53: a site contributor with a group moderator role may moderate only
      // that group's room. A peer room is visible but not manageable.
      const beforeGrant = await GET(
        request('staff-moderation', 'GET', undefined, scopedBearer),
        ctx('staff-moderation'),
      )
      expect(beforeGrant.status).toBe(404)
      const moderateGrant = await setStaffDashboardGrant(
        payload,
        ownerScope,
        staff,
        {
          appId: staff.appId,
          actorId: String(scopedUser.id),
          specRevision: 1,
          expectedRevision: 2,
          idempotencyKey: randomUUID(),
          dashboard: false,
          editorialActions: [],
          moderation: true,
        },
        async () => ownerScope,
      )
      expect(moderateGrant).toMatchObject({ permissionRevision: 3, moderation: true })
      const { createGroup, joinGroup, setGroupMemberRole } = await import(
        '@/modules/community/groups'
      )
      const { createRoom, listRoomMessages } = await import('@/modules/community/rooms')
      const { participateInRoom, requestRoomSpeaker } = await import(
        '@/modules/community/room-participation'
      )
      const { sendConversationMessage } = await import('@/modules/community/conversation-composer')
      const founder = await payload.create({
        collection: 'members',
        data: {
          displayName: 'Moderation fixture founder',
          email: 'mod-founder-' + randomUUID() + '@example.test',
          status: 'active',
        },
        overrideAccess: true,
      })
      await payload.create({
        collection: 'member-site-roles',
        data: { site: staff.siteId, member: founder.id, role: 'member' },
        overrideAccess: true,
      })
      const createModGroup = (name: string) =>
        createGroup(payload, {
          siteId: staff.siteId,
          creatorMemberId: String(founder.id),
          name: name + ' ' + randomUUID(),
          privacy: 'public',
          joinMode: 'open',
        })
      const ownGroup = await createModGroup('Allowed group'),
        peerGroup = await createModGroup('Peer group')
      for (const group of [ownGroup, peerGroup])
        await joinGroup(payload, {
          siteId: staff.siteId,
          groupId: group.id,
          memberId: String(member.id),
        })
      await setGroupMemberRole(payload, {
        siteId: staff.siteId,
        groupId: ownGroup.id,
        actorMemberId: String(founder.id),
        memberId: String(member.id),
        role: 'moderator',
      })
      const makeRoom = (groupId: string, title: string) =>
        createRoom(payload, {
          siteId: staff.siteId,
          creatorMemberId: String(founder.id),
          groupId,
          title,
          mode: 'theater',
          accessPolicy: 'members',
        })
      const ownRoom = await makeRoom(ownGroup.id, 'Allowed moderation room'),
        peerRoom = await makeRoom(peerGroup.id, 'Peer moderation room')
      await participateInRoom(payload, {
        siteId: staff.siteId,
        conversationId: ownRoom.id,
        memberId: String(founder.id),
      })
      await requestRoomSpeaker(payload, {
        siteId: staff.siteId,
        conversationId: ownRoom.id,
        memberId: String(founder.id),
      })
      const msg = await sendConversationMessage(payload, {
        siteId: staff.siteId,
        conversationId: ownRoom.id,
        senderId: String(founder.id),
        body: 'Reviewed moderation message',
        idempotencyKey: randomUUID(),
      })
      const { nativeStaffModeration } = await import(
        '@/modules/app-builder/native-staff-moderation'
      )
      const moderate = (command: unknown) =>
        nativeStaffModeration(payload, staff, scopedNative, scopedCredentials!.accessToken, command)
      const baseMod = { specRevision: 1, permissionRevision: 3 }
      const apiRooms = await GET(
        request('staff-moderation?permissionRevision=3', 'GET', undefined, scopedBearer),
        ctx('staff-moderation'),
      )
      expect(apiRooms.status).toBe(200)
      const list = await moderate({ ...baseMod, action: 'rooms' })
      expect(await apiRooms.json()).toEqual(list.data)
      expect(list.status).toBe(200)
      expect(JSON.stringify(list.data)).toContain(ownRoom.id)
      expect(JSON.stringify(list.data)).not.toContain(peerRoom.id)
      expect((await moderate({ ...baseMod, action: 'review', roomId: peerRoom.id })).status).toBe(
        404,
      )
      const details = async () => {
        const r = await moderate({ ...baseMod, action: 'review', roomId: ownRoom.id })
        expect(r.status).toBe(200)
        return r.data as {
          messages: {
            id: string
            bodyHtml: string
            decisions: { decision: string; reviewDigest: string }[]
          }[]
          speakerRequests: { id: string; decisions: { decision: string; reviewDigest: string }[] }[]
        }
      }
      const reviewMod = await details()
      const target = reviewMod.messages.find((m) => m.id === String(msg.id))!
      expect(target.bodyHtml).toContain('Reviewed moderation message')
      const modCommand = (targetId: string, decision: string, reviewDigest: string) => ({
        ...baseMod,
        action: 'decide',
        roomId: ownRoom.id,
        targetId,
        decision,
        reviewDigest,
        reason: 'Fixture moderation rationale',
        idempotencyKey: randomUUID(),
      })
      const pin = modCommand(
        target.id,
        'pin',
        target.decisions.find((d) => d.decision === 'pin')!.reviewDigest,
      )
      expect((await moderate({ ...pin, reason: ' ' })).status).toBe(400)
      expect((await moderate({ ...pin, roomId: peerRoom.id })).status).toBe(404)
      const [pinned, apiPinned] = await Promise.all([
        moderate(pin),
        POST(request('staff-moderation', 'POST', pin, scopedBearer), ctx('staff-moderation')),
      ])
      expect(pinned.status).toBe(200)
      expect(apiPinned.status).toBe(200)
      expect(await apiPinned.json()).toEqual(pinned.data)
      expect((await moderate({ ...pin, reason: 'Changed intent' })).status).toBe(409)
      const modView = {
        siteId: staff.siteId,
        conversationId: ownRoom.id,
        memberId: String(member.id),
      }
      expect((await listRoomMessages(payload, modView)).pinned).toMatchObject({ id: target.id })
      expect(
        (
          await moderate(
            modCommand(
              target.id,
              'remove',
              target.decisions.find((d) => d.decision === 'remove')!.reviewDigest,
            ),
          )
        ).status,
      ).toBe(409)
      const freshMod = await details()
      const pinnedTarget = freshMod.messages.find((m) => m.id === target.id)!
      const unpin = modCommand(
        target.id,
        'unpin',
        pinnedTarget.decisions.find((d) => d.decision === 'unpin')!.reviewDigest,
      )
      expect((await moderate(unpin)).status).toBe(200)
      const afterUnpin = await details()
      const removeTarget = afterUnpin.messages.find((m) => m.id === target.id)!
      const remove = modCommand(
        target.id,
        'remove',
        removeTarget.decisions.find((d) => d.decision === 'remove')!.reviewDigest,
      )
      const modFail = 'fixture_mod_' + randomUUID().replaceAll('-', '')
      await db.query(`CREATE FUNCTION ${modFail}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.target_id='${remove.targetId}'::uuid AND NEW.action='remove' THEN RAISE EXCEPTION 'fixture private moderation audit failure'; END IF; RETURN NEW; END $$`)
      await db.query(
        `CREATE TRIGGER ${modFail} BEFORE INSERT ON room_moderation_audit FOR EACH ROW EXECUTE FUNCTION ${modFail}()`,
      )
      try {
        await expect(moderate(remove)).rejects.toMatchObject({
          message: 'fixture private moderation audit failure',
        })
        expect(JSON.stringify(await listRoomMessages(payload, modView))).toContain(
          'Reviewed moderation message',
        )
        expect(
          (
            await db.query(
              'SELECT idempotency_key FROM app_builder_staff_moderation_receipts WHERE device_id=$1 AND idempotency_key=$2',
              [scopedNative.deviceId, remove.idempotencyKey],
            )
          ).rows,
        ).toHaveLength(0)
      } finally {
        await db.query(`DROP TRIGGER ${modFail} ON room_moderation_audit`)
        await db.query(`DROP FUNCTION ${modFail}()`)
      }
      const removed = await moderate(remove)
      expect(removed.status).toBe(200)
      expect((await moderate(remove)).data).toEqual(removed.data)
      expect(JSON.stringify(await listRoomMessages(payload, modView))).not.toContain(
        'Reviewed moderation message',
      )
      const speaker = (await details()).speakerRequests.find((r) => r.id === String(founder.id))!
      const approveSpeaker = modCommand(
        speaker.id,
        'approve-speaker',
        speaker.decisions.find((d) => d.decision === 'approve-speaker')!.reviewDigest,
      )
      expect((await moderate(approveSpeaker)).status).toBe(200)
      expect(
        (
          await db.query(
            'SELECT status FROM room_speaker_requests WHERE conversation_id=$1 AND member_id=$2',
            [ownRoom.id, founder.id],
          )
        ).rows[0].status,
      ).toBe('approved')
      await participateInRoom(payload, modView)
      await requestRoomSpeaker(payload, modView)
      const otherSpeaker = (await details()).speakerRequests.find(
        (r) => r.id === String(member.id),
      )!
      const decline = modCommand(
        otherSpeaker.id,
        'decline-speaker',
        otherSpeaker.decisions.find((d) => d.decision === 'decline-speaker')!.reviewDigest,
      )
      expect((await moderate(decline)).status).toBe(200)
      expect(
        (
          await db.query(
            'SELECT status FROM room_speaker_requests WHERE conversation_id=$1 AND member_id=$2',
            [ownRoom.id, member.id],
          )
        ).rows[0].status,
      ).toBe('declined')
      const auditRows = await db.query(
        'SELECT action,reason,actor_member_id FROM room_moderation_audit WHERE site_id=$1 AND conversation_id=$2 ORDER BY created_at',
        [staff.siteId, ownRoom.id],
      )
      expect(auditRows.rows.map((r) => r.action)).toEqual([
        'pin',
        'unpin',
        'remove',
        'approve-speaker',
        'decline-speaker',
      ])
      expect(
        auditRows.rows.every(
          (r) => r.reason === 'Fixture moderation rationale' && r.actor_member_id === member.id,
        ),
      ).toBe(true)
      expect(JSON.stringify(await listRoomMessages(payload, modView))).not.toContain(
        'Fixture moderation rationale',
      )
      // Lock a real membership change first; the in-flight moderation must wait,
      // then re-read the committed demotion instead of using old authority.
      const afterMessage = await sendConversationMessage(payload, {
        siteId: staff.siteId,
        conversationId: ownRoom.id,
        senderId: String(founder.id),
        body: 'Must survive concurrent demotion',
        idempotencyKey: randomUUID(),
      })
      const afterReview = (await details()).messages.find((m) => m.id === String(afterMessage.id))!
      const racing = modCommand(
        afterReview.id,
        'remove',
        afterReview.decisions.find((d) => d.decision === 'remove')!.reviewDigest,
      )
      const roleClient = await db.connect()
      try {
        await roleClient.query('BEGIN')
        await roleClient.query(
          "UPDATE group_memberships SET role='member' WHERE group_id=$1 AND member_id=$2",
          [ownGroup.id, member.id],
        )
        const pending = moderate(racing)
        let blocked = false
        for (let i = 0; i < 60; i++) {
          const waiting = await db.query(
            "SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT id FROM group_memberships WHERE group_id=%'",
          )
          if (waiting.rows.length) {
            blocked = true
            break
          }
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        await roleClient.query('COMMIT')
        expect(blocked).toBe(true)
        expect((await pending).status).toBe(404)
      } finally {
        await roleClient.query('ROLLBACK')
        roleClient.release()
      }
      expect(JSON.stringify(await listRoomMessages(payload, modView))).toContain(
        'Must survive concurrent demotion',
      )
      expect((await moderate(remove)).status).toBe(404)
      // CAP54: exact device-bound resumable uploads into the canonical media library.
      const uploadGrant = await setStaffDashboardGrant(
        payload,
        ownerScope,
        staff,
        {
          appId: staff.appId,
          actorId: String(scopedUser.id),
          specRevision: 1,
          expectedRevision: 3,
          idempotencyKey: randomUUID(),
          dashboard: false,
          editorialActions: [],
          mediaUpload: true,
        },
        async () => ownerScope,
      )
      expect(uploadGrant).toMatchObject({ permissionRevision: 4, mediaUpload: true })
      const { nativeStaffUpload } = await import('@/modules/app-builder/native-staff-upload')
      const { default: sharp } = await import('sharp')
      const { sha256 } = await import('@/modules/media/upload-staging')
      const { mediaStorage } = await import('@/modules/media/storage')
      const bytes = await sharp(randomBytes(512 * 512 * 3), {
        raw: { width: 512, height: 512, channels: 3 },
      })
        .png()
        .toBuffer()
      expect(bytes.length).toBeGreaterThan(256 * 1024)
      const uploadBase = { specRevision: 1, permissionRevision: 4 }
      const upload = (command: unknown, body?: Uint8Array) =>
        nativeStaffUpload(
          payload,
          staff,
          scopedNative,
          scopedCredentials!.accessToken,
          command,
          body,
        )
      const init = {
        ...uploadBase,
        action: 'create',
        idempotencyKey: randomUUID(),
        filename: 'native-fixture.png',
        title: 'Native upload ' + randomUUID(),
        size: bytes.length,
        checksum: sha256(bytes),
      }
      const [created, throughUploadApi] = await Promise.all([
        upload(init),
        POST(request('staff-upload', 'POST', init, scopedBearer), ctx('staff-upload')),
      ])
      expect(created.status).toBe(200)
      expect(throughUploadApi.status).toBe(200)
      expect(await throughUploadApi.json()).toEqual(created.data)
      const session = (
        created.data as {
          session: {
            id: string
            chunkSize: number
            receivedBytes: number
            receivedChunks: number[]
          }
        }
      ).session
      expect(session.receivedBytes).toBe(0)
      expect((await upload({ ...init, title: 'Changed upload' })).status).toBe(409)
      const status = () => upload({ ...uploadBase, action: 'status', uploadId: session.id })
      const finalIndex = Math.ceil(bytes.length / session.chunkSize) - 1
      const part = (index: number) =>
        bytes.subarray(
          index * session.chunkSize,
          Math.min(bytes.length, (index + 1) * session.chunkSize),
        )
      const chunk = (index: number, uploadId = session.id) => ({
        ...uploadBase,
        action: 'chunk',
        uploadId,
        idempotencyKey: uploadId + ':' + index,
        index,
        start: index * session.chunkSize,
        total: bytes.length,
        checksum: sha256(part(index)),
      })
      const put = async (index: number, body: Uint8Array, uploadId = session.id) =>
        PUT(
          new Request(
            staff.origin +
              '/api/native/v1/staff/' +
              staff.appId +
              '/staff-upload-chunk?uploadId=' +
              uploadId +
              '&permissionRevision=4',
            {
              method: 'PUT',
              headers: {
                host: new URL(staff.origin).host,
                ...scopedBearer,
                'content-type': 'application/octet-stream',
                'content-range':
                  'bytes ' +
                  index * session.chunkSize +
                  '-' +
                  (index * session.chunkSize + body.byteLength - 1) +
                  '/' +
                  bytes.length,
                'x-upload-chunk-index': String(index),
                'x-upload-chunk-sha256': sha256(body),
                'idempotency-key': uploadId + ':' + index,
              },
              body: new Uint8Array(body).buffer,
            },
          ),
          ctx('staff-upload-chunk'),
        )
      const apiLast = await put(finalIndex, part(finalIndex))
      expect(apiLast.status).toBe(200)
      expect(await apiLast.json()).toMatchObject({ progress: { complete: false } })
      expect((await status()).data).toMatchObject({ session: { receivedChunks: [finalIndex] } })
      expect((await upload(chunk(finalIndex), part(finalIndex))).data).toMatchObject({
        progress: { received: 0 },
      })
      const wrong = Buffer.from(part(finalIndex))
      wrong[0] ^= 0xff
      expect((await upload({ ...chunk(finalIndex), checksum: sha256(wrong) }, wrong)).status).toBe(
        409,
      )
      const otherUpload = await upload({
        ...init,
        idempotencyKey: randomUUID(),
        title: 'Separate upload ' + randomUUID(),
      })
      expect(otherUpload.status).toBe(200)
      const otherId = (otherUpload.data as { session: { id: string } }).session.id
      expect((await upload({ ...chunk(0), uploadId: otherId }, part(0))).status).toBe(400)
      expect(
        (await upload({ ...uploadBase, action: 'status', uploadId: otherId })).data,
      ).toMatchObject({ session: { receivedBytes: 0 } })
      // Same actor, different native device cannot cross the canonical staging binding.
      const secondUploadDeviceRequest = await store.begin(staff, input(staff))
      const secondUploadDeviceApproval = (await store.approve(
        staff,
        secondUploadDeviceRequest,
        scopedActor,
        scopedCheck,
      ))!
      const secondUploadDeviceCredentials = (await store.exchange(
        staff,
        {
          code: secondUploadDeviceApproval.code,
          verifier,
          state,
          returnUri: input(staff).returnUri,
        },
        scopedCheck,
      ))!
      const otherUploadDevice = (await store.authenticate(
        staff,
        secondUploadDeviceCredentials.accessToken,
        scopedCheck,
      ))!
      expect(
        (
          await nativeStaffUpload(
            payload,
            staff,
            otherUploadDevice,
            secondUploadDeviceCredentials.accessToken,
            { ...uploadBase, action: 'status', uploadId: session.id },
          )
        ).status,
      ).toBe(404)
      expect(
        (
          await nativeStaffUpload(payload, staff, ownerNative, credentials.accessToken, {
            ...uploadBase,
            action: 'status',
            uploadId: session.id,
          })
        ).status,
      ).toBe(404)
      const resumeStatus = await GET(
        request(
          'staff-upload?uploadId=' + session.id + '&permissionRevision=4',
          'GET',
          undefined,
          scopedBearer,
        ),
        ctx('staff-upload'),
      )
      expect(resumeStatus.status).toBe(200)
      expect(
        (
          await GET(
            request(
              'staff-upload?uploadId=' + session.id + '&permissionRevision=4',
              'GET',
              undefined,
              { ...scopedBearer, host: new URL(spec.origin).host },
            ),
            ctx('staff-upload'),
          )
        ).status,
      ).toBe(404)
      expect(await resumeStatus.json()).toMatchObject({ session: { receivedChunks: [finalIndex] } })
      for (let i = 0; i < finalIndex; i++) {
        const next = await upload(chunk(i), part(i))
        expect(next.status).toBe(200)
        expect(next.data).toMatchObject({ progress: { complete: i === finalIndex - 1 } })
      }
      const finalize = {
        ...uploadBase,
        action: 'finalize',
        uploadId: session.id,
        idempotencyKey: session.id + ':finalize',
      }
      const [finalized, repeatedFinalize] = await Promise.all([upload(finalize), upload(finalize)])
      expect(finalized.status).toBe(200)
      expect(repeatedFinalize.data).toEqual(finalized.data)
      const assetId = (finalized.data as { asset: { id: string } }).asset.id
      const uploaded = await payload.findByID({
        collection: 'media-assets',
        id: assetId,
        depth: 0,
        overrideAccess: true,
      })
      expect(uploaded).toMatchObject({
        site: staff.siteId,
        owner: member.id,
        sourceUploadSessionId: session.id,
        checksum: sha256(bytes),
        mimeType: 'image/png',
      })
      const stored = await mediaStorage(loadConfig()).get(uploaded.storageLocation!)
      expect(sha256(stored!)).toBe(sha256(bytes))
      expect(
        (
          await db.query(
            'SELECT count(*)::int FROM media_assets WHERE source_upload_session_id=$1',
            [session.id],
          )
        ).rows[0].count,
      ).toBe(1)
      const { publicMedia } = await import('@/modules/media/workflow')
      expect(await publicMedia(payload, assetId)).toBeUndefined()
      const cancelCreated = await upload({
        ...init,
        idempotencyKey: randomUUID(),
        title: 'Cancel native upload ' + randomUUID(),
      })
      expect(cancelCreated.status).toBe(200)
      const cancelId = (cancelCreated.data as { session: { id: string } }).session.id
      expect((await upload(chunk(0, cancelId), part(0))).status).toBe(200)
      const cancelCmd = {
        ...uploadBase,
        action: 'cancel',
        uploadId: cancelId,
        idempotencyKey: cancelId + ':cancel',
      }
      const cancelled = await upload(cancelCmd)
      expect(cancelled.status).toBe(200)
      expect(cancelled.data).toMatchObject({ session: { state: 'cancelled' } })
      expect((await upload(cancelCmd)).data).toEqual(cancelled.data)
      expect(
        (
          await db.query('SELECT staging_cleared_at FROM media_upload_sessions WHERE id=$1', [
            cancelId,
          ])
        ).rows[0].staging_cleared_at,
      ).not.toBeNull()
      // Revoke the current grant during the bounded body read, after preflight
      // before any server-side staging. Native action must recheck and deny.
      let pulled = false
      const data = part(0)
      const stream = new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            if (pulled) return
            pulled = true
            await grantEditorial(String(scopedUser.id), 4, [])
            controller.enqueue(new Uint8Array(data))
            controller.close()
          },
        },
        { highWaterMark: 0 },
      )
      const during = await PUT(
        new Request(
          staff.origin +
            '/api/native/v1/staff/' +
            staff.appId +
            '/staff-upload-chunk?uploadId=' +
            otherId +
            '&permissionRevision=4',
          {
            method: 'PUT',
            headers: {
              host: new URL(staff.origin).host,
              ...scopedBearer,
              'content-type': 'application/octet-stream',
              'content-range': 'bytes 0-' + (data.byteLength - 1) + '/' + bytes.length,
              'x-upload-chunk-index': '0',
              'x-upload-chunk-sha256': sha256(data),
              'idempotency-key': otherId + ':0',
            },
            body: stream,
            duplex: 'half',
          } as RequestInit & { duplex: 'half' },
        ),
        ctx('staff-upload-chunk'),
      )
      expect(pulled).toBe(true)
      expect(during.status).toBe(404)
      expect((await status()).status).toBe(404)
      expect((await upload(chunk(0, otherId), part(0))).status).toBe(404)
      expect(
        Number(
          (
            await db.query('SELECT received_bytes FROM media_upload_sessions WHERE id=$1', [
              otherId,
            ])
          ).rows[0].received_bytes,
        ),
      ).toBe(0)
      // CAP55 explicit job actions grant, asset-derived scope, and actual worker outcome.
      const jobGrant = await setStaffDashboardGrant(
        payload,
        ownerScope,
        staff,
        {
          appId: staff.appId,
          actorId: String(scopedUser.id),
          specRevision: 1,
          expectedRevision: 5,
          idempotencyKey: randomUUID(),
          dashboard: false,
          editorialActions: [],
          jobActions: ['read', 'retry', 'cancel'],
        },
        async () => ownerScope,
      )
      expect(jobGrant).toMatchObject({
        permissionRevision: 6,
        jobActions: ['cancel', 'read', 'retry'],
      })
      const { nativeStaffJobActions } = await import(
        '@/modules/app-builder/native-staff-job-actions'
      )
      const { queueAssetVariantGeneration, standardRecipes } = await import(
        '@/modules/media/variants'
      )
      const { jobsRunLockKey, runJobByIdOnce } = await import('@/modules/operations/job-runner')
      const { uploadMedia } = await import('@/modules/media/workflow')
      const jobBase = { specRevision: 1, permissionRevision: 6 }
      const jobAction = (command: unknown) =>
        nativeStaffJobActions(payload, staff, scopedNative, scopedCredentials!.accessToken, command)
      const variant = await queueAssetVariantGeneration(payload, { assetId })
      const toCancel = await queueAssetVariantGeneration(payload, {
        assetId,
        recipeKeys: [Object.keys(standardRecipes)[0]],
      })
      expect(variant.id).not.toBe(toCancel.id)
      await payload.update({
        collection: 'payload-jobs',
        id: variant.id,
        overrideAccess: true,
        data: {
          hasError: true,
          error: { message: 'Fixture failure' },
          processing: false,
          totalTried: 4,
        },
      } as never)
      const foreignAsset = await uploadMedia(payload, loadConfig(), {
        user: owner as never,
        scope: { kind: 'site', siteId: spec.siteId },
        title: 'Foreign job fixture ' + randomUUID(),
        originalFilename: 'foreign.png',
        bytes,
      })
      const foreignJob = await queueAssetVariantGeneration(payload, {
        assetId: String((foreignAsset as { id: string }).id),
      })
      const arbitrary = randomUUID()
      await db.query(
        "INSERT INTO payload_jobs(id,task_slug,queue,input,has_error,error,processing) VALUES($1,'audience-email-delivery','operations',$2::jsonb,true,$3::jsonb,false)",
        [
          arbitrary,
          JSON.stringify({ mediaAssetId: assetId, idempotencyKey: 'fixture-no-execute' }),
          JSON.stringify({ message: 'Fixture terminal arbitrary job' }),
        ],
      )
      // Waveform tasks must have canonical creator-owned media, not merely an asset ID.
      await payload.update({
        collection: 'sites',
        id: staff.siteId,
        overrideAccess: true,
        data: {
          creatorPolicy: {
            enabled: true,
            selfServiceSpaces: true,
            quotas: { bytes: 10_000_000, uploadCount: 4, exportJobs: 2, processingMinutes: 1 },
          },
        },
      })
      await payload.update({
        collection: 'member-site-roles',
        id: staffRole.id,
        overrideAccess: true,
        data: { creatorCapabilities: ['media.upload', 'media.edit-own'] },
      })
      const creator = { siteId: staff.siteId, memberId: String(member.id) }
      const { uploadPrivateStudioFile } = await import('@/modules/creator-studio/studio-upload')
      const { captionAction } = await import('@/modules/creator-studio/media-edit-captions')
      // Synthetic one-second silent PCM, no music or external media.
      const wave = Buffer.alloc(44 + 16000 * 2)
      wave.write('RIFF', 0)
      wave.writeUInt32LE(wave.length - 8, 4)
      wave.write('WAVEfmt ', 8)
      wave.writeUInt32LE(16, 16)
      wave.writeUInt16LE(1, 20)
      wave.writeUInt16LE(1, 22)
      wave.writeUInt32LE(16000, 24)
      wave.writeUInt32LE(32000, 28)
      wave.writeUInt16LE(2, 32)
      wave.writeUInt16LE(16, 34)
      wave.write('data', 36)
      wave.writeUInt32LE(wave.length - 44, 40)
      const audio = await uploadPrivateStudioFile(
        payload,
        creator,
        new Request(staff.origin + '/upload?title=Waveform+fixture', {
          method: 'POST',
          headers: { 'content-type': 'audio/wav' },
          body: new Uint8Array(wave),
        }),
      )
      const waveJob = (await captionAction(payload, creator, audio.id, { action: 'waveform' })) as {
        id: string
      }
      expect(waveJob.id).toBeTruthy()
      await payload.update({
        collection: 'payload-jobs',
        id: waveJob.id,
        overrideAccess: true,
        data: {
          hasError: true,
          error: { message: 'Wave fixture failed' },
          processing: false,
          totalTried: 3,
        },
      })
      const listing = await jobAction({ ...jobBase, action: 'list' })
      expect(JSON.stringify(listing.data)).toContain(waveJob.id)
      const listingHttp = await GET(
        request('staff-jobs', 'GET', undefined, scopedBearer),
        ctx('staff-jobs'),
      )
      expect(listingHttp.status).toBe(200)
      expect(await listingHttp.json()).toEqual(listing.data)
      expect(listing.status).toBe(200)
      expect(JSON.stringify(listing.data)).toContain(variant.id)
      expect(JSON.stringify(listing.data)).not.toContain(foreignJob.id)
      expect(JSON.stringify(listing.data)).not.toContain(String(arbitrary))
      expect(JSON.stringify(listing.data)).not.toContain('Fixture failure')
      const reviewJobs = (
        listing.data as {
          jobs: { id: string; decisions: { decision: string; reviewDigest: string }[] }[]
        }
      ).jobs
      const review = reviewJobs.find((j) => j.id === variant.id)!
      const cancelReview = reviewJobs.find((j) => j.id === toCancel.id)!
      const commandJob = (jobId: string, decision: string, reviewDigest: string) => ({
        ...jobBase,
        action: 'decide',
        jobId,
        decision,
        reviewDigest,
        idempotencyKey: randomUUID(),
      })
      const retryJob = commandJob(
        variant.id,
        'retry',
        review.decisions.find((d) => d.decision === 'retry')!.reviewDigest,
      )
      expect((await jobAction({ ...retryJob, jobId: foreignJob.id })).status).toBe(404)
      expect((await jobAction({ ...retryJob, jobId: String(arbitrary) })).status).toBe(404)
      expect((await jobAction({ ...retryJob, reviewDigest: '0'.repeat(64) })).status).toBe(409)
      const lockClient = await db.connect()
      try {
        await lockClient.query('BEGIN')
        await lockClient.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
          jobsRunLockKey('media'),
        ])
        expect((await jobAction(retryJob)).status).toBe(409)
        await lockClient.query('COMMIT')
      } finally {
        await lockClient.query('ROLLBACK')
        lockClient.release()
      }
      const jobFail = 'job_audit_' + randomUUID().replaceAll('-', '')
      await db.query(`CREATE FUNCTION ${jobFail}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.idempotency_key='${retryJob.idempotencyKey}'::uuid THEN RAISE EXCEPTION 'fixture job audit failure'; END IF; RETURN NEW; END $$`)
      await db.query(
        `CREATE TRIGGER ${jobFail} BEFORE INSERT ON app_builder_staff_job_audit FOR EACH ROW EXECUTE FUNCTION ${jobFail}()`,
      )
      try {
        await expect(jobAction(retryJob)).rejects.toThrow()
        const state = await payload.findByID({
          collection: 'payload-jobs',
          id: variant.id,
          depth: 0,
          overrideAccess: true,
        })
        expect(state.hasError).toBe(true)
      } finally {
        await db.query(`DROP TRIGGER ${jobFail} ON app_builder_staff_job_audit`)
        await db.query(`DROP FUNCTION ${jobFail}()`)
      }
      const [requeued, replayJob] = await Promise.all([jobAction(retryJob), jobAction(retryJob)])
      expect(requeued.status).toBe(200)
      expect(replayJob.data).toEqual(requeued.data)
      const cancelJob = commandJob(
        toCancel.id,
        'cancel',
        cancelReview.decisions.find((d) => d.decision === 'cancel')!.reviewDigest,
      )
      const cancelledJob = await jobAction(cancelJob)
      expect(cancelledJob.status).toBe(200)
      expect((await jobAction(cancelJob)).data).toEqual(cancelledJob.data)
      expect(await runJobByIdOnce(payload, toCancel.id)).toMatchObject({
        ran: false,
        reason: 'terminal-error',
      })
      expect(await runJobByIdOnce(payload, variant.id)).toMatchObject({ ran: true })
      const jobDone = await payload.findByID({
        collection: 'payload-jobs',
        id: variant.id,
        depth: 0,
        overrideAccess: true,
      })
      expect(jobDone.completedAt).toBeTruthy()
      expect(jobDone.hasError).not.toBe(true)
      expect((await jobAction(retryJob)).data).toEqual(requeued.data)
      expect((await jobAction({ ...retryJob, decision: 'cancel' })).status).toBe(409)
      const waveReview = reviewJobs.find((j) => j.id === waveJob.id)!
      const waveRetry = commandJob(
        waveJob.id,
        'retry',
        waveReview.decisions.find((d) => d.decision === 'retry')!.reviewDigest,
      )
      await payload.update({
        collection: 'member-site-roles',
        id: staffRole.id,
        overrideAccess: true,
        data: { creatorCapabilities: ['media.upload'] },
      })
      expect((await jobAction(waveRetry)).status).toBe(404)
      await payload.update({
        collection: 'member-site-roles',
        id: staffRole.id,
        overrideAccess: true,
        data: { creatorCapabilities: ['media.upload', 'media.edit-own'] },
      })
      expect((await jobAction(waveRetry)).status).toBe(200)
      expect(await runJobByIdOnce(payload, waveJob.id)).toMatchObject({ ran: true })
      const actualWave = await payload.findByID({
        collection: 'media-assets',
        id: audio.id,
        depth: 0,
        overrideAccess: true,
      })
      expect(actualWave.waveformPeaks).toMatchObject({ sourceChecksum: actualWave.checksum })
      await grantEditorial(String(scopedUser.id), 6, [])
      expect((await jobAction(retryJob)).status).toBe(404)
      expect((await runScoped(commandReview)).status).toBe(404)
      await payload.delete({
        collection: 'member-site-roles',
        id: staffRole.id,
        overrideAccess: true,
      })
      expect((await scopedDash()).status).toBe(404)
      expect(
        (
          await adminPost(
            admin('POST', {
              ...command,
              input: {
                ...command.input,
                actorId: String(scopedUser.id),
                idempotencyKey: randomUUID(),
                expectedRevision: 7,
              },
            }),
          )
        ).status,
      ).toBe(404)
      await db.query('DELETE FROM admin_sessions WHERE id=$1', [scopedSession.sessionId])
      // A reader-scoped bearer cannot be used to enter the staff route.
      const readerRequest = await store.begin(other, input(other))
      const readerApproval = await store.approve(other, readerRequest, actor, async () => true)
      expect(readerApproval).not.toBeNull()
      const readerCredentials = await store.exchange(
        other,
        { code: readerApproval!.code, verifier, state, returnUri: input(other).returnUri },
        async () => true,
      )
      expect(readerCredentials).not.toBeNull()
      expect(
        (
          await GET(
            request('staff-dashboard', 'GET', undefined, {
              authorization: 'Bearer ' + readerCredentials!.accessToken,
            }),
            ctx('staff-dashboard'),
          )
        ).status,
      ).toBe(404)
      await db.query('UPDATE admin_sessions SET revoked_at=now() WHERE id=$1', [
        staffSession.sessionId,
      ])
      expect((await GET(request('session', 'GET', undefined, bearer), ctx('session'))).status).toBe(
        404,
      )
    } finally {
      await payload.updateGlobal({
        slug: 'site-settings',
        data: { canonicalOriginsBySite: oldOrigins },
        overrideAccess: true,
      })
      await db.query('DELETE FROM app_builder_staff_grants WHERE site_id=$1', [staff.siteId])
      await db.query('DELETE FROM app_builder_domain_proofs WHERE site_id=$1', [staff.siteId])
      await db.query('DELETE FROM admin_sessions WHERE id=$1', [staffSession.sessionId])
    }
  })
})
