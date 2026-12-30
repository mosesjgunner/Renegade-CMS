import { queueJobGuarded } from '../operations/job-admission'
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createLocalReq, type Payload } from 'payload'
import { NextResponse } from 'next/server'
import { transactionPayload } from '../core/transaction-payload'
import { withExecutionLock } from '../operations/execution-lock'
import { billingDeadline } from './subscription-reconciliation'
import { settleSubscriptionOrder } from './subscription-order'
import { applySubscriptionEvent } from './subscription-contract'
import {
  queueBillingSystemNotice,
  recomputeSubscriptionEntitlements,
  resolveProviderPlanChange,
  providerPlanChangeDue,
} from './subscription-service'
import type { NormalizedSubscriptionEvent, RecurringPaymentProvider } from './payment-provider'

/** Shared canonical verified provider event path. Only call after signature and
 * provider identity verification. Optional server-internal boundary executes in
 * the same provider lock and transaction, before event replay or fulfillment. */
export async function processVerifiedSubscriptionEvent(
  payload: Payload,
  provider: string,
  subscriptionEvent: NormalizedSubscriptionEvent,
  recurringAdapter: Pick<
    RecurringPaymentProvider,
    'resolveSubscriptionPayment' | 'reconcileSubscription'
  >,
  boundary?: (
    db: Payload,
    eventKey: string,
    transactionID: string | number,
  ) => Promise<NextResponse | null>,
) {
  return withExecutionLock(payload, `subscription-events:${provider}`, async () => {
    const transactionID = await payload.db.beginTransaction()
    if (!transactionID) throw new Error('Subscription transaction unavailable.')
    const req = await createLocalReq({}, payload)
    req.transactionID = transactionID
    const db: any = transactionPayload(payload, req)
    try {
      const response = await (async () => {
        const eventKey = `provider:${provider}:${subscriptionEvent.providerEventId}`
        const stopped = boundary ? await boundary(db, eventKey, transactionID) : null
        if (stopped) return stopped
        const duplicate = await db.find({
          collection: 'subscription-events',
          where: { eventKey: { equals: eventKey } },
          limit: 1,
          overrideAccess: true,
        })
        if (duplicate.docs.length) return NextResponse.json({ received: true, replay: true })
        let eventSubscriptionReference = subscriptionEvent.subscriptionReference
        let subscriptionEventKind = subscriptionEvent.kind
        let paymentResolutionFailed = false
        if (
          !eventSubscriptionReference &&
          (subscriptionEvent.invoiceReference || subscriptionEvent.chargeReference)
        ) {
          try {
            const resolved = await recurringAdapter.resolveSubscriptionPayment({
              invoiceReference: subscriptionEvent.invoiceReference,
              chargeReference: subscriptionEvent.chargeReference,
            })
            eventSubscriptionReference = resolved.subscriptionReference ?? undefined
            if (subscriptionEventKind === 'refund_recorded' && resolved.fullyRefunded)
              subscriptionEventKind = 'payment_refunded'
          } catch {
            paymentResolutionFailed = true
          }
        }
        if (paymentResolutionFailed)
          return NextResponse.json(
            { error: 'Subscription payment event could not be reconciled.' },
            { status: 503 },
          )
        const match = subscriptionEvent.subscriptionId
          ? {
              and: [
                { id: { equals: subscriptionEvent.subscriptionId } },
                { providerKey: { equals: provider } },
              ],
            }
          : {
              and: [
                { providerKey: { equals: provider } },
                { providerSubscriptionReference: { equals: eventSubscriptionReference } },
              ],
            }
        const result = await db.find({
          collection: 'subscriptions',
          where: match,
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })
        const row = result.docs[0]
        if (!row) return NextResponse.json({ received: true, correlated: false }, { status: 202 })
        if (
          row.providerSubscriptionReference &&
          eventSubscriptionReference &&
          row.providerSubscriptionReference !== eventSubscriptionReference
        )
          return NextResponse.json(
            { error: 'Provider subscription reference mismatch.' },
            { status: 409 },
          )
        const priorSequence =
          row.lastEventSequence == null ? undefined : Number(row.lastEventSequence)
        const current = {
          id: String(row.id),
          customerId: String(typeof row.supporter === 'object' ? row.supporter.id : row.supporter),
          siteId: String(typeof row.site === 'object' ? row.site.id : row.site),
          plan: row.planSnapshot,
          provider: { key: provider },
          state: row.state,
          source: row.source,
          currentPeriodStart: String(row.currentPeriodStart),
          currentPeriodEnd: String(row.currentPeriodEnd),
          cancelAtPeriodEnd: Boolean(row.cancelAtPeriodEnd),
          createdAt: String(row.createdAt),
          updatedAt: String(row.updatedAt),
          version: Number(row.version ?? 1),
          ...(priorSequence !== undefined ? { lastEventSequence: priorSequence } : {}),
          ...(row.lastEventOccurredAt
            ? { lastEventOccurredAt: String(row.lastEventOccurredAt) }
            : {}),
        } as any
        const event = {
          id: eventKey,
          providerEventId: subscriptionEvent.providerEventId,
          subscriptionId: String(row.id),
          kind: subscriptionEventKind,
          occurredAt: subscriptionEvent.occurredAt,
          ...(subscriptionEvent.sequence !== undefined
            ? { sequence: subscriptionEvent.sequence }
            : {}),
          evidence: subscriptionEvent.evidence,
        }
        const next = applySubscriptionEvent(current, event)
        await db.create({
          collection: 'subscription-events',
          data: {
            site: typeof row.site === 'object' ? row.site.id : row.site,
            subscription: row.id,
            eventKey,
            providerEventId: subscriptionEvent.providerEventId,
            kind: subscriptionEventKind,
            occurredAt: subscriptionEvent.occurredAt,
            evidence: {
              ...subscriptionEvent.evidence,
              invoiceReference: subscriptionEvent.invoiceReference ?? null,
            },
          },
          overrideAccess: true,
        })
        if (next.version !== current.version) {
          let projection: any = null
          const reference = eventSubscriptionReference ?? row.providerSubscriptionReference
          if (!reference) throw new Error('Provider subscription reference is unknown.')
          if (reference) {
            try {
              projection = await recurringAdapter.reconcileSubscription(reference)
            } catch {
              // Roll back the marker as well: the exact signed event must remain retryable.
              throw new Error('Provider subscription state is unknown; retry this event.')
            }
          }
          const priceReference = projection?.priceReference ?? subscriptionEvent.priceReference
          let changedPlan: any = null
          let ambiguousPrice = false
          const currentProviderPrice = String(row.planSnapshot?.providerMappings?.[provider] ?? '')
          if (priceReference) {
            const siteId = typeof row.site === 'object' ? String(row.site.id) : String(row.site)
            const plans = await db.find({
              collection: 'plan-revisions',
              where: {
                and: [{ site: { equals: siteId } }, { lifecycle: { equals: 'published' } }],
              },
              limit: 1000,
              depth: 0,
              overrideAccess: true,
            })
            const mapping = resolveProviderPlanChange(
              plans.docs,
              provider,
              priceReference,
              currentProviderPrice,
            )
            changedPlan =
              mapping.plan &&
              providerPlanChangeDue(
                row.planSnapshot,
                String(row.currentPeriodEnd),
                String(
                  projection?.currentPeriodStart ??
                    subscriptionEvent.currentPeriodStart ??
                    row.currentPeriodStart,
                ),
              )
                ? mapping.plan
                : null
            ambiguousPrice = mapping.ambiguous
          }
          const unmappedPrice = Boolean(
            ambiguousPrice ||
              (priceReference && priceReference !== currentProviderPrice && !changedPlan),
          )
          const planSnapshot = changedPlan
            ? {
                id: String(changedPlan.id),
                planKey: String(changedPlan.planKey),
                name: String(changedPlan.name),
                revision: Number(changedPlan.revision),
                publishedAt: String(changedPlan.publishedAt),
                lifecycle: 'published',
                interval: changedPlan.interval,
                intervalCount: Number(changedPlan.intervalCount),
                amountMinor: String(changedPlan.amountMinor),
                currency: String(changedPlan.currency),
                trialDays: Number(changedPlan.trialDays ?? 0),
                trialEligibility: changedPlan.trialEligibility,
                entitlements: changedPlan.entitlements ?? [],
                cancelPolicy: changedPlan.cancelPolicy,
                changePolicy: changedPlan.changePolicy,
                taxPolicy: changedPlan.taxPolicy,
                providerMappings: changedPlan.providerMappings ?? {},
              }
            : row.planSnapshot
          const currentPeriodStart = unmappedPrice
            ? row.currentPeriodStart
            : (projection?.currentPeriodStart ??
              subscriptionEvent.currentPeriodStart ??
              row.currentPeriodStart)
          const currentPeriodEnd = unmappedPrice
            ? row.currentPeriodEnd
            : (projection?.currentPeriodEnd ??
              subscriptionEvent.currentPeriodEnd ??
              row.currentPeriodEnd)
          const paymentHeld =
            subscriptionEventKind === 'payment_review' ||
            subscriptionEventKind === 'payment_refunded'
          let nextState =
            paymentHeld || unmappedPrice
              ? 'paused'
              : projection?.state === 'active' && projection.cancelAtPeriodEnd
                ? 'cancel_at_period_end'
                : (projection?.state ?? next.state)
          let graceEndValue = nextState === 'active' ? null : row.graceEnd
          if (['past_due', 'grace'].includes(nextState)) {
            const deadline = billingDeadline(
              {
                ...row,
                failure:
                  subscriptionEventKind === 'invoice_failed'
                    ? { occurredAt: subscriptionEvent.occurredAt }
                    : row.failure,
              },
              nextState,
              String(currentPeriodEnd),
              new Date(),
            )
            nextState = deadline.state
            graceEndValue = deadline.graceEnd
          }
          const paymentFailure =
            subscriptionEventKind === 'payment_review'
              ? { code: 'payment-disputed', providerEventId: eventKey }
              : subscriptionEventKind === 'payment_refunded'
                ? { code: 'payment-refunded', providerEventId: eventKey }
                : undefined
          await db.update({
            collection: 'subscriptions',
            id: row.id,
            data: {
              state: nextState,
              providerStatus: projection?.state ?? subscriptionEvent.status ?? row.providerStatus,
              providerCustomerReference:
                subscriptionEvent.customerReference ??
                projection?.customerReference ??
                row.providerCustomerReference,
              providerSubscriptionReference:
                eventSubscriptionReference ?? row.providerSubscriptionReference,
              currentPeriodStart,
              currentPeriodEnd,
              cancelAtPeriodEnd:
                projection?.cancelAtPeriodEnd ??
                subscriptionEvent.cancelAtPeriodEnd ??
                next.cancelAtPeriodEnd,
              graceEnd: graceEndValue,
              ...(nextState === 'active' ? { failure: null } : {}),
              ...(subscriptionEventKind === 'invoice_failed' &&
              ['past_due', 'grace', 'expired'].includes(nextState)
                ? {
                    failure: { code: 'renewal-failed', occurredAt: subscriptionEvent.occurredAt },
                  }
                : {}),
              ...(changedPlan ? { planRevision: changedPlan.id, planSnapshot } : {}),
              ...(unmappedPrice
                ? {
                    failure: {
                      code: 'unmapped-provider-price',
                      providerPriceReference: priceReference,
                    },
                  }
                : {}),
              ...(paymentFailure ? { failure: paymentFailure } : {}),
              version: next.version,
              lastEventSequence: next.lastEventSequence,
              lastEventOccurredAt: next.lastEventOccurredAt,
            },
            context: { subscriptionLifecycleTransition: true },
            overrideAccess: true,
          })
          const supporterId =
            typeof row.supporter === 'object' ? String(row.supporter.id) : String(row.supporter)
          const firstPaidOrderId = await settleSubscriptionOrder(db, row, event)
          await recomputeSubscriptionEntitlements(db, {
            ...next,
            plan: planSnapshot,
            state: nextState,
            supporterId,
            customerId: supporterId,
            currentPeriodStart: String(currentPeriodStart),
            currentPeriodEnd: String(currentPeriodEnd),
            cancelAtPeriodEnd: Boolean(
              projection?.cancelAtPeriodEnd ??
                subscriptionEvent.cancelAtPeriodEnd ??
                next.cancelAtPeriodEnd,
            ),
            ...(graceEndValue ? { graceEnd: String(graceEndValue) } : {}),
          })
          if (firstPaidOrderId && payload.collections['automation-definitions']) {
            // The queue row shares the verified invoice transaction. A
            // failed commit must not leave a phantom marketing event.
            await queueJobGuarded(payload, {
              task: 'audience-automation-resume',
              input: { membershipPurchaseOrderId: firstPaidOrderId },
              queue: 'operations',
              req,
            })
          }
          if (['past_due', 'grace'].includes(String(row.state)) && nextState === 'active') {
            const supporter = await db
              .findByID({
                collection: 'supporters',
                id: supporterId,
                depth: 0,
                overrideAccess: true,
              })
              .catch(() => null)
            await queueBillingSystemNotice(db, {
              siteId: typeof row.site === 'object' ? String(row.site.id) : String(row.site),
              memberId: String(
                typeof supporter?.member === 'object'
                  ? supporter.member.id
                  : (supporter?.member ?? ''),
              ),
              subscriptionId: String(row.id),
              noticeKey: `recovered:${eventKey}`,
              kind: 'billing.payment_recovered',
              message: 'Your subscription payment recovered and your access is active again.',
            })
          }
          if (paymentHeld) {
            const supporter = await db
              .findByID({
                collection: 'supporters',
                id: supporterId,
                depth: 0,
                overrideAccess: true,
              })
              .catch(() => null)
            const review = subscriptionEventKind === 'payment_review'
            await queueBillingSystemNotice(db, {
              siteId: typeof row.site === 'object' ? String(row.site.id) : String(row.site),
              memberId: String(
                typeof supporter?.member === 'object'
                  ? supporter.member.id
                  : (supporter?.member ?? ''),
              ),
              subscriptionId: String(row.id),
              noticeKey: `${subscriptionEventKind}:${eventKey}`,
              kind: review ? 'billing.payment_disputed' : 'billing.payment_refunded',
              message: review
                ? 'A payment dispute was reported. Subscription access is paused while our billing team reviews it.'
                : 'A subscription payment was fully refunded, so access is paused while the subscription is reviewed.',
            })
          }
        }
        return NextResponse.json({ received: true, subscriptionId: row.id }, { status: 202 })
      })()
      await payload.db.commitTransaction(transactionID)
      return response
    } catch (error) {
      await payload.db.rollbackTransaction(transactionID)
      throw error
    }
  })
}
