/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SOI-10 — advocacy and audience sovereignty bridge:
 * real-Payload acceptance on a migrations-built PostgreSQL
 * database (charter §8 SOI-10; gates A34–A35).
 *
 * Proves, entirely on the local harness (no live provider):
 *   - the program is OFF until enabled: opt-in is refused with
 *     no settings row, and an absent row reads disabled;
 *   - A34: only approved + public + safe-path items can be
 *     shared, only by a live opted-in participant; draft,
 *     members-only and external-destination items are refused;
 *     opt-out refuses the very next share (immediate), and
 *     re-opt-in restores it; a recorded share mints an ACQ-01C
 *     tracked link and is labeled recorded — never a delivery;
 *   - the anonymous journey: the advocacy destination path
 *     itself needs no tracked link (an unknown key is a plain
 *     not-found), while the tracked link resolves and counts
 *     only a countable human visit;
 *   - A35: a handoff offered from a real inbox conversation
 *     starts `offered` with marketingConsent false; the operator
 *     cannot mark it initiated before a real visit; after the
 *     visitor follows the link it advances; participation
 *     records contact linking only as the explicit pair and
 *     STILL writes marketingConsent false even when the caller
 *     passes true;
 *   - the report: shares recorded ≠ conversions — with shares
 *     recorded and no consented first-party event, the ACQ-01F
 *     first-party total stays 0; tracked visits join from the
 *     tracked-link counters;
 *   - scope: a scope without the site is refused everywhere.
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import {
  AdvocacyError,
  getAdvocacySettings,
  loadAdvocacyReport,
  markHandoffInitiated,
  offerAdvocacyHandoff,
  optInAdvocate,
  optOutAdvocate,
  recordAdvocacyShare,
  recordHandoffParticipation,
  updateAdvocacySettings,
  type AdvocacyScope,
} from '../../src/modules/social/advocacy'
import { resolveTrackedKey } from '../../src/modules/social/tracked-links'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'

let payload: Payload
let siteId = ''
let actorId = ''
let faqItemId = ''
let draftItemId = ''
let membersItemId = ''
let externalItemId = ''
let conversationId = ''
let shareLinkKey = ''
let handoffId = ''
let handoffLinkKey = ''

const scope = (): AdvocacyScope => ({
  actorId,
  isGlobalOwner: false,
  authorizedSiteIds: [siteId],
})
const foreignScope = (): AdvocacyScope => ({
  actorId,
  isGlobalOwner: false,
  authorizedSiteIds: ['00000000-0000-0000-0000-000000000000'],
})
const window = () => ({
  start: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  end: new Date(Date.now() + 86_400_000).toISOString(),
})
const member = { participantType: 'member' as const, participantId: `member-${nonce}` }

const createItem = async (patch: Record<string, unknown>) =>
  payload.create({
    collection: 'social-advocacy-items' as never,
    data: {
      site: siteId,
      title: `SOI-10 item ${nonce}`,
      destinationKind: 'content',
      destinationPath: '/articles/welcome',
      status: 'approved',
      visibility: 'public',
      shareText: 'Start here',
      variants: [{ label: 'Short', text: 'Short version' }],
      ...patch,
    } as never,
    overrideAccess: true,
  }) as Promise<any>

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })

  const site: any = await payload.create({
    collection: 'sites',
    data: {
      name: `SOI-10 ${nonce}`,
      slug: `soi10-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  siteId = String(site.id)

  const user: any = await payload.create({
    collection: 'users',
    data: {
      email: `soi10-operator-${nonce}@example.test`,
      password: 'soi10-test-password-123',
      name: 'SOI-10 Operator',
    } as never,
    overrideAccess: true,
  })
  actorId = String(user.id)

  faqItemId = String(
    (
      await createItem({
        title: `SOI-10 FAQ ${nonce}`,
        destinationKind: 'faq',
        destinationPath: '/support/faq',
      })
    ).id,
  )
  draftItemId = String((await createItem({ title: 'draft', status: 'draft' })).id)
  membersItemId = String((await createItem({ title: 'members', visibility: 'members-only' })).id)
  externalItemId = String(
    (await createItem({ title: 'external', destinationPath: 'https://evil.example/x' })).id,
  )

  const account: any = await payload.create({
    collection: 'social-accounts',
    data: {
      site: siteId,
      displayName: `SOI-10 Mastodon ${nonce}`,
      network: 'mastodon',
      actorType: 'site',
      externalAccountId: `soi10-mastodon-${nonce}`,
      capabilityState: 'available',
      capabilities: {},
      credentialHealth: 'healthy',
    } as never,
    overrideAccess: true,
  })
  const conversation: any = await payload.create({
    collection: 'social-conversations' as never,
    data: {
      site: siteId,
      account: String(account.id),
      canonicalKey: `soi10-conversation-${nonce}`,
      channelType: 'public-comment',
      threadRemoteId: `thread-${nonce}`,
      status: 'open',
      priority: 'normal',
    } as never,
    overrideAccess: true,
  })
  conversationId = String(conversation.id)
})

describe('SOI-10 — program gate and opt-in', () => {
  it('reads disabled with no settings row and refuses opt-in', async () => {
    expect((await getAdvocacySettings(payload, scope(), siteId)).enabled).toBe(false)
    await expect(optInAdvocate(payload, scope(), { siteId, ...member })).rejects.toMatchObject({
      code: 'ADVOCACY_DISABLED',
    })
  })

  it('enables the program and opts the member in', async () => {
    const settings = await updateAdvocacySettings(payload, scope(), siteId, { enabled: true })
    expect(settings.enabled).toBe(true)
    const enrollment = await optInAdvocate(payload, scope(), { siteId, ...member })
    expect(enrollment?.status).toBe('opted-in')
  })

  it('refuses a foreign scope', async () => {
    await expect(getAdvocacySettings(payload, foreignScope(), siteId)).rejects.toBeInstanceOf(
      AdvocacyError,
    )
    await expect(
      recordAdvocacyShare(payload, foreignScope(), {
        siteId,
        itemId: faqItemId,
        ...member,
        method: 'manual-copy',
      }),
    ).rejects.toMatchObject({ code: 'ADVOCACY_SITE_FORBIDDEN' })
  })
})

describe('SOI-10 — voluntary share (A34)', () => {
  it('records a share of the approved public FAQ item and mints a tracked link', async () => {
    const result = await recordAdvocacyShare(payload, scope(), {
      siteId,
      itemId: faqItemId,
      ...member,
      method: 'native-share',
      variantLabel: 'Short',
    })
    shareLinkKey = result.linkKey
    expect(shareLinkKey).toMatch(/^trk_/)
    expect(result.card.text).toBe('Short version')
    const shares = await payload.find({
      collection: 'social-advocacy-shares' as never,
      where: { site: { equals: siteId } } as never,
      depth: 0,
      overrideAccess: true,
    })
    expect(shares.totalDocs).toBe(1)
    // The share row carries no delivery/conversion field value:
    // it records the taking of the card, nothing more.
    expect((shares.docs[0] as any).method).toBe('native-share')
  })

  it('refuses draft, members-only and external-destination items', async () => {
    for (const itemId of [draftItemId, membersItemId, externalItemId]) {
      await expect(
        recordAdvocacyShare(payload, scope(), { siteId, itemId, ...member, method: 'manual-copy' }),
      ).rejects.toMatchObject({ code: 'ADVOCACY_SHARE_NOT_ELIGIBLE' })
    }
  })

  it('opt-out refuses the very next share; re-opt-in restores it', async () => {
    const out = await optOutAdvocate(payload, scope(), { siteId, ...member })
    expect(out?.status).toBe('opted-out')
    await expect(
      recordAdvocacyShare(payload, scope(), {
        siteId,
        itemId: faqItemId,
        ...member,
        method: 'manual-copy',
      }),
    ).rejects.toMatchObject({ code: 'ADVOCACY_SHARE_NOT_ELIGIBLE' })
    const back = await optInAdvocate(payload, scope(), { siteId, ...member })
    expect(back?.status).toBe('opted-in')
  })
})

describe('SOI-10 — anonymous journey and tracked visits', () => {
  it('an unknown key is a plain not-found; the destination needs no link', async () => {
    const outcome = await resolveTrackedKey(payload, {
      siteId,
      key: 'trk_zzzzzzzzzzzzzzzzzzzz',
      signals: { method: 'GET', userAgent: UA },
    })
    expect(outcome.action).toBe('not-found')
  })

  it('the share link resolves for a human visit and counts it once', async () => {
    const outcome = await resolveTrackedKey(payload, {
      siteId,
      key: shareLinkKey,
      signals: { method: 'GET', userAgent: UA },
    })
    expect(outcome.action).toBe('redirect')
    if (outcome.action === 'redirect') expect(outcome.location).toContain('/support/faq')
    expect(outcome.counted).toBe(true)
    const bot = await resolveTrackedKey(payload, {
      siteId,
      key: shareLinkKey,
      signals: { method: 'GET', userAgent: 'curl/8.0' },
    })
    expect(bot.counted).toBe(false)
  })
})

describe('SOI-10 — inbox-to-first-party handoff (A35)', () => {
  it('offers a handoff from the conversation with marketingConsent false', async () => {
    const offer = await offerAdvocacyHandoff(payload, scope(), {
      siteId,
      conversationId,
      itemId: faqItemId,
    })
    handoffId = offer.handoffId
    handoffLinkKey = offer.linkKey
    const row: any = await payload.findByID({
      collection: 'social-advocacy-handoffs' as never,
      id: handoffId,
      depth: 0,
      overrideAccess: true,
    })
    expect(row.status).toBe('offered')
    expect(row.marketingConsent).toBe(false)
    expect(row.destinationPath).toBe('/support/faq')
  })

  it('refuses an external handoff destination', async () => {
    await expect(
      offerAdvocacyHandoff(payload, scope(), {
        siteId,
        destinationKind: 'support',
        destinationPath: 'https://evil.example/x',
      }),
    ).rejects.toMatchObject({ code: 'ADVOCACY_HANDOFF_DESTINATION_UNSAFE' })
  })

  it('cannot be marked initiated before the visitor actually visits', async () => {
    await expect(
      markHandoffInitiated(payload, scope(), { siteId, handoffId }),
    ).rejects.toMatchObject({ code: 'ADVOCACY_HANDOFF_NOT_INITIATED' })
  })

  it('advances on the visitor’s own visit, then records participation without marketing consent', async () => {
    const outcome = await resolveTrackedKey(payload, {
      siteId,
      key: handoffLinkKey,
      signals: { method: 'GET', userAgent: UA },
    })
    expect(outcome.action).toBe('redirect')
    const initiated = await markHandoffInitiated(payload, scope(), { siteId, handoffId })
    expect(initiated.status).toBe('initiated')
    const participated = await recordHandoffParticipation(payload, scope(), {
      siteId,
      handoffId,
      contactLinkConsented: true,
      linkedParticipantId: member.participantId,
      marketingConsent: true,
    })
    expect(participated.marketingConsent).toBe(false)
    const row: any = await payload.findByID({
      collection: 'social-advocacy-handoffs' as never,
      id: handoffId,
      depth: 0,
      overrideAccess: true,
    })
    expect(row.status).toBe('participated')
    expect(row.marketingConsent).toBe(false)
    expect(row.contactLinkConsented).toBe(true)
    expect(row.linkedParticipantId).toBe(member.participantId)
  })
})

describe('SOI-10 — conversion and activation report', () => {
  it('counts shares and visits honestly and never converts a share into a conversion', async () => {
    const report = await loadAdvocacyReport(payload, scope(), { siteId, window: window() })
    expect(report.advocates.optedIn).toBe(1)
    expect(report.shares.recorded).toBe(1)
    expect(report.shares.note).toContain('not proof of post delivery')
    expect(report.trackedVisits).toBe(2)
    expect(report.handoffs).toEqual({ offered: 1, initiated: 1, participated: 1 })
    // No consented first-party event exists in this harness, so
    // the trusted conversion total is 0 — the recorded share did
    // not manufacture one.
    expect(report.firstParty?.totals.conversions.total).toBe(0)
  })
})
