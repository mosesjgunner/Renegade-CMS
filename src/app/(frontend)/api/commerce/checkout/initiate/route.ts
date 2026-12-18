import { bookingOptionsForCart } from '@/modules/monetization/booking-options'
import {
  readBookingCheckoutSelection,
  supportsBookingPaymentProvider,
} from '@/modules/monetization/checkout-booking-selection'
import {
  assertLiveCheckoutSeats,
  BookingHoldUnavailable,
} from '@/modules/monetization/checkout-booking-holds'
import { verifyCheckoutOffer } from '@/modules/commerce/loyalty-offers'
import { localTestCheckoutEnabled } from '@/modules/commerce/local-test-checkout'
import { verifyCsrf } from '@/modules/identity/member-identity'
import { assertCheckoutLoyaltyPayment } from '@/modules/commerce/loyalty-payment'
import { CheckoutLoyaltyRewardUnavailable } from '@/modules/commerce/loyalty-reward'
import { commerceTransactionDb } from '@/modules/commerce/transactions'
/* eslint-disable @typescript-eslint/no-explicit-any */
import config from '@payload-config'
import { freezeFulfillmentLines } from '@/modules/commerce/fulfillment-mapping'
import { bindCheckoutReferral } from '@/modules/commerce/referral-lifecycle'
import { createHash } from 'node:crypto'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { withExecutionLock } from '@/modules/operations/execution-lock'
import {
  createFixtureCryptoAdapter,
  assertCheckoutQuote,
  methodsForCart,
  sameCommerceScope,
  snapshotQuotedLines,
} from '@/modules/commerce/service'
import {
  assertDigitalDeliveryConfigured,
  assertDigitalAssetsReady,
} from '@/modules/commerce/digital-delivery'
import { safeRelativeRedirect } from '@/modules/core/external-boundary'
import { canAccessCommerceCart } from '@/modules/commerce/cart-access'
import { checkoutBindingKey, signGuestOrderToken } from '@/modules/commerce/payment-operations'
import { computeProposalIntegrityHash } from '@/modules/commerce/proposal'
import {
  configuredPaymentProvider,
  PaymentProviderError,
} from '@/modules/commerce/payment-provider'
import {
  createBtcpayAdapter,
  createCustodialCryptoAdapter,
  custodialCryptoConfigFromMerchant,
  resolveBtcpayApiKey,
} from '@/modules/commerce/adapters'

const id = (value: unknown) =>
  typeof value === 'string' ? value : (value as { id?: string } | null)?.id
const list = (value: unknown) => (Array.isArray(value) ? value : [])

function expectedCheckoutIntegrity(proposal: any, proposalCart: any) {
  // RC3-20: the proposal's priced lines define the payable set. Affiliate
  // lines were partitioned into the referral group before pricing, so they
  // are excluded from the integrity digest exactly as at proposal time.
  const pricedLineIds = new Set(
    list(proposal.pricingSnapshot?.lines).map((line: any) => String(line.lineId)),
  )
  const cartItems = pricedLineIds.size
    ? list(proposalCart.items).filter(
        (item: any) => !item.lineId || pricedLineIds.has(String(item.lineId)),
      )
    : list(proposalCart.items)
  return computeProposalIntegrityHash({
    id: String(proposal.id),
    cartId: String(proposalCart.id),
    cartVersion: Number(proposal.cartVersion),
    siteId: String(id(proposal.site)),
    currency: String(proposal.currency),
    grandTotalMinor: String(proposal.pricingSnapshot?.grandTotalMinor ?? ''),
    taxTotalMinor: String(proposal.pricingSnapshot?.taxTotalMinor ?? ''),
    netShippingMinor: String(proposal.pricingSnapshot?.netShippingMinor ?? ''),
    customerEmail: String(proposal.customer?.email ?? ''),
    buyerCountry: proposal.customer?.country,
    shippingPostalCode: proposal.shippingAddress?.normalized?.postalCode,
    loyaltyReward: proposal.pricingSnapshot?.loyaltyReward,
    bookingSelection: readBookingCheckoutSelection(proposal.pricingSnapshot),
    items: cartItems.map((item: any) => ({
      productId: String(item.productId),
      variantSku: String(item.variantSku),
      quantity: Number(item.quantity),
      unitPriceMinor: String(item.displaySnapshot?.unitPriceMinor ?? ''),
    })),
  })
}

const findCheckoutSession = (db: any, sessionId: string) =>
  db
    .findByID({
      collection: 'checkout-sessions',
      id: sessionId,
      depth: 1,
      overrideAccess: true,
    })
    .catch(() => null)
const findCheckoutCapability = (db: any, capabilityId: string) =>
  db
    .findByID({
      collection: 'payment-method-capabilities',
      id: capabilityId,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
async function resolveCheckoutRelation(
  db: any,
  collection: 'carts' | 'checkout-proposals',
  value: any,
) {
  return value && typeof value === 'object'
    ? value
    : value
      ? await db.findByID({ collection, id: id(value), depth: 0, overrideAccess: true })
      : null
}

/** Creates an action only after server-side scope/eligibility checks; redirects are not payment proof. */
export async function POST(request: Request) {
  if (
    request.headers.get('origin') &&
    request.headers.get('origin') !== new URL(request.url).origin &&
    request.headers.get('origin') !==
      `${new URL(request.url).protocol}//${request.headers.get('host') ?? ''}`
  )
    return NextResponse.json({ error: 'Invalid origin.' }, { status: 403 })
  const input = (await request.json()) as {
    sessionId?: string
    proposalId?: string
    capabilityId?: string
    returnUrl?: string
  }
  if (Boolean(input.sessionId) === Boolean(input.proposalId) || !input.capabilityId)
    return NextResponse.json(
      { error: 'proposalId (or sessionId) and capabilityId are required.' },
      { status: 400 },
    )
  const payload = await getPayload({ config })
  let canonicalId = input.proposalId ?? input.sessionId
  if (input.sessionId && localTestCheckoutEnabled(request.url)) {
    const current = await findCheckoutSession(payload, input.sessionId)
    if (!current) return NextResponse.json({ error: 'Session not found.' }, { status: 404 })
    const currentCart = await resolveCheckoutRelation(payload, 'carts', current.cart)
    if (!currentCart || !(await canAccessCommerceCart(payload, request, currentCart)))
      return NextResponse.json({ error: 'Checkout access denied.' }, { status: 403 })
    canonicalId = id(current.proposal) ?? canonicalId
  }
  const lockKey = `commerce.checkout.initiate:${canonicalId}`
  return withExecutionLock(payload, lockKey, () => initiateCheckout(payload, request, input))
}

async function initiateCheckout(
  payload: Awaited<ReturnType<typeof getPayload>>,
  request: Request,
  input: {
    sessionId?: string
    proposalId?: string
    capabilityId?: string
    returnUrl?: string
  },
) {
  const db: any = payload
  const settings: any = await db.findGlobal({
    slug: 'site-settings',
    depth: 0,
    overrideAccess: true,
  })
  if (!settings.adminExperience?.optionalCapabilities?.commerceCheckout)
    return NextResponse.json({ error: 'Commerce checkout is disabled.' }, { status: 503 })

  let proposal: any = null
  let session: any = null
  let sessionQuoteForRetry: any = null
  let sessionCartForRetry: any = null
  let verifiedRewardCapability: any = null

  async function verifyInCheckoutTransaction(
    verify: (tx: ReturnType<typeof commerceTransactionDb>) => Promise<unknown>,
  ) {
    const transactionID = await payload.db.beginTransaction()
    if (!transactionID) throw new Error('Transactional checkout storage is unavailable.')
    try {
      await verify(commerceTransactionDb(payload, transactionID))
      await payload.db.commitTransaction(transactionID)
    } catch (error) {
      await payload.db.rollbackTransaction(transactionID)
      throw error
    }
  }

  async function checkRewardQuote(candidate: any, candidateCart: any, existingSession?: any) {
    const reward = candidate?.pricingSnapshot?.loyaltyReward
    if (reward === undefined) return null
    try {
      if (!reward || typeof reward !== 'object' || Array.isArray(reward))
        throw new CheckoutLoyaltyRewardUnavailable()
      if (expectedCheckoutIntegrity(candidate, candidateCart) !== candidate.integrityHash)
        throw new CheckoutLoyaltyRewardUnavailable()
      if (!localTestCheckoutEnabled(request.url) || !verifyCsrf(request.headers))
        throw new CheckoutLoyaltyRewardUnavailable()
      if (
        existingSession &&
        (Number(existingSession.attempt) !== 1 || existingSession.state !== 'open')
      )
        throw new CheckoutLoyaltyRewardUnavailable()
      await verifyInCheckoutTransaction(async (tx) => {
        await verifyCheckoutOffer(tx, reward)
        await assertCheckoutLoyaltyPayment(tx, {
          proposalId: String(candidate.id),
          amountMinor: String(candidate.pricingSnapshot.grandTotalMinor),
          integrityHash: String(candidate.integrityHash),
          reward,
          sessionId: existingSession ? String(existingSession.id) : undefined,
        })
      })
      verifiedRewardCapability = await findCheckoutCapability(db, input.capabilityId!)
      if (
        verifiedRewardCapability?.providerKey !== 'deterministic-test' ||
        verifiedRewardCapability.family === 'crypto' ||
        verifiedRewardCapability.flow !== 'hosted'
      )
        throw new CheckoutLoyaltyRewardUnavailable()
    } catch (error) {
      if (!(error instanceof CheckoutLoyaltyRewardUnavailable)) throw error
      return NextResponse.json({ error: error.message }, { status: 409 })
    }
    return null
  }

  if (input.proposalId) {
    proposal = await db
      .findByID({
        collection: 'checkout-proposals',
        id: input.proposalId,
        depth: 1,
        overrideAccess: true,
      })
      .catch(() => null)
    if (!proposal) return NextResponse.json({ error: 'Proposal not found.' }, { status: 404 })
    const proposalExpired = proposal.expiresAt <= new Date().toISOString()
    let existingProposalSession: any = null
    if (proposal.state === 'consumed' && !proposalExpired) {
      const priorSessions = await db.find({
        collection: 'checkout-sessions',
        where: { proposal: { equals: proposal.id } },
        limit: 1,
        depth: 1,
        overrideAccess: true,
      })
      existingProposalSession = priorSessions.docs[0] ?? null
    }
    if (
      proposalExpired ||
      (proposal.state !== 'active' &&
        !(
          proposal.state === 'consumed' &&
          existingProposalSession &&
          ['open', 'pending', 'failed'].includes(String(existingProposalSession.state))
        ))
    ) {
      return NextResponse.json({ error: 'Proposal is expired or inactive.' }, { status: 409 })
    }
    const proposalCart: any =
      typeof proposal.cart === 'object'
        ? proposal.cart
        : await db
            .findByID({
              collection: 'carts',
              id: id(proposal.cart),
              depth: 0,
              overrideAccess: true,
            })
            .catch(() => null)
    if (!proposalCart || !(await canAccessCommerceCart(payload, request, proposalCart)))
      return NextResponse.json({ error: 'Checkout access denied.' }, { status: 403 })
    const rewardBlocked = await checkRewardQuote(proposal, proposalCart, existingProposalSession)
    if (rewardBlocked) return rewardBlocked
    const expectedIntegrity = expectedCheckoutIntegrity(proposal, proposalCart)
    if (
      Number(proposalCart.version) !== Number(proposal.cartVersion) ||
      proposal.integrityHash !== expectedIntegrity
    )
      return NextResponse.json(
        { error: 'Proposal integrity or cart version check failed.' },
        { status: 409 },
      )
  }

  if (input.sessionId) {
    session = await findCheckoutSession(db, input.sessionId)
    if (!session) return NextResponse.json({ error: 'Session not found.' }, { status: 404 })
    sessionCartForRetry = await resolveCheckoutRelation(db, 'carts', session.cart)
    if (
      !sessionCartForRetry ||
      !(await canAccessCommerceCart(payload, request, sessionCartForRetry))
    )
      return NextResponse.json({ error: 'Checkout access denied.' }, { status: 403 })
    sessionQuoteForRetry = await resolveCheckoutRelation(db, 'checkout-proposals', session.proposal)
    const rewardBlocked = await checkRewardQuote(sessionQuoteForRetry, sessionCartForRetry, session)
    if (rewardBlocked) return rewardBlocked
    if (verifiedRewardCapability) proposal = sessionQuoteForRetry
    if (
      session.state === 'failed' &&
      (!session.expiresAt || session.expiresAt > new Date().toISOString())
    ) {
      const nextAttempt = Number(session.attempt ?? 1) + 1
      const nextBindingKey =
        session.proposal && session.customerKey
          ? checkoutBindingKey({
              proposalId: String(id(session.proposal)),
              customerKey: String(session.customerKey),
              siteId: String(id(session.site)),
              amountMinor: String(session.amountMinor),
              currency: String(session.currency),
              attempt: nextAttempt,
            })
          : session.bindingKey
      session = await db.update({
        collection: 'checkout-sessions',
        id: session.id,
        data: {
          state: 'open',
          attempt: nextAttempt,
          ...(nextBindingKey ? { bindingKey: nextBindingKey } : {}),
        },
        depth: 1,
        overrideAccess: true,
      })
    } else if (session.state !== 'open')
      return NextResponse.json({ error: 'Checkout is not open.' }, { status: 409 })
  } else if (proposal) {
    const customerKey = createHash('sha256')
      .update(JSON.stringify(proposal.customer ?? {}))
      .digest('hex')
    const priorForProposal = await db.find({
      collection: 'checkout-sessions',
      where: { proposal: { equals: proposal.id } },
      limit: 1,
      depth: 1,
      overrideAccess: true,
    })
    const existingSession = priorForProposal.docs[0]
    if (existingSession) {
      if (existingSession.state === 'failed') {
        const nextAttempt = Number(existingSession.attempt ?? 1) + 1
        const nextBindingKey = checkoutBindingKey({
          proposalId: String(proposal.id),
          customerKey,
          siteId: String(id(proposal.site)),
          amountMinor: String(proposal.pricingSnapshot.grandTotalMinor),
          currency: String(proposal.currency),
          attempt: nextAttempt,
        })
        session = await db.update({
          collection: 'checkout-sessions',
          id: existingSession.id,
          data: {
            state: 'open',
            attempt: nextAttempt,
            bindingKey: nextBindingKey,
          },
          depth: 1,
          overrideAccess: true,
        })
      } else {
        session = existingSession
      }
    } else {
      const attempt = 1
      const bindingKey = checkoutBindingKey({
        proposalId: String(proposal.id),
        customerKey,
        siteId: String(id(proposal.site)),
        amountMinor: String(proposal.pricingSnapshot.grandTotalMinor),
        currency: String(proposal.currency),
        attempt,
      })
      // Create checkout session derived directly from immutable proposal
      session = await db.create({
        collection: 'checkout-sessions',
        data: {
          site: proposal.site,
          publication: proposal.publication,
          space: proposal.space,
          cart: id(proposal.cart),
          proposal: proposal.id,
          merchantConnection: id(proposal.merchantConnection),
          currency: proposal.currency,
          amountMinor: proposal.pricingSnapshot.grandTotalMinor,
          buyerCountry: proposal.shippingAddress?.normalized?.country ?? proposal.customer?.country,
          customerKey,
          attempt,
          bindingKey,
          state: 'open',
          expiresAt: proposal.expiresAt,
        },
        overrideAccess: true,
      })
    }
  }
  const cart = sessionCartForRetry ?? (await resolveCheckoutRelation(db, 'carts', session.cart))
  if (!sessionCartForRetry && !(await canAccessCommerceCart(payload, request, cart)))
    return NextResponse.json({ error: 'Checkout access denied.' }, { status: 403 })
  const merchantId = id(session.merchantConnection)
  if (!merchantId || id(cart.merchantConnection) !== merchantId)
    return NextResponse.json({ error: 'Cross-Space merchant cart denied.' }, { status: 403 })
  const merchant: any = await db.findByID({
    collection: 'merchant-connections',
    id: merchantId,
    depth: 0,
    overrideAccess: true,
  })
  const capability: any =
    verifiedRewardCapability ?? (await findCheckoutCapability(db, input.capabilityId!))
  if (!capability) return NextResponse.json({ error: 'Payment method not found.' }, { status: 404 })
  const scope = {
    siteId: id(session.site)!,
    spaceId: id(session.space)!,
    merchantConnectionId: merchantId,
  }
  if (
    !sameCommerceScope(scope, {
      siteId: id(cart.site)!,
      spaceId: id(cart.space)!,
      merchantConnectionId: id(cart.merchantConnection)!,
    }) ||
    !sameCommerceScope(scope, {
      siteId: id(merchant.site)!,
      spaceId: id(merchant.space)!,
      merchantConnectionId: merchant.id,
    }) ||
    !sameCommerceScope(scope, {
      siteId: id(capability.site)!,
      spaceId: id(capability.space)!,
      merchantConnectionId: id(capability.merchantConnection)!,
    })
  )
    return NextResponse.json({ error: 'Cross-site checkout scope denied.' }, { status: 403 })
  const boundProposal =
    proposal ??
    sessionQuoteForRetry ??
    (await resolveCheckoutRelation(db, 'checkout-proposals', session.proposal))
  const booking = readBookingCheckoutSelection(boundProposal?.pricingSnapshot)
  if (!booking && (await bookingOptionsForCart(payload, scope.siteId, list(cart.items))).required)
    return NextResponse.json({ error: 'Choose a time in a new booking quote.' }, { status: 409 })
  if (booking) {
    if (!supportsBookingPaymentProvider(capability.providerKey))
      return NextResponse.json(
        { error: 'Choose a supported payment method for this booking.' },
        { status: 422 },
      )
    try {
      await verifyInCheckoutTransaction((tx) =>
        assertLiveCheckoutSeats(
          tx,
          {
            proposalId: String(boundProposal.id),
            siteId: scope.siteId,
            slotId: booking.slotId,
            productId: booking.productId,
          },
          booking.seats,
        ),
      )
    } catch (error) {
      if (error instanceof BookingHoldUnavailable)
        return NextResponse.json({ error: error.message }, { status: 409 })
      throw error
    }
  }
  const recurring = list(cart.items).some((line: any) =>
    ['subscription', 'membership'].includes(line.kind),
  )
  if (recurring)
    return NextResponse.json(
      { error: 'Recurring items must use the subscription checkout flow.' },
      { status: 422 },
    )
  // A cart is selection only. Chargeable totals are recomputed from published catalog prices.
  const productIds = [
    ...new Set(
      list(cart.items)
        .map((line: any) => String(line.productId))
        .filter(Boolean),
    ),
  ]
  const products = await Promise.all(
    productIds.map((productId) =>
      db.findByID({ collection: 'products', id: productId, depth: 0, overrideAccess: true }),
    ),
  )
  try {
    assertDigitalDeliveryConfigured(products)
    await assertDigitalAssetsReady(payload, products, String(id(session.site)))
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Digital delivery is unavailable.' },
      { status: 503 },
    )
  }
  let quotedLines: any[]
  try {
    // RC3-20: quote only the proposal's priced (payable) lines. Referral
    // lines are never quoted — snapshotQuotedLines' affiliate rejection
    // remains the guard for flows without a partitioned proposal.
    const pricedIds = proposal
      ? new Set(list(proposal.pricingSnapshot?.lines).map((line: any) => String(line.lineId)))
      : new Set<string>()
    quotedLines = snapshotQuotedLines({
      cartLines: pricedIds.size
        ? list(cart.items).filter((item: any) => !item.lineId || pricedIds.has(String(item.lineId)))
        : list(cart.items),
      products,
      currency: session.currency,
    })
    if (proposal) {
      if (
        String(session.amountMinor) !== String(proposal.pricingSnapshot.grandTotalMinor) ||
        String(session.currency) !== String(proposal.currency)
      )
        throw new Error('Checkout amount differs from the immutable proposal.')
      const pricedLines = list(proposal.pricingSnapshot.lines)
      for (const line of quotedLines) {
        const priced = pricedLines.find(
          (candidate: any) =>
            String(candidate.productId) === line.productId &&
            String(candidate.variantSku) === line.variantSku,
        )
        if (
          !priced ||
          Number(priced.quantity) !== line.quantity ||
          String(priced.unitPriceMinor) !== line.unitAmountMinor
        )
          throw new Error('Proposal line differs from the current server catalog quote.')
      }
    } else
      assertCheckoutQuote({
        lines: quotedLines,
        currency: session.currency,
        amountMinor: session.amountMinor,
      })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Invalid checkout quote.' },
      { status: 409 },
    )
  }
  try {
    const address = proposal?.shippingAddress?.normalized ?? proposal?.shippingAddress
    await freezeFulfillmentLines(payload, quotedLines, products, {
      siteId: String(id(session.site)),
      merchantId: String(id(session.merchantConnection)),
      currency: String(session.currency),
      shipping: address
        ? {
            ...address,
            address1: address.address1 ?? address.line1,
            address2: address.address2 ?? address.line2,
          }
        : undefined,
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Fulfillment preflight unavailable.' },
      { status: 409 },
    )
  }
  const eligible = methodsForCart(
    [
      {
        ...capability,
        merchantConnectionId: id(capability.merchantConnection),
        merchantCountries: list(capability.merchantCountries),
        buyerCountries: list(capability.buyerCountries),
        presentmentCurrencies: list(capability.presentmentCurrencies),
        settlementCurrencies: list(capability.settlementCurrencies),
        requiredCustomerFields: list(capability.requiredCustomerFields),
      },
    ],
    {
      merchant: {
        siteId: String(session.site),
        spaceId: id(session.space),
        merchantConnectionId: merchantId,
      },
      merchantCountry: merchant.merchantCountry,
      buyerCountry: session.buyerCountry,
      currency: session.currency,
      amountMinor: session.amountMinor,
      recurring,
    },
    list(cart.items),
  )
  if (!eligible.length)
    return NextResponse.json(
      { error: 'Payment method is not eligible for this checkout.' },
      { status: 422 },
    )
  await bindCheckoutReferral(payload, request, String(session.id), String(id(session.site)))
  const existing = await db.find({
    collection: 'payment-intents',
    where: {
      and: [
        { checkoutSession: { equals: session.id } },
        ...(verifiedRewardCapability
          ? []
          : [
              { capabilityId: { equals: capability.id } },
              { state: { in: ['created', 'requires-action', 'pending'] } },
            ]),
      ],
    },
    limit: 1,
    overrideAccess: true,
  })
  if (existing.docs.length) {
    if (
      verifiedRewardCapability &&
      (id(existing.docs[0].capabilityId) !== String(capability.id) ||
        !['created', 'requires-action', 'pending'].includes(existing.docs[0].state))
    )
      return NextResponse.json({ error: 'Start a new quote for another payment.' }, { status: 409 })
    const attempts = await db.find({
      collection: 'payment-attempts',
      where: { paymentIntent: { equals: existing.docs[0].id } },
      sort: '-attempt',
      limit: 1,
      overrideAccess: true,
    })
    const previous = attempts.docs[0]
    let recoveredActionUrl: string | undefined
    if (previous?.providerReference && previous.state !== 'unknown') {
      try {
        recoveredActionUrl = (
          await configuredPaymentProvider(capability.providerKey).retrieve(
            previous.providerReference,
          )
        ).actionUrl
      } catch {
        // The durable prior attempt still wins. Reconciliation, not a new creation, resolves ambiguity.
      }
    }
    const replayResponse = NextResponse.json({
      sessionId: session.id,
      intentId: existing.docs[0].id,
      attemptId: previous?.id,
      state: previous?.state ?? existing.docs[0].state,
      flow: capability.flow,
      actionUrl: recoveredActionUrl,
      replay: true,
      instructions: capability.instructions,
    })
    if (!id(cart.member) && !id(cart.owner)) {
      const tokenSecret =
        process.env.COMMERCE_GUEST_ORDER_SECRET ??
        (process.env.NODE_ENV === 'production' ? '' : 'development-commerce-guest-secret-32')
      if (tokenSecret)
        replayResponse.cookies.set(
          `renegade_checkout_${session.id}`,
          signGuestOrderToken(
            {
              orderId: String(session.id),
              checkoutSessionId: String(session.id),
              siteId: String(id(session.site)),
              exp: Date.parse(session.expiresAt) + 30 * 24 * 60 * 60 * 1000,
            },
            tokenSecret,
          ),
          {
            httpOnly: true,
            sameSite: 'lax',
            secure: new URL(request.url).protocol === 'https:',
            path: '/',
            maxAge: 30 * 24 * 60 * 60,
          },
        )
    }
    return replayResponse
  }
  if (verifiedRewardCapability) {
    const rewardBlocked = await checkRewardQuote(boundProposal, cart, session)
    if (rewardBlocked) return rewardBlocked
  }
  const crypto = capability.family === 'crypto'
  const intent: any = await db.create({
    collection: 'payment-intents',
    data: {
      site: session.site,
      publication: session.publication,
      space: session.space,
      checkoutSession: session.id,
      merchantConnection: merchantId,
      capabilityId: capability.id,
      providerKey: capability.providerKey,
      amountMinor: session.amountMinor,
      currency: session.currency,
      state: 'requires-action',
      expiresAt: session.expiresAt,
      orderLines: quotedLines,
    },
    overrideAccess: true,
  })
  // RC3-20 SHOP-UX Pass 05: choosing a payment method supersedes the
  // buyer's earlier choices for this checkout. Any other still-open intent
  // is cancelled so a stale invoice or hosted page from a previous method
  // can no longer settle the order after the buyer switched — switching
  // methods must never double-charge or double-fulfill.
  await db.update({
    collection: 'payment-intents',
    where: {
      and: [
        { checkoutSession: { equals: session.id } },
        { id: { not_equals: intent.id } },
        { state: { in: ['created', 'requires-action', 'pending'] } },
      ],
    },
    data: { state: 'cancelled' },
    overrideAccess: true,
  })
  // RC3-20 SHOP-UX Pass 06: guest buyers reach their order page through a
  // possession-verified, expiring token cookie. The hosted-card path sets
  // it on its success response; the crypto paths must set it too, or a
  // guest who paid by crypto can never open their order status.
  const withGuestOrderCookie = (response: NextResponse) => {
    if (!id(cart.member) && !id(cart.owner)) {
      const tokenSecret =
        process.env.COMMERCE_GUEST_ORDER_SECRET ??
        (process.env.NODE_ENV === 'production' ? '' : 'development-commerce-guest-secret-32')
      if (tokenSecret) {
        const token = signGuestOrderToken(
          {
            orderId: String(session.id),
            checkoutSessionId: String(session.id),
            siteId: String(id(session.site)),
            exp: Date.parse(session.expiresAt) + 30 * 24 * 60 * 60 * 1000,
          },
          tokenSecret,
        )
        response.cookies.set(`renegade_checkout_${session.id}`, token, {
          httpOnly: true,
          sameSite: 'lax',
          secure: new URL(request.url).protocol === 'https:',
          path: '/',
          maxAge: 30 * 24 * 60 * 60,
        })
      }
    }
    return response
  }
  if (crypto && capability.providerKey === 'btcpay') {
    // RC3-20: BTCPay Server rail. The merchant's own BTCPay Server issues the
    // invoice; the FX quote is frozen on the intent at creation and the
    // invoice amount is pinned to it in BTC. Settlement is verified later by
    // querying that same server — never from a redirect or submitted hash.
    const btcpayConfig = (merchant.configuration ?? {}).btcpay ?? {}
    const keyResolution = resolveBtcpayApiKey(btcpayConfig)
    if (!keyResolution.ok && keyResolution.reason === 'plaintext-in-production')
      return NextResponse.json(
        {
          error:
            'BTCPay apiKey must be stored as encryptedApiKey; plaintext keys are refused in production.',
        },
        { status: 503 },
      )
    if (!keyResolution.ok && keyResolution.reason === 'decrypt-failed')
      return NextResponse.json(
        { error: 'BTCPay credentials could not be decrypted.' },
        { status: 503 },
      )
    if (!btcpayConfig.serverUrl || !btcpayConfig.storeId || !keyResolution.ok)
      return NextResponse.json(
        { error: 'BTCPay is not configured for this merchant.' },
        { status: 503 },
      )
    const resolvedBtcpayKey = keyResolution.ok ? keyResolution.apiKey : ''
    const btcpay = createBtcpayAdapter({
      serverUrl: String(btcpayConfig.serverUrl),
      storeId: String(btcpayConfig.storeId),
      apiKey: resolvedBtcpayKey,
      requiredConfirmations: Number(btcpayConfig.requiredConfirmations ?? 1),
    })
    try {
      const quote = await btcpay.quoteInvoiceAmount({
        amountMinor: String(intent.amountMinor),
        currency: String(intent.currency),
        now: new Date().toISOString(),
        buyerConfirmedConversion: true,
      })
      const invoice = await btcpay.createInvoice({
        intentId: intent.id,
        exactAmountAtomic: quote.exactAmountAtomic,
        expiresAt: intent.expiresAt,
        buyerEmail: proposal?.customer?.email ? String(proposal.customer.email) : undefined,
      })
      await db.update({
        collection: 'payment-intents',
        id: intent.id,
        data: {
          providerReference: `btcpay:${invoice.reference}`,
          state: 'pending',
          cryptoInvoice: invoice,
          fxQuote: quote.money,
        },
        overrideAccess: true,
      })
      await db.update({
        collection: 'checkout-sessions',
        id: session.id,
        data: { state: 'pending', selectedCapabilityId: capability.id },
        overrideAccess: true,
      })
      return withGuestOrderCookie(
        NextResponse.json({
          sessionId: session.id,
          intentId: intent.id,
          flow: 'qr',
          cryptoInvoice: invoice,
          fxQuote: quote.money,
          instructions: capability.instructions,
        }),
      )
    } catch (error) {
      await db.update({
        collection: 'payment-intents',
        id: intent.id,
        data: { state: 'failed' },
        overrideAccess: true,
      })
      await db.update({
        collection: 'checkout-sessions',
        id: session.id,
        data: { state: 'failed' },
        overrideAccess: true,
      })
      return NextResponse.json(
        {
          error: error instanceof Error ? error.message : 'BTCPay invoice creation failed.',
        },
        { status: 502 },
      )
    }
  }
  if (crypto && capability.providerKey === 'custodial-crypto') {
    // RC3-20 SHOP-UX Pass 05: custodial crypto rail. The buyer pays the
    // PROCESSOR's deposit address (or its Lightning address) — funds never
    // touch a merchant wallet. The FX quote, the processor fee and the
    // settlement mode are frozen on the intent at creation, exactly like
    // the BTCPay rail freezes its quote; settlement is verified later from
    // processor-reported observations.
    const custodialConfig = custodialCryptoConfigFromMerchant(merchant.configuration ?? {})
    if (!custodialConfig)
      return NextResponse.json(
        { error: 'Custodial crypto is not configured for this merchant.' },
        { status: 503 },
      )
    const custodial = createCustodialCryptoAdapter(custodialConfig)
    try {
      const quote = custodial.quoteInvoiceAmount({
        amountMinor: String(intent.amountMinor),
        currency: String(intent.currency),
        now: new Date().toISOString(),
        buyerConfirmedConversion: true,
      })
      const invoice = await custodial.createInvoice({
        intentId: intent.id,
        network: 'bitcoin',
        asset: 'BTC',
        exactAmountAtomic: quote.exactAmountAtomic,
        destination: custodialConfig.depositAddress,
        expiresAt: intent.expiresAt,
        requiredConfirmations: custodialConfig.requiredConfirmations ?? 1,
      })
      const fxQuote = {
        ...quote.money,
        processorName: custodialConfig.processorName,
        settlement: quote.settlement,
      }
      await db.update({
        collection: 'payment-intents',
        id: intent.id,
        data: {
          providerReference: `custodial:${intent.id}`,
          state: 'pending',
          cryptoInvoice: invoice,
          fxQuote,
        },
        overrideAccess: true,
      })
      await db.update({
        collection: 'checkout-sessions',
        id: session.id,
        data: { state: 'pending', selectedCapabilityId: capability.id },
        overrideAccess: true,
      })
      return withGuestOrderCookie(
        NextResponse.json({
          sessionId: session.id,
          intentId: intent.id,
          flow: 'qr',
          cryptoInvoice: invoice,
          fxQuote,
          custodial: {
            processorName: custodialConfig.processorName,
            settlementMode: custodialConfig.settlementMode,
            ...(custodialConfig.lightningAddress
              ? { lightningAddress: custodialConfig.lightningAddress }
              : {}),
          },
          instructions: capability.instructions,
        }),
      )
    } catch (error) {
      await db.update({
        collection: 'payment-intents',
        id: intent.id,
        data: { state: 'failed' },
        overrideAccess: true,
      })
      await db.update({
        collection: 'checkout-sessions',
        id: session.id,
        data: { state: 'failed' },
        overrideAccess: true,
      })
      return NextResponse.json(
        {
          error: error instanceof Error ? error.message : 'Custodial invoice creation failed.',
        },
        { status: 502 },
      )
    }
  }
  if (crypto) {
    const cryptoConfig = (merchant.configuration ?? {}).crypto ?? {}
    const network = String(
      cryptoConfig.network ?? (capability.providerKey.includes('doge') ? 'dogecoin' : 'evm:1'),
    )
    const asset = String(cryptoConfig.asset ?? (network === 'dogecoin' ? 'DOGE' : 'ETH'))
    const destination = String(cryptoConfig.destination ?? '')
    const exactAmountAtomic = String(cryptoConfig.exactAmountAtomic ?? intent.amountMinor)
    if (!destination)
      return NextResponse.json({ error: 'Crypto destination is not configured.' }, { status: 503 })
    const invoice = await createFixtureCryptoAdapter(capability.providerKey).createInvoice({
      intentId: intent.id,
      network,
      asset,
      destination,
      exactAmountAtomic,
      expiresAt: intent.expiresAt,
      requiredConfirmations: Number(cryptoConfig.requiredConfirmations ?? 1),
    })
    await db.update({
      collection: 'payment-intents',
      id: intent.id,
      data: { providerReference: 'crypto:' + intent.id, state: 'pending', cryptoInvoice: invoice },
      overrideAccess: true,
    })
    await db.update({
      collection: 'checkout-sessions',
      id: session.id,
      data: { state: 'pending', selectedCapabilityId: capability.id },
      overrideAccess: true,
    })
    return withGuestOrderCookie(
      NextResponse.json({
        sessionId: session.id,
        intentId: intent.id,
        flow: 'qr',
        cryptoInvoice: invoice,
        instructions: capability.instructions,
      }),
    )
  }
  let adapter
  try {
    adapter = configuredPaymentProvider(capability.providerKey)
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Provider is unavailable.' },
      { status: 503 },
    )
  }
  const attemptNumber = Number(session.attempt ?? 1)
  const attemptKey = `checkout:${session.id}:${attemptNumber}`
  const attempt: any = await db.create({
    collection: 'payment-attempts',
    data: {
      site: session.site,
      publication: session.publication,
      space: session.space,
      checkoutSession: session.id,
      paymentIntent: intent.id,
      proposal: id(session.proposal),
      merchantConnection: merchantId,
      attempt: attemptNumber,
      idempotencyKey: attemptKey,
      providerKey: adapter.key,
      providerContractVersion: adapter.contractVersion,
      providerImplementationVersion: adapter.metadata.implementationVersion,
      providerApiVersion: adapter.metadata.providerApiVersion,
      amountMinor: intent.amountMinor,
      currency: intent.currency,
      state: 'initiated',
      refundedAmountMinor: '0',
      expiresAt: intent.expiresAt,
    },
    overrideAccess: true,
  })
  const origin = process.env.APP_URL ?? new URL(request.url).origin
  const requestedReturnPath = safeRelativeRedirect(input.returnUrl, '/cart')
  const returnUrl = new URL('/checkout/return', origin)
  returnUrl.searchParams.set('session', String(session.id))
  returnUrl.searchParams.set('continue', requestedReturnPath)
  const cancelUrl = new URL('/checkout/cancel', origin)
  cancelUrl.searchParams.set('session', String(session.id))
  let action
  try {
    action = await adapter.createHostedCheckout({
      attemptId: String(attempt.id),
      idempotencyKey: attemptKey,
      amountMinor: intent.amountMinor,
      currency: intent.currency,
      description: `Order ${session.id}`,
      successUrl: returnUrl.toString(),
      cancelUrl: cancelUrl.toString(),
      expiresAt: intent.expiresAt,
      ...(proposal?.customer?.email ? { customerEmail: String(proposal.customer.email) } : {}),
      metadata: {
        renegade_attempt_id: String(attempt.id),
        renegade_session_id: String(session.id),
        renegade_site_id: String(id(session.site)),
      },
    })
  } catch (error) {
    const unknown = error instanceof PaymentProviderError && !error.outcomeKnown
    await db.update({
      collection: 'payment-attempts',
      id: attempt.id,
      data: {
        state: unknown ? 'unknown' : 'failed',
        ...(unknown
          ? { unknownSince: new Date().toISOString(), nextReconcileAt: new Date().toISOString() }
          : {}),
        failure: {
          code: error instanceof PaymentProviderError ? error.code : 'provider-error',
          message: error instanceof Error ? error.message : 'Provider checkout failed.',
        },
      },
      overrideAccess: true,
    })
    await db.update({
      collection: 'payment-intents',
      id: intent.id,
      data: { state: unknown ? 'pending' : 'failed' },
      overrideAccess: true,
    })
    await db.update({
      collection: 'checkout-sessions',
      id: session.id,
      data: { state: unknown ? 'pending' : 'failed' },
      overrideAccess: true,
    })
    return NextResponse.json(
      {
        intentId: intent.id,
        attemptId: attempt.id,
        state: unknown ? 'unknown' : 'failed',
        reconcileRequired: unknown,
      },
      { status: unknown ? 202 : 502 },
    )
  }
  await db.update({
    collection: 'payment-intents',
    id: intent.id,
    data: {
      providerReference: action.providerReference,
      state: action.state === 'processing' ? 'pending' : 'requires-action',
    },
    overrideAccess: true,
  })
  await db.update({
    collection: 'payment-attempts',
    id: attempt.id,
    data: {
      providerReference: action.providerReference,
      providerPaymentReference: action.providerPaymentReference,
      state: action.state,
    },
    overrideAccess: true,
  })
  await db.update({
    collection: 'checkout-sessions',
    id: session.id,
    data: {
      state: action.state === 'processing' ? 'pending' : 'open',
      selectedCapabilityId: capability.id,
      returnPath: requestedReturnPath,
      cancelPath: '/cart',
    },
    overrideAccess: true,
  })
  if (proposal) {
    await db.update({
      collection: 'checkout-proposals',
      id: proposal.id,
      data: { state: 'consumed' },
      overrideAccess: true,
    })
  }
  const response = NextResponse.json({
    sessionId: session.id,
    intentId: intent.id,
    attemptId: attempt.id,
    state: action.state,
    flow: 'hosted',
    actionUrl: action.actionUrl,
    instructions: capability.instructions,
  })
  if (!id(cart.member) && !id(cart.owner)) {
    const tokenSecret =
      process.env.COMMERCE_GUEST_ORDER_SECRET ??
      (process.env.NODE_ENV === 'production' ? '' : 'development-commerce-guest-secret-32')
    if (!tokenSecret)
      return NextResponse.json({ error: 'Guest order access is not configured.' }, { status: 503 })
    const token = signGuestOrderToken(
      {
        orderId: String(session.id),
        checkoutSessionId: String(session.id),
        siteId: String(id(session.site)),
        exp: Date.parse(session.expiresAt) + 30 * 24 * 60 * 60 * 1000,
      },
      tokenSecret,
    )
    response.cookies.set(`renegade_checkout_${session.id}`, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: new URL(request.url).protocol === 'https:',
      path: '/',
      maxAge: 30 * 24 * 60 * 60,
    })
  }
  return response
}
