/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SOI-12 — integrated productization and release: real-Payload
 * acceptance on a migrations-built PostgreSQL database
 * (charter §8 SOI-12; gates A39–A42, A44).
 *
 * Proves, entirely on the local harness (no live provider):
 *   - release settings read as the shipped defaults with no
 *     row, persist administrator updates, stamp onboarding
 *     completion, and refuse every operation from a scope that
 *     does not hold the site (tenant boundary);
 *   - the administrator alert-cap default is stamped onto NEW
 *     listening streams that carry no cap of their own, and an
 *     explicit stream cap is never overwritten (A25 wiring);
 *   - the administrator poll interval is the account schedule:
 *     a poll on a configured site stamps the checkpoint's next
 *     run from the setting, an unconfigured site keeps the
 *     SOI-02 default of 5 minutes (A41 wiring);
 *   - envelope retention: a site setting SHORTENS retention
 *     below the stamped expiry, and a longer setting never
 *     extends past it — the stamped expiry stays the ceiling
 *     (A07/A42 wiring);
 *   - the kill switch holds every pending queue item for the
 *     site in place (paused, never rerouted), the overview
 *     reports the pause and the held count, and releasing the
 *     switch leaves held items held (A42);
 *   - the overview is strictly per-site and demo-honest: a demo
 *     site's figures never appear in a live site's overview,
 *     and the demo site's own overview carries the demo flag;
 *   - canonical publishing history is untouched by every
 *     release-layer operation above: a published queue item, a
 *     publish attempt and an external post keep their exact
 *     rows and states (A39 upgrade-path evidence in harness).
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { socialHash } from '../../src/modules/social/contracts'
import { runSocialInboundRetention } from '../../src/modules/social/inbound'
import { scheduleApprovedVariant } from '../../src/modules/social/publishing'
import {
  registerInboundPollSource,
  runSocialInboundPoll,
  type InboundPollSource,
} from '../../src/modules/social/inbound-poll'
import { createListeningStream, type ListeningScope } from '../../src/modules/social/listening'
import {
  completeReleaseOnboarding,
  engageOperationsKillSwitch,
  getReleaseSettings,
  loadWorkspaceOverview,
  releaseOperationsKillSwitch,
  updateReleaseSettings,
  type ReleaseScope,
} from '../../src/modules/social/release'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)

let payload: Payload
let siteId = ''
let otherSiteId = ''
let actorId = ''
let accountId = ''
let otherAccountId = ''
let queueItemId = ''
let publishedItemId = ''
let attemptId = ''
let externalPostId = ''

const scope = (): ReleaseScope => ({
  actorId,
  isGlobalOwner: false,
  authorizedSiteIds: [siteId],
})
const listeningScope = (): ListeningScope => ({
  actorId,
  isGlobalOwner: false,
  authorizedSiteIds: [siteId],
})
const foreignScope = (): ReleaseScope => ({
  actorId,
  isGlobalOwner: false,
  authorizedSiteIds: ['00000000-0000-0000-0000-000000000000'],
})
const bothScope = (): ReleaseScope => ({
  actorId,
  isGlobalOwner: false,
  authorizedSiteIds: [siteId, otherSiteId],
})

const makeSite = async (label: string) =>
  payload.create({
    collection: 'sites',
    data: {
      name: `SOI-12 ${label} ${nonce}`,
      slug: `soi12-${label}-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  }) as Promise<any>

const makeAccount = async (site: string, label: string, network = 'bluesky') =>
  payload.create({
    collection: 'social-accounts',
    data: {
      site,
      displayName: `SOI-12 ${label} ${nonce}`,
      network,
      actorType: 'site',
      externalAccountId: `soi12-${label}-${nonce}`,
      capabilityState: 'available',
      capabilities: {},
      credentialHealth: 'healthy',
    } as never,
    overrideAccess: true,
  }) as Promise<any>

let publishedVariantId = ''

const makeQueueItem = async (account: string, status: string, key: string) => {
  const text = 'A post held by the kill switch stays a post.'
  const hash = socialHash({ network: 'bluesky', text, linkUrl: null, attachments: [] })
  const draft: any = await payload.create({
    collection: 'social-drafts' as never,
    data: { site: siteId, title: `SOI-12 draft ${key} ${nonce}`, status: 'approved' } as never,
    overrideAccess: true,
  })
  const variant: any = await payload.create({
    collection: 'social-network-variants' as never,
    data: {
      draft: String(draft.id),
      account,
      label: `variant ${key}`,
      network: 'bluesky',
      text,
      status: 'approved',
      approvalHash: hash,
      approvedAccountId: String(account),
      approvedPlacement: null,
      idempotencyKey: `soi12-variant-${key}-${nonce}`,
    } as never,
    overrideAccess: true,
  })
  if (key === 'history') publishedVariantId = String(variant.id)
  // Queue items are minted by the canonical scheduling service —
  // their idempotency key is bound to the approved variant
  // (a direct create with an invented key is refused, by design).
  const item: any = await scheduleApprovedVariant(payload, {
    draft,
    variant,
    scheduledFor: new Date(Date.now() + 3_600_000).toISOString(),
    timeZone: 'America/Chicago',
  })
  if (status !== String(item.status)) {
    await payload.update({
      collection: 'social-queue-items' as never,
      id: String(item.id),
      data: { status } as never,
      overrideAccess: true,
    } as never)
  }
  return item as any
}

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })

  siteId = String((await makeSite('main')).id)
  otherSiteId = String((await makeSite('demo')).id)

  const user: any = await payload.create({
    collection: 'users',
    data: {
      email: `soi12-operator-${nonce}@example.test`,
      password: ['soi12', 'test', 'only', nonce].join('-'),
      name: 'SOI-12 Operator',
    } as never,
    overrideAccess: true,
  })
  actorId = String(user.id)

  accountId = String((await makeAccount(siteId, 'alpha')).id)
  otherAccountId = String((await makeAccount(otherSiteId, 'demo')).id)

  queueItemId = String((await makeQueueItem(accountId, 'scheduled', 'pending')).id)
  const published = await makeQueueItem(accountId, 'published', 'history')
  publishedItemId = String(published.id)

  const attempt: any = await payload.create({
    collection: 'social-publish-attempts' as never,
    data: {
      queueItem: publishedItemId,
      variant: publishedVariantId,
      idempotencyKey: `soi12-attempt-${nonce}`,
      attemptNumber: 1,
      status: 'published',
      startedAt: new Date().toISOString(),
      response: { providerPostId: `soi12-receipt-${nonce}` },
    } as never,
    overrideAccess: true,
  })
  attemptId = String(attempt.id)

  const externalPost: any = await payload.create({
    collection: 'external-posts' as never,
    data: {
      variant: publishedVariantId,
      account: accountId,
      remoteId: `soi12-remote-${nonce}`,
      remoteUrl: `https://bsky.app/profile/soi12-${nonce}/post/1`,
      deliveryMethod: 'provider-api',
      remoteState: 'published',
      publishedAt: new Date().toISOString(),
    } as never,
    overrideAccess: true,
  })
  externalPostId = String(externalPost.id)

  // One unresolved conversation + one unknown action intent on
  // the main site, for the overview counts.
  const conversation: any = await payload.create({
    collection: 'social-conversations' as never,
    data: {
      site: siteId,
      account: accountId,
      canonicalKey: `soi12-conversation-${nonce}`,
      channelType: 'public-comment',
      threadRemoteId: `thread-${nonce}`,
      status: 'open',
      priority: 'normal',
    } as never,
    overrideAccess: true,
  })
  await payload.create({
    collection: 'social-action-intents' as never,
    data: {
      site: siteId,
      account: accountId,
      conversation: String(conversation.id),
      actionKey: `soi12-intent-${nonce}`,
      operation: 'reply-public',
      contentHash: `hash-${nonce}`,
      actor: actorId,
      conversationVersion: 1,
      state: 'unknown',
    } as never,
    overrideAccess: true,
  })
})

afterAll(async () => {
  await payload.db.destroy?.()
})

describe('SOI-12 — release settings and scope', () => {
  it('reads the shipped defaults with no settings row', async () => {
    const view = await getReleaseSettings(payload, scope(), siteId)
    expect(view.demoModeEnabled).toBe(false)
    expect(view.operationsPaused).toBe(false)
    expect(view.onboardingCompletedAt).toBeNull()
    expect(view.inboundPollIntervalMinutes).toBe(5)
    expect(view.inboundEnvelopeRetentionDays).toBe(30)
    expect(view.defaultAlertDailyCap).toBe(5)
  })

  it('persists administrator updates and onboarding completion', async () => {
    const updated = await updateReleaseSettings(payload, scope(), siteId, {
      inboundPollIntervalMinutes: 15,
      inboundEnvelopeRetentionDays: 7,
      defaultAlertDailyCap: 2,
    })
    expect(updated.inboundPollIntervalMinutes).toBe(15)
    expect(updated.inboundEnvelopeRetentionDays).toBe(7)
    expect(updated.defaultAlertDailyCap).toBe(2)
    const completed = await completeReleaseOnboarding(payload, scope(), siteId)
    expect(completed.onboardingCompletedAt).toBeTruthy()
    const reread = await getReleaseSettings(payload, scope(), siteId)
    expect(reread.inboundPollIntervalMinutes).toBe(15)
    expect(reread.onboardingCompletedAt).toBe(completed.onboardingCompletedAt)
  })

  it('refuses every operation from a foreign scope (tenant boundary)', async () => {
    await expect(getReleaseSettings(payload, foreignScope(), siteId)).rejects.toMatchObject({
      code: 'RELEASE_SITE_FORBIDDEN',
    })
    await expect(
      updateReleaseSettings(payload, foreignScope(), siteId, { demoModeEnabled: true }),
    ).rejects.toMatchObject({ code: 'RELEASE_SITE_FORBIDDEN' })
    await expect(loadWorkspaceOverview(payload, foreignScope(), siteId)).rejects.toMatchObject({
      code: 'RELEASE_SITE_FORBIDDEN',
    })
    await expect(engageOperationsKillSwitch(payload, foreignScope(), siteId)).rejects.toMatchObject(
      { code: 'RELEASE_SITE_FORBIDDEN' },
    )
  })
})

describe('SOI-12 — administrator defaults wired into the runtime', () => {
  it('stamps the site alert-cap default onto new streams without their own cap', async () => {
    const stamped: any = await createListeningStream(payload, listeningScope(), {
      siteId,
      label: `SOI-12 stamped ${nonce}`,
      kind: 'rss-feed',
      sourceConfig: { feedUrl: 'https://example.test/feed.xml' },
    })
    expect(Number((stamped.alertConfig as any)?.dailyCap)).toBe(2)

    const explicit: any = await createListeningStream(payload, listeningScope(), {
      siteId,
      label: `SOI-12 explicit ${nonce}`,
      kind: 'rss-feed',
      sourceConfig: { feedUrl: 'https://example.test/feed2.xml' },
      alertConfig: { dailyCap: 7 },
    })
    expect(Number((explicit.alertConfig as any)?.dailyCap)).toBe(7)
  })

  it('stamps the next poll run from the site poll interval; unconfigured sites keep 5 minutes', async () => {
    const empty: InboundPollSource = {
      network: 'bluesky',
      stream: 'comments',
      fetchPage: async () => ({ items: [], complete: true }),
    }
    registerInboundPollSource(empty)

    const before = Date.now()
    const polled = await runSocialInboundPoll(payload, {
      accountId,
      stream: 'comments',
      workerId: 'soi12-worker',
    })
    expect(polled.status).toBe('polled')
    const checkpoint: any = (
      await payload.find({
        collection: 'social-sync-checkpoints',
        where: { account: { equals: accountId } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
    ).docs[0]
    const configuredDelta = Date.parse(checkpoint.nextRunAt) - before
    // Site setting is 15 minutes (set above); allow generous slack.
    expect(configuredDelta).toBeGreaterThan(13 * 60_000)
    expect(configuredDelta).toBeLessThan(17 * 60_000)

    const otherBefore = Date.now()
    const otherPolled = await runSocialInboundPoll(payload, {
      accountId: otherAccountId,
      stream: 'comments',
      workerId: 'soi12-worker',
    })
    expect(otherPolled.status).toBe('polled')
    const otherCheckpoint: any = (
      await payload.find({
        collection: 'social-sync-checkpoints',
        where: { account: { equals: otherAccountId } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
    ).docs[0]
    const defaultDelta = Date.parse(otherCheckpoint.nextRunAt) - otherBefore
    expect(defaultDelta).toBeGreaterThan(4 * 60_000)
    expect(defaultDelta).toBeLessThan(6 * 60_000)
  })

  it('retention: a shorter site setting deletes early; a longer one never extends the stamped expiry', async () => {
    const envelope = async (account: string, site: string, key: string, expiresInDays: number) =>
      payload.create({
        collection: 'social-inbound-events',
        data: {
          site,
          account,
          transport: 'poll',
          providerEventKey: `soi12-${key}-${nonce}`,
          eventType: 'comment',
          verification: { method: 'harness' },
          payload: { note: 'retention fixture' },
          status: 'received',
          retentionCategory: 'envelope',
          expiresAt: new Date(Date.now() + expiresInDays * 86_400_000).toISOString(),
        } as never,
        overrideAccess: true,
      }) as Promise<any>

    // Main site now retains 7 days (set above). This envelope's
    // stamped expiry is 30 days out, but it was created 10 days
    // ago (backdated below) — the site setting must delete it.
    const shortened = await envelope(accountId, siteId, 'shortened', 30)
    // Expired by its stamp yesterday; the stamped expiry is the
    // ceiling whatever the setting says.
    const stampedExpired = await envelope(accountId, siteId, 'stamped', -1)
    // The other site has NO settings row: stamped-expiry rules
    // only. Created 10 days ago, expiry 30 days out — survives.
    const untouched = await envelope(otherAccountId, otherSiteId, 'untouched', 30)

    const pool = (payload.db as any).pool
    await pool.query(
      `UPDATE social_inbound_events SET created_at = now() - interval '10 days' WHERE id = ANY($1)`,
      [[String(shortened.id), String(untouched.id)]],
    )

    await runSocialInboundRetention(payload, new Date())

    const survives = async (id: string) =>
      payload
        .findByID({ collection: 'social-inbound-events', id, depth: 0, overrideAccess: true })
        .then(() => true)
        .catch(() => false)
    expect(await survives(String(shortened.id))).toBe(false)
    expect(await survives(String(stampedExpired.id))).toBe(false)
    expect(await survives(String(untouched.id))).toBe(true)
  })
})

describe('SOI-12 — kill switch and overview (A42)', () => {
  it('engaging the kill switch holds pending items in place; releasing it leaves them held', async () => {
    const engaged = await engageOperationsKillSwitch(payload, scope(), siteId)
    expect(engaged.settings.operationsPaused).toBe(true)
    expect(engaged.settings.operationsPausedAt).toBeTruthy()
    expect(engaged.heldItems).toBeGreaterThanOrEqual(1)

    const heldItem: any = await payload.findByID({
      collection: 'social-queue-items' as never,
      id: queueItemId,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(heldItem.status).toBe('paused')
    // Held in place: same account, same schedule — never rerouted.
    expect(String(heldItem.account?.id ?? heldItem.account)).toBe(accountId)

    const overview = await loadWorkspaceOverview(payload, scope(), siteId)
    expect(overview.operationsPaused).toBe(true)
    expect(overview.heldQueueItems).toBeGreaterThanOrEqual(1)

    const released = await releaseOperationsKillSwitch(payload, scope(), siteId)
    expect(released.settings.operationsPaused).toBe(false)
    expect(released.stillHeldItems).toBeGreaterThanOrEqual(1)
    const stillHeld: any = await payload.findByID({
      collection: 'social-queue-items' as never,
      id: queueItemId,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(stillHeld.status).toBe('paused')
  })

  it('overview counts are exact, per-site and demo-honest', async () => {
    const overview = await loadWorkspaceOverview(payload, scope(), siteId)
    expect(overview.demoMode).toBe(false)
    expect(overview.unresolvedConversations).toBe(1)
    expect(overview.unknownActions).toBe(1)
    expect(overview.accounts.map((a) => a.id)).toEqual([accountId])

    await updateReleaseSettings(payload, bothScope(), otherSiteId, { demoModeEnabled: true })
    const demoOverview = await loadWorkspaceOverview(payload, bothScope(), otherSiteId)
    expect(demoOverview.demoMode).toBe(true)
    expect(demoOverview.accounts.map((a) => a.id)).toEqual([otherAccountId])
    expect(demoOverview.unresolvedConversations).toBe(0)

    // The live site's overview still contains none of the demo
    // site's rows after the demo flag flips.
    const liveAgain = await loadWorkspaceOverview(payload, scope(), siteId)
    expect(liveAgain.demoMode).toBe(false)
    expect(liveAgain.accounts.map((a) => a.id)).toEqual([accountId])
  })

  it('leaves canonical publishing history exactly as it was (A39)', async () => {
    const item: any = await payload.findByID({
      collection: 'social-queue-items' as never,
      id: publishedItemId,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(item.status).toBe('published')
    const attempt: any = await payload.findByID({
      collection: 'social-publish-attempts' as never,
      id: attemptId,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(attempt.status).toBe('published')
    expect((attempt.response as any)?.providerPostId).toBe(`soi12-receipt-${nonce}`)
    const post: any = await payload.findByID({
      collection: 'external-posts' as never,
      id: externalPostId,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(post.remoteId).toBe(`soi12-remote-${nonce}`)
  })
})
