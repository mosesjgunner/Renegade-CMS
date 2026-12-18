/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SOI-04 — public engagement tranche two + private
 * conversations: real-Payload acceptance on a migrations-built
 * PostgreSQL database.
 *
 * Proves end to end, entirely in harness (stubbed provider HTTP
 * at the fetch seam, real Payload + PostgreSQL):
 *   - a Messenger DM flows poll → projection (direct channel,
 *     private visibility) → approved `reply-private` intent →
 *     provider send → confirmed receipt, and the projected
 *     outbound item stays private;
 *   - a Telegram group message flows poll → projection →
 *     approved public reply → confirmed, and a `react` intent
 *     confirms without projecting an item;
 *   - a Google review flows poll → projection (review channel)
 *     → approved review reply → confirmed — on an account whose
 *     `google-business` network value exists only because this
 *     pass's additive migration added it to the enum.
 *
 * No live provider is contacted.
 */
import { randomUUID } from 'node:crypto'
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
import { runSocialInboundPoll } from '../../src/modules/social/inbound-poll'
import {
  approveSocialActionIntent,
  createSocialActionIntent,
  executeSocialActionIntent,
  queueSocialActionIntent,
} from '../../src/modules/social/action-intents'
import '../../src/modules/social/engagement-register'
import { encryptSecret } from '../../src/modules/social/security'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let actorId = ''
let facebookAccountId = ''
let telegramAccountId = ''
let googleAccountId = ''

const envelope = (creds: Record<string, unknown>) => `enc:${encryptSecret(JSON.stringify(creds))}`

type FetchHandler = (url: string, init?: RequestInit) => { status?: number; body?: unknown } | null
let fetchHandler: FetchHandler = () => null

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

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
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
      name: `SOI-04 ${nonce}`,
      slug: `soi04-${nonce}`,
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
      email: `soi04-${nonce}@example.test`,
      password: '<MASKED_SECRET_001>!fixture',
      name: 'SOI-04 Operator',
    } as never,
    overrideAccess: true,
  })
  actorId = String(actor.id)

  const createAccount = async (data: Record<string, unknown>) =>
    payload.create({
      collection: 'social-accounts',
      data: {
        site: siteId,
        displayName: `SOI-04 ${nonce}`,
        actorType: 'site',
        capabilityState: 'available',
        credentialHealth: 'healthy',
        ...data,
      } as never,
      overrideAccess: true,
    })

  const facebook: any = await createAccount({
    network: 'facebook',
    externalAccountId: 'page-1',
    connectionReference: envelope({ pageToken: 'page-token-fixture' }),
    capabilities: {
      inboundGrants: { read: true, replyPublic: true, replyPrivate: true, moderate: true },
    },
  })
  facebookAccountId = String(facebook.id)

  const telegram: any = await createAccount({
    network: 'telegram',
    externalAccountId: '4242',
    connectionReference: envelope({ botToken: '4242:fixture' }),
    capabilities: {
      inboundGrants: { read: true, replyPublic: true, replyPrivate: true, moderate: true },
    },
  })
  telegramAccountId = String(telegram.id)

  const google: any = await createAccount({
    network: 'google-business',
    externalAccountId: 'accounts/111/locations/222',
    connectionReference: envelope({ accessToken: 'google-token-fixture' }),
    capabilities: { inboundGrants: { read: true, replyPublic: true } },
  })
  googleAccountId = String(google.id)
})

afterEach(() => {
  fetchHandler = () => null
})

afterAll(async () => {
  vi.unstubAllGlobals()
  await payload.db.destroy?.()
})

describe('SOI-04 — Messenger DM → private reply → confirmed, privacy intact', () => {
  it('runs the private vertical slice in harness', async () => {
    fetchHandler = (url, init) => {
      if (url.includes('/page-1/conversations'))
        return {
          body: {
            data: [
              {
                id: 'conv-1',
                senders: { data: [{ id: 'page-1' }, { id: 'psid-9', name: 'Jo' }] },
                updated_time: '2026-12-18T10:00:00.000Z',
              },
            ],
          },
        }
      if (url.includes('/conv-1/messages') && init?.method !== 'POST')
        return {
          body: {
            data: [
              {
                id: 'mid-1',
                message: 'Do you cater birthdays?',
                from: { id: 'psid-9', name: 'Jo' },
                created_time: '2026-12-18T10:00:00.000Z',
              },
            ],
          },
        }
      if (url.includes('/page-1/messages') && init?.method === 'POST')
        return { body: { recipient_id: 'psid-9', message_id: 'mid-2' } }
      return null
    }

    const poll = await runSocialInboundPoll(payload, {
      accountId: facebookAccountId,
      stream: 'conversations',
      workerId: 'soi04-test',
    })
    expect(poll.status).toBe('polled')
    expect(poll.ingested).toBe(1)

    const conversation = await findOne('social-conversations', {
      account: { equals: facebookAccountId },
    })
    expect(conversation).toBeTruthy()
    expect(conversation.channelType).toBe('direct')
    expect(conversation.threadRemoteId).toBe('psid-9')
    const item = await findOne('social-interaction-items', {
      and: [{ account: { equals: facebookAccountId } }, { remoteId: { equals: 'mid-1' } }],
    })
    expect(item).toBeTruthy()
    expect(item.visibility).toBe('private')
    expect(item.body).toBe('Do you cater birthdays?')

    const intent: any = await createSocialActionIntent(payload, {
      accountId: facebookAccountId,
      conversationId: String(conversation.id),
      operation: 'reply-private',
      targetItemId: String(item.id),
      body: 'Yes — tell us the date!',
      actorId,
    })
    await approveSocialActionIntent(payload, String(intent.id), actorId)
    await queueSocialActionIntent(payload, String(intent.id))
    const result = await executeSocialActionIntent(payload, String(intent.id), {
      workerId: 'soi04-test',
    })
    expect(result).toMatchObject({ status: 'confirmed', remoteId: 'mid-2' })

    const outbound = await findOne('social-interaction-items', {
      and: [{ account: { equals: facebookAccountId } }, { remoteId: { equals: 'mid-2' } }],
    })
    expect(outbound).toBeTruthy()
    expect(outbound.direction).toBe('outbound')
    expect(outbound.visibility).toBe('private')
    expect(outbound.receipt.completionKind).toBe('provider-confirmed')
  })
})

describe('SOI-04 — Telegram group reply + reaction', () => {
  it('confirms a threaded reply and a reaction that projects no item', async () => {
    fetchHandler = (url, init) => {
      if (url.includes('/getUpdates'))
        return {
          body: {
            ok: true,
            result: [
              {
                update_id: 10,
                message: {
                  message_id: 77,
                  date: 1_700_000_000,
                  chat: { id: -1001234, type: 'supergroup' },
                  from: { id: 555, first_name: 'Sam' },
                  text: 'When is the next drop?',
                  reply_to_message: { message_id: 2 },
                },
              },
            ],
          },
        }
      if (url.includes('/sendMessage')) return { body: { ok: true, result: { message_id: 78 } } }
      if (url.includes('/setMessageReaction')) return { body: { ok: true, result: true } }
      void init
      return null
    }

    const poll = await runSocialInboundPoll(payload, {
      accountId: telegramAccountId,
      stream: 'updates',
      workerId: 'soi04-test',
    })
    expect(poll.status).toBe('polled')
    expect(poll.ingested).toBe(1)

    const conversation = await findOne('social-conversations', {
      account: { equals: telegramAccountId },
    })
    const item = await findOne('social-interaction-items', {
      and: [{ account: { equals: telegramAccountId } }, { remoteId: { equals: '77' } }],
    })
    expect(item).toBeTruthy()

    const reply: any = await createSocialActionIntent(payload, {
      accountId: telegramAccountId,
      conversationId: String(conversation.id),
      operation: 'reply-public',
      targetItemId: String(item.id),
      body: 'Friday at open!',
      actorId,
    })
    await approveSocialActionIntent(payload, String(reply.id), actorId)
    await queueSocialActionIntent(payload, String(reply.id))
    const replyResult = await executeSocialActionIntent(payload, String(reply.id), {
      workerId: 'soi04-test',
    })
    expect(replyResult).toMatchObject({ status: 'confirmed', remoteId: '78' })

    const itemsBefore = await payload.find({
      collection: 'social-interaction-items',
      where: { account: { equals: telegramAccountId } },
      limit: 50,
      depth: 0,
      overrideAccess: true,
    })
    const react: any = await createSocialActionIntent(payload, {
      accountId: telegramAccountId,
      conversationId: String(conversation.id),
      operation: 'react',
      targetItemId: String(item.id),
      reaction: '👍',
      actorId,
    })
    await approveSocialActionIntent(payload, String(react.id), actorId)
    await queueSocialActionIntent(payload, String(react.id))
    const reactResult = await executeSocialActionIntent(payload, String(react.id), {
      workerId: 'soi04-test',
    })
    expect(reactResult).toMatchObject({ status: 'confirmed' })
    const itemsAfter = await payload.find({
      collection: 'social-interaction-items',
      where: { account: { equals: telegramAccountId } },
      limit: 50,
      depth: 0,
      overrideAccess: true,
    })
    expect(itemsAfter.totalDocs).toBe(itemsBefore.totalDocs)
  })
})

describe('SOI-04 — Google review → review reply → confirmed', () => {
  it('runs the review vertical slice on the migrated enum value', async () => {
    const location = 'accounts/111/locations/222'
    const reviewName = `${location}/reviews/abc`
    fetchHandler = (url, init) => {
      if (url.includes('/reviews?'))
        return {
          body: {
            reviews: [
              {
                name: reviewName,
                reviewer: { displayName: 'Pat' },
                starRating: 'FIVE',
                comment: 'Great donuts, fast line',
                createTime: '2026-12-18T10:00:00.000Z',
                updateTime: '2026-12-18T10:00:00.000Z',
              },
            ],
          },
        }
      if (url.includes('/reply') && init?.method === 'PUT')
        return { body: { comment: 'Thank you, Pat!', updateTime: '2026-12-18T10:05:00.000Z' } }
      return null
    }

    const poll = await runSocialInboundPoll(payload, {
      accountId: googleAccountId,
      stream: 'reviews',
      workerId: 'soi04-test',
    })
    expect(poll.status).toBe('polled')
    expect(poll.ingested).toBe(1)

    const conversation = await findOne('social-conversations', {
      account: { equals: googleAccountId },
    })
    expect(conversation).toBeTruthy()
    expect(conversation.channelType).toBe('review')
    const item = await findOne('social-interaction-items', {
      and: [{ account: { equals: googleAccountId } }, { remoteId: { equals: reviewName } }],
    })
    expect(item).toBeTruthy()
    expect(item.body).toBe('Great donuts, fast line')

    const intent: any = await createSocialActionIntent(payload, {
      accountId: googleAccountId,
      conversationId: String(conversation.id),
      operation: 'reply-public',
      targetItemId: String(item.id),
      body: 'Thank you, Pat!',
      actorId,
    })
    await approveSocialActionIntent(payload, String(intent.id), actorId)
    await queueSocialActionIntent(payload, String(intent.id))
    const result = await executeSocialActionIntent(payload, String(intent.id), {
      workerId: 'soi04-test',
    })
    expect(result).toMatchObject({ status: 'confirmed', remoteId: reviewName })
    const settled: any = await payload.findByID({
      collection: 'social-action-intents',
      id: intent.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(settled.completionKind).toBe('provider-confirmed')
  })
})
