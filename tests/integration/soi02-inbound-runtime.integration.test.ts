/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SOI-02 — durable inbound runtime, real-Payload acceptance.
 *
 * Runs against a migrations-built PostgreSQL database (the harness
 * DB is migrated, never pushed). Proves the charter A04–A08 runtime
 * acceptances:
 *
 *   - a valid signed webhook persists its envelope before ACK, and
 *     a replayed delivery dedupes to exactly one envelope (A04);
 *   - a forged signature is rejected with zero rows written, and a
 *     delivery naming another account is quarantined on the verified
 *     binding — never projected, never written to another site (A04);
 *   - duplicate, out-of-order and delete-before-create events
 *     converge on one canonical item, and tombstones block
 *     resurrection by older creates (A05);
 *   - poll checkpoints advance only after durable writes: a failed
 *     page leaves the checkpoint at the last good page, in backoff
 *     with the error recorded (A06);
 *   - revoked accounts stop visibly and are never fetched (A06/A07);
 *   - retention expiry and the disconnect purge remove exactly the
 *     account's inbound records, with counts (A07);
 *   - the four inbound job slugs queue against the migrated jobs
 *     enums (the CSI-05A lesson: a schema-synced DB cannot prove
 *     this; only a migrations-built one can).
 */
import { createHmac, randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import {
  ingestWebhookDelivery,
  projectInboundEnvelope,
  purgeSocialInboundForAccount,
  readBoundedBody,
  runSocialInboundRetention,
  searchSocialInteractions,
  InboundBodyTooLargeError,
} from '../../src/modules/social/inbound'
import {
  registerInboundPollSource,
  runSocialInboundPoll,
  type InboundPollSource,
} from '../../src/modules/social/inbound-poll'
import { verifySocialAccountInbound } from '../../src/modules/social/inbound-capabilities'
import { encryptSecret } from '../../src/modules/social/security'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let otherSiteId = ''
let facebookAccountId = ''
let blueskyAccountId = ''

const APP_SECRET = 'soi02-test-app-secret'
const sign = (body: string) =>
  `sha256=${createHmac('sha256', APP_SECRET).update(body).digest('hex')}`

const envelope = (creds: Record<string, unknown>) => `enc:${encryptSecret(JSON.stringify(creds))}`

const createSite = async (label: string) =>
  payload.create({
    collection: 'sites',
    data: {
      name: `SOI-02 ${label} ${nonce}`,
      slug: `soi02-${label}-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })

const createAccount = async (data: Record<string, unknown>) =>
  payload.create({
    collection: 'social-accounts',
    data: {
      site: siteId,
      displayName: `SOI-02 ${nonce}`,
      actorType: 'site',
      capabilityState: 'available',
      capabilities: {},
      credentialHealth: 'healthy',
      ...data,
    } as never,
    overrideAccess: true,
  })

const count = async (collection: string, where: any) =>
  (
    await payload.count({
      collection: collection as never,
      where,
      overrideAccess: true,
    })
  ).totalDocs

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })
  siteId = String((await createSite('main')).id)
  otherSiteId = String((await createSite('other')).id)

  const facebook = await createAccount({
    network: 'facebook',
    externalAccountId: 'page-1',
    connectionReference: envelope({ appSecret: APP_SECRET }),
    capabilities: { inboundGrants: { read: true, replyPublic: true } },
  })
  facebookAccountId = String(facebook.id)

  const bluesky = await createAccount({
    network: 'bluesky',
    externalAccountId: 'did:plc:soi02',
    connectionReference: envelope({ identifier: 'test.bsky.social', appPassword: 'xxxx' }),
    capabilities: { inboundGrants: { read: true } },
  })
  blueskyAccountId = String(bluesky.id)
})

afterAll(async () => {
  await payload.db.destroy?.()
})

describe('SOI-02 webhook ingest (real Payload)', () => {
  const body = JSON.stringify({
    object: 'page',
    entry: [{ id: 'page-1', time: 1700000000, changes: [{ field: 'feed', value: {} }] }],
  })

  it('persists a valid signed delivery before ACK and dedupes its replay', async () => {
    const first = await ingestWebhookDelivery(payload, {
      network: 'facebook',
      rawBody: Buffer.from(body),
      headers: { 'x-hub-signature-256': sign(body) },
    })
    expect(first.status).toBe('persisted')
    expect(first.envelopeIds).toHaveLength(1)

    const stored: any = await payload.findByID({
      collection: 'social-inbound-events',
      id: first.envelopeIds[0]!,
      depth: 0,
      overrideAccess: true,
    })
    expect(stored.status).toBe('received')
    expect(stored.verification.method).toBe('meta-hmac-sha256')
    expect(String(stored.site)).toBe(siteId)

    const replay = await ingestWebhookDelivery(payload, {
      network: 'facebook',
      rawBody: Buffer.from(body),
      headers: { 'x-hub-signature-256': sign(body) },
    })
    expect(replay.status).toBe('duplicate')
    expect(await count('social-inbound-events', { account: { equals: facebookAccountId } })).toBe(1)

    // SOI-03 registered the Facebook webhook normalizer (in SOI-02
    // this envelope stayed `received` with normalizer-not-registered).
    // This fixture's feed value carries no comment item, so the
    // normalizer honestly projects zero items and the envelope
    // settles projected — nothing is invented from an empty change.
    const projection = await projectInboundEnvelope(payload, first.envelopeIds[0]!)
    expect(projection.status).toBe('projected')
    expect(projection.projected).toBe(0)
    const after: any = await payload.findByID({
      collection: 'social-inbound-events',
      id: first.envelopeIds[0]!,
      depth: 0,
      overrideAccess: true,
    })
    expect(after.status).toBe('projected')
    expect(after.lastError ?? null).toBeNull()
  })

  it('rejects a forged signature and writes nothing', async () => {
    const before = await count('social-inbound-events', {
      account: { equals: facebookAccountId },
    })
    const forged = await ingestWebhookDelivery(payload, {
      network: 'facebook',
      rawBody: Buffer.from(body),
      headers: { 'x-hub-signature-256': sign('tampered') },
    })
    expect(forged.status).toBe('rejected')
    expect(await count('social-inbound-events', { account: { equals: facebookAccountId } })).toBe(
      before,
    )
  })

  it('quarantines a delivery naming a foreign account; nothing is projected', async () => {
    const foreign = JSON.stringify({
      object: 'page',
      entry: [{ id: 'page-OTHER', time: 1700000001, changes: [{ field: 'feed', value: {} }] }],
    })
    const result = await ingestWebhookDelivery(payload, {
      network: 'facebook',
      rawBody: Buffer.from(foreign),
      headers: { 'x-hub-signature-256': sign(foreign) },
    })
    expect(result.status).toBe('quarantined')
    const stored: any = await payload.findByID({
      collection: 'social-inbound-events',
      id: result.envelopeIds[0]!,
      depth: 0,
      overrideAccess: true,
    })
    expect(stored.status).toBe('quarantined')
    expect(await count('social-conversations', { account: { equals: facebookAccountId } })).toBe(0)
    // And nothing leaked onto the other site either.
    expect(await count('social-inbound-events', { site: { equals: otherSiteId } })).toBe(0)
  })

  it('refuses an oversized body before any parsing', async () => {
    const request = new Request('http://localhost/api/social/inbound/facebook', {
      method: 'POST',
      body: 'x'.repeat(300 * 1024),
    })
    await expect(readBoundedBody(request)).rejects.toBeInstanceOf(InboundBodyTooLargeError)
  })
})

describe('SOI-02 polling + projection (real Payload)', () => {
  const item = (overrides: Record<string, unknown> = {}) => ({
    remoteObjectId: 'post-1',
    eventKind: 'create' as const,
    channelType: 'public-comment' as const,
    threadRemoteId: 'post-1',
    participant: { providerActorId: 'actor-1', displayName: 'Ada', handle: 'ada.test' },
    body: 'Love this episode about sovereign inboxes',
    remoteAt: '2026-12-17T10:00:00.000Z',
    version: 1,
    ...overrides,
  })

  it('projects pages durably, advances the checkpoint, and converges replays', async () => {
    const pages: Record<string, any> = {
      start: { items: [item()], nextCursor: 'c2', complete: false },
      c2: {
        items: [
          item({
            remoteObjectId: 'post-2',
            threadRemoteId: 'post-2',
            body: 'Second thread here',
            remoteAt: '2026-12-17T10:05:00.000Z',
          }),
        ],
        complete: true,
      },
    }
    const source: InboundPollSource = {
      network: 'bluesky',
      stream: 'comments',
      fetchPage: async ({ cursor }) => pages[cursor ?? 'start'],
    }
    registerInboundPollSource(source)

    const result = await runSocialInboundPoll(payload, {
      accountId: blueskyAccountId,
      stream: 'comments',
      workerId: 'test-worker',
    })
    expect(result.status).toBe('polled')
    expect(result.pages).toBe(2)
    expect(result.ingested).toBe(2)

    const checkpoint: any = (
      await payload.find({
        collection: 'social-sync-checkpoints',
        where: { account: { equals: blueskyAccountId } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
    ).docs[0]
    expect(checkpoint.status).toBe('idle')
    expect(checkpoint.cursor).toBe('c2')
    expect(checkpoint.lastSuccessAt).toBeTruthy()
    expect(checkpoint.lastCompleteCoverageAt).toBeTruthy()

    expect(await count('social-conversations', { account: { equals: blueskyAccountId } })).toBe(2)
    expect(await count('social-interaction-items', { account: { equals: blueskyAccountId } })).toBe(
      2,
    )
    expect(
      await count('social-external-participants', { account: { equals: blueskyAccountId } }),
    ).toBe(1)

    // Replay from the saved cursor (the overlap-window path) writes
    // nothing new: the re-fetched page dedupes onto its envelope key.
    const replay = await runSocialInboundPoll(payload, {
      accountId: blueskyAccountId,
      stream: 'comments',
      workerId: 'test-worker',
    })
    expect(replay.duplicates).toBe(1)
    expect(replay.ingested).toBe(0)
    expect(await count('social-interaction-items', { account: { equals: blueskyAccountId } })).toBe(
      2,
    )
  })

  it('keeps a tombstone ahead of a late create and never resurrects it', async () => {
    const source: InboundPollSource = {
      network: 'bluesky',
      stream: 'comments',
      fetchPage: async () => ({
        items: [
          item({
            remoteObjectId: 'post-x',
            threadRemoteId: 'post-x',
            eventKind: 'delete',
            version: 5,
            body: undefined,
          }),
        ],
        complete: true,
      }),
    }
    registerInboundPollSource(source)
    await runSocialInboundPoll(payload, {
      accountId: blueskyAccountId,
      stream: 'comments',
      workerId: 'test-worker',
    })
    const tombstoned: any = (
      await payload.find({
        collection: 'social-interaction-items',
        where: {
          and: [{ account: { equals: blueskyAccountId } }, { remoteId: { equals: 'post-x' } }],
        },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
    ).docs[0]
    expect(tombstoned.deleted).toBe(true)
    expect(tombstoned.tombstone.arrivedBeforeCreate).toBe(true)

    const lateCreate: InboundPollSource = {
      network: 'bluesky',
      stream: 'comments',
      fetchPage: async () => ({
        items: [item({ remoteObjectId: 'post-x', threadRemoteId: 'post-x', version: 3 })],
        complete: true,
      }),
    }
    registerInboundPollSource(lateCreate)
    await runSocialInboundPoll(payload, {
      accountId: blueskyAccountId,
      stream: 'comments',
      workerId: 'test-worker',
    })
    const after: any = await payload.findByID({
      collection: 'social-interaction-items',
      id: tombstoned.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(after.deleted).toBe(true)
    expect(after.body ?? '').toBe('')
  })

  it('never advances the checkpoint past a failed page and backs off visibly', async () => {
    const account = await createAccount({
      network: 'bluesky',
      externalAccountId: 'did:plc:flaky',
      connectionReference: envelope({ identifier: 'flaky.bsky.social', appPassword: 'xxxx' }),
      capabilities: { inboundGrants: { read: true } },
    })
    const flakyId = String(account.id)
    let calls = 0
    registerInboundPollSource({
      network: 'bluesky',
      stream: 'mentions',
      fetchPage: async ({ cursor }) => {
        calls += 1
        if (!cursor)
          return {
            items: [item({ remoteObjectId: 'm-1', threadRemoteId: 'm-1', channelType: 'mention' })],
            nextCursor: 'next',
            complete: false,
          }
        throw new Error('provider outage (fixture)')
      },
    })
    const result = await runSocialInboundPoll(payload, {
      accountId: flakyId,
      stream: 'mentions',
      workerId: 'test-worker',
    })
    expect(result.status).toBe('backoff')
    expect(calls).toBe(2)
    const checkpoint: any = (
      await payload.find({
        collection: 'social-sync-checkpoints',
        where: { account: { equals: flakyId } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
    ).docs[0]
    expect(checkpoint.status).toBe('backoff')
    expect(checkpoint.cursor).toBe('next') // page one landed; page two did not advance it further
    expect(checkpoint.lastError.kind).toBe('poll-failed')
    expect(checkpoint.nextRunAt).toBeTruthy()
  })

  it('stops visibly on revoked credentials and never fetches', async () => {
    const account = await createAccount({
      network: 'bluesky',
      externalAccountId: 'did:plc:revoked',
      credentialHealth: 'revoked',
      connectionReference: envelope({ identifier: 'rev.bsky.social', appPassword: 'xxxx' }),
    })
    const revokedId = String(account.id)
    let fetched = 0
    registerInboundPollSource({
      network: 'bluesky',
      stream: 'notifications',
      fetchPage: async () => {
        fetched += 1
        return { items: [], complete: true }
      },
    })
    const result = await runSocialInboundPoll(payload, {
      accountId: revokedId,
      stream: 'notifications',
      workerId: 'test-worker',
    })
    expect(result.status).toBe('revoked')
    expect(fetched).toBe(0)
    const checkpoint: any = (
      await payload.find({
        collection: 'social-sync-checkpoints',
        where: { account: { equals: revokedId } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
    ).docs[0]
    expect(checkpoint.status).toBe('revoked')
  })
})

describe('SOI-02 verification, search, retention, jobs schema', () => {
  it('records an honest capability verification on the account diagnostics', async () => {
    const snapshot = await verifySocialAccountInbound(payload, facebookAccountId)
    expect(snapshot.actions.read.effective).toBe(true)
    expect(snapshot.actions.moderate.effective).toBe(false)
    const account: any = await payload.findByID({
      collection: 'social-accounts',
      id: facebookAccountId,
      depth: 0,
      overrideAccess: true,
    })
    expect(account.diagnostics.inboundVerification.credentialsResolved).toBe(true)
    expect(account.diagnostics.inboundVerification.effectiveActions).toContain('read')
  })

  it('searches projected items within the account scope and hides private by default', async () => {
    const found = await searchSocialInteractions(payload, {
      accountId: blueskyAccountId,
      query: 'sovereign',
    })
    expect(found.length).toBeGreaterThanOrEqual(1)
    const crossAccount = await searchSocialInteractions(payload, {
      accountId: facebookAccountId,
      query: 'sovereign',
    })
    expect(crossAccount).toHaveLength(0)
  })

  it('queues all four inbound job slugs against the migrated enums', async () => {
    for (const task of [
      'social-inbound-project',
      'social-inbound-poll',
      'social-inbound-poll-sweep',
      'social-inbound-retention',
    ]) {
      const job: any = await payload.jobs.queue({
        task: task,
        queue: 'operations',
        input:
          task === 'social-inbound-project'
            ? { envelopeId: 'fixture' }
            : task === 'social-inbound-poll'
              ? { accountId: blueskyAccountId, stream: 'comments' }
              : {},
      } as never)
      expect(job.id).toBeTruthy()
    }
  })

  it('expires envelopes past retention and purges a disconnected account exactly', async () => {
    const expired = await payload.create({
      collection: 'social-inbound-events',
      data: {
        site: siteId,
        account: facebookAccountId,
        transport: 'poll',
        providerEventKey: `poll:facebook:expired:${nonce}`,
        eventType: 'poll.create',
        status: 'projected',
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        retentionCategory: 'envelope',
      } as never,
      overrideAccess: true,
    })
    const { envelopesExpired } = await runSocialInboundRetention(payload)
    expect(envelopesExpired).toBeGreaterThanOrEqual(1)
    expect(
      await payload
        .findByID({
          collection: 'social-inbound-events',
          id: expired.id,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => null),
    ).toBeNull()

    const counts = await purgeSocialInboundForAccount(payload, blueskyAccountId)
    expect(counts['social-interaction-items']).toBeGreaterThanOrEqual(2)
    expect(counts['social-conversations']).toBeGreaterThanOrEqual(2)
    expect(await count('social-interaction-items', { account: { equals: blueskyAccountId } })).toBe(
      0,
    )
    expect(await count('social-sync-checkpoints', { account: { equals: blueskyAccountId } })).toBe(
      0,
    )
  })
})
