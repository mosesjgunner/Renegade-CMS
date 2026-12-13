import type { Payload } from 'payload'
import { COMMERCE_EVENT_TRIGGER, FIRST_PAID_MEMBERSHIP_EVENT } from './automation-sources'
import { triggerAutomations } from './automation-executor'

function id(value: unknown): string {
  if (value && typeof value === 'object' && 'id' in value) return String(value.id ?? '')
  return typeof value === 'string' ? value : ''
}

/** Run only from the durable event job queued by initial, verified invoice settlement. */
export async function dispatchFirstPaidMembership(payload: Payload, orderId: string) {
  if (!payload.collections.subscribers || !payload.collections['automation-definitions']) return
  const order = await payload.findByID({
    collection: 'orders',
    id: orderId,
    depth: 0,
    overrideAccess: true,
  })
  const source = order.sourceSnapshot as {
    subscriptionId?: unknown
    planRevisionId?: unknown
    renewal?: unknown
  } | null
  const siteId = id(order.site)
  const memberId = id(order.owner)
  const subscriptionId = id(source?.subscriptionId)
  const planRevisionId = id(source?.planRevisionId)
  const initialInvoice = (Array.isArray(order.transitionLog) ? order.transitionLog : []).find(
    (entry): entry is { kind: string; occurredAt: string } =>
      !!entry &&
      typeof entry === 'object' &&
      'kind' in entry &&
      entry.kind === 'subscription-invoice-paid' &&
      'occurredAt' in entry &&
      typeof entry.occurredAt === 'string',
  )
  if (
    order.state !== 'paid' ||
    !siteId ||
    !memberId ||
    !subscriptionId ||
    !planRevisionId ||
    source?.renewal ||
    !/^[1-9]\d*$/.test(String(order.amountMinor ?? '')) ||
    !initialInvoice
  )
    return
  const subscription = await payload.findByID({
    collection: 'subscriptions',
    id: subscriptionId,
    depth: 0,
    overrideAccess: true,
  })
  if (
    id(subscription.site) !== siteId ||
    id(subscription.owner) !== memberId ||
    !['active', 'cancel_at_period_end'].includes(subscription.state)
  )
    return

  // A paid member is not automatically a marketing subscriber. Require a
  // single already-linked same-site subscriber; the executor checks opt-in again.
  const found = await payload.find({
    collection: 'subscribers',
    where: {
      and: [
        { site: { equals: siteId } },
        { member: { equals: memberId } },
        { status: { equals: 'active' } },
      ],
    },
    limit: 2,
    depth: 0,
    overrideAccess: true,
  })
  if (found.docs.length !== 1) return
  await triggerAutomations(payload, {
    siteId,
    subscriberId: id(found.docs[0].id),
    triggerType: COMMERCE_EVENT_TRIGGER,
    sourceEventId: `${FIRST_PAID_MEMBERSHIP_EVENT}:${orderId}`,
    membershipPurchase: { planRevisionId, paidAt: initialInvoice.occurredAt },
  })
}
