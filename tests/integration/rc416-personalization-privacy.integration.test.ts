/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-16 Phase A — #35 Privacy-conscious personalization: the deciding
 * journeys, against real persisted rows on real Postgres.
 *
 * Characterization note (freeze audit): the task brief named an
 * `experimentAssignment(payload, {site, member})` function in a
 * `src/modules/analytics/personalization.ts` that does not exist in
 * this tree. The shipped #35 surface is:
 *   - the persisted public experiment (collections `experiments` +
 *     `experiment-variants`, loaded by getActivePublicExperiment) whose
 *     variant is chosen by resolvePublicExperimentVariant(): consent
 *     is read from the signed first-party consent cookie AND the
 *     persisted analytics-consent-records ledger; without
 *     personalization + analytics consent (or with DNT/GPC) it returns
 *     the control variant with assignment subjectKey 'privacy-default'
 *     and isDefault true — no per-visitor assignment is persisted.
 *   - deterministicAssignment() (sha256 bucketing over
 *     salt + subjectKey) — computed on the fly, nothing stored.
 *   - ExperiencesRuntimeService.resolve() for member/session subjects,
 *     whose privacy gate returns the control resolution with reason
 *     'privacy-control' when personalization consent is absent.
 *   - POST /api/analytics/consent: turning personalization off (while
 *     analytics stays on) purges the subject's experiment exposure /
 *     conversion events in both stores; full withdrawal also purges
 *     the subject's remaining analytics events (RC4-08 #35 seam).
 *   - POST /api/analytics/collect dedupes on
 *     `${siteId}:source:${clientEventId}` and stores only a salted
 *     subject hash — never a raw identifier.
 *
 * The legs below map the brief's J35-1..J35-5 onto those seams.
 */
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import { defaultPrivacyPolicy } from '../../src/modules/analytics/contracts'
import {
  analyticsSubjectHash,
  privacyPolicyFromSettings,
  readConsent,
} from '../../src/modules/analytics/privacy'
import { PayloadAnalyticsEventStore } from '../../src/modules/analytics/service'
import {
  getActivePublicExperiment,
  resolvePublicExperimentVariant,
} from '../../src/modules/experiences/public-experiment'
import { createExperiencesRuntimeService } from '../../src/modules/experiences/service'
import { POST as handleConsent } from '../../src/app/(frontend)/api/analytics/consent/route'
import { POST as handleCollect } from '../../src/app/(frontend)/api/analytics/collect/route'

const suffix = randomUUID().slice(0, 8)
const HOST_A = `a-${suffix}.rc416p.test`
const HOST_B = `b-${suffix}.rc416p.test`
const ORIGIN_A = `http://${HOST_A}`
const ORIGIN_B = `http://${HOST_B}`
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)'

let payload: Payload
let siteA = ''
let siteB = ''
let savedOrigins: unknown
let savedPrivacy: unknown
let variantIdsA: string[] = []

async function makeForm(siteId: string, label: string): Promise<string> {
  const definition = (await payload.create({
    collection: 'form-definitions',
    data: {
      site: siteId,
      name: `RC416 form ${label} ${suffix}`,
      title: 'Join',
      template: 'newsletter-signup',
      publicPath: `/forms/rc416-${label}-${suffix}`,
      visibility: 'public',
      settings: { allowedEmbedOrigins: [ORIGIN_A, ORIGIN_B] },
      actions: [{ type: 'create-contact', emailField: 'email', nameField: 'full_name' }],
    },
    overrideAccess: true,
  } as never)) as any
  const snapshot = {
    version: 1,
    locale: 'en',
    consentText: 'I consent.',
    consentRevision: '2026.1',
    fields: [
      {
        key: 'email',
        type: 'email',
        label: 'Email Address',
        required: true,
        validation: { pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' },
      },
      { key: 'full_name', type: 'text', label: 'Full Name', required: false },
      { key: 'consent', type: 'checkbox', label: 'Consent', required: true },
    ],
  }
  const schema = (await payload.create({
    collection: 'form-schemas',
    data: {
      site: siteId,
      form: definition.id,
      version: 1,
      state: 'published',
      locale: 'en',
      consentText: snapshot.consentText,
      consentRevision: snapshot.consentRevision,
      schema: snapshot,
    },
    overrideAccess: true,
  } as never)) as any
  await payload.update({
    collection: 'form-definitions',
    id: definition.id,
    data: { activeSchema: schema.id },
    overrideAccess: true,
  } as never)
  return String(definition.id)
}

async function makeExperiment(siteId: string, label: string): Promise<string[]> {
  const formId = await makeForm(siteId, label)
  const experiment = (await payload.create({
    collection: 'experiments',
    data: {
      site: siteId,
      name: `RC416 experiment ${label} ${suffix}`,
      description: 'RC4-16 personalization deciding journey.',
      state: 'running',
      assignmentSalt: `rc416-salt-${label}-${suffix}`,
      collectionEnabled: true,
      conversionForm: formId,
    },
    overrideAccess: true,
  } as never)) as any
  const ids: string[] = []
  for (const variant of [
    { name: 'Control', isControl: true, registeredComponent: 'publisher.newsletter-cta' },
    { name: 'Treatment', isControl: false, registeredComponent: 'publisher.cta' },
  ]) {
    const doc = (await payload.create({
      collection: 'experiment-variants',
      data: {
        site: siteId,
        experiment: experiment.id,
        name: variant.name,
        isControl: variant.isControl,
        allocation: 50,
        registeredComponent: variant.registeredComponent,
      },
      overrideAccess: true,
    } as never)) as any
    ids.push(String(doc.id))
  }
  return ids
}

async function consentRequest(
  host: string,
  siteId: string,
  choices: Record<string, boolean>,
  cookie?: string,
): Promise<{ res: Response; cookie: string }> {
  const res = await handleConsent(
    new Request(`http://${host}/api/analytics/consent`, {
      method: 'POST',
      headers: {
        host,
        origin: `http://${host}`,
        'content-type': 'application/json',
        'user-agent': UA,
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify({ siteId, choices }),
    }),
  )
  const setCookie = res.headers.get('set-cookie') ?? ''
  return { res, cookie: setCookie.split(';')[0] }
}

async function resolveFor(siteId: string, cookie: string | null) {
  const experiment = await getActivePublicExperiment(payload, siteId)
  expect(experiment.configurationStatus).toBe('configured')
  expect(experiment.state).toBe('running')
  const settings = (await payload.findGlobal({
    slug: 'site-settings',
    overrideAccess: true,
  })) as any
  return resolvePublicExperimentVariant({
    experiment,
    cookieHeader: cookie,
    headers: new Headers({ 'user-agent': UA }),
    secret: loadConfig().payloadSecret,
    privacyPolicy: privacyPolicyFromSettings(settings),
  })
}

function expectNoPii(value: unknown, forbidden: string[]): void {
  const walk = (node: unknown, key = ''): void => {
    expect(key).not.toMatch(/email|display|ip|agent|device|fingerprint|address/i)
    if (typeof node === 'string') {
      for (const secret of forbidden) expect(node).not.toBe(secret)
    } else if (Array.isArray(node)) {
      node.forEach((item) => walk(item))
    } else if (node && typeof node === 'object') {
      Object.entries(node).forEach(([k, v]) => walk(v, k))
    }
  }
  walk(value)
}

beforeAll(async () => {
  payload = await getPayload({ config })
  const mkSite = async (label: string) =>
    (await payload.create({
      collection: 'sites',
      data: {
        name: `RC416P ${label} ${suffix}`,
        slug: `rc416p-${label}-${suffix}`,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
      },
      overrideAccess: true,
    } as never)) as any
  siteA = String((await mkSite('a')).id)
  siteB = String((await mkSite('b')).id)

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
        [siteA]: ORIGIN_A,
        [siteB]: ORIGIN_B,
      },
      privacy: { ...((savedPrivacy as Record<string, unknown>) ?? {}), analyticsEnabled: true },
    },
    overrideAccess: true,
  } as never)

  variantIdsA = await makeExperiment(siteA, 'a')
  await makeExperiment(siteB, 'b')
}, 180_000)

afterAll(async () => {
  await payload
    .updateGlobal({
      slug: 'site-settings',
      data: {
        canonicalOriginsBySite: (savedOrigins as Record<string, string>) ?? {},
        privacy: (savedPrivacy as Record<string, unknown>) ?? {},
      },
      overrideAccess: true,
    } as never)
    .catch(() => undefined)
})

describe('RC4-16 #35 privacy-conscious personalization', () => {
  it('J35-1 deterministic assignment with no PII in the result', async () => {
    const { cookie } = await consentRequest(HOST_A, siteA, {
      analytics: true,
      personalization: true,
    })
    expect(cookie).toContain('renegade-consent=')

    const first = await resolveFor(siteA, cookie)
    const second = await resolveFor(siteA, cookie)
    expect(first.consented).toBe(true)
    expect(first.assignment.isDefault).toBe(false)
    expect(second.assignment.variantId).toBe(first.assignment.variantId)
    expect(second.assignment.dedupeKey).toBe(first.assignment.dedupeKey)
    expect(variantIdsA).toContain(first.assignment.variantId)

    // A different subject lands in one of the defined variants.
    const other = await consentRequest(HOST_A, siteA, {
      analytics: true,
      personalization: true,
    })
    const otherResolution = await resolveFor(siteA, other.cookie)
    expect(otherResolution.consented).toBe(true)
    expect(variantIdsA).toContain(otherResolution.assignment.variantId)

    // No PII anywhere in the resolution: keys are identifier-free and no
    // string value is a raw subject, email or display name. (The public
    // runtime's subject is an opaque consent-subject UUID by design.)
    const member = (await payload.create({
      collection: 'members',
      data: {
        displayName: `RC416 Member ${suffix}`,
        email: `rc416-member-${suffix}@example.test`,
        status: 'active',
      },
      overrideAccess: true,
    } as never)) as any
    expectNoPii(first, [String(member.email), String(member.displayName)])
    expect(JSON.stringify(first)).not.toContain(String(member.email))

    // Member-subject determinism through the runtime service: the same
    // member id resolves identically twice, and the assignment object
    // carries no email/displayName.
    const runtime = createExperiencesRuntimeService(payload)
    const definition = {
      id: `rc416-runtime-${suffix}`,
      siteId: siteA,
      state: 'running' as const,
      assignmentSalt: 'rc416-runtime',
      collectionEnabled: true,
      conditions: [],
      variants: [
        {
          id: 'control',
          allocation: 50,
          isControl: true,
          registeredComponent: 'publisher.newsletter-cta',
        },
        { id: 'treatment', allocation: 50, registeredComponent: 'publisher.cta' },
      ],
    }
    const privacy = {
      analyticsConsent: true,
      personalizationConsent: true,
      capabilityEnabled: true,
    }
    const r1 = runtime.resolve(definition, {
      subject: { kind: 'member', value: String(member.id) },
      privacy,
    })
    const r2 = runtime.resolve(definition, {
      subject: { kind: 'member', value: String(member.id) },
      privacy,
    })
    expect(r1.eligible).toBe(true)
    expect(r2.assignment).toEqual(r1.assignment)
    expect(['control', 'treatment']).toContain(r1.assignment.variantId)
    expectNoPii(r1, [String(member.email), String(member.displayName)])
    expect(JSON.stringify(r1)).not.toContain(String(member.email))
    expect(JSON.stringify(r1)).not.toContain(String(member.displayName))
  }, 120_000)

  it('J35-2 withdrawal → no variant, and experiment history is purged', async () => {
    const { cookie } = await consentRequest(HOST_A, siteA, {
      analytics: true,
      personalization: true,
    })
    const granted = await resolveFor(siteA, cookie)
    expect(granted.consented).toBe(true)
    expect(granted.assignment.isDefault).toBe(false)
    expect(variantIdsA).toContain(granted.assignment.variantId)

    // Seed the subject's persisted history: one ordinary analytics
    // event (via collect) and one experiment exposure (via the
    // canonical event store, keyed by the subject's salted hash).
    const secret = loadConfig().payloadSecret
    const stored = readConsent(cookie, secret)!
    const subjectHash = analyticsSubjectHash(stored, siteA, secret)
    const collect = await handleCollect(
      new Request(`http://${HOST_A}/api/analytics/collect`, {
        method: 'POST',
        headers: {
          host: HOST_A,
          origin: ORIGIN_A,
          cookie,
          'content-type': 'application/json',
          'user-agent': UA,
        },
        body: JSON.stringify({
          id: `rc416-j352-page-${suffix}`,
          siteId: siteA,
          eventType: 'page_view',
          path: '/rc416-personalization',
          occurredAt: new Date().toISOString(),
        }),
      }),
    )
    expect(collect.status).toBe(201)
    const now = new Date().toISOString()
    await new PayloadAnalyticsEventStore(payload).record({
      id: randomUUID(),
      eventType: 'experiment_exposure',
      occurredAt: now,
      receivedAt: now,
      identity: { anonymousId: subjectHash },
      context: { siteId: siteA, sourceEventId: `rc416-j352-exp-${suffix}` },
      consentBasis: 'analytics-consent',
      schemaVersion: 1,
      trusted: false,
      dedupeKey: '',
      properties: { experimentId: 'rc416', variantId: granted.assignment.variantId },
    })
    const countFor = async (eventType?: string) =>
      (
        await payload.find({
          collection: 'analytics-events',
          where: {
            and: [
              { site: { equals: siteA } },
              { anonymousHash: { equals: subjectHash } },
              ...(eventType ? [{ eventType: { equals: eventType } }] : []),
            ],
          },
          limit: 50,
          depth: 0,
          overrideAccess: true,
        } as never)
      ).docs.length
    expect(await countFor('experiment_exposure')).toBe(1)
    expect(await countFor('page_view')).toBe(1)

    // Turn personalization off, analytics stays on (RC4-08 #35 seam):
    // serving stops AND the recorded experiment history is purged,
    // while the subject's other analytics events survive.
    const off = await consentRequest(
      HOST_A,
      siteA,
      { analytics: true, personalization: false },
      cookie,
    )
    expect(off.res.status).toBe(200)
    expect(await countFor('experiment_exposure')).toBe(0)
    expect(await countFor('page_view')).toBe(1)

    const withdrawn = await resolveFor(siteA, off.cookie)
    expect(withdrawn.consented).toBe(false)
    expect(withdrawn.assignment.isDefault).toBe(true)
    expect(withdrawn.assignment.subjectKey).toBe('privacy-default')
    expect(withdrawn.variant.isControl).toBe(true)
    expect(withdrawn.privacyMode).toBe('tracking-off')

    // The runtime service agrees: no personalization consent means the
    // privacy gate returns the control resolution, never a variant.
    const runtime = createExperiencesRuntimeService(payload)
    const gated = runtime.resolve(
      {
        id: `rc416-runtime-${suffix}`,
        siteId: siteA,
        state: 'running',
        assignmentSalt: 'rc416-runtime',
        collectionEnabled: true,
        conditions: [],
        variants: [
          {
            id: 'control',
            allocation: 50,
            isControl: true,
            registeredComponent: 'publisher.newsletter-cta',
          },
          { id: 'treatment', allocation: 50, registeredComponent: 'publisher.cta' },
        ],
      },
      {
        subject: { kind: 'member', value: randomUUID() },
        privacy: {
          analyticsConsent: true,
          personalizationConsent: false,
          capabilityEnabled: true,
        },
      },
    )
    expect(gated.eligible).toBe(false)
    expect(gated.reason).toBe('privacy-control')
    expect(gated.assignment.isDefault).toBe(true)

    // Absence of any consent row/cookie is also a refusal (fail closed):
    // the gate defaults to NOT granted.
    const anonymous = await resolveFor(siteA, null)
    expect(anonymous.consented).toBe(false)
    expect(anonymous.assignment.subjectKey).toBe('privacy-default')
    expect(defaultPrivacyPolicy.analyticsEnabled).toBe(false)
  }, 120_000)

  it('J35-3 re-granting consent restores the identical variant', async () => {
    const first = await consentRequest(HOST_A, siteA, {
      analytics: true,
      personalization: true,
    })
    const before = await resolveFor(siteA, first.cookie)
    expect(before.assignment.isDefault).toBe(false)

    const off = await consentRequest(
      HOST_A,
      siteA,
      { analytics: false, personalization: false, marketing: false },
      first.cookie,
    )
    const withdrawn = await resolveFor(siteA, off.cookie)
    expect(withdrawn.assignment.isDefault).toBe(true)

    // Re-grant with the same consent cookie: the subject is reused, so
    // deterministic bucketing must reproduce the pre-withdrawal variant.
    const regranted = await consentRequest(
      HOST_A,
      siteA,
      { analytics: true, personalization: true },
      off.cookie,
    )
    expect(regranted.res.status).toBe(200)
    const after = await resolveFor(siteA, regranted.cookie)
    expect(after.consented).toBe(true)
    expect(after.assignment.isDefault).toBe(false)
    expect(after.assignment.variantId).toBe(before.assignment.variantId)
    expect(after.assignment.dedupeKey).toBe(before.assignment.dedupeKey)
  }, 120_000)

  it('J35-4 withdrawal on site 1 does not affect site 2', async () => {
    const grantA = await consentRequest(HOST_A, siteA, {
      analytics: true,
      personalization: true,
    })
    const grantB = await consentRequest(HOST_B, siteB, {
      analytics: true,
      personalization: true,
    })
    const beforeB = await resolveFor(siteB, grantB.cookie)
    expect(beforeB.consented).toBe(true)
    expect(beforeB.assignment.isDefault).toBe(false)

    const withdrawA = await consentRequest(
      HOST_A,
      siteA,
      { analytics: false, personalization: false, marketing: false },
      grantA.cookie,
    )
    const afterA = await resolveFor(siteA, withdrawA.cookie)
    expect(afterA.consented).toBe(false)
    expect(afterA.assignment.subjectKey).toBe('privacy-default')

    const afterB = await resolveFor(siteB, grantB.cookie)
    expect(afterB.consented).toBe(true)
    expect(afterB.assignment.isDefault).toBe(false)
    expect(afterB.assignment.variantId).toBe(beforeB.assignment.variantId)
  }, 120_000)

  it('J35-5 analytics dedupe and identifier honesty', async () => {
    const { cookie } = await consentRequest(HOST_A, siteA, {
      analytics: true,
      personalization: true,
    })
    const secret = loadConfig().payloadSecret
    const stored = readConsent(cookie, secret)!
    const eventId = `rc416-j355-${suffix}`
    const post = () =>
      handleCollect(
        new Request(`http://${HOST_A}/api/analytics/collect`, {
          method: 'POST',
          headers: {
            host: HOST_A,
            origin: ORIGIN_A,
            cookie,
            'content-type': 'application/json',
            'user-agent': UA,
          },
          body: JSON.stringify({
            id: eventId,
            siteId: siteA,
            eventType: 'page_view',
            path: '/rc416-honesty',
            occurredAt: new Date().toISOString(),
          }),
        }),
      )
    const first = await post()
    expect(first.status).toBe(201)
    expect((await first.json()).accepted).toBe(true)
    const replay = await post()
    expect(replay.status).toBe(202)
    expect((await replay.json()).deduplicated).toBe(true)

    const rows = await payload.find({
      collection: 'analytics-events',
      where: { dedupeKey: { equals: `${siteA}:source:${eventId}` } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(rows.docs.length).toBe(1)
    const row = rows.docs[0] as any
    // The only subject identifier stored is the salted hash: 64 hex
    // chars, never the raw consent subject, an email or a display name.
    expect(String(row.anonymousHash)).toMatch(/^[a-f0-9]{64}$/)
    expect(String(row.anonymousHash)).toBe(analyticsSubjectHash(stored, siteA, secret))
    const serialized = JSON.stringify(row)
    expect(serialized).not.toContain(stored.subject)
    expect(serialized).not.toMatch(/@example\.test/)
    expect(serialized).not.toContain('RC416')
  }, 120_000)
})
