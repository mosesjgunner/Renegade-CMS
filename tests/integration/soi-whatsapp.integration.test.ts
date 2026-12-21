/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * WhatsApp slice — real-Payload acceptance on a migrations-built
 * PostgreSQL database (pre-clear adopted 2026-12-19).
 *
 * Proves, entirely in harness (no live provider proof — the
 * owner legs are business verification, display name and
 * template approval on a real number):
 *   - a signed Cloud API webhook projects as a private direct
 *     conversation whose policy expiry is last-inbound + 24h,
 *     and the projection records the contact's opt-in;
 *   - an in-window free-form reply confirms on a genuine wamid,
 *     projects a private outbound item, and settles a $0
 *     service-reply ledger row inside the free tier;
 *   - a STOP keyword flips the opt-in at projection time and
 *     every later send is refused with nothing dispatched;
 *   - template sync stores approved utility templates only —
 *     marketing and unapproved templates never land;
 *   - a template send without a recorded opt-in is refused, and
 *     with opt-in + cap confirms, projects the rendered body,
 *     and settles the ledger at the template rate;
 *   - a paid send without a recorded cap, and one that would
 *     exceed the cap, are refused before dispatch.
 */
import { createHmac, randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (hostname: string) => {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return [{ address: hostname, family: 4 }]
    if (hostname === 'localhost') return [{ address: '127.0.0.1', family: 4 }]
    return [{ address: '93.184.216.34', family: 4 }]
  }),
}))

import config from '../../src/payload.config'
import { ingestWebhookDelivery, projectInboundEnvelope } from '../../src/modules/social/inbound'
import {
  approveSocialActionIntent,
  createSocialActionIntent,
  executeSocialActionIntent,
  queueSocialActionIntent,
} from '../../src/modules/social/action-intents'
import { recordWhatsAppOptIn, syncWhatsAppTemplates } from '../../src/modules/social/whatsapp'
import '../../src/modules/social/engagement-register'
import { encryptSecret } from '../../src/modules/social/security'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const APP_SECRET = 'wa-app-secret-fixture'
const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let actorId = ''
let accountId = ''
let account: any

const envelope = (creds: Record<string, unknown>) => `enc:${encryptSecret(JSON.stringify(creds))}`
const sign = (body: string) =>
  `sha256=${createHmac('sha256', APP_SECRET).update(body).digest('hex')}`

type FetchHandler = (url: string, init?: RequestInit) => { status?: number; body?: unknown } | null
let fetchHandler: FetchHandler = () => null
let messagePosts = 0

const findOne = async (collection: string, where: any) =>
  (
    await payload.find({
      collection: collection as never,
      where,
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0] as any

const deliver = async (messages: Record<string, unknown>[], from = '15551234567') => {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-1',
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: 'phone-id-1', display_phone_number: '+1 555 000 1111' },
              contacts: [{ wa_id: from, profile: { name: 'Jo Customer' } }],
              messages,
            },
          },
        ],
      },
    ],
  })
  const ingest = await ingestWebhookDelivery(payload, {
    network: 'whatsapp',
    rawBody: Buffer.from(body),
    headers: { 'x-hub-signature-256': sign(body) },
  })
  expect(ingest.status).toBe('persisted')
  for (const envelopeId of ingest.envelopeIds) await projectInboundEnvelope(payload, envelopeId)
  return ingest
}

const textMessage = (id: string, body: string, from = '15551234567') => ({
  id,
  from,
  timestamp: String(Math.floor(Date.now() / 1000)),
  type: 'text',
  text: { body },
})

const runIntent = async (intentId: string) => {
  await approveSocialActionIntent(payload, intentId, actorId)
  await queueSocialActionIntent(payload, intentId)
  return executeSocialActionIntent(payload, intentId, { workerId: 'soi-whatsapp-test' })
}

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/messages') && init?.method === 'POST') messagePosts += 1
      const result = fetchHandler(url, init)
      if (!result) throw new Error(`unexpected fetch ${url}`)
      return new Response(JSON.stringify(result.body ?? {}), {
        status: result.status ?? 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  payload = await getPayload({ config })

  const site: any = await payload.create({
    collection: 'sites',
    data: {
      name: `WhatsApp ${nonce}`,
      slug: `whatsapp-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  siteId = String(site.id)

  const actor: any = await payload.create({
    collection: 'users',
    data: {
      email: `whatsapp-${nonce}@example.test`,
      password: 'fixture-password-123',
      name: 'WhatsApp Operator',
    } as never,
    overrideAccess: true,
  })
  actorId = String(actor.id)

  account = await payload.create({
    collection: 'social-accounts',
    data: {
      site: siteId,
      displayName: `WhatsApp ${nonce}`,
      actorType: 'site',
      capabilityState: 'available',
      credentialHealth: 'healthy',
      network: 'whatsapp',
      externalAccountId: 'phone-id-1',
      connectionReference: envelope({
        appSecret: APP_SECRET,
        accessToken: 'wa-token-fixture',
        wabaId: 'waba-1',
      }),
      capabilities: {
        inboundGrants: { read: true, replyPrivate: true, paidSpend: true },
      },
      transportBudget: { monthlyCapUsd: 5 },
    } as never,
    overrideAccess: true,
  })
  accountId = String(account.id)
})

afterEach(() => {
  fetchHandler = () => null
  messagePosts = 0
})

afterAll(async () => {
  vi.unstubAllGlobals()
  await payload.db.destroy?.()
})

describe('WhatsApp slice — webhook → window + opt-in → in-window reply', () => {
  it('projects the conversation with a 24h window and records the opt-in', async () => {
    await deliver([textMessage('wamid.in-1', 'Where is my order?')])

    const conversation = await findOne('social-conversations', {
      account: { equals: accountId },
    })
    expect(conversation).toBeTruthy()
    expect(conversation.channelType).toBe('direct')
    expect(conversation.threadRemoteId).toBe('15551234567')
    expect(conversation.policyExpiresAt).toBeTruthy()
    const windowMs = Date.parse(String(conversation.policyExpiresAt)) - Date.now()
    expect(windowMs).toBeGreaterThan(23 * 60 * 60 * 1000)
    expect(windowMs).toBeLessThanOrEqual(24 * 60 * 60 * 1000)

    const item = await findOne('social-interaction-items', {
      and: [{ account: { equals: accountId } }, { remoteId: { equals: 'wamid.in-1' } }],
    })
    expect(item.visibility).toBe('private')
    expect(item.body).toBe('Where is my order?')

    const optIn = await findOne('social-whatsapp-opt-ins', {
      and: [{ account: { equals: accountId } }, { phoneNumber: { equals: '15551234567' } }],
    })
    expect(optIn).toBeTruthy()
    expect(optIn.status).toBe('opted-in')
    expect(optIn.source).toBe('inbound-message')
  })

  it('confirms an in-window reply on a wamid and settles a $0 ledger row', async () => {
    fetchHandler = (url) =>
      url.endsWith('/phone-id-1/messages') ? { body: { messages: [{ id: 'wamid.out-1' }] } } : null
    const conversation = await findOne('social-conversations', {
      account: { equals: accountId },
    })
    const item = await findOne('social-interaction-items', {
      and: [{ account: { equals: accountId } }, { remoteId: { equals: 'wamid.in-1' } }],
    })
    const intent: any = await createSocialActionIntent(payload, {
      accountId,
      conversationId: String(conversation.id),
      operation: 'reply-private',
      targetItemId: String(item.id),
      body: 'It ships today!',
      actorId,
    })
    const result = await runIntent(String(intent.id))
    expect(result).toMatchObject({ status: 'confirmed', remoteId: 'wamid.out-1' })

    const outbound = await findOne('social-interaction-items', {
      and: [{ account: { equals: accountId } }, { remoteId: { equals: 'wamid.out-1' } }],
    })
    expect(outbound.direction).toBe('outbound')
    expect(outbound.visibility).toBe('private')

    const spend = await findOne('social-api-spend', {
      intentKey: { equals: String(intent.actionKey) },
    })
    expect(spend).toBeTruthy()
    expect(spend.actionCategory).toBe('service-reply')
    expect(Number(spend.estimatedUsd)).toBe(0)
    expect(spend.status).toBe('settled')
    expect(spend.network).toBe('whatsapp')
  })
})

describe('WhatsApp slice — STOP is honored at projection time', () => {
  it('flips the opt-in on STOP and refuses every later send', async () => {
    await deliver([textMessage('wamid.in-2', 'STOP')])
    const optIn = await findOne('social-whatsapp-opt-ins', {
      and: [{ account: { equals: accountId } }, { phoneNumber: { equals: '15551234567' } }],
    })
    expect(optIn.status).toBe('opted-out')

    fetchHandler = (url) =>
      url.endsWith('/phone-id-1/messages') ? { body: { messages: [{ id: 'wamid.out-x' }] } } : null
    const conversation = await findOne('social-conversations', {
      account: { equals: accountId },
    })
    const item = await findOne('social-interaction-items', {
      and: [{ account: { equals: accountId } }, { remoteId: { equals: 'wamid.in-2' } }],
    })
    const intent: any = await createSocialActionIntent(payload, {
      accountId,
      conversationId: String(conversation.id),
      operation: 'reply-private',
      targetItemId: String(item.id),
      body: 'One more thing…',
      actorId,
    })
    const result = await runIntent(String(intent.id))
    expect(result.status).toBe('failed')
    expect(messagePosts).toBe(0)
    const settled: any = await payload.findByID({
      collection: 'social-action-intents',
      id: String(intent.id),
      depth: 0,
      overrideAccess: true,
    })
    expect(settled.receipt?.kind).toBe('opt-in-blocked')
  })
})

describe('WhatsApp slice — templates, opt-in gate and the spend cap', () => {
  const otherPhone = '15559998888'
  let otherConversationId = ''
  let otherItemId = ''

  it('syncs approved utility templates only', async () => {
    fetchHandler = (url) =>
      url.includes('/waba-1/message_templates')
        ? {
            body: {
              data: [
                {
                  name: 'order_shipped',
                  language: 'en_US',
                  category: 'UTILITY',
                  status: 'APPROVED',
                  components: [{ type: 'BODY', text: 'Hi {{1}}, order {{2}} shipped' }],
                },
                {
                  name: 'big_sale',
                  language: 'en_US',
                  category: 'MARKETING',
                  status: 'APPROVED',
                  components: [{ type: 'BODY', text: 'Sale!' }],
                },
                {
                  name: 'pending_one',
                  language: 'en_US',
                  category: 'UTILITY',
                  status: 'PENDING',
                  components: [{ type: 'BODY', text: 'Soon' }],
                },
              ],
            },
          }
        : null
    const freshAccount: any = await payload.findByID({
      collection: 'social-accounts',
      id: accountId,
      depth: 0,
      overrideAccess: true,
    })
    const result = await syncWhatsAppTemplates(payload, freshAccount)
    expect(result).toEqual({ synced: 1, removed: 0, skippedMarketing: 1, skippedNotApproved: 1 })
    const stored = await findOne('social-whatsapp-templates', {
      account: { equals: accountId },
    })
    expect(stored.name).toBe('order_shipped')
    expect(stored.category).toBe('utility')
    expect(Number(stored.parameterCount)).toBe(2)
  })

  it('refuses a template send with no recorded opt-in', async () => {
    await deliver([textMessage('wamid.in-3', 'Hi there', otherPhone)], otherPhone)
    const conversation = await findOne('social-conversations', {
      and: [{ account: { equals: accountId } }, { threadRemoteId: { equals: otherPhone } }],
    })
    otherConversationId = String(conversation.id)
    const item = await findOne('social-interaction-items', {
      and: [{ account: { equals: accountId } }, { remoteId: { equals: 'wamid.in-3' } }],
    })
    otherItemId = String(item.id)
    // The projection recorded an engagement opt-in from the first
    // message; remove it to prove the no-record refusal.
    const optIn = await findOne('social-whatsapp-opt-ins', {
      and: [{ account: { equals: accountId } }, { phoneNumber: { equals: otherPhone } }],
    })
    await payload.delete({
      collection: 'social-whatsapp-opt-ins',
      id: String(optIn.id),
      overrideAccess: true,
    })

    fetchHandler = (url) =>
      url.endsWith('/phone-id-1/messages') ? { body: { messages: [{ id: 'wamid.tpl-x' }] } } : null
    const intent: any = await createSocialActionIntent(payload, {
      accountId,
      conversationId: otherConversationId,
      operation: 'template-message',
      targetItemId: otherItemId,
      template: { name: 'order_shipped', language: 'en_US', parameters: ['Jo', 'A-9'] },
      actorId,
    })
    const result = await runIntent(String(intent.id))
    expect(result.status).toBe('failed')
    expect(messagePosts).toBe(0)
    const settled: any = await payload.findByID({
      collection: 'social-action-intents',
      id: String(intent.id),
      depth: 0,
      overrideAccess: true,
    })
    expect(settled.receipt?.kind).toBe('opt-in-missing')
  })

  it('confirms a template send with opt-in + cap and settles at the template rate', async () => {
    const freshAccount: any = await payload.findByID({
      collection: 'social-accounts',
      id: accountId,
      depth: 0,
      overrideAccess: true,
    })
    await recordWhatsAppOptIn(payload, {
      account: freshAccount,
      phoneNumber: otherPhone,
      status: 'opted-in',
      source: 'operator-recorded',
    })
    fetchHandler = (url) =>
      url.endsWith('/phone-id-1/messages') ? { body: { messages: [{ id: 'wamid.tpl-1' }] } } : null
    const intent: any = await createSocialActionIntent(payload, {
      accountId,
      conversationId: otherConversationId,
      operation: 'template-message',
      targetItemId: otherItemId,
      template: { name: 'order_shipped', language: 'en_US', parameters: ['Jo', 'A-10'] },
      actorId,
    })
    expect(intent.content.body).toBe('Hi Jo, order A-10 shipped')
    const result = await runIntent(String(intent.id))
    expect(result).toMatchObject({ status: 'confirmed', remoteId: 'wamid.tpl-1' })

    const outbound = await findOne('social-interaction-items', {
      and: [{ account: { equals: accountId } }, { remoteId: { equals: 'wamid.tpl-1' } }],
    })
    expect(outbound.direction).toBe('outbound')
    expect(outbound.visibility).toBe('private')
    expect(outbound.body).toBe('Hi Jo, order A-10 shipped')

    const spend = await findOne('social-api-spend', {
      intentKey: { equals: String(intent.actionKey) },
    })
    expect(spend.actionCategory).toBe('template-message')
    expect(Number(spend.estimatedUsd)).toBeCloseTo(0.0034, 6)
    expect(spend.status).toBe('settled')
  })

  it('refuses a paid send that would exceed the recorded cap', async () => {
    await payload.update({
      collection: 'social-accounts',
      id: accountId,
      data: { transportBudget: { monthlyCapUsd: 0.001 } } as never,
      overrideAccess: true,
    })
    fetchHandler = (url) =>
      url.endsWith('/phone-id-1/messages') ? { body: { messages: [{ id: 'wamid.tpl-y' }] } } : null
    const intent: any = await createSocialActionIntent(payload, {
      accountId,
      conversationId: otherConversationId,
      operation: 'template-message',
      targetItemId: otherItemId,
      template: { name: 'order_shipped', language: 'en_US', parameters: ['Jo', 'B-2'] },
      actorId,
    })
    const result = await runIntent(String(intent.id))
    expect(result.status).toBe('failed')
    expect(messagePosts).toBe(0)
    const settled: any = await payload.findByID({
      collection: 'social-action-intents',
      id: String(intent.id),
      depth: 0,
      overrideAccess: true,
    })
    expect(settled.receipt?.kind).toBe('budget-cap')
  })

  it('refuses a paid send when no cap is recorded at all', async () => {
    await payload.update({
      collection: 'social-accounts',
      id: accountId,
      data: { transportBudget: {} } as never,
      overrideAccess: true,
    })
    fetchHandler = (url) =>
      url.endsWith('/phone-id-1/messages') ? { body: { messages: [{ id: 'wamid.tpl-z' }] } } : null
    const intent: any = await createSocialActionIntent(payload, {
      accountId,
      conversationId: otherConversationId,
      operation: 'template-message',
      targetItemId: otherItemId,
      template: { name: 'order_shipped', language: 'en_US', parameters: ['Jo', 'C-3'] },
      actorId,
    })
    const result = await runIntent(String(intent.id))
    expect(result.status).toBe('failed')
    expect(messagePosts).toBe(0)
    const settled: any = await payload.findByID({
      collection: 'social-action-intents',
      id: String(intent.id),
      depth: 0,
      overrideAccess: true,
    })
    // Without a cap the paidSpend capability itself is
    // policy-blocked, so the executor stops at the capability
    // gate — either way, nothing is dispatched and no charge is
    // possible.
    expect(['capability-blocked', 'budget-cap-missing']).toContain(settled.receipt?.kind)
  })
})
