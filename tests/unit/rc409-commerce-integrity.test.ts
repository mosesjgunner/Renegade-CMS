import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createStripeTestAdapter } from '../../src/modules/commerce/payment-provider'
import { createSettlementBatch } from '../../src/modules/commerce/settlement-service'
import {
  applyNormalizedPaymentEvent,
  type PaymentAttemptSnapshot,
} from '../../src/modules/commerce/payment-operations'
import type { NormalizedPaymentEvent } from '../../src/modules/commerce/payment-provider'
import { resolveBtcpayApiKey } from '../../src/modules/commerce/adapters'
import { encryptCredential } from '../../src/modules/commerce/pod-connection'
import { settleSubscriptionOrder } from '../../src/modules/commerce/subscription-order'

const signStripe = (raw: string, secret: string, created: number) =>
  `t=${created},v1=${createHmac('sha256', secret).update(`${created}.${raw}`).digest('hex')}`

describe('RC4-09 Stripe one-time webhook normalizer', () => {
  const eventBody = (livemode: boolean) => {
    const created = Math.floor(Date.now() / 1000)
    const raw = JSON.stringify({
      id: 'evt_rc409',
      created,
      livemode,
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_rc409',
          object: 'payment_intent',
          amount: 2500,
          currency: 'usd',
          status: 'succeeded',
          metadata: { renegade_attempt_id: 'attempt-1' },
        },
      },
    })
    return { raw, created }
  }

  it('rejects a livemode event even with a valid test signature', () => {
    const adapter = createStripeTestAdapter({ secretKey: 'sk_test_unit', webhookSecret: 'unit' })
    const { raw, created } = eventBody(true)
    expect(adapter.normalizeSignedWebhook(raw, signStripe(raw, 'unit', created))).toBeNull()
  })

  it('normalizes the same event in test mode', () => {
    const adapter = createStripeTestAdapter({ secretKey: 'sk_test_unit', webhookSecret: 'unit' })
    const { raw, created } = eventBody(false)
    const normalized = adapter.normalizeSignedWebhook(raw, signStripe(raw, 'unit', created))
    expect(normalized?.kind).toBe('succeeded')
    expect(normalized?.providerEventId).toBe('evt_rc409')
  })

  it('points requests at the configured API base seam', async () => {
    const seen: string[] = []
    const adapter = createStripeTestAdapter({
      secretKey: 'sk_test_unit',
      webhookSecret: 'unit',
      apiBaseUrl: 'http://127.0.0.1:9/stub',
      fetch: async (url) => {
        seen.push(String(url))
        return new Response(JSON.stringify({ id: 'cs_stub', url: 'http://stub/checkout' }), {
          status: 200,
        })
      },
    })
    await adapter
      .createHostedCheckout({
        attemptId: 'attempt-1',
        idempotencyKey: 'idem-1',
        amountMinor: '2500',
        currency: 'USD',
        description: 'stub lifecycle',
        successUrl: 'http://localhost/ok',
        cancelUrl: 'http://localhost/cancel',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        metadata: {},
      })
      .catch(() => undefined)
    expect(seen.length).toBeGreaterThan(0)
    expect(seen[0]).toContain('http://127.0.0.1:9/stub/')
  })
})

describe('RC4-09 settlement batch identity', () => {
  const ledger = (id: string, amountMinor: string) =>
    ({
      id,
      siteId: 'site-1',
      currency: 'USD',
      type: 'accrual',
      status: 'eligible',
      amountMinor,
      reversedAmountMinor: '0',
      referrerMemberId: `member-${id}`,
      fraudFlag: false,
    }) as any

  it('is deterministic for the same included ledger set regardless of input order', () => {
    const a = createSettlementBatch({
      siteId: 'site-1',
      currency: 'USD',
      ledgers: [ledger('l1', '1000'), ledger('l2', '2000')],
      holds: [],
      now: new Date('2026-12-05T00:00:00Z'),
    } as any)
    const b = createSettlementBatch({
      siteId: 'site-1',
      currency: 'USD',
      ledgers: [ledger('l2', '2000'), ledger('l1', '1000')],
      holds: [],
      now: new Date('2026-12-06T00:00:00Z'),
    } as any)
    expect(a.batch.id).toBe(b.batch.id)
    expect(a.batch.totalAmountMinor).toBe('3000')
  })

  it('changes when the included set changes', () => {
    const a = createSettlementBatch({
      siteId: 'site-1',
      currency: 'USD',
      ledgers: [ledger('l1', '1000')],
      holds: [],
    } as any)
    const b = createSettlementBatch({
      siteId: 'site-1',
      currency: 'USD',
      ledgers: [ledger('l1', '1000'), ledger('l3', '500')],
      holds: [],
    } as any)
    expect(a.batch.id).not.toBe(b.batch.id)
  })
})

describe('RC4-09 BTCPay credential resolution', () => {
  it('accepts plaintext outside production posture', () => {
    expect(resolveBtcpayApiKey({ apiKey: 'dev-key' })).toEqual({ ok: true, apiKey: 'dev-key' })
  })

  it('decrypts the encrypted envelope', () => {
    const envelope = encryptCredential('real-key')
    expect(resolveBtcpayApiKey({ encryptedApiKey: envelope })).toEqual({
      ok: true,
      apiKey: 'real-key',
    })
  })

  it('reports a corrupt envelope as decrypt-failed', () => {
    expect(resolveBtcpayApiKey({ encryptedApiKey: 'not-an-envelope' })).toEqual({
      ok: false,
      reason: 'decrypt-failed',
    })
  })

  it('reports missing credentials', () => {
    expect(resolveBtcpayApiKey({})).toEqual({ ok: false, reason: 'missing' })
  })

  it('refuses plaintext in production posture', () => {
    const env = process.env as Record<string, string | undefined>
    const prior = env.NODE_ENV
    env.NODE_ENV = 'production'
    try {
      expect(resolveBtcpayApiKey({ apiKey: 'prod-plaintext' })).toEqual({
        ok: false,
        reason: 'plaintext-in-production',
      })
    } finally {
      env.NODE_ENV = prior
    }
  })
})

describe('RC4-09 subscription renewal orders', () => {
  const fakePayload = () => {
    const orders: any[] = []
    const sessions: any[] = []
    const carts: any[] = []
    let seq = 0
    const payload: any = {
      orders,
      sessions,
      find: async ({ collection, where }: any) => {
        const rows = collection === 'orders' ? orders : collection === 'carts' ? carts : sessions
        const key =
          where?.orderNumber?.equals ?? where?.idempotencyKey?.equals ?? where?.bindingKey?.equals
        return { docs: rows.filter((row) => (row.orderNumber ?? row.key) === key) }
      },
      create: async ({ collection, data }: any) => {
        const row = { id: `${collection}-${++seq}`, ...data }
        if (collection === 'orders') orders.push(row)
        else if (collection === 'carts') carts.push({ ...row, key: data.idempotencyKey })
        else sessions.push({ ...row, key: data.bindingKey })
        return row
      },
      update: async ({ collection, id, data }: any) => {
        const rows = collection === 'orders' ? orders : sessions
        const row = rows.find((entry) => entry.id === id)
        Object.assign(row, data)
        return row
      },
    }
    return payload
  }
  const sub = {
    id: 'sub-1',
    site: 'site-1',
    owner: 'member-1',
    planSnapshot: { id: 'plan-1', amountMinor: '1500', currency: 'USD' },
  }
  const invoiceEvent = (providerEventId: string, invoiceReference: string) => ({
    kind: 'invoice_paid',
    providerEventId,
    occurredAt: '2026-12-05T00:00:00.000Z',
    evidence: { invoiceReference },
  })

  it('settles the initial order, then creates exactly one renewal order per later invoice', async () => {
    const payload = fakePayload()
    const initial = await payload.create({
      collection: 'orders',
      data: {
        orderNumber: 'SUB-sub-1',
        state: 'pending-payment',
        checkoutSession: 'sess-1',
        merchantConnection: 'merchant-1',
      },
    })
    payload.sessions.push({ id: 'sess-1', key: 'SUB-sub-1', state: 'pending' })

    await settleSubscriptionOrder(payload, sub, invoiceEvent('evt_1', 'in_1'))
    expect(initial.state).toBe('paid')
    expect(payload.orders).toHaveLength(1)

    await settleSubscriptionOrder(payload, sub, invoiceEvent('evt_2', 'in_2'))
    const renewals = payload.orders.filter((o: any) => o.orderNumber === 'SUB-sub-1-INV-in_2')
    expect(renewals).toHaveLength(1)
    expect(renewals[0].state).toBe('paid')
    expect(renewals[0].sourceSnapshot.renewal).toBe(true)

    // Replay of the renewal invoice mints nothing new.
    await settleSubscriptionOrder(payload, sub, invoiceEvent('evt_2', 'in_2'))
    expect(payload.orders).toHaveLength(2)

    // Replay of the INITIAL invoice after renewal also mints nothing.
    await settleSubscriptionOrder(payload, sub, invoiceEvent('evt_1', 'in_1'))
    expect(payload.orders).toHaveLength(2)
  })

  it('skips renewal creation when the event carries no invoice reference', async () => {
    const payload = fakePayload()
    await payload.create({
      collection: 'orders',
      data: {
        orderNumber: 'SUB-sub-1',
        state: 'paid',
        checkoutSession: 'sess-1',
        merchantConnection: 'merchant-1',
        transitionLog: [
          { kind: 'subscription-invoice-paid', providerEventId: 'evt_1', invoiceReference: 'in_1' },
        ],
      },
    })
    await settleSubscriptionOrder(payload, sub, {
      kind: 'invoice_paid',
      providerEventId: 'evt_9',
      occurredAt: '2026-12-05T00:00:00.000Z',
      evidence: {},
    })
    expect(payload.orders).toHaveLength(1)
  })
})

describe('HARD-06 F6-4 payment reducer terminal-state guard', () => {
  const attempt = (overrides: Partial<PaymentAttemptSnapshot> = {}): PaymentAttemptSnapshot => ({
    id: 'attempt-1',
    checkoutSessionId: 'session-1',
    proposalId: 'proposal-1',
    customerKey: 'customer-1',
    siteId: 'site-1',
    amountMinor: '500',
    currency: 'USD',
    attempt: 1,
    state: 'processing',
    providerReference: 'provider-ref',
    refundedAmountMinor: '0',
    processedEventIds: [],
    ...overrides,
  })
  const event = (overrides: Partial<NormalizedPaymentEvent> = {}): NormalizedPaymentEvent => ({
    providerEventId: `evt-${Math.random().toString(36).slice(2)}`,
    providerReference: 'provider-ref',
    kind: 'succeeded',
    amountMinor: '500',
    currency: 'USD',
    occurredAt: '2026-12-09T12:00:00.000Z',
    sanitizedEvidence: {},
    ...overrides,
  })

  it('keeps a refunded attempt refunded when a late partially-refunded event arrives', () => {
    const next = applyNormalizedPaymentEvent(
      attempt({ state: 'refunded', processedEventIds: ['evt-refund'] }),
      event({ kind: 'partially-refunded' }),
    )
    expect(next.state).toBe('refunded')
    expect(next.processedEventIds).toContain('evt-refund')
    expect(next.processedEventIds).toHaveLength(2)
  })

  it('keeps a refunded attempt refunded when a late failed event arrives', () => {
    const next = applyNormalizedPaymentEvent(
      attempt({ state: 'refunded' }),
      event({ kind: 'failed', amountMinor: undefined }),
    )
    expect(next.state).toBe('refunded')
  })

  it('keeps a disputed attempt disputed when late processing/failed events arrive', () => {
    for (const kind of ['processing', 'failed'] as const) {
      const next = applyNormalizedPaymentEvent(
        attempt({ state: 'disputed' }),
        event({ kind, amountMinor: undefined }),
      )
      expect(next.state).toBe('disputed')
    }
  })

  it('still allows the legitimate succeeded -> partially-refunded -> refunded path', () => {
    const partial = applyNormalizedPaymentEvent(
      attempt({ state: 'succeeded' }),
      event({ kind: 'partially-refunded', occurredAt: '2026-12-09T12:05:00.000Z' }),
    )
    expect(partial.state).toBe('partially-refunded')
    const full = applyNormalizedPaymentEvent(
      partial,
      event({ kind: 'refunded', occurredAt: '2026-12-09T12:10:00.000Z' }),
    )
    expect(full.state).toBe('refunded')
  })

  it('records an out-of-order older succeeded event without rewinding a refunded-chain state', () => {
    const next = applyNormalizedPaymentEvent(
      attempt({
        state: 'partially-refunded',
        lastEventOccurredAt: '2026-12-09T12:10:00.000Z',
        processedEventIds: ['evt-partial'],
      }),
      event({ kind: 'succeeded', occurredAt: '2026-12-09T12:00:00.000Z' }),
    )
    expect(next.state).toBe('partially-refunded')
    expect(next.processedEventIds).toHaveLength(2)
  })

  it('preserves the pinned behaviours: duplicate no-op, mismatch -> unknown, terminal-success conflict -> unknown', () => {
    const base = attempt({ state: 'succeeded', processedEventIds: ['evt-dup'] })
    expect(applyNormalizedPaymentEvent(base, event({ providerEventId: 'evt-dup' }))).toBe(base)
    const mismatch = applyNormalizedPaymentEvent(
      attempt({ state: 'processing' }),
      event({ kind: 'succeeded', amountMinor: '499' }),
    )
    expect(mismatch.state).toBe('unknown')
    const conflict = applyNormalizedPaymentEvent(
      attempt({ state: 'failed' }),
      event({ kind: 'succeeded' }),
    )
    expect(conflict.state).toBe('unknown')
    const staleSequence = applyNormalizedPaymentEvent(
      attempt({ state: 'processing', lastProviderSequence: 10 }),
      event({ kind: 'failed', sequence: 3, amountMinor: undefined }),
    )
    expect(staleSequence.state).toBe('processing')
    expect(staleSequence.processedEventIds).toHaveLength(1)
  })
})
