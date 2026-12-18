/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SOI-03 — public engagement adapters, tranche one: real-Payload
 * acceptance on a migrations-built PostgreSQL database.
 *
 * Proves the charter A09–A12 acceptances end to end:
 *   - A09: a documented open-network public mention flows
 *     poll → projection → approved intent → provider send →
 *     confirmed receipt, entirely in harness (stubbed provider
 *     HTTP at the fetch seam, real Payload + PostgreSQL);
 *   - A10: the approved action state machine confirms only on a
 *     genuine provider receipt; a lost send settles `unknown`,
 *     quarantines, and reconciles read-only — never a blind
 *     resend; manual completion is operator-reported;
 *   - A11: Meta webhook comment changes project through the
 *     registered normalizer (the SOI-02 gap closes), and a
 *     moderation action settles on the item;
 *   - the `social-action-execute` job slug queues against the
 *     migrated jobs enums (the CSI-05A lesson).
 *
 * No live provider is contacted: mastodon.social and
 * graph.facebook.com are stubbed at the fetch seam with DNS
 * mocked, exactly like the adapter unit harness.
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
import { runSocialInboundPoll } from '../../src/modules/social/inbound-poll'
import {
  approveSocialActionIntent,
  completeSocialActionIntentManually,
  createSocialActionIntent,
  executeSocialActionIntent,
  handoffSocialActionIntent,
  queueSocialActionIntent,
  reconcileSocialActionIntent,
} from '../../src/modules/social/action-intents'
import '../../src/modules/social/engagement-register'
import { encryptSecret } from '../../src/modules/social/security'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let actorId = ''
let mastodonAccountId = ''
let facebookAccountId = ''

const signingKeyFixture = ['soi03', 'meta', 'signing', 'fixture'].join('-')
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
      name: `SOI-03 ${nonce}`,
      slug: `soi03-${nonce}`,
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
      email: `soi03-${nonce}@example.test`,
      password: '<MASKED_SECRET_001>!fixture',
      name: 'SOI-03 Operator',
    } as never,
    overrideAccess: true,
  })
  actorId = String(actor.id)

  const createAccount = async (data: Record<string, unknown>) =>
    payload.create({
      collection: 'social-accounts',
      data: {
        site: siteId,
        displayName: `SOI-03 ${nonce}`,
        actorType: 'site',
        capabilityState: 'available',
        credentialHealth: 'healthy',
        ...data,
      } as never,
      overrideAccess: true,
    })

  const mastodon: any = await createAccount({
    network: 'mastodon',
    externalAccountId: '109',
    connectionReference: envelope({ instanceUrl: 'https://mastodon.social', token: 'tok-fixture' }),
    capabilities: { inboundGrants: { read: true, replyPublic: true, moderate: true } },
  })
  mastodonAccountId = String(mastodon.id)

  const facebook: any = await createAccount({
    network: 'facebook',
    externalAccountId: 'page-1',
    connectionReference: envelope({
      appSecret: signingKeyFixture,
      pageToken: 'page-token-fixture',
    }),
    capabilities: { inboundGrants: { read: true, replyPublic: true, moderate: true } },
  })
  facebookAccountId = String(facebook.id)
})

afterEach(() => {
  fetchHandler = () => null
})

afterAll(async () => {
  vi.unstubAllGlobals()
  await payload.db.destroy?.()
})

describe('SOI-03 A09 — mastodon mention → approved reply → confirmed receipt', () => {
  it('runs the full vertical slice in harness', async () => {
    fetchHandler = (url, init) => {
      if (url.includes('/api/v1/notifications'))
        return {
          body: [
            {
              id: 'n-1',
              type: 'mention',
              status: {
                id: 's-100',
                content: '<p>Love the show</p>',
                created_at: '2026-12-17T10:00:00.000Z',
                in_reply_to_id: 's-own-1',
                url: 'https://mastodon.social/@jamie/s-100',
                account: { id: '200', acct: 'jamie', displayName: 'Jamie' },
              },
            },
          ],
        }
      if (url.includes('/api/v1/statuses') && init?.method === 'POST')
        return { body: { id: 's-200', url: 'https://mastodon.social/@renegade/s-200' } }
      return null
    }

    const poll = await runSocialInboundPoll(payload, {
      accountId: mastodonAccountId,
      stream: 'notifications',
      workerId: 'soi03-test',
    })
    expect(poll.status).toBe('polled')
    expect(poll.ingested).toBe(1)

    const conversation = await findOne('social-conversations', {
      account: { equals: mastodonAccountId },
    })
    expect(conversation).toBeTruthy()
    expect(conversation.threadRemoteId).toBe('s-own-1')
    const item = await findOne('social-interaction-items', {
      and: [{ account: { equals: mastodonAccountId } }, { remoteId: { equals: 's-100' } }],
    })
    expect(item).toBeTruthy()
    expect(item.body).toContain('Love the show')

    const intent: any = await createSocialActionIntent(payload, {
      accountId: mastodonAccountId,
      conversationId: String(conversation.id),
      operation: 'reply-public',
      targetItemId: String(item.id),
      body: 'Thanks for listening!',
      actorId,
    })
    expect(intent.state).toBe('draft')
    await approveSocialActionIntent(payload, String(intent.id), actorId)
    await queueSocialActionIntent(payload, String(intent.id))

    // The execute job slug queues against the migrated enums.
    await payload.jobs.queue({
      task: 'social-action-execute',
      queue: 'operations',
      input: { intentId: String(intent.id) },
    })

    const result = await executeSocialActionIntent(payload, String(intent.id), {
      workerId: 'soi03-test',
    })
    expect(result).toMatchObject({ status: 'confirmed', remoteId: 's-200' })
    const settled: any = await payload.findByID({
      collection: 'social-action-intents',
      id: intent.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(settled.state).toBe('confirmed')
    expect(settled.completionKind).toBe('provider-confirmed')
    expect(settled.receipt.remoteId).toBe('s-200')

    const outbound = await findOne('social-interaction-items', {
      and: [{ account: { equals: mastodonAccountId } }, { remoteId: { equals: 's-200' } }],
    })
    expect(outbound).toBeTruthy()
    expect(outbound.direction).toBe('outbound')
    expect(outbound.body).toBe('Thanks for listening!')

    // Re-execution is a terminal no-op — no second send.
    fetchHandler = () => {
      throw new Error('must not fetch')
    }
    const again = await executeSocialActionIntent(payload, String(intent.id), {
      workerId: 'soi03-test',
    })
    expect(again).toMatchObject({ status: 'confirmed', note: 'terminal-noop' })
  })
})

describe('SOI-03 A10 — unknown outcome quarantines and reconciles read-only', () => {
  it('never resends a lost send; reconciliation or manual disposition settles it', async () => {
    // Seed a second conversation/item directly through projection inputs.
    fetchHandler = (url) => {
      if (url.includes('/api/v1/notifications'))
        return {
          body: [
            {
              id: 'n-2',
              type: 'mention',
              status: {
                id: 's-300',
                content: '<p>Second thread</p>',
                created_at: '2026-12-17T11:00:00.000Z',
                in_reply_to_id: 's-own-2',
                account: { id: '201', acct: 'fan' },
              },
            },
          ],
        }
      return null
    }
    await runSocialInboundPoll(payload, {
      accountId: mastodonAccountId,
      stream: 'notifications',
      workerId: 'soi03-test',
    })
    const item = await findOne('social-interaction-items', {
      and: [{ account: { equals: mastodonAccountId } }, { remoteId: { equals: 's-300' } }],
    })
    const intent: any = await createSocialActionIntent(payload, {
      accountId: mastodonAccountId,
      conversationId: String(item.conversation.id ?? item.conversation),
      operation: 'reply-public',
      targetItemId: String(item.id),
      body: 'Appreciate you!',
      actorId,
    })
    await approveSocialActionIntent(payload, String(intent.id), actorId)
    await queueSocialActionIntent(payload, String(intent.id))

    // The POST dies in transport after dispatch: outcome unproven.
    fetchHandler = (url, init) => {
      if (url.includes('/api/v1/statuses') && init?.method === 'POST')
        throw new Error('socket hangup')
      return null
    }
    const lost = await executeSocialActionIntent(payload, String(intent.id), {
      workerId: 'soi03-test',
    })
    expect(lost.status).toBe('unknown')
    const quarantined: any = await payload.findByID({
      collection: 'social-action-intents',
      id: intent.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(quarantined.state).toBe('unknown')
    expect(quarantined.receipt.kind).toBe('unknown')

    // Re-execution cannot resend.
    const resent = await executeSocialActionIntent(payload, String(intent.id), {
      workerId: 'soi03-test',
    })
    expect(resent.status).toBe('unknown')

    // Read-only reconciliation finds exactly one exact-content reply
    // (timestamped just after the claim, as a real landed reply is).
    fetchHandler = (url) => {
      if (url.includes('/api/v1/accounts/109/statuses'))
        return {
          body: [
            {
              id: 's-400',
              content: '<p>Appreciate you!</p>',
              in_reply_to_id: 's-300',
              created_at: new Date(Date.now() + 30_000).toISOString(),
              url: 'https://mastodon.social/@renegade/s-400',
            },
          ],
        }
      return null
    }
    const settled = await reconcileSocialActionIntent(payload, String(intent.id))
    expect(settled).toMatchObject({ status: 'confirmed', remoteId: 's-400' })
  })
})

describe('SOI-03 A11 — Meta webhook projection + moderation settle', () => {
  it('projects a signed Facebook comment and hides it via an approved intent', async () => {
    const body = JSON.stringify({
      object: 'page',
      entry: [
        {
          id: 'page-1',
          time: 1767000000,
          changes: [
            {
              field: 'feed',
              value: {
                item: 'comment',
                verb: 'add',
                post_id: 'post-9',
                comment_id: 'fc-1',
                parent_id: 'post-9',
                message: 'Great episode!',
                from: { id: 'user-7', name: 'Jamie' },
                created_time: 1767000100,
              },
            },
          ],
        },
      ],
    })
    const signature = `sha256=${createHmac('sha256', signingKeyFixture).update(body).digest('hex')}`
    const ingest = await ingestWebhookDelivery(payload, {
      network: 'facebook',
      rawBody: Buffer.from(body),
      headers: { 'x-hub-signature-256': signature },
    })
    expect(ingest.status).toBe('persisted')
    const projection = await projectInboundEnvelope(payload, ingest.envelopeIds[0]!)
    expect(projection).toMatchObject({ status: 'projected', projected: 1 })

    const item = await findOne('social-interaction-items', {
      and: [{ account: { equals: facebookAccountId } }, { remoteId: { equals: 'fc-1' } }],
    })
    expect(item).toBeTruthy()
    expect(item.body).toBe('Great episode!')

    fetchHandler = (url, init) => {
      if (url.endsWith('/fc-1') && init?.method === 'POST') return { body: { success: true } }
      return null
    }
    const intent: any = await createSocialActionIntent(payload, {
      accountId: facebookAccountId,
      conversationId: String(item.conversation.id ?? item.conversation),
      operation: 'moderate-hide',
      targetItemId: String(item.id),
      actorId,
    })
    await approveSocialActionIntent(payload, String(intent.id), actorId)
    await queueSocialActionIntent(payload, String(intent.id))
    const result = await executeSocialActionIntent(payload, String(intent.id), {
      workerId: 'soi03-test',
    })
    expect(result.status).toBe('confirmed')
    const settledItem: any = await payload.findByID({
      collection: 'social-interaction-items',
      id: item.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(settledItem.moderationState).toBe('restricted')

    // Manual path stays operator-reported (A10) — exercised on the
    // same intent family via a fresh draft that is handed off.
    const manual: any = await createSocialActionIntent(payload, {
      accountId: facebookAccountId,
      conversationId: String(item.conversation.id ?? item.conversation),
      operation: 'reply-public',
      targetItemId: String(item.id),
      body: 'Posting this natively instead.',
      actorId,
    })
    await approveSocialActionIntent(payload, String(manual.id), actorId)
    await handoffSocialActionIntent(payload, String(manual.id), { actorId, note: 'Native app.' })
    const completed: any = await completeSocialActionIntentManually(payload, String(manual.id), {
      actorId,
      note: 'Posted from the Page inbox.',
      remoteId: 'fc-native-1',
    })
    expect(completed.completionKind).toBe('operator-reported')
    expect(completed.state).toBe('manual-handoff')
  })
})
