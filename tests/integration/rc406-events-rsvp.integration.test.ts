/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-06 WS-5 — Events (#18) RSVP / calendar / feed journeys:
 *
 * - RSVP with capacity: register to capacity, the next member is
 *   waitlisted, a cancel frees the seat and promotes the waitlist,
 *   duplicate registration is idempotent (same key AND same member).
 * - Entitlement: an entitlement-gated event refuses an unentitled
 *   member and admits an entitled one (the positive path rc08b never
 *   exercised); a draft event reads as not found.
 * - Race safety: parallel registrations for the last seat produce
 *   exactly one confirmed RSVP — capacity is enforced under the
 *   event-row lock, never oversold.
 * - Route auth: the RSVP route refuses anonymous callers (401) and
 *   registers a member-session caller.
 * - Unified calendar: a public event occurrence appears with
 *   sourceType 'event'; entitlement-gated and private events do not.
 * - Feed reliability at scale: 60 series (incl. recurring) expand and
 *   serialize through the same functions the ICS route uses, with
 *   the exact expected occurrence count.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { seed } from '../../src/scripts/seed'
import { digest } from '../../src/modules/identity/member-identity'
import {
  cancelRsvp,
  countRsvpsByStatus,
  EventRsvpError,
  listRsvps,
  registerRsvp,
} from '../../src/modules/events/rsvps'
import { asEvent } from '../../src/modules/events/public'
import { eventsIcs, publicEventOccurrences } from '../../src/modules/events/contracts'
import { listUnifiedCalendar } from '../../src/modules/calendar/service'
import { POST as rsvpPost } from '../../src/app/(frontend)/api/events/[id]/rsvp/route'

let payload: Payload
let site: any
const suffix = randomUUID().slice(0, 8)
const operator = { id: randomUUID(), role: 'owner', isGlobalOwner: true } as any

const findOne = async (collection: string, where: Record<string, unknown>) => {
  const result = (await payload.find({
    collection,
    where,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)) as { docs: any[] }
  return result.docs[0]
}

async function createMember(label: string) {
  return (await payload.create({
    collection: 'members',
    data: {
      email: `rc406-rsvp-${label}-${suffix}@example.test`,
      displayName: `RC406 RSVP ${label} ${suffix}`,
      status: 'active',
    },
    overrideAccess: true,
  } as never)) as any
}

async function grantEntitlement(member: any, resource: string, capability: string) {
  const supporter = (await payload.create({
    collection: 'supporters',
    data: {
      site: site.id,
      member: member.id,
      displayName: `RC406 supporter ${suffix}`,
      visibilityPreference: 'public',
    },
    overrideAccess: true,
  } as never)) as any
  return payload.create({
    collection: 'entitlements',
    data: {
      site: site.id,
      supporter: supporter.id,
      entitlement: `${resource}.${capability}`,
      source: `rc406-rsvp-test:${suffix}`,
      startsAt: new Date(Date.now() - 86_400_000).toISOString(),
      resource,
      capability,
      grantKey: `rc406-rsvp-${suffix}-${randomUUID().slice(0, 8)}`,
    } as any,
    overrideAccess: true,
  } as never)
}

async function createEvent(overrides: Record<string, unknown> = {}) {
  const slug = `rc406-rsvp-${randomUUID().slice(0, 8)}-${suffix}`
  return (await payload.create({
    collection: 'events',
    data: {
      site: site.id,
      title: `RC406 RSVP Event ${suffix}`,
      slug,
      canonicalPath: `/events/${slug}`,
      summary: 'RC4-06 WS-5 RSVP fixture event.',
      status: 'published',
      visibility: 'public',
      // 2pm Central the day before the 2027 spring-forward: the
      // fixture event is timezone-aware in America/Chicago.
      startsAt: '2027-03-13T20:00:00.000Z',
      endsAt: '2027-03-13T21:00:00.000Z',
      timeZone: 'America/Chicago',
      attendanceMode: 'in-person',
      ...overrides,
    },
    overrideAccess: true,
  } as never)) as any
}

beforeAll(async () => {
  payload = await getPayload({ config })
  await seed(payload)
  site = await findOne('sites', { slug: { equals: 'demo-publication' } })
  expect(site).toBeTruthy()
}, 180_000)

afterAll(async () => {
  await payload?.db?.destroy?.()
})

describe('RC4-06 WS-5: event RSVPs (#18)', () => {
  it('capacity 2: two confirm, third waitlists, cancel promotes, duplicates are idempotent', async () => {
    const event = await createEvent({ capacity: 2 })
    const [m1, m2, m3, m4] = await Promise.all([
      createMember('cap-a'),
      createMember('cap-b'),
      createMember('cap-c'),
      createMember('cap-d'),
    ])
    const r1 = await registerRsvp(payload, { eventId: event.id, memberId: m1.id })
    const r2 = await registerRsvp(payload, { eventId: event.id, memberId: m2.id })
    expect(r1.status).toBe('confirmed')
    expect(r2.status).toBe('confirmed')
    const r3 = await registerRsvp(payload, { eventId: event.id, memberId: m3.id })
    expect(r3.status).toBe('waitlisted')

    // Duplicate registration returns the existing record — replaying
    // the same idempotency key and registering again under a new key
    // alike. No second seat is taken either way.
    const replay = await registerRsvp(payload, { eventId: event.id, memberId: m2.id })
    expect(replay.id).toBe(r2.id)
    const rekeyed = await registerRsvp(payload, {
      eventId: event.id,
      memberId: m2.id,
      idempotencyKey: `rc406-other-key-${suffix}`,
    })
    expect(rekeyed.id).toBe(r2.id)
    expect(await countRsvpsByStatus(payload, { eventId: event.id, user: operator })).toEqual({
      confirmed: 2,
      cancelled: 0,
      waitlisted: 1,
    })

    // Operator readback is permission-checked: a non-operator is refused.
    await expect(listRsvps(payload, { eventId: event.id, user: null })).rejects.toMatchObject({
      status: 403,
    })
    const listed = await listRsvps(payload, { eventId: event.id, user: operator })
    expect(listed).toHaveLength(3)

    // Cancel a confirmed seat: the earliest waitlisted member is
    // promoted in the same transaction.
    const { cancelled, promoted } = await cancelRsvp(payload, {
      eventId: event.id,
      memberId: m1.id,
    })
    expect(cancelled.status).toBe('cancelled')
    expect(promoted?.id).toBe(r3.id)
    expect(promoted?.status).toBe('confirmed')
    expect(await countRsvpsByStatus(payload, { eventId: event.id, user: operator })).toEqual({
      confirmed: 2,
      cancelled: 1,
      waitlisted: 0,
    })

    // The event is full again (m2 + promoted m3): a new registration waitlists.
    const r4 = await registerRsvp(payload, { eventId: event.id, memberId: m4.id })
    expect(r4.status).toBe('waitlisted')
    // Cancelling twice is a 404, not a silent success.
    await expect(cancelRsvp(payload, { eventId: event.id, memberId: m1.id })).rejects.toMatchObject(
      { status: 404 },
    )
  })

  it('leaves the waitlist alone until a capacity reduction actually frees a seat', async () => {
    const event = await createEvent({ capacity: 2 })
    const [first, second, waiting] = await Promise.all([
      createMember('reduced-first'),
      createMember('reduced-second'),
      createMember('reduced-waiting'),
    ])
    const register = (member: typeof first) =>
      registerRsvp(payload, { eventId: event.id, memberId: member.id })
    expect((await register(first)).status).toBe('confirmed')
    expect((await register(second)).status).toBe('confirmed')
    const waitlisted = await register(waiting)
    expect(waitlisted.status).toBe('waitlisted')

    await payload.update({
      collection: 'events',
      id: event.id,
      data: { capacity: 1 },
      overrideAccess: true,
    })

    const cancel = (member: typeof first) =>
      cancelRsvp(payload, { eventId: event.id, memberId: member.id })
    expect((await cancel(first)).promoted).toBeNull()
    expect((await register(waiting)).status).toBe('waitlisted')
    expect((await cancel(second)).promoted).toMatchObject({
      id: waitlisted.id,
      status: 'confirmed',
    })
  })

  it('entitlement-gated event refuses the unentitled and admits the entitled; draft is not found', async () => {
    const resource = `event:rc406-gated-${suffix}`
    const gated = await createEvent({
      capacity: 5,
      requiredEntitlement: { resource, capability: 'attend' },
    })
    const outsider = await createMember('gated-out')
    const insider = await createMember('gated-in')
    await expect(
      registerRsvp(payload, { eventId: gated.id, memberId: outsider.id }),
    ).rejects.toMatchObject({ status: 403, code: 'EVENT_ENTITLEMENT_REQUIRED' })
    await grantEntitlement(insider, resource, 'attend')
    const admitted = await registerRsvp(payload, { eventId: gated.id, memberId: insider.id })
    expect(admitted.status).toBe('confirmed')

    const draft = await createEvent({ status: 'draft' })
    await expect(
      registerRsvp(payload, { eventId: draft.id, memberId: insider.id }),
    ).rejects.toBeInstanceOf(EventRsvpError)
    await expect(
      registerRsvp(payload, { eventId: draft.id, memberId: insider.id }),
    ).rejects.toMatchObject({ status: 404 })
  })

  it('parallel registrations for the last seat: exactly one confirmed, never oversold', async () => {
    const event = await createEvent({ capacity: 1 })
    const members = await Promise.all(
      ['race-a', 'race-b', 'race-c', 'race-d', 'race-e', 'race-f'].map((label) =>
        createMember(label),
      ),
    )
    const results = await Promise.allSettled(
      members.map((member) => registerRsvp(payload, { eventId: event.id, memberId: member.id })),
    )
    const failures = results.filter((r) => r.status === 'rejected')
    expect(failures).toEqual([])
    const rsvps = results.map((r) => (r as PromiseFulfilledResult<any>).value)
    expect(rsvps.filter((r) => r.status === 'confirmed')).toHaveLength(1)
    expect(rsvps.filter((r) => r.status === 'waitlisted')).toHaveLength(5)
    expect(await countRsvpsByStatus(payload, { eventId: event.id, user: operator })).toEqual({
      confirmed: 1,
      cancelled: 0,
      waitlisted: 5,
    })
  })

  it('RSVP route: anonymous is refused 401, a member session registers', async () => {
    const event = await createEvent({ capacity: 3 })
    const csrf = `rc406-csrf-${suffix}`
    const anon = await rsvpPost(
      new Request(`http://localhost:3000/api/events/${event.id}/rsvp`, {
        method: 'POST',
        headers: {
          cookie: `renegade-member-csrf=${csrf}`,
          'x-member-csrf': csrf,
          'content-type': 'application/json',
        },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: String(event.id) }) },
    )
    expect(anon.status).toBe(401)

    const member = await createMember('route')
    const sessionToken = `rc406-session-${suffix}`
    await payload.create({
      collection: 'member-sessions',
      data: {
        member: member.id,
        tokenHash: digest(sessionToken),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        createdFrom: 'magic-link',
      },
      overrideAccess: true,
    } as never)
    const authed = await rsvpPost(
      new Request(`http://localhost:3000/api/events/${event.id}/rsvp`, {
        method: 'POST',
        headers: {
          cookie: `renegade-member=${sessionToken}; renegade-member-csrf=${csrf}`,
          'x-member-csrf': csrf,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ idempotencyKey: `rc406-route-${suffix}` }),
      }),
      { params: Promise.resolve({ id: String(event.id) }) },
    )
    expect(authed.status).toBe(200)
    const body = (await authed.json()) as any
    expect(body.rsvp.status).toBe('confirmed')
    expect(body.rsvp.memberId).toBe(String(member.id))
  })

  it('unified calendar: public event occurrence appears as sourceType event; gated and private do not', async () => {
    const pub = await createEvent({ title: `RC406 Calendar Public ${suffix}` })
    const gated = await createEvent({
      title: `RC406 Calendar Gated ${suffix}`,
      requiredEntitlement: { resource: `event:rc406-cal-${suffix}`, capability: 'attend' },
    })
    const priv = await createEvent({
      title: `RC406 Calendar Private ${suffix}`,
      visibility: 'private',
    })
    const entries = await listUnifiedCalendar(payload, {
      siteId: String(site.id),
      from: '2027-03-01T00:00:00.000Z',
      to: '2027-03-31T23:59:59.000Z',
    } as any)
    const mine = entries.filter((e) => e.sourceId === String(pub.id))
    expect(mine).toHaveLength(1)
    expect(mine[0]?.sourceType).toBe('event')
    expect(mine[0]?.startsAt).toBe('2027-03-13T20:00:00.000Z')
    expect(mine[0]?.timeZone).toBe('America/Chicago')
    expect(entries.some((e) => e.sourceId === String(gated.id))).toBe(false)
    expect(entries.some((e) => e.sourceId === String(priv.id))).toBe(false)
  })

  it('feed reliability at scale: 60 series expand and serialize with the exact occurrence count', async () => {
    const marker = `rc406-feed-${suffix}`
    // 50 one-off events + 10 weekly series of 4 = 90 occurrences.
    for (let i = 0; i < 50; i++) {
      const slug = `${marker}-single-${i}`
      await payload.create({
        collection: 'events',
        data: {
          site: site.id,
          title: `${marker} single ${i}`,
          slug,
          canonicalPath: `/events/${slug}`,
          status: 'published',
          visibility: 'public',
          startsAt: '2027-01-05T15:00:00.000Z',
          endsAt: '2027-01-05T16:00:00.000Z',
          timeZone: 'UTC',
          attendanceMode: 'in-person',
        },
        overrideAccess: true,
      } as never)
    }
    for (let i = 0; i < 10; i++) {
      const slug = `${marker}-weekly-${i}`
      await payload.create({
        collection: 'events',
        data: {
          site: site.id,
          title: `${marker} weekly ${i}`,
          slug,
          canonicalPath: `/events/${slug}`,
          status: 'published',
          visibility: 'public',
          startsAt: '2027-01-05T15:00:00.000Z',
          endsAt: '2027-01-05T16:00:00.000Z',
          timeZone: 'UTC',
          attendanceMode: 'in-person',
          recurrence: { frequency: 'weekly', interval: 1, count: 4 },
        },
        overrideAccess: true,
      } as never)
    }
    // Load the series the way findPublicEvents does (site-scoped,
    // paged), keep this test's series, then run the route's own
    // expansion + ICS serialization over the full window.
    const records: any[] = []
    for (let page = 1; ; page++) {
      const batch = (await payload.find({
        collection: 'events',
        where: { site: { equals: site.id } },
        page,
        limit: 250,
        sort: 'id',
        depth: 0,
        overrideAccess: true,
      } as never)) as any
      records.push(...batch.docs)
      if (!batch.hasNextPage) break
    }
    const mine = records.filter((record) => String(record.slug).startsWith(marker))
    expect(mine).toHaveLength(60)
    const occurrences = publicEventOccurrences(
      mine.map(asEvent),
      new Date('2027-01-01T00:00:00.000Z'),
      new Date('2027-02-28T23:59:59.000Z'),
    )
    expect(occurrences).toHaveLength(90)
    const ics = eventsIcs(occurrences, 'https://example.test')
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(90)
  }, 120_000)
})
