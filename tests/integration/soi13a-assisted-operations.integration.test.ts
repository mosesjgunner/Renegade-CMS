/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { socialHash } from '../../src/modules/social/contracts'
import { executeSocialQueueItem } from '../../src/modules/social/tasks'
import {
  WEEKLY_SLOT_PRESETS,
  assignWeeklySlots,
  captureWorkItem,
  createSavedQuery,
  monthSpentUsd,
  openSavedQuery,
  prepareAssistedHandoff,
  previewTransportChange,
  previewWeeklySlotAssignment,
  recordAssistedAction,
  reserveDirectSpend,
  routeForAccount,
  settleDirectSpend,
  updateWorkItem,
} from '../../src/modules/social/assisted-workbench'
import { estimateXApiCost } from '../../src/modules/social/assisted-transport'
import {
  assertFixtureSafeDatabase,
  buildRc2World,
  teardownRc2World,
  type Rc2World,
} from '../fixtures/rc2-world'

/**
 * SOI-13A integration proofs on a disposable acceptance database
 * (gates F01/F06/F08/F09/F12/F14, M06/M07/M08):
 *
 * 1. F01 — a fresh X account with NO credentials: the scheduled item
 *    parks in manual-handoff with zero calls to any X host, the
 *    assisted package prepares, and the full journey (opened →
 *    reported scheduled → reported published) completes. The
 *    completion lands as an operator-reported manual-handoff
 *    external post — never a provider receipt — and no publish
 *    attempt exists for it.
 * 2. The new schema persists on a migrations-built database:
 *    deliveryTransport defaults to `assisted`, the assisted session
 *    round-trips, and the three new collections write/read.
 * 3. Capture dedupes by site/account/post/kind, refuses a wrong-site
 *    account, and the work-item lifecycle resolves.
 * 4. The spend ledger reserves once per intent key, settles, and the
 *    routing surface refuses direct mode without consent while
 *    assisted stays available.
 */

describe('SOI-13A assisted operations — integration', () => {
  let payload: Payload
  let world: Rc2World
  const stamp = Date.now().toString(36)
  const xCalls: string[] = []
  const realFetch = globalThis.fetch

  function stubFetchRecorder() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (/(^|\.)(x\.com|twitter\.com)$/.test(new URL(url).hostname)) {
          xCalls.push(url)
          throw new Error(`Assisted mode must never call X: ${url}`)
        }
        return realFetch(input as never, init)
      }),
    )
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  beforeAll(async () => {
    assertFixtureSafeDatabase(process.env.DATABASE_URL)
    payload = await getPayload({ config })
    world = await buildRc2World(payload)
  }, 240_000)

  afterAll(async () => {
    if (payload && world) await teardownRc2World(payload, world)
  })

  async function seedXItem(input: { text: string; linkUrl: string; tag: string }) {
    const siteId = world.siteA.siteId
    const account = await (payload as any).create({
      collection: 'social-accounts',
      data: {
        site: siteId,
        network: 'x',
        actorType: 'site',
        displayName: `SOI13A X ${input.tag} ${stamp}`,
        externalAccountId: `soi13a-x-${input.tag}-${stamp}`,
        // No connectionReference, no credential health: a fresh
        // install with no X credentials at all (F01).
        credentialHealth: 'not-configured',
      },
      overrideAccess: true,
    })
    const draft = await (payload as any).create({
      collection: 'social-drafts',
      data: {
        site: siteId,
        title: `SOI13A Draft ${input.tag} ${stamp}`,
        status: 'approved',
        canonicalUrl: input.linkUrl,
      },
      overrideAccess: true,
    })
    const approvalHash = socialHash({
      network: 'x',
      text: input.text,
      linkUrl: input.linkUrl,
      attachments: [],
    })
    const variant = await (payload as any).create({
      collection: 'social-network-variants',
      data: {
        draft: String(draft.id),
        account: String(account.id),
        network: 'x',
        label: 'x',
        text: input.text,
        linkUrl: input.linkUrl,
        approvalHash,
        idempotencyKey: `soi13a-variant-${input.tag}-${stamp}`,
      },
      overrideAccess: true,
    })
    const queue = await (payload as any).create({
      collection: 'social-queue-items',
      data: {
        variant: String(variant.id),
        account: String(account.id),
        scheduledFor: new Date(Date.now() - 60_000).toISOString(),
        timeZone: 'America/Chicago',
        status: 'scheduled',
        idempotencyKey: `scheduled:draft:${draft.id}:${variant.id}:${approvalHash}`,
      },
      overrideAccess: true,
    })
    return {
      siteId,
      accountId: String(account.id),
      queueId: String(queue.id),
      variantId: String(variant.id),
    }
  }

  it('F01: the full free journey completes with zero X API calls and operator-reported evidence', async () => {
    stubFetchRecorder()
    const seeded = await seedXItem({
      text: 'Launch day — our story is live',
      linkUrl: 'https://a.rc2-a04.test/articles/soi13a-launch',
      tag: 'journey',
    })

    const account: any = await (payload as any).findByID({
      collection: 'social-accounts',
      id: seeded.accountId,
      depth: 0,
      overrideAccess: true,
    })
    expect(account.deliveryTransport).toBe('assisted')
    expect(account.connectionReference ?? null).toBeNull()

    const dispatched = await executeSocialQueueItem(payload, {
      queueItemId: seeded.queueId,
      workerId: 'soi13a-test',
    })
    expect(dispatched.output.status).toBe('manual-handoff')

    const prepared = await prepareAssistedHandoff(payload, {
      queueItemId: seeded.queueId,
      actorId: world.siteA.admin.userId as string,
    })
    expect(prepared.state).toBe('ready')
    expect(prepared.pkg?.destinationUrl).toBe('https://a.rc2-a04.test/articles/soi13a-launch')
    expect(prepared.pkg?.completeText).toContain('https://a.rc2-a04.test/articles/soi13a-launch')
    const intent = new URL(prepared.intentUrl)
    expect(intent.origin + intent.pathname).toBe('https://x.com/intent/tweet')
    expect(intent.searchParams.get('url')).toBe('https://a.rc2-a04.test/articles/soi13a-launch')

    await recordAssistedAction(payload, {
      queueItemId: seeded.queueId,
      actorId: world.siteA.admin.userId as string,
      action: 'opened',
    })
    await recordAssistedAction(payload, {
      queueItemId: seeded.queueId,
      actorId: world.siteA.admin.userId as string,
      action: 'reported-scheduled',
      reportedScheduleFor: '2026-12-20T15:00:00.000Z',
    })
    const midQueue: any = await (payload as any).findByID({
      collection: 'social-queue-items',
      id: seeded.queueId,
      depth: 0,
      overrideAccess: true,
    })
    // F06: requested and reported schedules are distinct values.
    expect(midQueue.assisted.reportedScheduleFor).toBe('2026-12-20T15:00:00.000Z')
    expect(midQueue.assisted.requestedScheduleFor).not.toBe('2026-12-20T15:00:00.000Z')
    expect(midQueue.status).toBe('manual-handoff')

    await recordAssistedAction(payload, {
      queueItemId: seeded.queueId,
      actorId: world.siteA.admin.userId as string,
      action: 'reported-published',
      remoteUrl: 'https://x.com/renegade/status/1999999999999999999?s=20',
    })

    const queue: any = await (payload as any).findByID({
      collection: 'social-queue-items',
      id: seeded.queueId,
      depth: 0,
      overrideAccess: true,
    })
    expect(queue.status).toBe('published')
    expect(queue.assisted.state).toBe('reported-published')
    expect(queue.handoff.verification).toBe('operator-reported')
    expect(queue.handoff.deliveryMethod).toBe('manual-handoff')

    const posts = await (payload as any).find({
      collection: 'external-posts',
      where: { variant: { equals: seeded.variantId } },
      depth: 0,
      overrideAccess: true,
    })
    expect(posts.docs).toHaveLength(1)
    expect(posts.docs[0].deliveryMethod).toBe('manual-handoff')
    expect(posts.docs[0].remoteId).toBe('1999999999999999999')
    expect(posts.docs[0].remoteUrl).toBe('https://x.com/renegade/status/1999999999999999999')

    const attempts = await (payload as any).find({
      collection: 'social-publish-attempts',
      where: { queueItem: { equals: seeded.queueId } },
      depth: 0,
      overrideAccess: true,
    })
    expect(attempts.docs).toHaveLength(0)

    // A terminal report cannot be re-recorded into a duplicate send.
    await expect(
      recordAssistedAction(payload, {
        queueItemId: seeded.queueId,
        actorId: world.siteA.admin.userId as string,
        action: 'opened',
      }),
    ).rejects.toThrow()

    expect(xCalls).toEqual([])
  })

  it('F04/M08: a stale approval parks the item in needs-review and refuses the action', async () => {
    const seeded = await seedXItem({
      text: 'Original approved copy',
      linkUrl: 'https://a.rc2-a04.test/articles/soi13a-stale',
      tag: 'stale',
    })
    await executeSocialQueueItem(payload, { queueItemId: seeded.queueId, workerId: 'soi13a-test' })
    await prepareAssistedHandoff(payload, {
      queueItemId: seeded.queueId,
      actorId: world.siteA.admin.userId as string,
    })
    // Material edit after preparation: the approval hash no longer
    // matches the live variant content.
    await (payload as any).update({
      collection: 'social-network-variants',
      id: seeded.variantId,
      data: { text: 'Edited after approval' },
      overrideAccess: true,
    })
    await expect(
      recordAssistedAction(payload, {
        queueItemId: seeded.queueId,
        actorId: world.siteA.admin.userId as string,
        action: 'opened',
      }),
    ).rejects.toThrow(/re-review/)
    const queue: any = await (payload as any).findByID({
      collection: 'social-queue-items',
      id: seeded.queueId,
      depth: 0,
      overrideAccess: true,
    })
    expect(queue.assisted.state).toBe('needs-review')
  })

  it('F08/F09: capture dedupes, refuses wrong-site accounts, and the lifecycle resolves', async () => {
    const seeded = await seedXItem({
      text: 'Capture host item',
      linkUrl: 'https://a.rc2-a04.test/articles/soi13a-capture',
      tag: 'capture',
    })
    const first = await captureWorkItem(payload, {
      siteId: seeded.siteId,
      actorId: world.siteA.admin.userId as string,
      source: 'Shared: https://x.com/someone/status/424242424242?utm_source=share',
      accountId: seeded.accountId,
      kind: 'reply-task',
      note: 'Worth a reply',
    })
    expect(first.created).toBe(true)
    expect(first.item.sourceUrl).toBe('https://x.com/someone/status/424242424242')
    expect(first.item.evidenceLevel).toBe('operator-reported')
    expect(first.item.provenance).toBe('manual-capture')

    const second = await captureWorkItem(payload, {
      siteId: seeded.siteId,
      actorId: world.siteA.admin.userId as string,
      source: 'https://x.com/someone/status/424242424242',
      accountId: seeded.accountId,
      kind: 'reply-task',
    })
    expect(second.created).toBe(false)
    expect(String(second.item.id)).toBe(String(first.item.id))

    await expect(
      captureWorkItem(payload, {
        siteId: world.siteB.siteId,
        actorId: world.siteA.admin.userId as string,
        source: 'https://x.com/someone/status/424242424242',
        accountId: seeded.accountId,
      }),
    ).rejects.toThrow(/another site/)

    await expect(
      captureWorkItem(payload, {
        siteId: seeded.siteId,
        actorId: world.siteA.admin.userId as string,
        source: 'https://x.com/home',
      }),
    ).rejects.toThrow(/Only a public X post URL/)

    const updated = await updateWorkItem(payload, {
      itemId: String(first.item.id),
      actorId: world.siteA.admin.userId as string,
      status: 'open',
      replyDraft: 'Thanks for sharing — the full story is on our site.',
    })
    expect(updated.status).toBe('open')
    const resolved = await updateWorkItem(payload, {
      itemId: String(first.item.id),
      actorId: world.siteA.admin.userId as string,
      status: 'resolved',
    })
    expect(resolved.status).toBe('resolved')
    expect(resolved.resolvedAt).toBeTruthy()
  })

  it('F10: saved searches are launchers — opening stamps and returns a URL, collecting nothing', async () => {
    const seeded = await seedXItem({
      text: 'Search host item',
      linkUrl: 'https://a.rc2-a04.test/articles/soi13a-search',
      tag: 'search',
    })
    const saved = await createSavedQuery(payload, {
      siteId: seeded.siteId,
      actorId: 'operator-1',
      label: 'Brand mentions',
      kind: 'mentions',
      query: '"renegade" OR @renegade',
      accountId: seeded.accountId,
      cadence: 'weekday mornings',
    })
    const opened = await openSavedQuery(payload, { queryId: String(saved.id), latest: true })
    const url = new URL(opened.url)
    expect(url.origin + url.pathname).toBe('https://x.com/search')
    expect(url.searchParams.get('q')).toBe('"renegade" OR @renegade')
    const readBack: any = await (payload as any).findByID({
      collection: 'social-saved-queries',
      id: saved.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(readBack.lastOpenedAt).toBeTruthy()
  })

  it('F14: spend ledger reserves once per intent key and routing enforces consent + caps', async () => {
    const seeded = await seedXItem({
      text: 'Spend host item',
      linkUrl: 'https://a.rc2-a04.test/articles/soi13a-spend',
      tag: 'spend',
    })
    const estimate = estimateXApiCost({ action: 'post', hasUrl: true })
    const first = await reserveDirectSpend(payload, {
      siteId: seeded.siteId,
      accountId: seeded.accountId,
      intentKey: `soi13a-spend-${stamp}`,
      actionCategory: 'link-post',
      estimate,
    })
    expect(first.created).toBe(true)
    const replay = await reserveDirectSpend(payload, {
      siteId: seeded.siteId,
      accountId: seeded.accountId,
      intentKey: `soi13a-spend-${stamp}`,
      actionCategory: 'link-post',
      estimate,
    })
    expect(replay.created).toBe(false)
    expect(String(replay.row.id)).toBe(String(first.row.id))
    expect(await monthSpentUsd(payload, seeded.accountId)).toBeCloseTo(0.2)

    const settled = await settleDirectSpend(payload, {
      intentKey: `soi13a-spend-${stamp}`,
      actualUsd: 0.2,
      status: 'settled',
    })
    expect(settled.status).toBe('settled')

    // No consent on this account: direct refuses, assisted stands.
    const refused = await routeForAccount(payload, {
      accountId: seeded.accountId,
      action: 'publish',
      override: 'direct-api',
      hasUrl: true,
      connectionEarnedLive: true,
    })
    expect(refused.transport).toBeNull()
    expect(refused.reason).toContain('consent')
    const assisted = await routeForAccount(payload, {
      accountId: seeded.accountId,
      action: 'publish',
    })
    expect(assisted.transport).toBe('assisted')
    const managed = await routeForAccount(payload, {
      accountId: seeded.accountId,
      action: 'publish',
      override: 'managed-api',
    })
    expect(managed.transport).toBeNull()
    expect(managed.evidence).toBe('managed-api')
  })

  it('U09: assisted dispatch makes zero X calls even with a verified connection elsewhere on the site', async () => {
    stubFetchRecorder()
    // A second X account on the SAME site with a verified connection.
    await (payload as any).create({
      collection: 'social-accounts',
      data: {
        site: world.siteA.siteId,
        network: 'x',
        actorType: 'site',
        displayName: `SOI13A X connected ${stamp}`,
        externalAccountId: `soi13a-x-connected-${stamp}`,
        capabilityState: 'available',
        credentialHealth: 'healthy',
        connectionReference: `soi13a-conn-${stamp}`,
        deliveryTransport: 'direct-api',
      },
      overrideAccess: true,
    })
    const seeded = await seedXItem({
      text: 'Assisted stays assisted',
      linkUrl: 'https://a.rc2-a04.test/articles/soi13a-u09',
      tag: 'u09',
    })
    await executeSocialQueueItem(payload, { queueItemId: seeded.queueId, workerId: 'soi13a-test' })
    await prepareAssistedHandoff(payload, {
      queueItemId: seeded.queueId,
      actorId: world.siteA.admin.userId as string,
    })
    const route = await routeForAccount(payload, {
      accountId: seeded.accountId,
      action: 'publish',
    })
    expect(route.transport).toBe('assisted')
    expect(xCalls).toEqual([])
  })

  it('U07: outcome recording enforces optimistic concurrency — a stale tab cannot clobber', async () => {
    const seeded = await seedXItem({
      text: 'Two tabs, one outcome',
      linkUrl: 'https://a.rc2-a04.test/articles/soi13a-u07',
      tag: 'u07',
    })
    await executeSocialQueueItem(payload, { queueItemId: seeded.queueId, workerId: 'soi13a-test' })
    await prepareAssistedHandoff(payload, {
      queueItemId: seeded.queueId,
      actorId: world.siteA.admin.userId as string,
    })
    const queue: any = await (payload as any).findByID({
      collection: 'social-queue-items',
      id: seeded.queueId,
      depth: 0,
      overrideAccess: true,
    })
    await expect(
      recordAssistedAction(payload, {
        queueItemId: seeded.queueId,
        actorId: world.siteA.admin.userId as string,
        action: 'opened',
        expectedUpdatedAt: '2000-01-01T00:00:00.000Z',
      }),
    ).rejects.toThrow(/changed in another tab/)
    const opened = await recordAssistedAction(payload, {
      queueItemId: seeded.queueId,
      actorId: world.siteA.admin.userId as string,
      action: 'opened',
      expectedUpdatedAt: String(queue.updatedAt),
    })
    expect(opened.state).toBe('opened')
  })

  it('U1/U2: transport preview counts in-flight items; slot assignment retimes only unsent items', async () => {
    const seeded = await seedXItem({
      text: 'Slots and modes',
      linkUrl: 'https://a.rc2-a04.test/articles/soi13a-slots',
      tag: 'slots',
    })
    await executeSocialQueueItem(payload, { queueItemId: seeded.queueId, workerId: 'soi13a-test' })
    await prepareAssistedHandoff(payload, {
      queueItemId: seeded.queueId,
      actorId: world.siteA.admin.userId as string,
    })

    // Ready item: slot assignment applies and moves scheduledFor.
    const preset = WEEKLY_SLOT_PRESETS.find((row) => row.id === 'mwf-1000')!
    const assignments = previewWeeklySlotAssignment({
      queueItemIds: [seeded.queueId],
      preset,
      weekStart: '2026-12-14',
      timeZone: 'America/Chicago',
    })
    const applied = await assignWeeklySlots(payload, {
      siteId: seeded.siteId,
      assignments,
    })
    expect(applied.updated).toEqual([seeded.queueId])
    expect(applied.refused).toEqual([])
    const queue: any = await (payload as any).findByID({
      collection: 'social-queue-items',
      id: seeded.queueId,
      depth: 0,
      overrideAccess: true,
    })
    expect(new Date(queue.scheduledFor).toISOString()).toBe(assignments[0].instant)

    // Once opened (in-flight), the preview demands confirmation and
    // slot assignment refuses to move the item.
    await recordAssistedAction(payload, {
      queueItemId: seeded.queueId,
      actorId: world.siteA.admin.userId as string,
      action: 'opened',
    })
    const preview = await previewTransportChange(payload, { accountId: seeded.accountId })
    expect(preview.requiresConfirmation).toBe(true)
    expect(preview.inFlightOrUnknown).toBe(1)
    const refused = await assignWeeklySlots(payload, {
      siteId: seeded.siteId,
      assignments,
    })
    expect(refused.updated).toEqual([])
    expect(refused.refused[0].reason).toContain('opened')
  })
})
