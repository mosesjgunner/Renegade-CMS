import { readBookingCheckoutSelection } from '@/modules/monetization/checkout-booking-selection'
/* eslint-disable @typescript-eslint/no-explicit-any */
import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import {
  createFixtureCryptoAdapter,
  finalizeVerifiedOrder,
  verifySubmittedCryptoTransaction,
} from '@/modules/commerce/service'
import {
  createBtcpayAdapter,
  createCustodialCryptoAdapter,
  custodialCryptoConfigFromMerchant,
  resolveBtcpayApiKey,
} from '@/modules/commerce/adapters'
import { revokeOrderDigitalAccess } from '@/modules/commerce/digital-delivery'
import { withExecutionLock } from '@/modules/operations/execution-lock'
import { catalogSiteForHost } from '@/modules/commerce/site-scope'

const relationId = (value: any) =>
  typeof value === 'object' && value !== null ? String(value.id ?? '') : String(value ?? '')

/**
 * A settled payment whose chain/provider evidence is later invalidated
 * (reorg, invalidated invoice) must not keep its fulfillment standing: the
 * order drops to exception for operator reconciliation, the session reopens,
 * and digital access granted on the settlement is revoked. Physical
 * fulfillment already shipped is an operator decision, never automatic.
 */
async function downgradeSettledOrder(db: any, sessionId: string) {
  await db.update({
    collection: 'checkout-sessions',
    id: sessionId,
    data: { state: 'pending' },
    overrideAccess: true,
  })
  const orders = await db.find({
    collection: 'orders',
    where: { checkoutSession: { equals: sessionId } },
    limit: 1,
    overrideAccess: true,
  })
  if (orders.docs[0]) {
    await db.update({
      collection: 'orders',
      id: orders.docs[0].id,
      data: {
        state: 'exception',
        exception: {
          code: 'crypto_reorg_reconciliation_required',
          at: new Date().toISOString(),
        },
      },
      overrideAccess: true,
    })
    await revokeOrderDigitalAccess(db, String(orders.docs[0].id))
  }
}

/** A submitted hash is a lookup hint only; the configured adapter supplies chain facts. */
export async function POST(request: Request) {
  const input = (await request.json()) as { intentId?: string; transactionId?: string }
  if (!input.intentId) return NextResponse.json({ error: 'intentId is required.' }, { status: 400 })
  const payload = await getPayload({ config })
  const db: any = payload
  const intent: any = await db
    .findByID({
      collection: 'payment-intents',
      id: input.intentId,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  if (!intent) return NextResponse.json({ error: 'Payment intent not found.' }, { status: 404 })
  if (!intent.cryptoInvoice)
    return NextResponse.json({ error: 'Not a crypto payment intent.' }, { status: 422 })
  // TA-P0-2 (a): bind the request to the intent's own tenant, exactly like
  // the sibling commerce routes — the caller's host must resolve to the
  // site that owns the intent, or the intent is treated as not found.
  const hostSite = await catalogSiteForHost(payload, request.headers.get('host')).catch(() => '')
  if (!hostSite || hostSite !== relationId(intent.site))
    return NextResponse.json({ error: 'Payment intent not found.' }, { status: 404 })
  // RC3-20 SHOP-UX Pass 05: an intent the buyer superseded by switching
  // payment methods (or one already closed out) can no longer settle.
  if (['cancelled', 'failed', 'expired', 'refunded'].includes(String(intent.state)))
    return NextResponse.json(
      { error: 'This payment method is no longer active for the checkout.' },
      { status: 409 },
    )
  // Serialize verification per checkout session: two concurrent verify calls
  // for the same session must not both observe a pre-settlement intent and
  // finalize the order twice. The webhook task path already settles inside a
  // transaction; this route now takes the same per-session lock.
  return withExecutionLock(payload, `crypto-verify:${relationId(intent.checkoutSession)}`, () =>
    settleVerification(request, db, intent, input),
  )
}

async function settleVerification(
  request: Request,
  db: any,
  intent: any,
  input: { intentId?: string; transactionId?: string },
) {
  const checkout = await db.findByID({
    collection: 'checkout-sessions',
    id: relationId(intent.checkoutSession),
    depth: 1,
    overrideAccess: true,
  })
  const quote =
    checkout.proposal && typeof checkout.proposal === 'object'
      ? checkout.proposal
      : checkout.proposal &&
        (await db.findByID({
          collection: 'checkout-proposals',
          id: relationId(checkout.proposal),
          depth: 0,
          overrideAccess: true,
        }))
  if (readBookingCheckoutSelection(quote?.pricingSnapshot))
    return NextResponse.json(
      { error: 'Crypto is not supported for booking checkout.' },
      { status: 422 },
    )
  // RC3-20: BTCPay intents settle on evidence queried server-side from the
  // merchant's own BTCPay Server, bound to this intent's invoice reference.
  // There is no submitted transaction hash to replay and no fixture evidence
  // involved, so this path runs in production posture as well.
  if (intent.providerKey === 'btcpay') {
    const merchant: any = await db
      .findByID({
        collection: 'merchant-connections',
        id: relationId(intent.merchantConnection),
        depth: 0,
        overrideAccess: true,
      })
      .catch(() => null)
    const btcpayConfig = merchant?.configuration?.btcpay ?? {}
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
    const btcpayApiKey = keyResolution.ok ? keyResolution.apiKey : ''
    if (!btcpayConfig.serverUrl || !btcpayConfig.storeId || !btcpayApiKey)
      return NextResponse.json(
        { error: 'BTCPay is not configured for this merchant.' },
        { status: 503 },
      )
    try {
      const verification = await createBtcpayAdapter({
        serverUrl: String(btcpayConfig.serverUrl),
        storeId: String(btcpayConfig.storeId),
        apiKey: btcpayApiKey,
        requiredConfirmations: Number(btcpayConfig.requiredConfirmations ?? 1),
      }).verifySettlement({
        invoiceId: String(intent.cryptoInvoice.reference ?? ''),
        invoice: intent.cryptoInvoice,
        now: new Date().toISOString(),
      })
      await db.update({
        collection: 'payment-intents',
        id: intent.id,
        data: {
          cryptoInvoice: verification.invoice,
          state: verification.accepted
            ? 'paid'
            : verification.invoice.state === 'exception'
              ? 'exception'
              : 'pending',
        },
        overrideAccess: true,
      })
      if (verification.accepted) {
        const session: any = await db.findByID({
          collection: 'checkout-sessions',
          id: relationId(intent.checkoutSession),
          depth: 1,
          overrideAccess: true,
        })
        await db.update({
          collection: 'checkout-sessions',
          id: session.id,
          data: { state: 'completed' },
          overrideAccess: true,
        })
        await finalizeVerifiedOrder(db, {
          intent: { ...intent, state: 'paid' },
          session,
          merchantId: relationId(intent.merchantConnection),
          verifiedAt: new Date().toISOString(),
        })
      } else if (verification.invoice.state === 'exception' && intent.state === 'paid') {
        // BTCPay reports no reorg state: an invoice that settled and is now
        // invalid/expired is the same signal. A previously settled payment
        // losing its standing downgrades the order exactly like a reorg.
        await downgradeSettledOrder(db, relationId(intent.checkoutSession))
      }
      return NextResponse.json({
        state: verification.invoice.state,
        confirmed: verification.accepted,
        manualReconciliationAllowed: verification.manualReconciliationAllowed,
      })
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : 'BTCPay verification failed.' },
        { status: 422 },
      )
    }
  }
  if (!input.transactionId)
    return NextResponse.json({ error: 'transactionId is required.' }, { status: 400 })
  // TA-P0-2 (c): this route can only settle on fixture evidence (the sole
  // configured adapter). Fixture evidence is test evidence — it must never
  // settle an order in production posture. The local E2E harness is the
  // sanctioned exception, mirroring the app config's own escape hatch.
  if (process.env.NODE_ENV === 'production' && process.env.LOCAL_E2E_TEST_MODE !== 'true')
    return NextResponse.json(
      { error: 'Crypto verification is unavailable: only fixture evidence is configured.' },
      { status: 422 },
    )
  // TA-P0-2 (b): a transaction settles at most one intent. Observation
  // matching repeats destination and amount across invoices, so without
  // this, one observed transaction replays against every later same-price
  // intent. Re-posting a transaction against its own intent stays allowed
  // (a replay-safe confirmation refresh).
  const otherIntents = await db.find({
    collection: 'payment-intents',
    where: { id: { not_equals: intent.id } },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  const alreadySettled = (otherIntents.docs as any[]).some((other) =>
    Array.isArray(other.cryptoInvoice?.transactionIds)
      ? other.cryptoInvoice.transactionIds.includes(input.transactionId)
      : false,
  )
  if (alreadySettled)
    return NextResponse.json(
      { error: 'Transaction has already settled another payment intent.' },
      { status: 422 },
    )
  const merchant: any = await db
    .findByID({
      collection: 'merchant-connections',
      id:
        typeof intent.merchantConnection === 'string'
          ? intent.merchantConnection
          : intent.merchantConnection.id,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  // RC3-20 SHOP-UX Pass 05: custodial intents verify against the
  // processor-reported observations on the merchant's custodialCrypto
  // configuration, under the same production guard as fixture evidence —
  // the deterministic processor feed is test evidence until a live
  // processor integration replaces it. All other non-BTCPay crypto keeps
  // the fixture-observation path.
  let adapter: ReturnType<typeof createFixtureCryptoAdapter>
  if (intent.providerKey === 'custodial-crypto') {
    const custodialConfig = custodialCryptoConfigFromMerchant(merchant?.configuration ?? {})
    if (!custodialConfig)
      return NextResponse.json(
        { error: 'Custodial crypto is not configured for this merchant.' },
        { status: 503 },
      )
    adapter = createCustodialCryptoAdapter(custodialConfig)
  } else {
    const configured = merchant?.configuration?.crypto?.fixtureObservations ?? []
    adapter = createFixtureCryptoAdapter(intent.providerKey, configured)
  }
  try {
    const verification = await verifySubmittedCryptoTransaction({
      adapter,
      invoice: intent.cryptoInvoice,
      transactionId: input.transactionId,
      now: new Date().toISOString(),
    })
    await db.update({
      collection: 'payment-intents',
      id: intent.id,
      data: {
        cryptoInvoice: verification.invoice,
        state: verification.accepted
          ? 'paid'
          : verification.invoice.state === 'reorged'
            ? 'exception'
            : 'pending',
      },
      overrideAccess: true,
    })
    const session: any = await db.findByID({
      collection: 'checkout-sessions',
      id:
        typeof intent.checkoutSession === 'string'
          ? intent.checkoutSession
          : intent.checkoutSession.id,
      depth: 1,
      overrideAccess: true,
    })
    if (verification.accepted) {
      await db.update({
        collection: 'checkout-sessions',
        id: session.id,
        data: { state: 'completed' },
        overrideAccess: true,
      })
      await finalizeVerifiedOrder(db, {
        intent: { ...intent, state: 'paid' },
        session,
        merchantId:
          typeof intent.merchantConnection === 'string'
            ? intent.merchantConnection
            : intent.merchantConnection.id,
        verifiedAt: new Date().toISOString(),
      })
    } else if (verification.invoice.state === 'reorged') {
      await downgradeSettledOrder(db, String(session.id))
    }
    return NextResponse.json({
      state: verification.invoice.state,
      confirmations: verification.invoice.confirmations,
      confirmed: verification.accepted,
      manualReconciliationAllowed: verification.manualReconciliationAllowed,
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Verification failed.' },
      { status: 422 },
    )
  }
}
