/* eslint-disable @typescript-eslint/no-explicit-any */
import config from '@payload-config'
import { createHash } from 'node:crypto'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { configuredPaymentProvider, recurringProvider } from '@/modules/commerce/payment-provider'
import { processVerifiedSubscriptionEvent } from '@/modules/commerce/subscription-event-processor'
import { consumeInboundWebhookRateLimit } from '@/modules/integrations/rate-limit'

/** Authenticate, normalize, and durably inbox the event. Financial mutations run in the ordered job. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ provider: string }> },
) {
  const provider = (await params).provider
  // Flood shedding per provider happens before adapter resolution, signature
  // verification, or any database work; a rate-limited callback is not
  // processed at all.
  const limit = consumeInboundWebhookRateLimit(`commerce-webhook:${provider}`)
  if (!limit.allowed)
    return NextResponse.json(
      { error: 'Too many webhook requests.' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfter) } },
    )
  let adapter
  try {
    adapter = configuredPaymentProvider(provider)
  } catch {
    return NextResponse.json({ error: 'Adapter is not configured.' }, { status: 404 })
  }
  const raw = await request.text()
  if (raw.length > 1_000_000)
    return NextResponse.json({ error: 'Webhook body is too large.' }, { status: 413 })
  const signature =
    provider === 'stripe-test'
      ? (request.headers.get('stripe-signature') ?? '')
      : (request.headers.get('x-commerce-signature') ?? '')
  let subscriptionEvent = null
  let recurringAdapter
  try {
    recurringAdapter = recurringProvider(adapter)
    subscriptionEvent = recurringAdapter.normalizeSignedSubscriptionWebhook(raw, signature)
  } catch {
    /* one-time-only adapters do not expose this capability */
  }
  if (subscriptionEvent) {
    const payload = await getPayload({ config })
    return processVerifiedSubscriptionEvent(payload, provider, subscriptionEvent, recurringAdapter!)
  }
  const event = adapter.normalizeSignedWebhook(raw, signature)
  if (!event)
    return NextResponse.json({ error: 'Invalid webhook signature or event.' }, { status: 401 })

  const payload = await getPayload({ config })
  const db: any = payload
  const replay = await db.find({
    collection: 'payment-webhook-events',
    where: {
      and: [
        { providerKey: { equals: provider } },
        { providerEventId: { equals: event.providerEventId } },
      ],
    },
    limit: 1,
    overrideAccess: true,
  })
  if (replay.docs.length) return NextResponse.json({ received: true, replay: true })

  const attemptId = String(event.sanitizedEvidence.attemptId ?? '')
  const attemptResult = await db.find({
    collection: 'payment-attempts',
    where: attemptId
      ? { id: { equals: attemptId } }
      : {
          and: [
            { providerKey: { equals: provider } },
            event.providerPaymentReference
              ? { providerPaymentReference: { equals: event.providerPaymentReference } }
              : { providerReference: { equals: event.providerReference } },
          ],
        },
    limit: 1,
    overrideAccess: true,
  })
  const attempt = attemptResult.docs[0]
  if (!attempt || attempt.providerKey !== adapter.key)
    return NextResponse.json(
      { error: 'Webhook cannot be correlated to a payment attempt.' },
      { status: 202 },
    )

  // Store a verified expiry witness only for the exact hosted attempt.
  // Local timers, decline events and generic cancellations do not prove this.
  const evidence = { ...event.sanitizedEvidence }
  const unpaidExpiryCandidate =
    provider === 'stripe-test' && event.kind === 'cancelled' && evidence.unpaidHostedExpiry === true
  const verifiedUnpaidHostedExpiry =
    unpaidExpiryCandidate &&
    attemptId === String(attempt.id) &&
    event.providerReference === attempt.providerReference &&
    typeof event.amountMinor === 'string' &&
    /^[1-9][0-9]*$/.test(event.amountMinor) &&
    event.amountMinor === attempt.amountMinor &&
    event.currency === attempt.currency
  if (unpaidExpiryCandidate && !verifiedUnpaidHostedExpiry)
    return NextResponse.json({ error: 'Checkout expiry could not be verified.' }, { status: 409 })
  const verifiedLocalTerminalNonpayment =
    provider === 'deterministic-test' &&
    (event.kind === 'failed' || event.kind === 'cancelled') &&
    attemptId === String(attempt.id) &&
    event.providerReference === attempt.providerReference &&
    event.amountMinor === attempt.amountMinor &&
    event.currency === attempt.currency
  delete evidence.verifiedLocalTerminalNonpayment
  delete evidence.unpaidHostedExpiry
  delete evidence.verifiedUnpaidHostedExpiry

  const merchantId =
    typeof attempt.merchantConnection === 'object'
      ? String(attempt.merchantConnection.id)
      : String(attempt.merchantConnection)
  let inbox: any
  try {
    inbox = await db.create({
      collection: 'payment-webhook-events',
      data: {
        merchantConnection: merchantId,
        providerKey: provider,
        providerEventId: event.providerEventId,
        payloadHash: createHash('sha256').update(raw).digest('hex'),
        verifiedAt: new Date().toISOString(),
        occurredAt: event.occurredAt,
        sequence: event.sequence,
        normalizedKind: event.kind,
        providerReference: attempt.providerReference,
        sanitizedEvidence: {
          ...evidence,
          ...(verifiedLocalTerminalNonpayment ? { verifiedLocalTerminalNonpayment: true } : {}),
          ...(verifiedUnpaidHostedExpiry ? { verifiedUnpaidHostedExpiry: true } : {}),
          attemptId: String(attempt.id),
          ...(event.providerPaymentReference
            ? { providerPaymentReference: event.providerPaymentReference }
            : {}),
          ...(event.amountMinor ? { amountMinor: event.amountMinor } : {}),
          ...(event.currency ? { currency: event.currency } : {}),
        },
        processingState: 'received',
        attempts: 0,
      },
      overrideAccess: true,
    })
  } catch (err: any) {
    const replayCheck = await db.find({
      collection: 'payment-webhook-events',
      where: {
        and: [
          { providerKey: { equals: provider } },
          { providerEventId: { equals: event.providerEventId } },
        ],
      },
      limit: 1,
      overrideAccess: true,
    })
    if (replayCheck.docs.length) {
      return NextResponse.json({ received: true, replay: true })
    }
    throw err
  }

  await (payload.jobs as any).queue({
    task: 'commerce-process-payment-event',
    input: { webhookEventId: String(inbox.id) },
    queue: 'commerce',
  })
  return NextResponse.json({ received: true }, { status: 202 })
}
