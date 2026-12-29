/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A05: the newsletter module end-to-end on a disposable
// install — enable, register a site, run a real local subscription
// flow (double opt-in through the audience service), disable the
// module (restart on floor), restart with it enabled again, and
// verify the prior data is intact.
//
// The three phases are separate processes (a module profile is read
// once at boot, so a "restart" here is a real new process), sharing
// one disposable database. Run, in order:
//
//   A05_PG_URL=postgresql://postgres@127.0.0.1:54329/a05_release_acceptance \
//   DATABASE_URL=<same> A05_PHASE=setup    RENEGADE_MODULES=newsletter npx vitest run <this file>
//   DATABASE_URL=<same> A05_PHASE=disabled RENEGADE_MODULES=          npx vitest run <this file>
//   DATABASE_URL=<same> A05_PHASE=restored RENEGADE_MODULES=newsletter npx vitest run <this file>
//
// The database must already be migrated (npm run db:migrate with
// RENEGADE_MODULES=all), per the A00 disposable-cluster recipe. The
// suite skips unless A05_PG_URL names a *_release_acceptance database.
import { getPayload, type Payload } from 'payload'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import {
  confirmDoubleOptIn,
  requestNewsletterSubscription,
} from '../../src/modules/audience/service'
import { provisionOnboardingSite } from '../../src/modules/operations/onboarding'

const pgUrl = process.env.A05_PG_URL
const phase = process.env.A05_PHASE ?? 'setup'
const EMAIL = 'reader-a05@example.com'

const onboardingInput = (slug: string, name: string) => ({
  name,
  slug,
  description: 'A05 disposable-install fixture site.',
  // Distinct hosts per site: canonical origins are unique per host.
  primaryUrl: `http://${slug}.localhost:3000`,
  locale: 'en',
  timezone: 'America/Chicago',
  themeId: 'neutral-starter',
  starterType: 'blank-minimal' as const,
  featureProfile: 'Lean' as const,
  optionalConnections: [] as never[],
  starterContent: false,
})

describe.skipIf(!pgUrl)(`A05 newsletter module lifecycle (phase: ${phase})`, () => {
  let payload: Payload

  beforeAll(async () => {
    if (!pgUrl!.endsWith('_release_acceptance'))
      throw new Error('A05_PG_URL must name a dedicated *_release_acceptance database.')
    payload = await getPayload({ config })
  }, 180_000)

  afterAll(async () => {
    await payload?.destroy().catch(() => undefined)
  }, 60_000)

  it('setup: enable newsletter, register sites, complete a real local subscription flow', async () => {
    if (phase !== 'setup') return
    expect(payload.collections['subscribers']).toBeDefined()
    expect(payload.collections['audience-lists']).toBeDefined()

    const alpha = await provisionOnboardingSite(
      payload,
      'owner-a05-alpha@example.com',
      onboardingInput('a05-alpha', 'A05 Alpha'),
    )
    const beta = await provisionOnboardingSite(
      payload,
      'owner-a05-beta@example.com',
      onboardingInput('a05-beta', 'A05 Beta'),
    )
    const siteA = String(alpha.site.id)
    const siteB = String(beta.site.id)

    const list = (await payload.create({
      collection: 'audience-lists',
      data: { site: siteA, name: 'A05 Weekly', status: 'active', doubleOptIn: true },
      overrideAccess: true,
    })) as any

    // Tenant isolation at the service boundary: site B cannot subscribe
    // an address to site A's list — the attempt is refused before any
    // subscriber row exists.
    await expect(
      requestNewsletterSubscription(payload as never, {
        siteId: siteB,
        listId: String(list.id),
        email: EMAIL,
        locale: 'en',
        consentWording: 'I agree to receive the A05 newsletter.',
        source: 'a05-test',
      }),
    ).rejects.toThrow('Newsletter unavailable.')
    const leaked = await payload.find({
      collection: 'subscribers',
      where: { site: { equals: siteB } },
      overrideAccess: true,
    })
    expect(leaked.docs).toHaveLength(0)

    // The real local flow: request (double opt-in) -> confirmation
    // message queued in the local sink -> confirm with the token.
    const requested = await requestNewsletterSubscription(payload as never, {
      siteId: siteA,
      listId: String(list.id),
      email: EMAIL,
      locale: 'en',
      consentWording: 'I agree to receive the A05 newsletter.',
      source: 'a05-test',
    })
    expect(requested.status).toBe('pending')
    expect(requested.token).toBeTruthy()
    expect((requested.subscriber as any).status).toBe('pending')

    const deliveries = await payload.find({
      collection: 'email-deliveries',
      where: { subscriber: { equals: (requested.subscriber as any).id } },
      overrideAccess: true,
    })
    expect(deliveries.docs.length).toBeGreaterThanOrEqual(1)
    expect((deliveries.docs[0] as any).status).toBe('queued')

    const confirmed = (await confirmDoubleOptIn(payload as never, requested.token!)) as any
    expect(confirmed.status).toBe('active')
    expect(confirmed.verifiedAt).toBeTruthy()

    const memberships = await payload.find({
      collection: 'audience-memberships',
      where: { subscriber: { equals: confirmed.id } },
      overrideAccess: true,
    })
    expect(memberships.docs).toHaveLength(1)
    expect((memberships.docs[0] as any).status).toBe('active')

    const consent = await payload.find({
      collection: 'consent-events',
      where: { subscriber: { equals: confirmed.id } },
      overrideAccess: true,
    })
    expect(consent.docs.map((doc: any) => doc.event).sort()).toEqual([
      'double-opt-in-confirmed',
      'requested',
    ])
  }, 300_000)

  it('disabled: floor boot registers no newsletter collections, tables keep the data', async () => {
    if (phase !== 'disabled') return
    expect(payload.collections['subscribers']).toBeUndefined()
    expect(payload.collections['audience-lists']).toBeUndefined()
    expect(payload.collections['consent-events']).toBeUndefined()

    const client = new Client({ connectionString: pgUrl })
    await client.connect()
    try {
      const subscribers = await client.query(
        'select email, status from subscribers where email = $1',
        [EMAIL],
      )
      expect(subscribers.rows).toHaveLength(1)
      expect(subscribers.rows[0].status).toBe('active')
      const memberships = await client.query(
        'select m.status from audience_memberships m join subscribers s on s.id = m.subscriber_id where s.email = $1',
        [EMAIL],
      )
      expect(memberships.rows).toHaveLength(1)
      expect(memberships.rows[0].status).toBe('active')
    } finally {
      await client.end()
    }
  }, 300_000)

  it('restored: re-enabling the module restores the prior subscription data exactly', async () => {
    if (phase !== 'restored') return
    expect(payload.collections['subscribers']).toBeDefined()

    const found = await payload.find({
      collection: 'subscribers',
      where: { email: { equals: EMAIL } },
      overrideAccess: true,
    })
    expect(found.docs).toHaveLength(1)
    const subscriber = found.docs[0] as any
    expect(subscriber.status).toBe('active')
    expect(subscriber.verifiedAt).toBeTruthy()

    const memberships = await payload.find({
      collection: 'audience-memberships',
      where: { subscriber: { equals: subscriber.id } },
      overrideAccess: true,
    })
    expect(memberships.docs).toHaveLength(1)
    expect((memberships.docs[0] as any).status).toBe('active')

    const consent = await payload.find({
      collection: 'consent-events',
      where: { subscriber: { equals: subscriber.id } },
      overrideAccess: true,
    })
    const events = consent.docs.map((doc: any) => doc.event)
    // Exactly one confirmation ever; each replayed request adds its own
    // 'requested' event, so the count of those is run-order dependent.
    expect(events.filter((event: string) => event === 'double-opt-in-confirmed')).toHaveLength(1)
    expect(events.filter((event: string) => event === 'requested').length).toBeGreaterThanOrEqual(1)

    // The restored subscriber is deliverable state, not a tombstone:
    // a replayed subscription request converges (no duplicate rows).
    const site = await payload.find({
      collection: 'sites',
      where: { slug: { equals: 'a05-alpha' } },
      overrideAccess: true,
    })
    const lists = await payload.find({
      collection: 'audience-lists',
      where: { site: { equals: (site.docs[0] as any).id } },
      overrideAccess: true,
    })
    const replay = await requestNewsletterSubscription(payload as never, {
      siteId: String((site.docs[0] as any).id),
      listId: String((lists.docs[0] as any).id),
      email: EMAIL,
      locale: 'en',
      consentWording: 'I agree to receive the A05 newsletter.',
      source: 'a05-test',
    })
    expect(String((replay.subscriber as any).id)).toBe(String(subscriber.id))
    const after = await payload.find({
      collection: 'subscribers',
      where: { email: { equals: EMAIL } },
      overrideAccess: true,
    })
    expect(after.docs).toHaveLength(1)
  }, 300_000)
})
