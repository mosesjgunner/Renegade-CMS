/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-06 WS-4 — Interviews (#17) consent enforcement, service-level
 * journeys on real PostgreSQL (seeded demo site):
 *
 * - (i) capture without a consent attestation for a guest is refused;
 * - (ii) capture with a valid consent attestation succeeds and the
 *   attestation is persisted on the record;
 * - (iii) export before publish is refused (publication is the
 *   approval boundary);
 * - (iv) publish without consent on file is refused by the service
 *   gate, and an unconsented record force-published by a raw Payload
 *   write is still refused at export (the backstop);
 * - (v) the full consented path — capture → publish → export — yields
 *   the document asset whose artifact credits the guest by display
 *   name, not by raw author id.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { loadConfig, type AppConfig } from '../../src/modules/core/config'
import { seed } from '../../src/scripts/seed'
import { mediaStorage } from '../../src/modules/media/storage'
import {
  createInterviewCapture,
  exportInterview,
  publishInterview,
  type InterviewConsentAttestation,
} from '../../src/modules/media/interviews'

import {
  GET as listInterviewReviews,
  POST as runInterviewReview,
} from '../../src/app/(frontend)/api/admin/interviews/route'
import { buildRc2World, operatorSession, teardownRc2World } from '../fixtures/rc2-world'

let payload: Payload
let appConfig: AppConfig
let site: any
let publication: any
let user: any
let guest: any
let host: any
let suffix: string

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

const consentFor = (guestId: string): InterviewConsentAttestation[] => [
  {
    guestRef: guestId,
    consentGrantedAt: new Date(Date.now() - 60_000).toISOString(),
    consentMethod: 'signed-release',
    consentScope: 'publication-and-export',
  },
]

beforeAll(async () => {
  payload = await getPayload({ config })
  await seed(payload)
  appConfig = loadConfig()
  suffix = randomUUID().slice(0, 8)
  site = await findOne('sites', { slug: { equals: 'demo-publication' } })
  expect(site).toBeTruthy()
  publication = await findOne('publications', {
    and: [{ slug: { equals: 'main' } }, { site: { equals: site.id } }],
  })
  expect(publication).toBeTruthy()
  const member = await findOne('members', { email: { equals: 'river@example.test' } })
  expect(member).toBeTruthy()
  user = { role: 'owner', member: member.id, site: { id: site.id } }
  guest = await findOne('authors', { slug: { equals: 'casey-guest' } })
  host = await findOne('authors', { slug: { equals: 'river-morgan' } })
  expect(guest).toBeTruthy()
  expect(host).toBeTruthy()
  expect(String(guest.displayName)).toBe('Casey Guest')
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

describe('RC4-06 interviews consent enforcement', () => {
  it('(i) capture without consent for a guest is refused', async () => {
    await expect(
      createInterviewCapture(payload, {
        site: String(site.id),
        publication: String(publication.id),
        title: `RC406 Unconsented Interview ${suffix}`,
        slug: `rc406-unconsented-${suffix}`,
        guestIds: [String(guest.id)],
        hostIds: [String(host.id)],
      }),
    ).rejects.toThrow(/guest consent/i)

    // A malformed attestation (future grant time) is refused too.
    await expect(
      createInterviewCapture(payload, {
        site: String(site.id),
        publication: String(publication.id),
        title: `RC406 Future Consent Interview ${suffix}`,
        slug: `rc406-future-consent-${suffix}`,
        guestIds: [String(guest.id)],
        consent: [
          {
            guestRef: String(guest.id),
            consentGrantedAt: new Date(Date.now() + 3_600_000).toISOString(),
            consentMethod: 'signed-release',
          },
        ],
      }),
    ).rejects.toThrow(/guest consent/i)
  })

  it('(ii) capture with consent succeeds and persists the attestation', async () => {
    const interview: any = await createInterviewCapture(payload, {
      site: String(site.id),
      publication: String(publication.id),
      title: `RC406 Consented Interview ${suffix}`,
      slug: `rc406-consented-${suffix}`,
      guestIds: [String(guest.id)],
      hostIds: [String(host.id)],
      consent: consentFor(String(guest.id)),
    })
    expect(interview.status).toBe('draft')
    const stored = (await payload.findByID({
      collection: 'interviews',
      id: interview.id,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(Array.isArray(stored.guestConsent)).toBe(true)
    expect(stored.guestConsent).toHaveLength(1)
    expect(String(stored.guestConsent[0].guestRef)).toBe(String(guest.id))
    expect(String(stored.guestConsent[0].consentMethod)).toBe('signed-release')
  })

  it('(iii) export before publish is refused', async () => {
    const interview: any = await createInterviewCapture(payload, {
      site: String(site.id),
      publication: String(publication.id),
      title: `RC406 Draft Interview ${suffix}`,
      slug: `rc406-draft-${suffix}`,
      guestIds: [String(guest.id)],
      hostIds: [String(host.id)],
      consent: consentFor(String(guest.id)),
    })
    await expect(
      exportInterview(payload, { interviewId: String(interview.id), actorId: String(user.member) }),
    ).rejects.toThrow(/published/i)
  })

  it('(iv) publish without consent is refused; raw-published unconsented export is refused', async () => {
    // A record created by a raw Payload write carries no consent.
    const raw: any = await payload.create({
      collection: 'interviews',
      data: {
        site: site.id,
        publication: publication.id,
        title: `RC406 Raw Interview ${suffix}`,
        slug: `rc406-raw-${suffix}`,
        status: 'draft',
        guests: [guest.id],
        hosts: [host.id],
        quotes: [],
        sources: [],
      },
      overrideAccess: true,
    } as never)

    await expect(
      publishInterview(payload, { interviewId: String(raw.id), actorId: String(user.member) }),
    ).rejects.toThrow(/guest consent/i)

    // Force publication by raw write, bypassing the service gate:
    // the export backstop must still refuse.
    await payload.update({
      collection: 'interviews',
      id: raw.id,
      data: { status: 'published', publishedAt: new Date().toISOString() },
      overrideAccess: true,
    } as never)
    await expect(
      exportInterview(payload, { interviewId: String(raw.id), actorId: String(user.member) }),
    ).rejects.toThrow(/guest consent/i)
  })

  it('(v) consented capture → publish → export yields the document with the guest name', async () => {
    const interview: any = await createInterviewCapture(payload, {
      site: String(site.id),
      publication: String(publication.id),
      title: `RC406 Full Path Interview ${suffix}`,
      slug: `rc406-full-path-${suffix}`,
      guestIds: [String(guest.id)],
      hostIds: [String(host.id)],
      consent: consentFor(String(guest.id)),
    })

    const published: any = await publishInterview(payload, {
      interviewId: String(interview.id),
      actorId: String(user.member),
    })
    expect(published.status).toBe('published')
    expect(published.publishedAt).toBeTruthy()

    const exported = await exportInterview(payload, {
      interviewId: String(interview.id),
      actorId: String(user.member),
    })
    expect(exported.asset.kind).toBe('document')

    const artifactBytes = await mediaStorage(appConfig).get(String(exported.asset.storageLocation))
    expect(artifactBytes).toBeTruthy()
    const artifact = JSON.parse(Buffer.from(artifactBytes!).toString('utf8'))
    expect(artifact.interview.id).toBe(String(interview.id))
    // Attribution: the guest is credited by display name, not raw id.
    expect(artifact.guests).toContain('Casey Guest')
    expect(artifact.guests).not.toContain(String(guest.id))
    expect(artifact.hosts).toContain('River Morgan')
    // The consent attestations travel with the export artifact.
    expect(Array.isArray(artifact.consent)).toBe(true)
    expect(artifact.consent).toHaveLength(1)
    expect(String(artifact.consent[0].guestRef)).toBe(String(guest.id))
  })
  it('publishes and exports a consented interview through the operator handler', async () => {
    const world = await buildRc2World(payload)
    try {
      const scope = world.siteA
      const input = {
        site: scope.siteId,
        title: `Interview for review ${suffix}`,
        slug: `interview-for-review-${suffix}`,
        guestIds: [String(guest.id)],
      }
      const interview = await createInterviewCapture(payload, {
        ...input,
        consent: consentFor(String(guest.id)),
      })
      const recordingOnly = await createInterviewCapture(payload, {
        ...input,
        title: `Recording only ${suffix}`,
        slug: `recording-only-${suffix}`,
        consent: consentFor(String(guest.id)).map((attestation) => ({
          ...attestation,
          consentScope: 'recording-only',
        })),
      })
      const headers = await operatorSession(payload, scope.owner)
      headers.set('host', scope.host)
      headers.set('origin', scope.origin)
      const endpoint = scope.origin + '/api/admin/interviews'
      const call = (action: 'export' | 'publish', row = interview) =>
        runInterviewReview(
          new Request(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              action,
              interviewId: row.id,
              updatedAt: row.updatedAt,
              confirmed: true,
            }),
          }),
        )
      const listing = await listInterviewReviews(new Request(endpoint, { headers }))
      expect(listing.status).toBe(200)
      const outcomes = (await listing.json()).interviews
      expect(outcomes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: interview.id, hasConsent: true }),
          expect.objectContaining({ id: recordingOnly.id, hasConsent: false }),
        ]),
      )
      expect(outcomes[0]).not.toHaveProperty('guestConsent')
      expect((await call('export')).status).toBe(409)
      expect((await call('publish', recordingOnly)).status).toBe(409)
      const published = await call('publish')
      expect(published.status, await published.text()).toBe(200)
      expect((await call('export')).status).toBe(409)
      const current = await payload.findByID({
        collection: 'interviews',
        id: interview.id,
        depth: 0,
      })
      const exported = await call('export', current)
      expect(exported.status).toBe(200)
      expect(exported.headers.get('content-disposition')).toBe(
        'attachment; filename="interview-export.json"',
      )
      expect(exported.headers.get('cache-control')).toBe('private, no-store')
      expect(await exported.json()).toMatchObject({
        interview: { id: interview.id, status: 'published' },
        guests: ['Casey Guest'],
      })
      const staff = await operatorSession(payload, scope.editor)
      staff.set('host', scope.host)
      expect((await listInterviewReviews(new Request(endpoint, { headers: staff }))).status).toBe(
        403,
      )
    } finally {
      await teardownRc2World(payload, world)
    }
  })
})
