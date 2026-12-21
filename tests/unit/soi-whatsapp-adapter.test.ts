import { createHmac } from 'node:crypto'

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (hostname: string) => {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return [{ address: hostname, family: 4 }]
    if (hostname === 'localhost') return [{ address: '127.0.0.1', family: 4 }]
    return [{ address: '93.184.216.34', family: 4 }]
  }),
}))

const credentialRegistry = vi.hoisted(() => new Map<string, Record<string, string>>())
vi.mock('../../src/modules/social/provider-runtime', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../src/modules/social/provider-runtime')>()
  return {
    ...original,
    credentialsForSocialAccount: (reference: string | null) =>
      credentialRegistry.get(reference ?? '') ?? null,
  }
})

import { engagementContextForAccount } from '../../src/modules/social/engagement'
import {
  whatsappEngagementAdapter,
  whatsappWebhookNormalizer,
} from '../../src/modules/social/engagement-whatsapp'
import { whatsappWebhookVerifier } from '../../src/modules/social/inbound-verifiers'

/**
 * WhatsApp slice — adapter, normalizer and verifier contracts.
 * `confirmed` only with a genuine wamid; error 131047 names the
 * closed window plainly; reconciliation stays `unknown` (no
 * message re-read exists). The normalizer projects customer
 * messages as private direct items carrying the 24-hour window
 * expiry, and never projects delivery-status receipts. The
 * verifier is Meta's HMAC + hub challenge with units split per
 * `messages` change, bound to the phone-number id.
 */

type Captured = {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
}
let captured: Captured[] = []

function stubFetch(
  handler: (
    call: Captured,
  ) => { status?: number; body?: unknown; headers?: Record<string, string> } | null,
) {
  captured = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: Captured = {
        url: String(input),
        method: init?.method ?? 'GET',
        headers: Object.fromEntries(
          Object.entries((init?.headers as Record<string, string>) ?? {}),
        ),
        body: typeof init?.body === 'string' ? init.body : undefined,
      }
      captured.push(call)
      const result = handler(call)
      if (!result) throw new Error(`unexpected fetch ${call.url}`)
      if (result.status === 204) return new Response(null, { status: 204 })
      return new Response(JSON.stringify(result.body ?? {}), {
        status: result.status ?? 200,
        headers: { 'content-type': 'application/json', ...(result.headers ?? {}) },
      })
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  credentialRegistry.clear()
})

const context = () => {
  credentialRegistry.set('test:wa', { accessToken: 'wa-token', wabaId: 'waba-1' })
  return engagementContextForAccount({
    id: 'acc',
    site: 'site-1',
    network: 'whatsapp',
    handle: 'shop',
    connectionReference: 'test:wa',
    externalAccountId: 'phone-id-1',
  } as never)
}
const target = {
  itemRemoteId: 'wamid.in-1',
  threadRemoteId: '15551234567',
  authorProviderId: '15551234567',
}

describe('whatsapp adapter sends', () => {
  it('confirms a private reply only with a genuine wamid', async () => {
    stubFetch((call) =>
      call.url.endsWith('/phone-id-1/messages')
        ? { body: { messages: [{ id: 'wamid.out-1' }] } }
        : null,
    )
    const outcome = await whatsappEngagementAdapter.replyPrivate!(
      context(),
      target,
      'On its way!',
      'act_wa1',
    )
    expect(outcome).toEqual({ kind: 'confirmed', remoteId: 'wamid.out-1' })
    const sent = JSON.parse(captured[0].body ?? '{}')
    expect(sent).toMatchObject({ messaging_product: 'whatsapp', to: '15551234567', type: 'text' })
    expect(sent.text.body).toBe('On its way!')
  })

  it('settles unknown when the response carries no message id', async () => {
    stubFetch(() => ({ body: { messages: [] } }))
    const outcome = await whatsappEngagementAdapter.replyPrivate!(
      context(),
      target,
      'Hello?',
      'act_wa2',
    )
    expect(outcome.kind).toBe('unknown')
  })

  it('names the closed window plainly on error 131047', async () => {
    stubFetch(() => ({
      status: 400,
      body: { error: { code: 131047, message: 'Re-engagement message' } },
    }))
    const outcome = await whatsappEngagementAdapter.replyPrivate!(
      context(),
      target,
      'Too late',
      'act_wa3',
    )
    expect(outcome.kind).toBe('failed')
    if (outcome.kind === 'failed') {
      expect(outcome.message).toContain('24-hour service window is closed')
      expect(outcome.providerCode).toBe('131047')
    }
  })

  it('sends an approved template with body parameters', async () => {
    stubFetch(() => ({ body: { messages: [{ id: 'wamid.tpl-1' }] } }))
    const outcome = await whatsappEngagementAdapter.templateMessage!(
      context(),
      target,
      { name: 'order_shipped', language: 'en_US', parameters: ['Jo', 'A-9'] },
      'act_wa4',
    )
    expect(outcome).toEqual({ kind: 'confirmed', remoteId: 'wamid.tpl-1' })
    const sent = JSON.parse(captured[0].body ?? '{}')
    expect(sent.type).toBe('template')
    expect(sent.template).toEqual({
      name: 'order_shipped',
      language: { code: 'en_US' },
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: 'Jo' },
            { type: 'text', text: 'A-9' },
          ],
        },
      ],
    })
  })

  it('keeps public replies, moderation and reconciliation honestly unsupported/unknown', async () => {
    expect((await whatsappEngagementAdapter.replyPublic(context(), target, 'x', 'k')).kind).toBe(
      'unsupported',
    )
    expect((await whatsappEngagementAdapter.moderate(context(), target, 'hide')).kind).toBe(
      'unsupported',
    )
    expect(
      (await whatsappEngagementAdapter.reconcileReply(context(), target, 'k', 'wamid.x')).kind,
    ).toBe('unknown')
    expect(
      (await whatsappEngagementAdapter.reconcilePrivateReply!(context(), target, 'k', 'wamid.x'))
        .kind,
    ).toBe('unknown')
  })
})

describe('whatsapp webhook normalizer', () => {
  const change = (value: Record<string, unknown>) => ({ field: 'messages', value })

  it('projects a customer text as a private direct item with the window expiry', () => {
    const items = whatsappWebhookNormalizer(
      change({
        metadata: { phone_number_id: 'phone-id-1' },
        contacts: [{ wa_id: '15551234567', profile: { name: 'Jo Customer' } }],
        messages: [
          {
            id: 'wamid.in-1',
            from: '15551234567',
            timestamp: '1766000000',
            type: 'text',
            text: { body: 'Where is my order?' },
          },
        ],
      }),
    )
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      remoteObjectId: 'wamid.in-1',
      channelType: 'direct',
      visibility: 'private',
      threadRemoteId: '15551234567',
      body: 'Where is my order?',
    })
    expect(items[0].participant?.providerActorId).toBe('15551234567')
    expect(items[0].participant?.displayName).toBe('Jo Customer')
    expect(items[0].policyExpiresAt).toBe(
      new Date((1766000000 + 24 * 60 * 60) * 1000).toISOString(),
    )
  })

  it('never projects delivery-status receipts as items', () => {
    const items = whatsappWebhookNormalizer(
      change({
        metadata: { phone_number_id: 'phone-id-1' },
        statuses: [{ id: 'wamid.out-1', status: 'delivered', timestamp: '1766000100' }],
      }),
    )
    expect(items).toEqual([])
  })

  it('carries media captions without inventing text', () => {
    const items = whatsappWebhookNormalizer(
      change({
        metadata: { phone_number_id: 'phone-id-1' },
        messages: [
          {
            id: 'wamid.in-2',
            from: '15551234567',
            timestamp: '1766000000',
            type: 'image',
            image: { id: 'media-1', caption: 'photo of the damage' },
          },
          {
            id: 'wamid.in-3',
            from: '15551234567',
            timestamp: '1766000001',
            type: 'audio',
            audio: { id: 'media-2' },
          },
        ],
      }),
    )
    expect(items).toHaveLength(2)
    expect(items[0].body).toBe('photo of the damage')
    expect(items[1].body).toBe('')
  })
})

describe('whatsapp webhook verifier', () => {
  const secret = 'app-secret-1'
  const body = Buffer.from(
    JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-1',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: 'phone-id-1' },
                messages: [{ id: 'wamid.in-1', timestamp: '1766000000' }],
              },
            },
            { field: 'account_update', value: {} },
          ],
        },
      ],
    }),
  )

  it('accepts a correctly signed delivery and splits units per messages change', () => {
    const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
    const result = whatsappWebhookVerifier.verify({
      headers: { 'x-hub-signature-256': signature },
      rawBody: body,
      secret,
    })
    expect(result.ok).toBe(true)
    const units = whatsappWebhookVerifier.eventUnits(JSON.parse(body.toString('utf8')))
    expect(units).toHaveLength(1)
    expect(units[0]).toMatchObject({
      eventType: 'whatsapp.messages',
      remoteAccountId: 'phone-id-1',
      remoteObjectId: 'wamid.in-1',
    })
  })

  it('rejects a bad signature', () => {
    const result = whatsappWebhookVerifier.verify({
      headers: { 'x-hub-signature-256': 'sha256=deadbeef' },
      rawBody: body,
      secret,
    })
    expect(result.ok).toBe(false)
  })

  it('answers the hub subscription challenge', () => {
    const challenge = whatsappWebhookVerifier.challenge?.({
      query: new URLSearchParams({
        'hub.mode': 'subscribe',
        'hub.verify_token': 'verify-me',
        'hub.challenge': 'challenge-42',
      }),
      secret,
      verifyToken: 'verify-me',
    })
    expect(challenge).toMatchObject({ status: 200, body: 'challenge-42' })
  })
})
