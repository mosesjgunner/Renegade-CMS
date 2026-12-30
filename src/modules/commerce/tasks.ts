import {
  releaseFailedCheckoutLoyaltyPayment,
  settleCheckoutLoyaltyPayment,
} from './loyalty-payment'
import { CheckoutLoyaltyRewardUnavailable } from './loyalty-reward'
import { recordCheckoutEarning } from './loyalty-checkout'
import { releaseAbandonedCheckoutPoints } from './loyalty-points'
import {
  BookingHoldUnavailable,
  confirmCheckoutSeats,
} from '../monetization/checkout-booking-holds'
import { readBookingCheckoutSelection } from '../monetization/checkout-booking-selection'
import {
  commerceTransactionDb,
  commerceTransactionPayload,
  lockExpiredCheckoutSession,
} from './transactions'
import { executeRefund } from './refund-execution'
import { reconcileOrderReferral, reconcileSiteReferrals } from './referral-lifecycle'
import { revokeOrderDigitalAccess } from './digital-delivery'
import { queueJobGuarded } from '../operations/job-admission'
import { jobsQueueScheduleGuard } from '../operations/job-admission'
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { TaskConfig } from 'payload'
import { withExecutionLock } from '../operations/execution-lock'
import { applyNormalizedPaymentEvent, receiptMessageSnapshot } from './payment-operations'
import {
  configuredPaymentProvider,
  recurringProvider,
  type NormalizedPaymentEvent,
} from './payment-provider'
import { lockCommerceStock } from './transactions'
import { finalizeVerifiedOrder } from './service'
import { reconcileBillingSubscription } from './subscription-reconciliation'
import { ingestDonationEvidence, reverseDonation } from './donation-ingestion'

const relationId = (value: any) =>
  typeof value === 'object' && value !== null ? String(value.id ?? '') : String(value ?? '')

async function quarantinePaymentAttempt(
  payload: any,
  attempt: any,
  reason: string,
  evidence: Record<string, unknown>,
) {
  const prior = await payload.find({
    collection: 'commerce-reconciliation-cases',
    where: {
      and: [
        { legacyType: { equals: 'payment-attempt' } },
        { legacyId: { equals: String(attempt.id) } },
      ],
    },
    limit: 1,
    overrideAccess: true,
  })
  if (!prior.docs.length)
    await payload.create({
      collection: 'commerce-reconciliation-cases',
      data: {
        site: relationId(attempt.site),
        legacyType: 'payment-attempt',
        legacyId: String(attempt.id),
        reason,
        evidence,
        status: 'quarantined',
        createdAt: new Date().toISOString(),
      },
      overrideAccess: true,
    })
}

async function queueReceipt(payload: any, input: { order: any; session: any; proposal: any }) {
  const cart = input.proposal
    ? null
    : await payload.findByID({
        collection: 'carts',
        id: relationId(input.session.cart),
        depth: 0,
        overrideAccess: true,
      })
  const email = String(input.proposal?.customer?.email ?? cart?.customerEmail ?? '')
  if (!email) return
  const receipt = input.order.receipt
  const key = `commerce-receipt:${input.order.id}:${receipt.receiptNumber}`
  const prior = await payload.find({
    collection: 'email-messages',
    where: { idempotencyKey: { equals: key } },
    limit: 1,
    overrideAccess: true,
  })
  const snapshot = receiptMessageSnapshot({
    orderNumber: input.order.orderNumber,
    receiptNumber: receipt.receiptNumber,
    recipientEmail: email,
    amountMinor: input.order.amountMinor,
    currency: input.order.currency,
  })
  const message =
    prior.docs[0] ??
    (await payload.create({
      collection: 'email-messages',
      data: {
        site: relationId(input.session.site),
        subject: snapshot.subject,
        purpose: snapshot.purpose,
        kind: 'transactional',
        status: 'queued',
        blocks: [
          { type: 'heading', text: snapshot.subject },
          {
            type: 'text',
            text: `Order ${input.order.orderNumber}: ${input.order.amountMinor} ${input.order.currency}`,
          },
        ],
        idempotencyKey: key,
      },
      overrideAccess: true,
    }))
  const deliveryPrior = await payload.find({
    collection: 'email-deliveries',
    where: { idempotencyKey: { equals: key } },
    limit: 1,
    overrideAccess: true,
  })
  if (deliveryPrior.docs.length) return
  const delivery = await payload.create({
    collection: 'email-deliveries',
    data: {
      message: message.id,
      recipientEmail: email,
      idempotencyKey: key,
      status: 'queued',
      messageSnapshot: snapshot,
    },
    overrideAccess: true,
  })
  await queueJobGuarded(payload, {
    task: 'audience-email-delivery',
    input: { deliveryId: String(delivery.id) },
    queue: 'operations',
  })
}

async function withPaymentTaskTransaction<T>(
  payload: any,
  run: (transactionID: string | number) => Promise<T>,
): Promise<T> {
  const transactionID = await payload.db.beginTransaction()
  if (!transactionID) throw new Error('Transactional inventory storage is unavailable.')
  try {
    const result = await run(transactionID)
    await payload.db.commitTransaction(transactionID)
    return result
  } catch (error) {
    await payload.db.rollbackTransaction(transactionID)
    throw error
  }
}

async function settleOrder(req: any, intent: any, session: any, attempt: any, inbox: any) {
  const payload = req.payload
  return withPaymentTaskTransaction(payload, async (transactionID) => {
    const scoped = commerceTransactionPayload(payload, transactionID)
    await lockCommerceStock(
      payload,
      transactionID,
      (intent.orderLines ?? []).map((line: any) => String(line.productId)),
      relationId(session.cart),
    )
    const finalized = await finalizeVerifiedOrder(scoped, {
      intent: {
        ...intent,
        providerKey: attempt.providerKey,
        providerReference: attempt.providerReference,
      },
      session,
      merchantId: relationId(attempt.merchantConnection),
      verifiedAt: inbox.verifiedAt,
      confirmBooking: async (selection, orderId) => {
        await confirmCheckoutSeats(
          commerceTransactionDb(payload, transactionID),
          {
            siteId: relationId(session.site),
            proposalId: relationId(session.proposal),
            slotId: selection.slotId,
            productId: selection.productId,
          },
          orderId,
          selection.seats,
        )
      },
    })
    const reward = session.proposal?.pricingSnapshot?.loyaltyReward
    if (reward !== undefined) {
      if (
        relationId(attempt.checkoutSession) !== String(session.id) ||
        relationId(attempt.proposal) !== relationId(session.proposal) ||
        relationId(attempt.site) !== relationId(session.site) ||
        relationId(attempt.paymentIntent) !== String(intent.id) ||
        attempt.amountMinor !== intent.amountMinor ||
        attempt.currency !== intent.currency ||
        (inbox.normalizedKind === 'succeeded' &&
          (String(inbox.sanitizedEvidence?.amountMinor ?? '') !== intent.amountMinor ||
            inbox.sanitizedEvidence?.currency !== intent.currency))
      )
        throw new CheckoutLoyaltyRewardUnavailable()
      await settleCheckoutLoyaltyPayment(commerceTransactionDb(payload, transactionID), {
        orderId: String(finalized.order.id),
        sessionId: String(session.id),
        intentId: String(intent.id),
        providerKey: attempt.providerKey,
        amountMinor: intent.amountMinor,
        currency: intent.currency,
        reward,
        allowNewDebit: inbox.normalizedKind === 'succeeded',
      })
    }
    if (
      !finalized.replay &&
      finalized.purchaserMemberId &&
      Array.isArray(finalized.order.items) &&
      finalized.order.items.some((item: any) => item?.productId)
    ) {
      await recordCheckoutEarning(
        commerceTransactionDb(payload, transactionID),
        String(finalized.order.id),
        finalized.purchaserMemberId,
      )
    }
    if (
      !finalized.replay &&
      finalized.purchaserMemberId &&
      payload.collections?.subscribers &&
      payload.collections?.['automation-definitions'] &&
      Array.isArray(finalized.order.items) &&
      finalized.order.items.some((item: any) => item?.productId)
    ) {
      // Commit the order and the durable source event together. Never send
      // marketing inline or derive permission from a checkout email.
      await queueJobGuarded(payload, {
        task: 'audience-automation-resume',
        input: { shopPurchaseOrderId: String(finalized.order.id) },
        queue: 'operations',
        req: { ...req, transactionID },
      })
    }
    return finalized
  })
}

/** Moves only stale open sessions; payment status remains webhook-authoritative. */
export const abandonCheckoutTask = {
  slug: 'commerce-abandon-checkouts',
  label: 'Expire abandoned checkout sessions',
  inputSchema: [],
  outputSchema: [],
  retries: { attempts: 2, backoff: { delay: 1000, type: 'exponential' } },
  concurrency: () => 'commerce.abandon-checkouts',
  schedule: [
    {
      cron: '0 */15 * * * *',
      queue: 'operations',
      hooks: { beforeSchedule: jobsQueueScheduleGuard },
    },
  ],
  handler: async ({ req }: { req: any }) => {
    const payload = req.payload
    const cutoff = new Date().toISOString()
    const stale = await payload.find({
      collection: 'checkout-sessions',
      where: {
        and: [{ state: { in: ['open', 'pending'] } }, { expiresAt: { less_than_equal: cutoff } }],
      },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })
    for (const candidate of stale.docs) {
      const id = String(candidate.id)
      const transactionID = await payload.db.beginTransaction()
      if (!transactionID) throw new Error('Checkout expiry requires transactional storage.')
      try {
        // Payload bulk update selects then writes. Lock and recheck on the
        // same transaction as the state change and reservation cleanup.
        const locked = await lockExpiredCheckoutSession(payload, transactionID, id, cutoff)
        if (locked) {
          const scoped = commerceTransactionPayload(payload, transactionID)
          await scoped.update({
            collection: 'checkout-sessions',
            id,
            data: { state: 'abandoned' },
            overrideAccess: true,
          })
          if (locked.proposalId) {
            const reservations = await scoped.update({
              collection: 'inventory-reservations',
              where: {
                and: [
                  { proposal: { equals: locked.proposalId } },
                  { status: { equals: 'active' } },
                ],
              },
              data: { status: 'expired' },
              overrideAccess: true,
            })
            const proposals = await scoped.update({
              collection: 'checkout-proposals',
              where: {
                and: [
                  { id: { equals: locked.proposalId } },
                  { state: { in: ['active', 'consumed'] } },
                ],
              },
              data: { state: 'expired' },
              overrideAccess: true,
            })
            if (reservations.errors?.length || proposals.errors?.length)
              throw new Error('Checkout expiry could not release its reservation and quote.')
            await releaseAbandonedCheckoutPoints(payload, transactionID, id)
          }
        }
        await payload.db.commitTransaction(transactionID)
      } catch (error) {
        await payload.db.rollbackTransaction(transactionID)
        throw error
      }
    }
    return { output: {} }
  },
} as unknown as TaskConfig

export const processPaymentEventTask = {
  slug: 'commerce-process-payment-event',
  label: 'Process verified payment provider event',
  inputSchema: [
    { name: 'webhookEventId', type: 'text', required: true },
    { name: 'requestedBy', type: 'text' },
  ],
  outputSchema: [],
  retries: { attempts: 5, backoff: { delay: 1000, type: 'exponential' } },
  // One durable lane preserves provider event ordering across processes; event IDs still deduplicate replays.
  concurrency: () => 'commerce.payment-events',
  handler: async ({ input, req }: { input: { webhookEventId: string }; req: any }) => {
    // HARD-07 F7-9: a deleted inbox row is a permanent failure — no
    // retry can bring the event back — so complete instead of
    // spending the retry ladder on the throw. (The inbox 'failed'
    // state is NOT converted: it is this handler's transient-error
    // landing state, and retries must be able to reprocess it.)
    const initialInbox: any = await req.payload
      .findByID({
        collection: 'payment-webhook-events',
        id: input.webhookEventId,
        depth: 0,
        overrideAccess: true,
      })
      .catch(() => null)
    if (!initialInbox || initialInbox.processingState === 'processed') return { output: {} }
    const lockKey = `commerce.payment-attempt:${String(initialInbox.sanitizedEvidence?.attemptId ?? initialInbox.id)}`
    return withExecutionLock(req.payload, lockKey, async () => {
      const inbox: any = await req.payload
        .findByID({
          collection: 'payment-webhook-events',
          id: input.webhookEventId,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => null)
      if (!inbox || inbox.processingState === 'processed') return { output: {} }
      await req.payload.update({
        collection: 'payment-webhook-events',
        id: inbox.id,
        data: { processingState: 'processing', attempts: Number(inbox.attempts ?? 0) + 1 },
        overrideAccess: true,
      })
      try {
        const attemptId = String(inbox.sanitizedEvidence?.attemptId ?? '')
        const attempt: any = await req.payload.findByID({
          collection: 'payment-attempts',
          id: attemptId,
          depth: 0,
          overrideAccess: true,
        })
        const normalized: NormalizedPaymentEvent = {
          providerEventId: inbox.providerEventId,
          providerReference: attempt.providerReference,
          ...(inbox.sanitizedEvidence?.providerPaymentReference
            ? { providerPaymentReference: String(inbox.sanitizedEvidence.providerPaymentReference) }
            : {}),
          kind: inbox.normalizedKind,
          ...(inbox.sanitizedEvidence?.amountMinor
            ? { amountMinor: String(inbox.sanitizedEvidence.amountMinor) }
            : {}),
          ...(inbox.sanitizedEvidence?.currency
            ? { currency: String(inbox.sanitizedEvidence.currency) }
            : {}),
          occurredAt: inbox.occurredAt ?? inbox.verifiedAt,
          ...(inbox.sequence !== undefined ? { sequence: Number(inbox.sequence) } : {}),
          sanitizedEvidence: inbox.sanitizedEvidence ?? {},
        }
        const next = applyNormalizedPaymentEvent(
          {
            id: String(attempt.id),
            checkoutSessionId: relationId(attempt.checkoutSession),
            proposalId: relationId(attempt.proposal),
            customerKey: '',
            siteId: relationId(attempt.site),
            amountMinor: attempt.amountMinor,
            currency: attempt.currency,
            attempt: Number(attempt.attempt),
            state: attempt.state,
            providerReference: attempt.providerReference,
            providerPaymentReference: attempt.providerPaymentReference,
            refundedAmountMinor: attempt.refundedAmountMinor ?? '0',
            lastProviderSequence: attempt.lastProviderSequence,
            ...(attempt.lastEventOccurredAt
              ? { lastEventOccurredAt: String(attempt.lastEventOccurredAt) }
              : {}),
            processedEventIds: attempt.processedEventIds ?? [],
          },
          normalized,
        )
        const terminalSuccessConflict =
          ['failed', 'cancelled'].includes(attempt.state) && normalized.kind === 'succeeded'
        const amountOrCurrencyMismatch =
          normalized.kind === 'succeeded' &&
          ((normalized.amountMinor && normalized.amountMinor !== attempt.amountMinor) ||
            (normalized.currency && normalized.currency !== attempt.currency))
        const intent: any = await req.payload.findByID({
          collection: 'payment-intents',
          id: relationId(attempt.paymentIntent),
          depth: 1,
          overrideAccess: true,
        })
        const session: any =
          typeof intent.checkoutSession === 'object'
            ? intent.checkoutSession
            : await req.payload.findByID({
                collection: 'checkout-sessions',
                id: intent.checkoutSession,
                depth: 1,
                overrideAccess: true,
              })
        const terminalNonpaymentState =
          (next.state === 'failed' || next.state === 'cancelled') &&
          next.state === normalized.kind &&
          ((inbox.providerKey === 'deterministic-test' &&
            inbox.sanitizedEvidence?.verifiedLocalTerminalNonpayment === true) ||
            (inbox.providerKey === 'stripe-test' &&
              next.state === 'cancelled' &&
              inbox.sanitizedEvidence?.verifiedUnpaidHostedExpiry === true))
            ? next.state
            : null
        const proposal =
          (next.state === 'succeeded' || terminalNonpaymentState) && relationId(session.proposal)
            ? await req.payload.findByID({
                collection: 'checkout-proposals',
                id: relationId(session.proposal),
                depth: 0,
                overrideAccess: true,
              })
            : null
        let acceptedSettlement: Awaited<ReturnType<typeof settleOrder>> | undefined
        if (
          next.state === 'succeeded' &&
          (readBookingCheckoutSelection(proposal?.pricingSnapshot) ||
            proposal?.pricingSnapshot?.loyaltyReward !== undefined)
        ) {
          try {
            // Booked seats or points and the paid order are indivisible. Do not mark the
            // checkout complete or issue a receipt before this commit.
            acceptedSettlement = await settleOrder(
              req,
              intent,
              { ...session, proposal },
              attempt,
              inbox,
            )
          } catch (error) {
            if (
              !(error instanceof BookingHoldUnavailable) &&
              !(error instanceof CheckoutLoyaltyRewardUnavailable)
            )
              throw error
            const payload = req.payload
            const transactionID = await payload.db.beginTransaction()
            if (!transactionID)
              throw new Error('Transactional payment review storage is unavailable.')
            const scoped = commerceTransactionPayload(payload, transactionID)
            try {
              const reason =
                error instanceof CheckoutLoyaltyRewardUnavailable
                  ? 'loyalty-settlement-unavailable'
                  : 'booking-hold-unavailable'
              await quarantinePaymentAttempt(scoped, attempt, reason, {
                providerEventId: normalized.providerEventId,
                providerReference: normalized.providerReference,
                amountMinor: normalized.amountMinor ?? null,
                currency: normalized.currency ?? null,
              })
              await scoped.update({
                collection: 'payment-attempts',
                id: attempt.id,
                overrideAccess: true,
                data: { state: 'unknown', failure: { code: reason }, nextReconcileAt: null },
              })
              await scoped.update({
                collection: 'payment-intents',
                id: intent.id,
                overrideAccess: true,
                data: { state: 'exception', exception: { code: reason } },
              })
              await scoped.update({
                collection: 'checkout-sessions',
                id: session.id,
                overrideAccess: true,
                data: { state: 'expired' },
              })
              await scoped.update({
                collection: 'payment-webhook-events',
                id: inbox.id,
                overrideAccess: true,
                data: {
                  processingState: 'processed',
                  processedAt: new Date().toISOString(),
                  outcome: { paymentAttemptId: attempt.id, state: 'review-required', reason },
                },
              })
              await payload.db.commitTransaction(transactionID)
            } catch (reviewError) {
              await payload.db.rollbackTransaction(transactionID)
              throw reviewError
            }
            return { output: {} }
          }
        }
        await req.payload.update({
          collection: 'payment-attempts',
          id: attempt.id,
          data: {
            state: next.state,
            providerPaymentReference: next.providerPaymentReference,
            lastProviderSequence: next.lastProviderSequence,
            ...(next.lastEventOccurredAt ? { lastEventOccurredAt: next.lastEventOccurredAt } : {}),
            processedEventIds: next.processedEventIds,
            lastReconciledAt: new Date().toISOString(),
            ...(next.state === 'unknown'
              ? {
                  unknownSince: attempt.unknownSince ?? new Date().toISOString(),
                  nextReconcileAt: new Date().toISOString(),
                  ...(terminalSuccessConflict
                    ? {
                        failure: {
                          code: 'terminal-success-conflict',
                          message:
                            'Provider success conflicts with a locally terminal attempt; manual reconciliation is required.',
                        },
                      }
                    : {}),
                  ...(amountOrCurrencyMismatch
                    ? { failure: { code: 'amount-or-currency-mismatch' } }
                    : {}),
                }
              : {}),
          },
          overrideAccess: true,
        })
        if (terminalSuccessConflict || amountOrCurrencyMismatch)
          await quarantinePaymentAttempt(
            req.payload,
            attempt,
            terminalSuccessConflict ? 'terminal-success-conflict' : 'amount-or-currency-mismatch',
            {
              providerEventId: normalized.providerEventId,
              providerReference: normalized.providerReference,
              amountMinor: normalized.amountMinor ?? null,
              currency: normalized.currency ?? null,
            },
          )
        const intentState =
          next.state === 'succeeded'
            ? 'paid'
            : next.state === 'action-required'
              ? 'requires-action'
              : next.state === 'processing' || next.state === 'unknown'
                ? 'pending'
                : next.state === 'partially-refunded'
                  ? 'paid'
                  : next.state
        const financialEventId = `provider:${inbox.providerKey}:${inbox.providerEventId}`
        const existingFinancialEvents = Array.isArray(intent.financialEvents)
          ? intent.financialEvents
          : []
        const nextFinancialEvents = existingFinancialEvents.some(
          (entry: any) => entry?.id === financialEventId,
        )
          ? existingFinancialEvents
          : [
              ...existingFinancialEvents,
              {
                id: financialEventId,
                kind: normalized.kind,
                resultingState: next.state,
                amountMinor: String(normalized.amountMinor ?? attempt.amountMinor),
                currency: String(normalized.currency ?? attempt.currency),
                occurredAt: String(inbox.occurredAt ?? inbox.verifiedAt),
                verifiedAt: String(inbox.verifiedAt),
                providerReference: String(attempt.providerReference ?? ''),
              },
            ]
        await req.payload.update({
          collection: 'payment-intents',
          id: intent.id,
          data: { state: intentState, financialEvents: nextFinancialEvents },
          overrideAccess: true,
        })
        await ingestDonationEvidence(req.payload, {
          providerKey: String(inbox.providerKey),
          providerEventId: String(inbox.providerEventId),
          paymentIntentId: String(intent.id),
          state:
            next.state === 'succeeded'
              ? 'settled'
              : ['failed', 'cancelled'].includes(next.state)
                ? 'failed'
                : ['processing', 'action-required'].includes(next.state)
                  ? 'pending'
                  : 'unknown',
          occurredAt: String(inbox.occurredAt ?? inbox.verifiedAt),
          verifiedAt: String(inbox.verifiedAt),
          amountMinor: normalized.amountMinor,
          currency: normalized.currency,
          evidence: {
            ...(inbox.sanitizedEvidence ?? {}),
            subscriptionReference: inbox.sanitizedEvidence?.subscriptionReference,
          },
        })
        if (['partially-refunded', 'refunded', 'disputed', 'cancelled'].includes(next.state)) {
          const donationResult = await req.payload.find({
            collection: 'donations',
            where: { paymentIntent: { equals: String(intent.id) } },
            limit: 1,
            depth: 0,
            overrideAccess: true,
          })
          const donation = donationResult.docs[0]
          if (donation)
            await reverseDonation(req.payload, {
              donationId: String(donation.id),
              eventKey: `provider:${inbox.providerKey}:${inbox.providerEventId}:donation-reversal`,
              kind:
                next.state === 'disputed'
                  ? 'disputed'
                  : next.state === 'partially-refunded'
                    ? 'partially-refunded'
                    : 'refunded',
              ...(next.state === 'partially-refunded'
                ? { amountMinor: String(inbox.sanitizedEvidence?.amountMinor ?? '') }
                : {}),
              occurredAt: String(inbox.occurredAt ?? inbox.verifiedAt),
              evidence: { providerKey: inbox.providerKey, providerEventId: inbox.providerEventId },
            })
        }
        if (['refunded', 'disputed', 'cancelled'].includes(next.state)) {
          const affected = await req.payload.find({
            collection: 'orders',
            where: { checkoutSession: { equals: session.id } },
            pagination: false,
            overrideAccess: true,
          })
          for (const order of affected.docs) {
            await revokeOrderDigitalAccess(req.payload, String(order.id))
            if (next.state === 'cancelled')
              await req.payload.update({
                collection: 'orders',
                id: order.id,
                data: {
                  state: 'cancelled',
                  transitionLog: [
                    ...(order.transitionLog ?? []).filter(
                      (entry: any) => entry.providerEventId !== inbox.providerEventId,
                    ),
                    {
                      kind: 'payment-cancelled',
                      providerEventId: inbox.providerEventId,
                      at: inbox.verifiedAt,
                    },
                  ],
                },
                overrideAccess: true,
              })
          }
        }
        if (!['partially-refunded', 'refunded', 'disputed'].includes(next.state)) {
          const state =
            next.state === 'succeeded'
              ? 'completed'
              : next.state === 'failed' || next.state === 'cancelled'
                ? next.state
                : 'pending'
          const updateSession = (db: any) =>
            db.update({
              collection: 'checkout-sessions',
              id: session.id,
              data: { state },
              overrideAccess: true,
            })
          if (terminalNonpaymentState && proposal?.pricingSnapshot?.loyaltyReward !== undefined) {
            const payload = req.payload
            await withPaymentTaskTransaction(payload, async (transactionID) => {
              await updateSession(commerceTransactionPayload(payload, transactionID))
              await releaseFailedCheckoutLoyaltyPayment(
                commerceTransactionDb(payload, transactionID),
                {
                  attemptId: String(attempt.id),
                  sessionId: String(session.id),
                  state: terminalNonpaymentState,
                },
              )
            })
          } else {
            await updateSession(req.payload)
          }
        }
        if (next.state === 'succeeded') {
          const finalized =
            acceptedSettlement ?? (await settleOrder(req, intent, session, attempt, inbox))
          const order = finalized.order
          await reconcileOrderReferral(req.payload, String(order.id))
          await queueReceipt(req.payload, { order, session, proposal })
        }
        if (next.state === 'disputed') {
          const orders = await req.payload.find({
            collection: 'orders',
            where: { checkoutSession: { equals: session.id } },
            limit: 1,
            overrideAccess: true,
          })
          const order = orders.docs[0]
          if (order) {
            const disputeRef = String(inbox.sanitizedEvidence?.objectId ?? inbox.providerEventId)
            const prior = await req.payload.find({
              collection: 'commerce-disputes',
              where: { providerDisputeReference: { equals: disputeRef } },
              limit: 1,
              overrideAccess: true,
            })
            // A closed dispute event (charge.dispute.closed) carries the
            // outcome in its evidence status. Transition the case to match;
            // restoring the order or any revoked access stays an operator
            // decision — a won dispute never auto-restores anything here.
            const disputeOutcome = String(inbox.sanitizedEvidence?.status ?? '')
            const closedOutcome =
              disputeOutcome === 'won' || disputeOutcome === 'lost' ? disputeOutcome : null
            if (!prior.docs.length)
              await req.payload.create({
                collection: 'commerce-disputes',
                data: {
                  site: order.site,
                  publication: order.publication,
                  space: order.space,
                  order: order.id,
                  paymentAttempt: attempt.id,
                  providerDisputeReference: disputeRef,
                  amountMinor: String(inbox.sanitizedEvidence?.amountMinor ?? attempt.amountMinor),
                  currency: String(inbox.sanitizedEvidence?.currency ?? attempt.currency),
                  state: closedOutcome ?? 'open',
                  sanitizedEvidence: inbox.sanitizedEvidence,
                  auditLog: [
                    { kind: 'provider-dispute-opened', at: inbox.verifiedAt },
                    ...(closedOutcome
                      ? [
                          {
                            kind: 'provider-dispute-closed',
                            outcome: closedOutcome,
                            at: inbox.verifiedAt,
                          },
                        ]
                      : []),
                  ],
                },
                overrideAccess: true,
              })
            else if (closedOutcome && prior.docs[0].state !== closedOutcome)
              await req.payload.update({
                collection: 'commerce-disputes',
                id: prior.docs[0].id,
                data: {
                  state: closedOutcome,
                  sanitizedEvidence: inbox.sanitizedEvidence,
                  auditLog: [
                    ...(Array.isArray(prior.docs[0].auditLog) ? prior.docs[0].auditLog : []),
                    {
                      kind: 'provider-dispute-closed',
                      outcome: closedOutcome,
                      at: inbox.verifiedAt,
                    },
                  ],
                },
                overrideAccess: true,
              })
            if (!closedOutcome || closedOutcome === 'lost')
              await req.payload.update({
                collection: 'orders',
                id: order.id,
                data: {
                  state: 'exception',
                  exception: { code: 'payment-disputed', disputeReference: disputeRef },
                },
                overrideAccess: true,
              })
          }
        }
        if (['partially-refunded', 'refunded'].includes(next.state)) {
          const orders = await req.payload.find({
            collection: 'orders',
            where: { checkoutSession: { equals: session.id } },
            limit: 1,
            overrideAccess: true,
          })
          const order = orders.docs[0]
          if (order) {
            const providerRefundReference = String(
              inbox.sanitizedEvidence?.objectId ?? inbox.providerEventId,
            )
            const prior = await req.payload.find({
              collection: 'commerce-refunds',
              where: { providerRefundReference: { equals: providerRefundReference } },
              limit: 1,
              overrideAccess: true,
            })
            const amountMinor = String(
              inbox.sanitizedEvidence?.amountMinor ??
                (next.state === 'refunded' ? attempt.amountMinor : '0'),
            )
            let refund = prior.docs[0]
            if (!refund && amountMinor !== '0')
              refund = await req.payload.create({
                collection: 'commerce-refunds',
                data: {
                  site: order.site,
                  publication: order.publication,
                  space: order.space,
                  order: order.id,
                  paymentAttempt: attempt.id,
                  idempotencyKey: `provider-refund:${attempt.providerKey}:${providerRefundReference}`,
                  amountMinor,
                  currency: attempt.currency,
                  kind: next.state === 'refunded' ? 'full' : 'partial',
                  state: 'succeeded',
                  reason: 'Provider-originated refund evidence',
                  requestedBy: 'provider',
                  providerRefundReference,
                  providerEvidence: {
                    ...(inbox.sanitizedEvidence ?? {}),
                    localReconciliationRequired: true,
                  },
                  correctionReceipt: receiptMessageSnapshot({
                    orderNumber: order.orderNumber,
                    receiptNumber: `${order.receipt?.receiptNumber ?? order.orderNumber}-R${providerRefundReference}`,
                    recipientEmail: String(order.partySnapshot?.email ?? ''),
                    amountMinor,
                    currency: attempt.currency,
                    correctionOf: String(order.receipt?.receiptNumber ?? ''),
                  }),
                  downstreamPolicy: { fulfillment: 'manual-review' },
                  auditLog: [{ kind: 'provider-refund-observed', at: inbox.verifiedAt }],
                },
                overrideAccess: true,
              })
            if (refund) {
              const reconciled = await withExecutionLock(
                req.payload,
                `commerce.refund.order:${order.id}`,
                () => executeRefund(req.payload, String(refund.id)),
              )
              if (reconciled.status !== 200)
                throw new Error('Confirmed provider refund requires local reconciliation.')
            }
          }
        }
        await req.payload.update({
          collection: 'payment-webhook-events',
          id: inbox.id,
          data: {
            processingState: 'processed',
            processedAt: new Date().toISOString(),
            outcome: { paymentAttemptId: attempt.id, state: next.state },
          },
          overrideAccess: true,
        })
        return { output: {} }
      } catch (error) {
        await req.payload.update({
          collection: 'payment-webhook-events',
          id: inbox.id,
          data: {
            processingState: 'failed',
            lastError:
              error instanceof Error
                ? error.message.slice(0, 500)
                : 'Payment event processing failed.',
          },
          overrideAccess: true,
        })
        throw error
      }
    })
  },
} as unknown as TaskConfig

export const reconcilePaymentsTask = {
  slug: 'commerce-reconcile-payments',
  label: 'Reconcile pending and unknown payment attempts',
  inputSchema: [{ name: 'siteId', type: 'text' }],
  outputSchema: [],
  retries: { attempts: 3, backoff: { delay: 5000, type: 'exponential' } },
  concurrency: () => 'commerce.reconcile-payments',
  schedule: [
    { cron: '0 */5 * * * *', queue: 'commerce', hooks: { beforeSchedule: jobsQueueScheduleGuard } },
  ],
  handler: async ({ req, input }: { req: any; input?: { siteId?: string } }) => {
    const pending = await req.payload.find({
      collection: 'payment-attempts',
      where: input?.siteId
        ? {
            and: [{ site: { equals: input.siteId } }, { state: { in: ['processing', 'unknown'] } }],
          }
        : { state: { in: ['processing', 'unknown'] } },
      limit: 100,
      sort: 'createdAt',
      overrideAccess: true,
    })
    for (const attempt of pending.docs as any[]) {
      if (attempt.failure?.code === 'booking-hold-unavailable') continue
      try {
        const provider = configuredPaymentProvider(attempt.providerKey)
        let payment
        if (attempt.providerReference) payment = await provider.reconcile(attempt.providerReference)
        else {
          // Unknown creation is recovered only through the same provider idempotency key and immutable request.
          // It is never retried as a fresh payable attempt.
          const session: any = await req.payload.findByID({
            collection: 'checkout-sessions',
            id: relationId(attempt.checkoutSession),
            depth: 0,
            overrideAccess: true,
          })
          const proposal: any = relationId(attempt.proposal)
            ? await req.payload.findByID({
                collection: 'checkout-proposals',
                id: relationId(attempt.proposal),
                depth: 0,
                overrideAccess: true,
              })
            : null
          if (
            readBookingCheckoutSelection(proposal?.pricingSnapshot) ||
            proposal?.pricingSnapshot?.loyaltyReward !== undefined
          ) {
            // Do not recreate a hosted booking payment from a worker: the
            // interactive checkout revalidates seat holds before provider use.
            await quarantinePaymentAttempt(
              req.payload,
              attempt,
              'booking-payment-creation-unknown',
              {
                source: 'provider-reconciliation',
              },
            )
            continue
          }
          const origin = process.env.APP_URL ?? 'http://localhost:3000'
          const successUrl = new URL('/checkout/return', origin)
          successUrl.searchParams.set('session', String(session.id))
          const cancelUrl = new URL('/checkout/cancel', origin)
          cancelUrl.searchParams.set('session', String(session.id))
          payment = await provider.createHostedCheckout({
            attemptId: String(attempt.id),
            idempotencyKey: attempt.idempotencyKey,
            amountMinor: attempt.amountMinor,
            currency: attempt.currency,
            description: `Order ${session.id}`,
            successUrl: successUrl.toString(),
            cancelUrl: cancelUrl.toString(),
            expiresAt: attempt.expiresAt,
            ...(proposal?.customer?.email
              ? { customerEmail: String(proposal.customer.email) }
              : {}),
            metadata: {
              renegade_attempt_id: String(attempt.id),
              renegade_session_id: String(session.id),
              renegade_site_id: relationId(attempt.site),
            },
          })
        }
        if (payment.amountMinor !== attempt.amountMinor || payment.currency !== attempt.currency) {
          await req.payload.update({
            collection: 'payment-attempts',
            id: attempt.id,
            data: {
              state: 'unknown',
              failure: { code: 'amount-or-currency-mismatch' },
              lastReconciledAt: new Date().toISOString(),
            },
            overrideAccess: true,
          })
          await quarantinePaymentAttempt(req.payload, attempt, 'amount-or-currency-mismatch', {
            providerReference: payment.providerReference,
            amountMinor: payment.amountMinor,
            currency: payment.currency,
            source: 'provider-reconciliation',
          })
          continue
        }
        if (
          ['terminal-success-conflict', 'booking-hold-unavailable'].includes(
            attempt.failure?.code,
          ) &&
          payment.state === 'succeeded'
        ) {
          await req.payload.update({
            collection: 'payment-attempts',
            id: attempt.id,
            data: {
              state: 'unknown',
              lastReconciledAt: new Date().toISOString(),
              nextReconcileAt: null,
            },
            overrideAccess: true,
          })
          await quarantinePaymentAttempt(req.payload, attempt, attempt.failure.code, {
            providerReference: payment.providerReference,
            amountMinor: payment.amountMinor,
            currency: payment.currency,
            source: 'provider-reconciliation',
          })
          continue
        }
        await req.payload.update({
          collection: 'payment-attempts',
          id: attempt.id,
          data: {
            state: payment.state,
            providerReference: payment.providerReference,
            providerPaymentReference: payment.providerPaymentReference,
            lastReconciledAt: new Date().toISOString(),
            nextReconcileAt:
              payment.state === 'processing' ? new Date(Date.now() + 300_000).toISOString() : null,
          },
          overrideAccess: true,
        })
        if (!['initiated', 'unknown'].includes(payment.state)) {
          const eventId = `reconcile:${attempt.id}:${payment.state}`
          const existing = await req.payload.find({
            collection: 'payment-webhook-events',
            where: {
              and: [
                { providerKey: { equals: attempt.providerKey } },
                { providerEventId: { equals: eventId } },
              ],
            },
            limit: 1,
            overrideAccess: true,
          })
          if (!existing.docs.length) {
            const inbox = await req.payload.create({
              collection: 'payment-webhook-events',
              data: {
                merchantConnection: relationId(attempt.merchantConnection),
                providerKey: attempt.providerKey,
                providerEventId: eventId,
                payloadHash: `reconciliation:${attempt.id}`,
                verifiedAt: new Date().toISOString(),
                occurredAt: payment.observedAt,
                normalizedKind: payment.state,
                providerReference: payment.providerReference,
                sanitizedEvidence: {
                  attemptId: String(attempt.id),
                  providerPaymentReference: payment.providerPaymentReference ?? '',
                  amountMinor: payment.amountMinor,
                  currency: payment.currency,
                  source: 'provider-reconciliation',
                },
                processingState: 'received',
                attempts: 0,
              },
              overrideAccess: true,
            })
            await queueJobGuarded(req.payload, {
              task: 'commerce-process-payment-event',
              input: { webhookEventId: String(inbox.id) },
              queue: 'commerce',
            })
          }
        }
      } catch (error) {
        await req.payload.update({
          collection: 'payment-attempts',
          id: attempt.id,
          data: {
            state: 'unknown',
            lastReconciledAt: new Date().toISOString(),
            nextReconcileAt: new Date(Date.now() + 300_000).toISOString(),
            failure: {
              code: 'reconciliation-failed',
              message: error instanceof Error ? error.message.slice(0, 300) : 'failed',
            },
          },
          overrideAccess: true,
        })
      }
    }
    return { output: {} }
  },
} as unknown as TaskConfig

export const reconcileSubscriptionsTask = {
  slug: 'commerce-reconcile-subscriptions',
  label: 'Reconcile subscription grace periods and entitlements',
  inputSchema: [{ name: 'siteId', type: 'text' }],
  outputSchema: [],
  retries: { attempts: 3, backoff: { delay: 5000, type: 'exponential' } },
  concurrency: () => 'commerce.reconcile-subscriptions',
  schedule: [
    { cron: '0 * * * *', queue: 'commerce', hooks: { beforeSchedule: jobsQueueScheduleGuard } },
  ],
  handler: async ({ req, input }: { req: any; input?: { siteId?: string } }) => {
    let page = 1
    let more = true
    while (more) {
      const rows = await req.payload.find({
        collection: 'subscriptions',
        ...(input?.siteId ? { where: { site: { equals: input.siteId } } } : {}),
        limit: 100,
        page,
        depth: 0,
        overrideAccess: true,
      })
      for (const row of rows.docs) await reconcileBillingSubscription(req.payload, String(row.id))
      more = Boolean(rows.hasNextPage)
      page++
    }
    return { output: {} }
  },
} as unknown as TaskConfig

export const reconcileReferralsTask = {
  slug: 'commerce-reconcile-referrals',
  label: 'Reconcile recorded referral commissions and reversals',
  inputSchema: [{ name: 'siteId', type: 'text' }],
  outputSchema: [],
  retries: { attempts: 3, backoff: { delay: 5000, type: 'exponential' } },
  concurrency: () => 'commerce.reconcile-referrals',
  schedule: [
    { cron: '* * * * *', queue: 'commerce', hooks: { beforeSchedule: jobsQueueScheduleGuard } },
  ],
  handler: async ({ req, input }: { req: any; input?: { siteId?: string } }) => {
    await reconcileSiteReferrals(req.payload, input?.siteId)
    return { output: {} }
  },
} as unknown as TaskConfig

export const commerceTasks = [
  abandonCheckoutTask,
  processPaymentEventTask,
  reconcilePaymentsTask,
  reconcileSubscriptionsTask,
  reconcileReferralsTask,
]

/**
 * Recovers stale payment webhook events that were interrupted
 * (e.g. ungraceful worker termination or restored backup).
 */
/** HARD-07 F7-5: per-slug stale-claim recovery budgets, mirroring each
 * task's declared retries attempts. */
const COMMERCE_STALE_CLAIM_MAX_ATTEMPTS: Record<string, number> = {
  'commerce-process-payment-event': 5,
  'commerce-reconcile-subscriptions': 3,
  'commerce-reconcile-referrals': 3,
}

export async function recoverStaleCommerceJobs(
  payload: any,
  maxAgeMs = 10 * 60 * 1000,
): Promise<number> {
  const threshold = new Date(Date.now() - maxAgeMs).toISOString()
  let recoveredCount = 0

  // HARD-07 F7-5: the payload-jobs reset runs FIRST so the webhook-event
  // branch below knows which events' claims exhausted their budget and
  // must not get a fresh replacement job. The reset itself now mirrors
  // the operations reconciler: each reset consumes one attempt with
  // exponential waitUntil, and at the task's declared attempts the job
  // is marked hasError (StaleClaimRecoveryExhausted) — previously it
  // wrote only { processing: false }, so a poison job whose handler
  // kills the worker was reset and re-executed on every sweep forever.
  const exhaustedPaymentEventIds = new Set<string>()
  if (payload.collections?.['payload-jobs']) {
    const jobs = await payload.find({
      collection: 'payload-jobs',
      where: {
        and: [
          {
            taskSlug: {
              in: [
                'commerce-reconcile-subscriptions',
                'commerce-reconcile-referrals',
                'commerce-process-payment-event',
              ],
            },
          },
          { processing: { equals: true } },
          { updatedAt: { less_than_equal: threshold } },
          { completedAt: { exists: false } },
        ],
      },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })
    for (const job of jobs.docs) {
      const totalTried = Number(job.totalTried ?? 0)
      const maxAttempts = COMMERCE_STALE_CLAIM_MAX_ATTEMPTS[String(job.taskSlug)] ?? 3
      const exhausted = totalTried >= maxAttempts
      await payload.update({
        collection: 'payload-jobs',
        id: job.id,
        data: exhausted
          ? {
              processing: false,
              hasError: true,
              error: {
                name: 'StaleClaimRecoveryExhausted',
                message:
                  'Commerce job abandoned: the worker died mid-run and the stale-claim recovery budget is exhausted.',
              },
            }
          : {
              processing: false,
              totalTried: totalTried + 1,
              waitUntil: new Date(Date.now() + 1_000 * 2 ** totalTried),
            },
        overrideAccess: true,
      })
      if (exhausted && job.taskSlug === 'commerce-process-payment-event') {
        const eventId = (job.input as { webhookEventId?: unknown } | undefined)?.webhookEventId
        if (typeof eventId === 'string' && eventId) exhaustedPaymentEventIds.add(eventId)
      }
      recoveredCount++
    }
  }

  if (payload.collections?.['payment-webhook-events']) {
    const staleEvents = await payload
      .find({
        collection: 'payment-webhook-events',
        where: {
          and: [
            { processingState: { equals: 'processing' } },
            { updatedAt: { less_than_equal: threshold } },
          ],
        },
        limit: 100,
        overrideAccess: true,
      })
      .catch(() => null)

    if (staleEvents && staleEvents.docs.length > 0) {
      for (const event of staleEvents.docs) {
        await payload
          .update({
            collection: 'payment-webhook-events',
            id: event.id,
            data: { processingState: 'received' },
            overrideAccess: true,
          })
          .catch(() => undefined)

        // F7-5: an event whose stranded claim exhausted its budget gets
        // no fresh replacement — the inbox row's own state machine
        // (reset to 'received' above) remains the operator's record.
        if (payload.jobs?.queue && !exhaustedPaymentEventIds.has(String(event.id))) {
          await payload.jobs
            .queue({
              task: 'commerce-process-payment-event',
              input: { webhookEventId: String(event.id) },
              queue: 'commerce',
            })
            .catch(() => undefined)
        }

        recoveredCount++
      }
    }
  }

  // Billing reconciliation only reads the provider and applies idempotent local projections.
  // Recover abandoned job leases; the shared provider lock also serializes a slow surviving worker.
  // The payment-event lane needs the same reset (now the budget-consuming
  // branch at the top of this function): Payload's runner excludes every
  // queued job whose concurrencyKey is still marked processing, so a worker
  // killed mid-settlement would otherwise orphan its job row and permanently
  // block the replacement job queued above — a paid event that never settles.
  // Resetting the orphan makes it runnable again; its handler is idempotent
  // (a processed inbox returns early), so orphan and replacement cannot
  // double-apply the event.

  try {
    const { reconcileOutstandingFulfillmentOrders } = await import('./fulfillment-operator')
    const fulfillmentRecovery = await reconcileOutstandingFulfillmentOrders(payload, {
      olderThanMs: maxAgeMs,
    })
    recoveredCount += fulfillmentRecovery.reconciledJobsCount
  } catch (error) {
    // Non-fatal during commerce recovery sweep — but RC2-DEBT-10: logged.
    // This sweep is exactly where a silent failure hid a money bug in RC1.
    console.error('[commerce-recovery] fulfillment reconciliation failed.', error)
  }

  return recoveredCount
}
