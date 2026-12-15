/* eslint-disable @typescript-eslint/no-explicit-any */
import { spawn, type ChildProcess } from 'node:child_process'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { socialHash, type SocialNetwork } from '../../src/modules/social/contracts'
import { encryptSecret } from '../../src/modules/social/security'
import { completeManualHandoff, executeSocialQueueItem } from '../../src/modules/social/tasks'
import {
  assertFixtureSafeDatabase,
  buildRc2World,
  teardownRc2World,
  type Rc2World,
} from '../fixtures/rc2-world'

/**
 * CSI-03 integration proofs on a disposable acceptance database:
 *
 * 1. The enum fix — every network the collection defines persists as
 *    a social account (mastodon, pinterest, telegram and discord
 *    could not persist at all on a migration-built database before
 *    the CSI-03 migration), and the four also persist as variants.
 *    The new `unverified` credential health persists too.
 * 2. A03 — a manual-handoff completion is recorded as an
 *    operator-reported manual delivery, never as a provider-api
 *    receipt: the external-posts row carries
 *    `deliveryMethod: 'manual-handoff'`, the queue stamp says
 *    `verification: 'operator-reported'`, and no publish attempt
 *    exists for the item.
 * 3. A provider-confirmed Bluesky delivery through the AT-protocol
 *    fixture is recorded with `deliveryMethod: 'provider-api'` —
 *    the two provenances are distinct in the data model.
 */

const FIXTURE = 'http://127.0.0.1:13160'
const NETWORKS: SocialNetwork[] = [
  'activitypub',
  'mastodon',
  'bluesky',
  'x',
  'threads',
  'facebook',
  'instagram',
  'linkedin',
  'youtube',
  'tiktok',
  'pinterest',
  'telegram',
  'discord',
  'manual',
]

async function fixtureUp(): Promise<boolean> {
  try {
    const res = await fetch(`${FIXTURE}/state`)
    return res.ok
  } catch {
    return false
  }
}

describe('CSI-03 provider verification — integration', () => {
  let payload: Payload
  let world: Rc2World
  let fixtureProc: ChildProcess | null = null
  const originalAllowedOrigins = process.env.SOCIAL_LOCAL_ADAPTER_ORIGINS
  const stamp = Date.now().toString(36)
  let seedSeq = 0

  async function seedScheduledItem(input: {
    network: SocialNetwork
    accountData: Record<string, unknown>
    text: string
    linkUrl: string
  }) {
    const siteId = world.siteA.siteId
    const account = await (payload as any).create({
      collection: 'social-accounts',
      data: {
        site: siteId,
        network: input.network,
        actorType: 'site',
        displayName: `CSI03 ${input.network} ${stamp}`,
        externalAccountId: `csi03-${input.network}-${stamp}-${++seedSeq}`,
        credentialHealth: 'healthy',
        ...input.accountData,
      },
      overrideAccess: true,
    })
    const draft = await (payload as any).create({
      collection: 'social-drafts',
      data: {
        site: siteId,
        title: `CSI03 Draft ${input.network} ${stamp}`,
        status: 'approved',
        canonicalUrl: input.linkUrl,
      },
      overrideAccess: true,
    })
    const approvalHash = socialHash({
      network: input.network,
      text: input.text,
      linkUrl: input.linkUrl,
      attachments: [],
    })
    const variant = await (payload as any).create({
      collection: 'social-network-variants',
      data: {
        draft: String(draft.id),
        account: String(account.id),
        network: input.network,
        label: input.network,
        text: input.text,
        linkUrl: input.linkUrl,
        approvalHash,
        idempotencyKey: `csi03-variant-${input.network}-${stamp}-${seedSeq}`,
      },
      overrideAccess: true,
    })
    const queue = await (payload as any).create({
      collection: 'social-queue-items',
      data: {
        variant: String(variant.id),
        account: String(account.id),
        scheduledFor: new Date(Date.now() - 60_000).toISOString(),
        timeZone: 'UTC',
        status: 'scheduled',
        idempotencyKey: `scheduled:draft:${draft.id}:${variant.id}:${approvalHash}`,
      },
      overrideAccess: true,
    })
    return {
      accountId: String(account.id),
      queueId: String(queue.id),
      variantId: String(variant.id),
    }
  }

  async function seedItemForAccount(input: {
    accountId: string
    network: SocialNetwork
    text: string
    linkUrl: string
    tag: string
  }) {
    const siteId = world.siteA.siteId
    const draft = await (payload as any).create({
      collection: 'social-drafts',
      data: {
        site: siteId,
        title: `CSI03 Draft ${input.tag} ${stamp}`,
        status: 'approved',
        canonicalUrl: input.linkUrl,
      },
      overrideAccess: true,
    })
    const approvalHash = socialHash({
      network: input.network,
      text: input.text,
      linkUrl: input.linkUrl,
      attachments: [],
    })
    const variant = await (payload as any).create({
      collection: 'social-network-variants',
      data: {
        draft: String(draft.id),
        account: input.accountId,
        network: input.network,
        label: input.network,
        text: input.text,
        linkUrl: input.linkUrl,
        approvalHash,
        idempotencyKey: `csi03-variant-${input.tag}-${stamp}`,
      },
      overrideAccess: true,
    })
    const queue = await (payload as any).create({
      collection: 'social-queue-items',
      data: {
        variant: String(variant.id),
        account: input.accountId,
        scheduledFor: new Date(Date.now() - 60_000).toISOString(),
        timeZone: 'UTC',
        status: 'scheduled',
        idempotencyKey: `scheduled:draft:${draft.id}:${variant.id}:${approvalHash}`,
      },
      overrideAccess: true,
    })
    return { queueId: String(queue.id), variantId: String(variant.id) }
  }

  // The X adapter speaks through the global fetch; stub it per test,
  // passing anything else through to the real implementation.
  const realFetch = globalThis.fetch
  function stubProviderFetch(handler: (url: string) => Response | null) {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const response = handler(url)
        if (response) {
          calls.push(url)
          return response
        }
        return realFetch(input as never, init)
      }),
    )
    return calls
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  beforeAll(async () => {
    process.env.SOCIAL_LOCAL_ADAPTER_ORIGINS = FIXTURE
    assertFixtureSafeDatabase(process.env.DATABASE_URL)
    if (await fixtureUp()) throw new Error('RC316 fixture port is already occupied')
    fixtureProc = spawn('node', ['tests/rc03/provider-fixture.mjs'], {
      cwd: process.cwd(),
      stdio: 'ignore',
      env: { ...process.env, SOCIAL_FIXTURE_PORT: '13160' },
    })
    const t0 = Date.now()
    while (!(await fixtureUp())) {
      if (Date.now() - t0 > 30_000) throw new Error('provider fixture did not start')
      await new Promise((r) => setTimeout(r, 500))
    }
    payload = await getPayload({ config })
    world = await buildRc2World(payload)
  }, 240_000)

  afterAll(async () => {
    if (payload && world) await teardownRc2World(payload, world)
    fixtureProc?.kill()
    if (originalAllowedOrigins === undefined) delete process.env.SOCIAL_LOCAL_ADAPTER_ORIGINS
    else process.env.SOCIAL_LOCAL_ADAPTER_ORIGINS = originalAllowedOrigins
  })

  it('persists an account for every network the collection defines', async () => {
    const siteId = world.siteA.siteId
    for (const network of NETWORKS) {
      const account = await (payload as any).create({
        collection: 'social-accounts',
        data: {
          site: siteId,
          network,
          actorType: 'site',
          displayName: `CSI03 enum ${network} ${stamp}`,
          externalAccountId: `csi03-enum-${network}-${stamp}`,
          credentialHealth: 'unverified',
        },
        overrideAccess: true,
      })
      const readBack: any = await (payload as any).findByID({
        collection: 'social-accounts',
        id: account.id,
        depth: 0,
        overrideAccess: true,
      })
      expect(readBack.network).toBe(network)
      expect(readBack.credentialHealth).toBe('unverified')
    }
  })

  it('persists variants for the four networks the enum previously dropped', async () => {
    const siteId = world.siteA.siteId
    const draft = await (payload as any).create({
      collection: 'social-drafts',
      data: {
        site: siteId,
        title: `CSI03 enum variants ${stamp}`,
        status: 'approved',
        canonicalUrl: 'https://a.rc2-a04.test/articles/csi03-enum',
      },
      overrideAccess: true,
    })
    for (const network of ['mastodon', 'pinterest', 'telegram', 'discord'] as const) {
      const account = await (payload as any).create({
        collection: 'social-accounts',
        data: {
          site: siteId,
          network,
          actorType: 'site',
          displayName: `CSI03 variant ${network} ${stamp}`,
          externalAccountId: `csi03-variant-acct-${network}-${stamp}`,
          credentialHealth: 'unverified',
        },
        overrideAccess: true,
      })
      const variant = await (payload as any).create({
        collection: 'social-network-variants',
        data: {
          draft: String(draft.id),
          account: String(account.id),
          network,
          label: network,
          text: `CSI03 enum variant ${network}`,
          status: 'draft',
          idempotencyKey: `csi03-enum-variant-${network}-${stamp}`,
        },
        overrideAccess: true,
      })
      const readBack: any = await (payload as any).findByID({
        collection: 'social-network-variants',
        id: variant.id,
        depth: 0,
        overrideAccess: true,
      })
      expect(readBack.network).toBe(network)
    }
  })

  it('A03: a manual handoff completes as operator-reported, never as an API receipt', async () => {
    const linkUrl = 'https://a.rc2-a04.test/articles/csi03-handoff'
    const text = 'CSI03 handoff announcement'
    const seeded = await seedScheduledItem({
      network: 'x',
      accountData: {},
      text,
      linkUrl,
    })

    const dispatched: any = await executeSocialQueueItem(payload, {
      queueItemId: seeded.queueId,
      workerId: 'csi03-test',
    })
    expect(dispatched.output?.status).toBe('manual-handoff')

    const parked: any = await (payload as any).findByID({
      collection: 'social-queue-items',
      id: seeded.queueId,
      depth: 0,
      overrideAccess: true,
    })
    expect(parked.status).toBe('manual-handoff')
    // The handoff task carries the prepared copy and the canonical link.
    expect(parked.handoff.text).toBe(text)
    expect(parked.handoff.linkUrl).toBe(linkUrl)
    expect(parked.handoff.canonicalUrl).toBe(linkUrl)

    const completed: any = await completeManualHandoff(payload, {
      queueItemId: seeded.queueId,
      remoteUrl: 'https://x.com/renegade/status/424242',
      remoteId: '424242',
    })
    expect(completed.status).toBe('published')

    const posts = await (payload as any).find({
      collection: 'external-posts',
      where: { variant: { equals: seeded.variantId } },
      depth: 0,
      overrideAccess: true,
    })
    expect(posts.docs).toHaveLength(1)
    expect(posts.docs[0].deliveryMethod).toBe('manual-handoff')
    expect(posts.docs[0].remoteState).toBe('published')

    const settled: any = await (payload as any).findByID({
      collection: 'social-queue-items',
      id: seeded.queueId,
      depth: 0,
      overrideAccess: true,
    })
    expect(settled.handoff.deliveryMethod).toBe('manual-handoff')
    expect(settled.handoff.verification).toBe('operator-reported')
    expect(settled.handoff.completedBy).toBe('operator')

    const attempts = await (payload as any).find({
      collection: 'social-publish-attempts',
      where: { queueItem: { equals: seeded.queueId } },
      depth: 0,
      overrideAccess: true,
    })
    expect(attempts.docs).toHaveLength(0)

    const apiReceipts = await (payload as any).find({
      collection: 'external-posts',
      where: {
        and: [
          { variant: { equals: seeded.variantId } },
          { deliveryMethod: { equals: 'provider-api' } },
        ],
      },
      depth: 0,
      overrideAccess: true,
    })
    expect(apiReceipts.docs).toHaveLength(0)
  })

  it('a provider-confirmed Bluesky delivery is recorded as provider-api', async () => {
    const identifier = `csi03-${stamp}.test`
    const seeded = await seedScheduledItem({
      network: 'bluesky',
      accountData: {
        connectionReference: `enc:${encryptSecret(
          JSON.stringify({ identifier, appPassword: 'pw', service: FIXTURE }),
        )}`,
      },
      text: 'CSI03 provider-api announcement',
      linkUrl: 'https://a.rc2-a04.test/articles/csi03-api',
    })

    const dispatched: any = await executeSocialQueueItem(payload, {
      queueItemId: seeded.queueId,
      workerId: 'csi03-test',
    })
    expect(dispatched.output?.status).toBe('published')

    const posts = await (payload as any).find({
      collection: 'external-posts',
      where: { variant: { equals: seeded.variantId } },
      depth: 0,
      overrideAccess: true,
    })
    expect(posts.docs).toHaveLength(1)
    expect(posts.docs[0].deliveryMethod).toBe('provider-api')
    expect(posts.docs[0].remoteState).toBe('published')
  })

  it('a verified X connection is attempted live and receipted as provider-api', async () => {
    const calls = stubProviderFetch((url) =>
      url.startsWith('https://api.twitter.com/2/tweets')
        ? new Response(JSON.stringify({ data: { id: '777000111', text: 'ok' } }), {
            status: 201,
            headers: { 'content-type': 'application/json' },
          })
        : null,
    )
    const seeded = await seedScheduledItem({
      network: 'x',
      accountData: {
        connectionReference: `enc:${encryptSecret(JSON.stringify({ accessToken: '<redacted>' }))}`,
      },
      text: 'CSI03 live X announcement',
      linkUrl: 'https://a.rc2-a04.test/articles/csi03-live-x',
    })

    const dispatched: any = await executeSocialQueueItem(payload, {
      queueItemId: seeded.queueId,
      workerId: 'csi03-test',
    })
    expect(dispatched.output?.status).toBe('published')
    expect(calls).toHaveLength(1)

    const posts = await (payload as any).find({
      collection: 'external-posts',
      where: { variant: { equals: seeded.variantId } },
      depth: 0,
      overrideAccess: true,
    })
    expect(posts.docs).toHaveLength(1)
    expect(posts.docs[0].deliveryMethod).toBe('provider-api')
    expect(posts.docs[0].remoteId).toBe('777000111')
  })

  it('an unverified X connection still parks as an honest handoff with no provider call', async () => {
    const calls = stubProviderFetch((url) =>
      url.startsWith('https://api.twitter.com/') ? new Response('{}', { status: 200 }) : null,
    )
    const seeded = await seedScheduledItem({
      network: 'x',
      accountData: {
        credentialHealth: 'unverified',
        connectionReference: `enc:${encryptSecret(JSON.stringify({ accessToken: '<redacted>' }))}`,
      },
      text: 'CSI03 unverified X announcement',
      linkUrl: 'https://a.rc2-a04.test/articles/csi03-unverified-x',
    })

    const dispatched: any = await executeSocialQueueItem(payload, {
      queueItemId: seeded.queueId,
      workerId: 'csi03-test',
    })
    expect(dispatched.output?.status).toBe('manual-handoff')
    expect(calls).toHaveLength(0)

    const posts = await (payload as any).find({
      collection: 'external-posts',
      where: { variant: { equals: seeded.variantId } },
      depth: 0,
      overrideAccess: true,
    })
    expect(posts.docs).toHaveLength(0)
  })

  it('a provider rejection at send time degrades to handoff and revokes the connection', async () => {
    const calls = stubProviderFetch((url) =>
      url.startsWith('https://api.twitter.com/2/tweets')
        ? new Response(JSON.stringify({ detail: 'Unauthorized' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          })
        : null,
    )
    const seeded = await seedScheduledItem({
      network: 'x',
      accountData: {
        connectionReference: `enc:${encryptSecret(JSON.stringify({ accessToken: '<redacted>' }))}`,
      },
      text: 'CSI03 rejected X announcement',
      linkUrl: 'https://a.rc2-a04.test/articles/csi03-rejected-x',
    })

    const dispatched: any = await executeSocialQueueItem(payload, {
      queueItemId: seeded.queueId,
      workerId: 'csi03-test',
    })
    expect(dispatched.output?.status).toBe('manual-handoff')
    expect(calls).toHaveLength(1)

    const parked: any = await (payload as any).findByID({
      collection: 'social-queue-items',
      id: seeded.queueId,
      depth: 0,
      overrideAccess: true,
    })
    expect(parked.status).toBe('manual-handoff')
    expect(parked.handoff.text).toBe('CSI03 rejected X announcement')
    expect(parked.deadLetterReason?.kind).toBe('reconnect-required')

    // The failed attempt is on record; no receipt was fabricated.
    const attempts = await (payload as any).find({
      collection: 'social-publish-attempts',
      where: { queueItem: { equals: seeded.queueId } },
      depth: 0,
      overrideAccess: true,
    })
    expect(attempts.docs).toHaveLength(1)
    expect(attempts.docs[0].status).toBe('failed')
    const posts = await (payload as any).find({
      collection: 'external-posts',
      where: { variant: { equals: seeded.variantId } },
      depth: 0,
      overrideAccess: true,
    })
    expect(posts.docs).toHaveLength(0)

    // The connection's health was corrected, so the next item for the
    // same account takes the handoff path directly — no second call.
    const account: any = await (payload as any).findByID({
      collection: 'social-accounts',
      id: seeded.accountId,
      depth: 0,
      overrideAccess: true,
    })
    expect(account.credentialHealth).toBe('revoked')

    const followUp = await seedItemForAccount({
      accountId: seeded.accountId,
      network: 'x',
      text: 'CSI03 follow-up X announcement',
      linkUrl: 'https://a.rc2-a04.test/articles/csi03-followup-x',
      tag: 'x-followup',
    })
    const redispatched: any = await executeSocialQueueItem(payload, {
      queueItemId: followUp.queueId,
      workerId: 'csi03-test',
    })
    expect(redispatched.output?.status).toBe('manual-handoff')
    expect(calls).toHaveLength(1)
  })
})
