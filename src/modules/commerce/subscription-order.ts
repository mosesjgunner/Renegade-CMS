/* eslint-disable @typescript-eslint/no-explicit-any */
/** Subscription purchases use canonical orders and checkout sessions, never redirect success. */

async function createSubscriptionOrder(
  payload: any,
  sub: any,
  merchantId: string,
  orderNumber: string,
) {
  const scope = { site: sub.site, owner: sub.owner, merchantConnection: merchantId }
  const items = [
    {
      planRevisionId: String(sub.planSnapshot.id),
      subscriptionId: String(sub.id),
      quantity: 1,
      amountMinor: sub.planSnapshot.amountMinor,
      currency: sub.planSnapshot.currency,
    },
  ]
  const carts = await payload.find({
    collection: 'carts',
    where: { idempotencyKey: { equals: orderNumber } },
    limit: 1,
    overrideAccess: true,
  })
  const cart =
    carts.docs[0] ??
    (await payload.create({
      collection: 'carts',
      data: {
        ...scope,
        member: sub.owner,
        currency: sub.planSnapshot.currency,
        items,
        state: 'converted',
        idempotencyKey: orderNumber,
      },
      overrideAccess: true,
    }))
  const sessions = await payload.find({
    collection: 'checkout-sessions',
    where: { bindingKey: { equals: orderNumber } },
    limit: 1,
    overrideAccess: true,
  })
  const session =
    sessions.docs[0] ??
    (await payload.create({
      collection: 'checkout-sessions',
      data: {
        ...scope,
        cart: cart.id,
        currency: sub.planSnapshot.currency,
        amountMinor: sub.planSnapshot.amountMinor,
        state: 'pending',
        bindingKey: orderNumber,
      },
      overrideAccess: true,
    }))
  return payload.create({
    collection: 'orders',
    data: {
      ...scope,
      checkoutSession: session.id,
      orderNumber,
      currency: sub.planSnapshot.currency,
      amountMinor: sub.planSnapshot.amountMinor,
      state: 'pending-payment',
      items,
      sourceSnapshot: {
        subscriptionId: String(sub.id),
        planRevisionId: String(sub.planSnapshot.id),
        providerMode: 'test',
      },
      termsSnapshot: sub.planSnapshot,
    },
    overrideAccess: true,
  })
}

export async function ensureSubscriptionOrder(payload: any, sub: any, merchantId: string) {
  const orderNumber = `SUB-${sub.id}`
  const found = await payload.find({
    collection: 'orders',
    where: { orderNumber: { equals: orderNumber } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (found.docs[0]) return found.docs[0]
  return createSubscriptionOrder(payload, sub, merchantId, orderNumber)
}

const renewalOrderNumber = (sub: any, invoiceReference: string) =>
  `SUB-${sub.id}-INV-${invoiceReference.replace(/[^A-Za-z0-9_-]/g, '-')}`.slice(0, 190)

// Do not synthesize a paid receipt from a subscription's advertised price.
function verifiedInvoiceReceipt(order: any, sub: any, event: any, invoiceReference: string | null) {
  const raw = event.evidence?.amountMinor
  const amount = typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : raw
  const currency = event.evidence?.currency
  if (
    !invoiceReference ||
    typeof amount !== 'string' ||
    !/^[1-9][0-9]*$/.test(amount) ||
    amount !== String(order.amountMinor) ||
    typeof currency !== 'string' ||
    currency.toUpperCase() !== String(order.currency).toUpperCase() ||
    !Number.isFinite(Date.parse(event.occurredAt))
  )
    return undefined
  return {
    state: 'issued',
    receiptNumber: `receipt_${order.id}`,
    providerKey: sub.providerKey,
    invoiceReference,
    amountMinor: amount,
    currency: currency.toUpperCase(),
    verifiedAt: event.occurredAt,
  }
}

export async function settleSubscriptionOrder(payload: any, sub: any, event: any) {
  // Only an invoice confirms a collected payment. Trials/activation alone do not.
  if (event.kind !== 'invoice_paid') return
  const invoice = event.invoiceReference ?? event.evidence?.invoiceReference
  const invoiceReference = typeof invoice === 'string' && invoice.trim() ? invoice : null
  const found = await payload.find({
    collection: 'orders',
    where: { orderNumber: { equals: `SUB-${sub.id}` } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const order = found.docs[0]
  if (order && order.state === 'pending-payment') {
    const receipt = verifiedInvoiceReceipt(order, sub, event, invoiceReference)
    await payload.update({
      collection: 'orders',
      id: order.id,
      data: {
        state: 'paid',
        ...(receipt ? { receipt } : {}),
        transitionLog: [
          {
            kind: 'subscription-invoice-paid',
            providerEventId: event.providerEventId,
            ...(invoiceReference ? { invoiceReference } : {}),
            occurredAt: event.occurredAt,
          },
        ],
      },
      overrideAccess: true,
    })
    await payload.update({
      collection: 'checkout-sessions',
      id: order.checkoutSession,
      data: { state: 'completed' },
      overrideAccess: true,
    })
    return String(order.id)
  }
  // Renewal: the initial order is already paid, so this invoice_paid belongs
  // to a later period. Give that period its own order/receipt, keyed by the
  // provider invoice reference so a replayed event can never mint a second
  // one. Without an invoice reference there is no deterministic key, so the
  // renewal order is skipped rather than risked as a duplicate.
  if (!order || !invoiceReference) return
  const initialLog = Array.isArray(order.transitionLog) ? order.transitionLog : []
  if (initialLog.some((entry: any) => entry?.invoiceReference === invoiceReference)) return
  const orderNumber = renewalOrderNumber(sub, invoiceReference)
  const existing = await payload.find({
    collection: 'orders',
    where: { orderNumber: { equals: orderNumber } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const existingOrder = existing.docs[0]
  if (existingOrder) {
    // A previous delivery may have created the renewal order but failed
    // before settling it (for example when the created order came back
    // with populated relations and the session update threw). Converge the
    // half-settled renewal instead of leaving it pending forever.
    if (existingOrder.state === 'pending-payment') {
      await payload.update({
        collection: 'orders',
        id: existingOrder.id,
        data: {
          state: 'paid',
          transitionLog: [
            {
              kind: 'subscription-invoice-paid',
              providerEventId: event.providerEventId,
              invoiceReference,
              occurredAt: event.occurredAt,
            },
          ],
        },
        overrideAccess: true,
      })
    }
    await payload.update({
      collection: 'checkout-sessions',
      id: existingOrder.checkoutSession,
      data: { state: 'completed' },
      overrideAccess: true,
    })
    return
  }
  const merchantId =
    typeof order.merchantConnection === 'object'
      ? String(order.merchantConnection.id)
      : String(order.merchantConnection)
  const renewal = await createSubscriptionOrder(payload, sub, merchantId, orderNumber)
  await payload.update({
    collection: 'orders',
    id: renewal.id,
    data: {
      state: 'paid',
      sourceSnapshot: {
        ...(renewal.sourceSnapshot ?? {}),
        subscriptionId: String(sub.id),
        renewal: true,
        invoiceReference,
      },
      transitionLog: [
        {
          kind: 'subscription-invoice-paid',
          providerEventId: event.providerEventId,
          invoiceReference,
          occurredAt: event.occurredAt,
        },
      ],
    },
    overrideAccess: true,
  })
  // payload.create returns populated relations in this app, so the created
  // order's checkoutSession may be a document object rather than an id.
  const renewalSessionId =
    typeof renewal.checkoutSession === 'object' && renewal.checkoutSession !== null
      ? String(renewal.checkoutSession.id)
      : String(renewal.checkoutSession)
  await payload.update({
    collection: 'checkout-sessions',
    id: renewalSessionId,
    data: { state: 'completed' },
    overrideAccess: true,
  })
}
