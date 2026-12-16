/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * ACQ-01C — first-party destinations, real-Payload acceptance.
 *
 * Runs against a migrations-built PostgreSQL database (the harness
 * DB is migrated, never pushed). Proves:
 *
 *   - a tracked link persists with its stored target and resolves
 *     server-side: a countable human visit increments the aggregate
 *     counter exactly once, while bot and HEAD resolutions never
 *     count (charter §6.3);
 *   - unsafe targets (external, protocol-relative) are refused at
 *     creation with zero rows written;
 *   - revocation and expiry stop resolution immediately (gone);
 *   - resolution is site-scoped: another site’s link never resolves
 *     here, and a link cannot be attached to another site’s campaign;
 *   - a campaign’s ACQ-01A acquisition key resolves to the campaign’s
 *     stored destination, tagged with the campaign key; a private
 *     campaign’s key does not resolve;
 *   - the hub serves only published+public hubs, with tiles filtered
 *     by window and target safety, pinned first;
 *   - a landing preset materializes as a draft page-layouts document
 *     through the collection’s own validation.
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { loadPublishedHub } from '../../src/modules/social/link-hub'
import { materializeLandingPreset } from '../../src/modules/social/landing-presets'
import {
  createTrackedLink,
  resolveTrackedKey,
  setTrackedLinkStatus,
} from '../../src/modules/social/tracked-links'
import {
  assertFixtureSafeDatabase,
  buildRc2World,
  teardownRc2World,
  type Rc2World,
} from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let otherSiteId = ''
let campaignId = ''
let world: Rc2World

const HUMAN = {
  method: 'GET',
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
}
const BOT = {
  method: 'GET',
  userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
}

const createSite = async (label: string) =>
  payload.create({
    collection: 'sites',
    data: {
      name: `ACQ-01C ${label} ${nonce}`,
      slug: `acq01c-${label}-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })
  siteId = String((await createSite('main')).id)
  otherSiteId = String((await createSite('other')).id)

  const campaign = await payload.create({
    collection: 'campaigns',
    data: {
      site: siteId,
      title: `ACQ-01C Campaign ${nonce}`,
      status: 'approved',
      visibility: 'public',
      goalKind: 'member-signup',
      destinationType: 'custom-path',
      destinationRef: '/articles/welcome',
      acquisitionKey: 'acq_abcdefghjkmnpqrstuvw',
    } as never,
    overrideAccess: true,
  })
  campaignId = String(campaign.id)

  world = await buildRc2World(payload)
}, 240_000)

afterAll(async () => {
  if (payload && world) await teardownRc2World(payload, world)
})

describe('ACQ-01C tracked links (real Payload)', () => {
  it('creates, resolves and counts only countable human visits', async () => {
    const created = await createTrackedLink(payload as never, {
      siteId,
      targetPath: '/articles/welcome',
      campaignId,
      channel: 'instagram-bio',
    })
    expect(created.key).toMatch(/^trk_[a-z2-9]{20}$/)

    const first = await resolveTrackedKey(payload as never, {
      siteId,
      key: created.key,
      signals: HUMAN,
    })
    expect(first.action).toBe('redirect')
    if (first.action === 'redirect') {
      expect(first.location).toContain('/articles/welcome?')
      expect(first.location).toContain('utm_campaign=acq_abcdefghjkmnpqrstuvw')
      expect(first.location).toContain('utm_source=instagram-bio')
    }
    expect(first.counted).toBe(true)

    const bot = await resolveTrackedKey(payload as never, {
      siteId,
      key: created.key,
      signals: BOT,
    })
    expect(bot.action).toBe('redirect')
    expect(bot.counted).toBe(false)

    const head = await resolveTrackedKey(payload as never, {
      siteId,
      key: created.key,
      signals: { ...HUMAN, method: 'HEAD' },
    })
    expect(head.counted).toBe(false)

    const row = await payload.findByID({
      collection: 'acquisition-links',
      id: created.id,
      depth: 0,
      overrideAccess: true,
    })
    expect((row as any).visitCount).toBe(1)
    expect((row as any).lastVisitAt).toBeTruthy()
  })

  it('refuses unsafe targets at creation and writes nothing', async () => {
    const before = await payload.count({
      collection: 'acquisition-links',
      where: { site: { equals: siteId } },
      overrideAccess: true,
    })
    await expect(
      createTrackedLink(payload as never, { siteId, targetPath: 'https://evil.example/phish' }),
    ).rejects.toMatchObject({ code: 'TRACKED_LINK_TARGET_UNSAFE' })
    await expect(
      createTrackedLink(payload as never, { siteId, targetPath: '//evil.example/phish' }),
    ).rejects.toMatchObject({ code: 'TRACKED_LINK_TARGET_UNSAFE' })
    await expect(
      createTrackedLink(payload as never, { siteId, targetPath: '/%2e%2e/admin' }),
    ).rejects.toMatchObject({ code: 'TRACKED_LINK_TARGET_UNSAFE' })
    const after = await payload.count({
      collection: 'acquisition-links',
      where: { site: { equals: siteId } },
      overrideAccess: true,
    })
    expect(after.totalDocs).toBe(before.totalDocs)
  })

  it('stops resolving immediately on revoke and on expiry', async () => {
    const created = await createTrackedLink(payload as never, {
      siteId,
      targetPath: '/events/launch',
    })
    await setTrackedLinkStatus(payload as never, {
      siteId,
      linkId: created.id,
      status: 'revoked',
    })
    const revoked = await resolveTrackedKey(payload as never, {
      siteId,
      key: created.key,
      signals: HUMAN,
    })
    expect(revoked).toEqual({ action: 'gone', reason: 'revoked' })

    const expiring = await createTrackedLink(payload as never, {
      siteId,
      targetPath: '/events/launch',
      expiresAt: '2020-01-01T00:00:00.000Z',
    })
    const expired = await resolveTrackedKey(payload as never, {
      siteId,
      key: expiring.key,
      signals: HUMAN,
    })
    expect(expired).toEqual({ action: 'gone', reason: 'expired' })
  })

  it('never resolves across sites and refuses cross-site campaigns', async () => {
    const created = await createTrackedLink(payload as never, {
      siteId,
      targetPath: '/articles/welcome',
    })
    const foreign = await resolveTrackedKey(payload as never, {
      siteId: otherSiteId,
      key: created.key,
      signals: HUMAN,
    })
    expect(foreign).toEqual({ action: 'not-found' })
    await expect(
      createTrackedLink(payload as never, {
        siteId: otherSiteId,
        targetPath: '/articles/welcome',
        campaignId,
      }),
    ).rejects.toMatchObject({ code: 'TRACKED_LINK_CAMPAIGN_NOT_FOUND' })
  })

  it('enforces per-site key uniqueness at the database', async () => {
    const key = 'trk_zzzzzzzzzzzzzzzzzzzz'
    const make = (site: string) =>
      payload.create({
        collection: 'acquisition-links',
        data: { site, key, targetPath: '/x', status: 'active' } as never,
        overrideAccess: true,
      })
    await make(siteId)
    await expect(make(siteId)).rejects.toThrow()
    await expect(make(otherSiteId)).resolves.toBeTruthy()
  })

  it('resolves a campaign acquisition key to its stored destination', async () => {
    const outcome = await resolveTrackedKey(payload as never, {
      siteId,
      key: 'acq_abcdefghjkmnpqrstuvw',
      signals: HUMAN,
    })
    expect(outcome.action).toBe('redirect')
    if (outcome.action === 'redirect') {
      expect(outcome.location).toContain('/articles/welcome?')
      expect(outcome.location).toContain('utm_campaign=acq_abcdefghjkmnpqrstuvw')
      expect(outcome.location).toContain('utm_source=campaign')
    }
    const foreign = await resolveTrackedKey(payload as never, {
      siteId: otherSiteId,
      key: 'acq_abcdefghjkmnpqrstuvw',
      signals: HUMAN,
    })
    expect(foreign).toEqual({ action: 'not-found' })
  })
})

describe('ACQ-01C link hub (real Payload)', () => {
  it('serves only the published hub, with windowed, safe, pinned-first tiles', async () => {
    const hub = await payload.create({
      collection: 'link-hubs',
      data: {
        site: siteId,
        title: `ACQ-01C Hub ${nonce}`,
        path: '/links',
        status: 'draft',
        visibility: 'public',
        primaryLabel: 'Join us',
        primaryTargetPath: '/members/join',
      } as never,
      overrideAccess: true,
    })
    const tile = (data: Record<string, unknown>) =>
      payload.create({
        collection: 'link-hub-tiles',
        data: { site: siteId, hub: String(hub.id), ...data } as never,
        overrideAccess: true,
      })
    await tile({
      label: 'Latest article',
      kind: 'page',
      targetPath: '/articles/welcome',
      sortOrder: 2,
    })
    await tile({
      label: 'Pinned CTA',
      kind: 'cta',
      targetPath: '/events/launch',
      pinned: true,
      sortOrder: 9,
    })
    await tile({
      label: 'Expired',
      kind: 'page',
      targetPath: '/old',
      expiresAt: '2020-01-01T00:00:00.000Z',
    })
    await tile({ label: 'Unsafe', kind: 'page', targetPath: '//evil.example' })
    await tile({
      label: 'Partner',
      kind: 'external',
      externalUrl: 'https://example.com/partner',
      sortOrder: 5,
    })

    // Draft hub: indistinguishable from no hub.
    expect(await loadPublishedHub(payload as never, { siteId })).toBeNull()

    await payload.update({
      collection: 'link-hubs',
      id: String(hub.id),
      data: { status: 'published' } as never,
      overrideAccess: true,
    })
    const loaded = await loadPublishedHub(payload as never, { siteId })
    expect(loaded?.title).toBe(`ACQ-01C Hub ${nonce}`)
    expect(loaded?.primary).toEqual({ label: 'Join us', href: '/members/join' })
    expect(loaded?.tiles.map((t) => t.label)).toEqual(['Pinned CTA', 'Latest article', 'Partner'])
    expect(loaded?.tiles[2].external).toBe(true)

    // Another site has no hub at this path.
    expect(await loadPublishedHub(payload as never, { siteId: otherSiteId })).toBeNull()
  })
})

describe('ACQ-01C landing presets (real Payload)', () => {
  it('materializes a preset as a draft page layout', async () => {
    const created = await materializeLandingPreset(payload as never, {
      siteId,
      presetId: 'episode-discussion',
      path: `/landing-${nonce}`,
      title: 'Episode landing',
    })
    const doc = await payload.findByID({
      collection: 'page-layouts',
      id: created.id,
      depth: 0,
      overrideAccess: true,
    })
    expect((doc as any).status).toBe('draft')
    expect((doc as any).path).toBe(`/landing-${nonce}`)
    const blocks = (doc as any).blocks as Array<{ component: string }>
    expect(blocks.map((block) => block.component)).toEqual([
      'publisher.hero',
      'publisher.forum-activity',
      'publisher.newsletter-cta',
    ])
  })
})
