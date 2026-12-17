/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * ACQ-01F — acquisition intelligence and honest attribution (charter
 * §9), real-Payload acceptance on a migrations-built DB.
 *
 * Proves the production join end to end:
 * - a consented campaign landing collected through the real collect
 *   route carries utm_content into the event store (the ACQ-01C → F
 *   join), and a confirmed member join recorded through the trusted
 *   outcome emitter is credited to the campaign under both models;
 * - a newsletter confirmation through the real confirm route emits
 *   the subscribers signup outcome at confirmation, not at request;
 * - an untrusted signup claim and a trusted-but-unreconciled signup
 *   outcome both count nothing (A10);
 * - delivery telemetry assembles through variant → draft → campaign;
 * - invite joins read from the canonical ledger at site level;
 * - a second site with the same acquisition key sees none of it.
 */
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { POST as handleCollect } from '../../src/app/(frontend)/api/analytics/collect/route'
import { POST as handleConsent } from '../../src/app/(frontend)/api/analytics/consent/route'
import { POST as handleSubscriberConfirm } from '../../src/app/(frontend)/api/subscribers/confirm/route'
import { recordBrowserOutcome } from '../../src/modules/analytics/browser-events'
import { PayloadAnalyticsEventStore } from '../../src/modules/analytics/service'
import { analyticsSubjectHash, readConsent } from '../../src/modules/analytics/privacy'
import { loadConfig } from '../../src/modules/core/config'
import {
  loadAcquisitionReport,
  type AcquisitionSummary,
} from '../../src/modules/analytics/acquisition-attribution'
import { loadOperatorReport, reportWindow } from '../../src/modules/analytics/operator-report'
import { requestNewsletterSubscription } from '../../src/modules/audience/service'
import {
  createMemberInvite,
  inviteTokenHash,
  recordInviteJoin,
} from '../../src/modules/identity/member-invites'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
const HOST = `acq01f-${nonce}.test`
const ORIGIN = `http://${HOST}`
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'
const KEY = 'acq_abcdefghjkmnpqrstuvw'
const LINK_KEY = 'trk_f-link-key'

let payload: Payload
let siteId = ''
let otherSiteId = ''
let member1Id = ''
let member2Id = ''
let campaignId = ''
let savedOrigins: unknown
let savedPrivacy: unknown
let report: AcquisitionSummary

const window = () => ({
  start: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  end: new Date(Date.now() + 86_400_000).toISOString(),
})

const grantConsent = async (): Promise<string> => {
  const res = await handleConsent(
    new Request(`http://${HOST}/api/analytics/consent`, {
      method: 'POST',
      headers: {
        host: HOST,
        origin: ORIGIN,
        'content-type': 'application/json',
        'user-agent': UA,
      },
      body: JSON.stringify({
        siteId,
        choices: { necessary: true, analytics: true, personalization: false, marketing: false },
      }),
    }),
  )
  expect(res.status).toBe(200)
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]
  expect(cookie).toContain('renegade-consent=')
  return cookie
}

const collectView = async (cookie: string, id: string, path: string) =>
  handleCollect(
    new Request(`http://${HOST}/api/analytics/collect`, {
      method: 'POST',
      headers: {
        host: HOST,
        origin: ORIGIN,
        cookie,
        'content-type': 'application/json',
        'user-agent': UA,
      },
      body: JSON.stringify({ id, siteId, eventType: 'page_view', path }),
    }),
  )

const outcomeRequest = (cookie: string) =>
  new Request(`http://${HOST}/api/member-auth/magic-link/complete`, {
    method: 'POST',
    headers: { host: HOST, cookie, 'user-agent': UA },
  })

const createSite = async (label: string) =>
  payload.create({
    collection: 'sites',
    data: {
      name: `ACQ-01F ${label} ${nonce}`,
      slug: `acq01f-${label}-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })

const createMember = async (label: string) =>
  payload.create({
    collection: 'members',
    data: {
      displayName: `ACQ-01F ${label} ${nonce}`,
      status: 'active',
      verifiedEmailAt: new Date().toISOString(),
    } as never,
    overrideAccess: true,
  })

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })
  siteId = String((await createSite('main')).id)
  otherSiteId = String((await createSite('other')).id)

  const settings = (await payload.findGlobal({
    slug: 'site-settings',
    overrideAccess: true,
  })) as any
  savedOrigins = settings.canonicalOriginsBySite
  savedPrivacy = settings.privacy
  await payload.updateGlobal({
    slug: 'site-settings',
    data: {
      canonicalOriginsBySite: {
        ...((savedOrigins as Record<string, string>) ?? {}),
        [siteId]: ORIGIN,
        [otherSiteId]: `http://other-acq01f-${nonce}.test`,
      },
      privacy: { ...((savedPrivacy as Record<string, unknown>) ?? {}), analyticsEnabled: true },
    },
    overrideAccess: true,
  } as never)

  // Campaign on the main site, and a same-key campaign on the other
  // site (keys are unique per site; the join must never cross).
  const campaign = (await payload.create({
    collection: 'campaigns',
    data: {
      site: siteId,
      title: `ACQ-01F launch ${nonce}`,
      goalKind: 'member-signup',
      acquisitionKey: KEY,
      status: 'published',
    } as never,
    overrideAccess: true,
  })) as any
  campaignId = String(campaign.id)
  await payload.create({
    collection: 'campaigns',
    data: {
      site: otherSiteId,
      title: `ACQ-01F other ${nonce}`,
      goalKind: 'member-signup',
      acquisitionKey: KEY,
      status: 'published',
    } as never,
    overrideAccess: true,
  })

  // --- Subject 1: campaign landing → member join → newsletter confirm
  const cookie1 = await grantConsent()
  const landing = await collectView(
    cookie1,
    `acq01f-view-${nonce}-1`,
    `/articles/launch?utm_campaign=${KEY}&utm_source=mastodon&utm_medium=social&utm_content=${LINK_KEY}`,
  )
  expect(landing.status).toBe(201)
  const storedView = (
    await payload.find({
      collection: 'analytics-events',
      where: {
        and: [{ site: { equals: siteId } }, { eventType: { equals: 'page_view' } }],
      },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    } as never)
  ).docs as any[]
  expect(storedView).toHaveLength(1)
  // The C → F join: utm_content (the tracked-link key) is captured now.
  expect(storedView[0].context.utm).toMatchObject({
    utm_campaign: KEY,
    utm_source: 'mastodon',
    utm_content: LINK_KEY,
  })

  member1Id = String((await createMember('one')).id)
  await recordBrowserOutcome(payload, outcomeRequest(cookie1), siteId, {
    id: member1Id,
    eventType: 'signup',
    collection: 'members',
  })

  const list = (await payload.create({
    collection: 'audience-lists',
    data: {
      site: siteId,
      name: `ACQ-01F list ${nonce}`,
      status: 'active',
      doubleOptIn: true,
    } as never,
    overrideAccess: true,
  })) as any
  const subscription = await requestNewsletterSubscription(payload, {
    siteId,
    listId: String(list.id),
    email: `acq01f-${nonce}@example.test`,
    locale: 'en',
    consentWording: 'I agree.',
    source: 'public-subscribe',
  })
  expect(subscription.status).toBe('pending')
  const confirmRes = await handleSubscriberConfirm(
    new Request(`http://${HOST}/api/subscribers/confirm`, {
      method: 'POST',
      headers: {
        host: HOST,
        cookie: cookie1,
        'content-type': 'application/json',
        'user-agent': UA,
      },
      body: JSON.stringify({ token: subscription.token }),
    }),
  )
  expect(confirmRes.status).toBe(200)
  const signupEvents = (
    await payload.find({
      collection: 'analytics-events',
      where: {
        and: [{ site: { equals: siteId } }, { eventType: { equals: 'signup' } }],
      },
      limit: 50,
      depth: 0,
      overrideAccess: true,
    } as never)
  ).docs as any[]
  const subscriberOutcome = signupEvents.find(
    (row) => String((row.properties as any)?.source) === 'subscribers',
  )
  expect(subscriberOutcome?.trusted).toBe(true)

  // --- Subject 2: direct arrival → member join (unattributed)
  const cookie2 = await grantConsent()
  const direct = await collectView(cookie2, `acq01f-view-${nonce}-2`, '/articles/launch')
  expect(direct.status).toBe(201)
  member2Id = String((await createMember('two')).id)
  await recordBrowserOutcome(payload, outcomeRequest(cookie2), siteId, {
    id: member2Id,
    eventType: 'signup',
    collection: 'members',
  })

  // --- Poison: an untrusted claim and a trusted-but-unreconciled outcome
  const consent1 = readConsent(cookie1, loadConfig().payloadSecret)
  expect(consent1).toBeTruthy()
  const subject1Hash = analyticsSubjectHash(consent1!, siteId, loadConfig().payloadSecret)
  const nowIso = new Date().toISOString()
  await payload.create({
    collection: 'analytics-events',
    data: {
      site: siteId,
      eventId: `acq01f-poison-untrusted-${nonce}`,
      dedupeKey: `acq01f-poison-untrusted-${nonce}`,
      eventType: 'signup',
      occurredAt: nowIso,
      receivedAt: nowIso,
      schemaVersion: 1,
      consentBasis: 'analytics-consent',
      anonymousHash: subject1Hash,
      context: { siteId, sourceEventId: `members:${member1Id}` },
      properties: { source: 'members', canonicalOutcomeId: member1Id },
      trusted: false,
      retentionMode: 'expire-at',
      retentionExpiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    } as never,
    overrideAccess: true,
  })
  await new PayloadAnalyticsEventStore(payload).record({
    id: randomUUID(),
    eventType: 'signup',
    occurredAt: nowIso,
    receivedAt: nowIso,
    identity: { anonymousId: subject1Hash },
    context: { siteId, sourceEventId: `members:ghost-${nonce}` },
    consentBasis: 'analytics-consent',
    schemaVersion: 1,
    trusted: true,
    dedupeKey: '',
    properties: { source: 'members', canonicalOutcomeId: `ghost-${nonce}` },
  })

  // --- Delivery chain: account → draft(campaign) → variant → queue + post
  const account = (await payload.create({
    collection: 'social-accounts',
    data: {
      site: siteId,
      displayName: `ACQ-01F Mastodon ${nonce}`,
      network: 'mastodon',
      actorType: 'site',
      externalAccountId: `acq01f-${nonce}`,
      capabilityState: 'available',
      capabilities: {},
    } as never,
    overrideAccess: true,
  })) as any
  const draft = (await payload.create({
    collection: 'social-drafts',
    data: {
      site: siteId,
      title: `ACQ-01F draft ${nonce}`,
      campaign: campaignId,
      status: 'approved',
    } as never,
    overrideAccess: true,
  })) as any
  const variant = (await payload.create({
    collection: 'social-network-variants',
    data: {
      draft: String(draft.id),
      account: String(account.id),
      label: 'Mastodon launch',
      network: 'mastodon',
      text: 'Launch post',
      status: 'published',
      approvedAt: nowIso,
      idempotencyKey: `acq01f-variant-${nonce}`,
    } as never,
    overrideAccess: true,
  })) as any
  await payload.create({
    collection: 'social-queue-items',
    data: {
      variant: String(variant.id),
      account: String(account.id),
      scheduledFor: nowIso,
      timeZone: 'America/Chicago',
      status: 'published',
      idempotencyKey: `acq01f-queue-${nonce}`,
    } as never,
    overrideAccess: true,
  })
  await payload.create({
    collection: 'external-posts',
    data: {
      variant: String(variant.id),
      account: String(account.id),
      remoteId: `acq01f-remote-${nonce}`,
      deliveryMethod: 'provider-api',
      remoteState: 'published',
      publishedAt: nowIso,
    } as never,
    overrideAccess: true,
  })

  // --- Invite ledger: member1 invites, member2's join was direct —
  // record a ledger join for a third member through the real service.
  const member3Id = String((await createMember('three')).id)
  const { token } = await createMemberInvite(payload, {
    siteId,
    memberId: member1Id,
    label: 'ACQ-01F invite',
    landingPath: '/articles/launch',
  })
  const counted = await recordInviteJoin(payload, {
    siteId,
    tokenHash: inviteTokenHash(token),
    memberId: member3Id,
  })
  expect(counted).toBe(true)

  report = await loadAcquisitionReport(payload, siteId, window())
}, 120_000)

afterAll(async () => {
  await payload.updateGlobal({
    slug: 'site-settings',
    data: {
      canonicalOriginsBySite: savedOrigins,
      privacy: savedPrivacy,
    },
    overrideAccess: true,
  } as never)
})

describe('ACQ-01F — production attribution join', () => {
  it('credits the campaign with the arrival, the join and the delivery', () => {
    const row = report.campaigns.find((entry) => entry.campaign === KEY)!
    expect(row.campaignId).toBe(campaignId)
    expect(row.arrivals.touches).toBe(1)
    expect(row.arrivals.distinctSubjects).toBe(1)
    expect(row.arrivals.bySource).toEqual({ mastodon: 1 })
    expect(row.arrivals.byContent).toEqual({ [LINK_KEY]: 1 })
    expect(row.attributedJoins).toEqual({ firstTouch: 1, lastNonDirect: 1 })
    expect(row.joinConversionRate).toBe('100.0')
    expect(row.deliveries).toMatchObject({ approved: 1, enqueued: 1, deliveredApi: 1, assisted: 0 })
  })

  it('keeps direct, unattributed and subscriber outcomes in their own buckets', () => {
    expect(report.totals.directArrivals).toBe(1)
    expect(report.totals.conversions).toMatchObject({ joins: 2, subscribers: 1, total: 3 })
    expect(report.totals.unattributedConversions).toBe(1)
    expect(report.totals.unknownConversions).toBe(0)
    expect(report.referralJoins.joins).toBe(1)
    expect(report.cohorts.activation.joins).toBe(2)
    expect(report.cohorts.activation.rate).toBeNull()
  })

  it('flows signups into the existing operator campaign funnel as verified conversions', async () => {
    const operator = await loadOperatorReport(payload, siteId, reportWindow(new URLSearchParams()))
    const funnel = (operator.campaignFunnels as any[]).find((entry) => entry.campaign === KEY)
    expect(funnel).toBeTruthy()
    // Subject 1 produced two verified conversions on the campaign
    // journey: the member join and the newsletter confirmation.
    expect(funnel.conversions).toBe(2)
    expect(funnel.attribution[0]).toMatchObject({ firstTouch: KEY, lastNonDirect: KEY })
  })

  it('never crosses sites: the other site\u2019s same-key campaign sees none of it', async () => {
    const other = await loadAcquisitionReport(payload, otherSiteId, window())
    expect(other.campaigns).toHaveLength(1)
    expect(other.campaigns[0].campaignId).not.toBe(campaignId)
    expect(other.campaigns[0].arrivals.touches).toBe(0)
    expect(other.totals.conversions.total).toBe(0)
    expect(other.referralJoins.joins).toBe(0)
  })
})
