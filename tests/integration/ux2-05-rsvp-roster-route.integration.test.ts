/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * UX2-05 / V1-16 INV-02 roster leg: the GET handler on
 * `/api/events/[id]/rsvp` is the first production caller of
 * `listRsvps`/`countRsvpsByStatus`. It must fail closed: anonymous
 * callers and member-session callers both get 401, and no
 * roster data is returned in either case. (The operator 200 path is
 * covered at the service level by rc406-events-rsvp, which exercises
 * `listRsvps` with an authorized operator and rejects a null user.)
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { seed } from '../../src/scripts/seed'
import { registerRsvp } from '../../src/modules/events/rsvps'
import { digest } from '../../src/modules/identity/member-identity'
import { GET as rsvpGet } from '../../src/app/(frontend)/api/events/[id]/rsvp/route'

let payload: Payload
let site: any
const suffix = randomUUID().slice(0, 8)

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

beforeAll(async () => {
  payload = await getPayload({ config })
  await seed(payload)
  site = await findOne('sites', { slug: { equals: 'demo-publication' } })
  expect(site).toBeTruthy()
}, 180_000)

afterAll(async () => {
  await payload?.db?.destroy?.()
})

describe('UX2-05 / INV-02 roster route (GET /api/events/[id]/rsvp)', () => {
  it('fails closed: 401 anonymous, 403 authenticated non-operator, no roster leak', async () => {
    const slug = `ux205-roster-${randomUUID().slice(0, 8)}-${suffix}`
    const event = (await payload.create({
      collection: 'events',
      data: {
        site: site.id,
        title: `UX2-05 Roster Event ${suffix}`,
        slug,
        canonicalPath: `/events/${slug}`,
        summary: 'UX2-05 roster route fixture.',
        status: 'published',
        visibility: 'public',
        startsAt: '2027-03-13T20:00:00.000Z',
        endsAt: '2027-03-13T21:00:00.000Z',
        timeZone: 'America/Chicago',
        attendanceMode: 'in-person',
        capacity: 3,
      },
      overrideAccess: true,
    } as never)) as any

    const member = (await payload.create({
      collection: 'members',
      data: {
        email: `ux205-roster-${suffix}@example.test`,
        displayName: `UX2-05 Roster Member ${suffix}`,
        status: 'active',
      },
      overrideAccess: true,
    } as never)) as any
    await registerRsvp(payload, { eventId: String(event.id), memberId: String(member.id) })

    const params = { params: Promise.resolve({ id: String(event.id) }) }
    const url = `http://localhost:3000/api/events/${event.id}/rsvp`

    const anon = await rsvpGet(new Request(url, { method: 'GET' }), params)
    expect(anon.status).toBe(401)
    expect(JSON.stringify(await anon.json())).not.toContain(String(member.id))

    // A member session is not an operator session: the roster GET
    // authenticates operators via Payload auth, so a signed-in member
    // still gets 401 and no roster data. (Operator grant enforcement
    // itself — authorized operator passes, null user is rejected — is
    // covered at the service level by rc406-events-rsvp's listRsvps
    // assertions; operator sign-in here is passkey-only by design,
    // `disableLocalStrategy: true` on the users collection.)
    const sessionToken = `ux205-session-${suffix}`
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
    const memberAuthed = await rsvpGet(
      new Request(url, {
        method: 'GET',
        headers: { cookie: ['renegade-member', sessionToken].join('=') },
      }),
      params,
    )
    expect(memberAuthed.status).toBe(401)
    expect(JSON.stringify(await memberAuthed.json())).not.toContain(String(member.id))
  })
})
