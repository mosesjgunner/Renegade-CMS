/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHmac, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { ensureRenegadePartyDemo, type DemoEnvironment } from '../helpers/renegadeparty-demo'
import { telecomRecipient } from '../helpers/telecom-recipient'
import { normalizeE164Phone, telecomDigest } from '../../src/modules/telecom/contracts'
import { twilioWebhookUrl } from '../../src/modules/telecom/inbound-webhook'
import { POST as telecomWebhookRoute } from '../../src/app/(frontend)/api/telecom/webhook/[provider]/route'

const TWILIO_TOKEN = 'hard03-test-auth-token'
const HTTPSMS_KEY = 'hard03-test-api-key'
const OUR_NUMBER = '+15559998888'

function signTwilio(url: string, params: Record<string, string>, token: string): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url)
  return createHmac('sha1', token).update(Buffer.from(data, 'utf8')).digest('base64')
}

describe('HARD-03 telecom provider webhook — live STOP ingestion (RC4-07 req 5)', () => {
  let payload: Payload
  let demo: DemoEnvironment
  const savedEnv: Record<string, string | undefined> = {}

  async function seedQueuedDelivery(phone: string) {
    const siteId = demo.siteId
    await telecomRecipient(payload, siteId, phone)
    const message = await payload.create({
      collection: 'telecom-messages',
      data: {
        site: siteId,
        title: `hard03 webhook ${randomUUID()}`,
        body: 'Test campaign body',
        channel: 'sms',
        purpose: 'marketing',
        status: 'queued',
        from: OUR_NUMBER,
      },
      overrideAccess: true,
    } as never)
    const phoneHash = telecomDigest(normalizeE164Phone(phone).e164)
    const delivery = await payload.create({
      collection: 'telecom-deliveries',
      data: {
        site: siteId,
        message: message.id,
        recipientPhone: phone,
        recipientPhoneHash: phoneHash,
        channel: 'sms',
        idempotencyKey: `hard03-webhook-${randomUUID()}`,
        status: 'queued',
      },
      overrideAccess: true,
    } as never)
    return { deliveryId: String(delivery.id), phoneHash }
  }

  async function suppressionCount(siteId: string, phoneHash: string) {
    const found = await payload.find({
      collection: 'suppressions',
      where: { site: { equals: siteId }, emailHash: { equals: phoneHash } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    } as never)
    return found.docs.length
  }

  beforeAll(async () => {
    for (const key of ['TWILIO_AUTH_TOKEN', 'HTTPSMS_API_KEY']) savedEnv[key] = process.env[key]
    process.env.TWILIO_AUTH_TOKEN = TWILIO_TOKEN
    process.env.HTTPSMS_API_KEY = HTTPSMS_KEY
    payload = await getPayload({ config })
    demo = await ensureRenegadePartyDemo(payload)
  })

  afterAll(async () => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  it('honors a correctly signed Twilio STOP: suppression recorded, queued delivery cancelled', async () => {
    const phone = '+15550101010'
    const { deliveryId, phoneHash } = await seedQueuedDelivery(phone)
    const url = twilioWebhookUrl()
    const params = { From: phone, To: OUR_NUMBER, Body: 'STOP', MessageSid: 'SM-hard03-1' }
    const body = new URLSearchParams(params).toString()
    const response = await telecomWebhookRoute(
      new Request(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-twilio-signature': signTwilio(url, params, TWILIO_TOKEN),
          host: new URL(url).host,
        },
        body,
      }),
      { params: Promise.resolve({ provider: 'twilio' }) },
    )
    expect(response.status).toBe(200)
    const json = (await response.json()) as any
    expect(json.accepted).toBe(true)
    expect(json.deliveriesCancelled).toBeGreaterThanOrEqual(1)
    expect(await suppressionCount(demo.siteId, phoneHash)).toBe(1)
    const delivery = await payload.findByID({
      collection: 'telecom-deliveries',
      id: deliveryId,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((delivery as any).status).toBe('cancelled')
  })

  it('rejects a forged Twilio signature and changes no state', async () => {
    const phone = '+15550101011'
    const { phoneHash } = await seedQueuedDelivery(phone)
    const url = twilioWebhookUrl()
    const params = { From: phone, To: OUR_NUMBER, Body: 'STOP', MessageSid: 'SM-hard03-2' }
    const response = await telecomWebhookRoute(
      new Request(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-twilio-signature': signTwilio(url, params, 'the-wrong-token'),
          host: new URL(url).host,
        },
        body: new URLSearchParams(params).toString(),
      }),
      { params: Promise.resolve({ provider: 'twilio' }) },
    )
    expect(response.status).toBe(401)
    expect(await suppressionCount(demo.siteId, phoneHash)).toBe(0)
  })

  it('honors an httpSMS STOP authenticated by the account API key; a wrong key changes nothing', async () => {
    const phone = '+15550101012'
    const { phoneHash } = await seedQueuedDelivery(phone)
    const body = JSON.stringify({
      type: 'message.phone.received',
      data: { id: 'hs-hard03-1', from: phone, to: OUR_NUMBER, content: 'STOP' },
    })
    const url = `${process.env.APP_URL ?? 'http://localhost:3000'}/api/telecom/webhook/httpsms`
    const forged = await telecomWebhookRoute(
      new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': 'not-the-key' },
        body,
      }),
      { params: Promise.resolve({ provider: 'httpsms' }) },
    )
    expect(forged.status).toBe(401)
    expect(await suppressionCount(demo.siteId, phoneHash)).toBe(0)

    const accepted = await telecomWebhookRoute(
      new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': HTTPSMS_KEY },
        body,
      }),
      { params: Promise.resolve({ provider: 'httpsms' }) },
    )
    expect(accepted.status).toBe(200)
    expect(await suppressionCount(demo.siteId, phoneHash)).toBe(1)
  })

  it('refuses an unknown provider segment', async () => {
    const response = await telecomWebhookRoute(
      new Request('http://localhost/api/telecom/webhook/carrier-pigeon', {
        method: 'POST',
        body: 'From=x',
      }),
      { params: Promise.resolve({ provider: 'carrier-pigeon' }) },
    )
    expect(response.status).toBe(404)
  })
})
