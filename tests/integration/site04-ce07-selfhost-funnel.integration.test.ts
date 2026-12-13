/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SITE-04 CE-07 — commercial funnel acceptance, SELF-HOST half.
 *
 * The funnel an owner actually walks, assembled end-to-end on one
 * fresh site at the service layer (the CE-04 precedent: same
 * machinery the HTTP routes wrap; the production-server/browser
 * rendering of the acquisition page itself is NOT RUN here and is
 * labeled as such in the CE-07 evidence):
 *
 *   discovery (the kit is in the one catalog model, with its
 *   declared form and honest copy) -> guided setup observes an
 *   empty site -> template selection installs through the PX-11
 *   gate -> guided facts advance (published home, public form) ->
 *   a visitor arrives (consent-gated collect: page view) -> a
 *   genuine synthetic inquiry (the installed quote form submits,
 *   intake actions record the lead) -> the trusted outcome is
 *   recorded the way the forms route records it -> PX-10's goal
 *   engine reconciles the whole funnel [1, 1, 1] over canonical
 *   steps only.
 *
 * The HOSTED half (provisioned instance, domain/TLS handoff) is
 * BLOCKED on the owner's hosting authorization and is not faked
 * here; a GO for CE-07 can only ever cover the half that ran.
 */
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { POST as handleCollect } from '../../src/app/(frontend)/api/analytics/collect/route'
import { POST as handleConsent } from '../../src/app/(frontend)/api/analytics/consent/route'
import { recordBrowserOutcome } from '../../src/modules/analytics/browser-events'
import { loadGoalFunnels } from '../../src/modules/analytics/funnels'
import { audienceDigest } from '../../src/modules/audience/contracts'
import { loadPublicForm } from '../../src/modules/audience/form-runtime'
import { runFormActions, submitPublicForm } from '../../src/modules/audience/service'
import { buildSiteGuidance, gatherGuidedSiteFacts } from '../../src/modules/guided/service'
import { starterDefinitions } from '../../src/modules/starters/definitions'
import { getStarterStatus, installStarter } from '../../src/modules/starters/service'

let payload: Payload
const suffix = randomUUID().slice(0, 8)
const HOST = `ce07-${suffix}.test`
const ORIGIN = `http://${HOST}`
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)'

describe('SITE-04 CE-07 — self-host funnel (discovery -> inquiry -> reconciled goal)', () => {
  let siteId: string
  let consentCookie: string
  let savedOrigins: unknown
  let savedPrivacy: unknown

  const consentRequest = (choices: Record<string, boolean>) =>
    handleConsent(
      new Request(`http://${HOST}/api/analytics/consent`, {
        method: 'POST',
        headers: {
          host: HOST,
          origin: ORIGIN,
          'content-type': 'application/json',
          'user-agent': UA,
        },
        body: JSON.stringify({ siteId, choices }),
      }),
    )

  const collectRequest = (body: Record<string, unknown>, cookie?: string) =>
    handleCollect(
      new Request(`http://${HOST}/api/analytics/collect`, {
        method: 'POST',
        headers: {
          host: HOST,
          origin: ORIGIN,
          'content-type': 'application/json',
          'user-agent': UA,
          ...(cookie ? { cookie } : {}),
        },
        body: JSON.stringify({ siteId, path: '/', ...body }),
      }),
    )

  beforeAll(async () => {
    payload = await getPayload({ config })
    const site = (await payload.create({
      collection: 'sites',
      data: {
        name: `CE07 Funnel ${suffix}`,
        slug: `ce07-funnel-${suffix}`,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
      },
      overrideAccess: true,
    } as never)) as any
    siteId = String(site.id)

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
        },
        privacy: { ...((savedPrivacy as Record<string, unknown>) ?? {}), analyticsEnabled: true },
      },
      overrideAccess: true,
    } as never)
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
    await payload.db.destroy?.().catch(() => undefined)
  })

  it('walks the whole self-host funnel and reconciles it', async () => {
    // Discovery: the kit is in the one catalog model, carrying its
    // working form — the funnel's entry promise.
    const kit = starterDefinitions['local-services']
    expect(kit).toBeDefined()
    expect((kit.forms ?? []).map((form) => form.name)).toContain('Quote Request')

    // Guided setup on the empty site: nothing observed yet, and the
    // guidance's promoted next step is not a completion claim.
    const emptyFacts = await gatherGuidedSiteFacts(payload, {
      site: { id: siteId, name: `CE07 Funnel ${suffix}`, visibility: 'public' },
      publicOrigin: ORIGIN,
      starterStatus: await getStarterStatus(payload, siteId),
      examples: null,
    })
    expect(emptyFacts.hasPublishedHome).toBe(false)
    expect(emptyFacts.hasPublicForm).toBe(false)

    // Template selection: install through the PX-11 gate.
    const installed = await installStarter(payload, { siteId, starterId: 'local-services' })
    expect(installed.success).toBe(true)
    expect(installed.verification?.verified).toBe(true)

    // Guided facts advance from observed records only.
    const facts = await gatherGuidedSiteFacts(payload, {
      site: { id: siteId, name: `CE07 Funnel ${suffix}`, visibility: 'public' },
      publicOrigin: ORIGIN,
      starterStatus: await getStarterStatus(payload, siteId),
      examples: null,
    })
    expect(facts.hasPublishedHome).toBe(true)
    expect(facts.hasPublicForm).toBe(true)
    const guidance = buildSiteGuidance({
      facts,
      role: 'owner',
      ownerEmail: 'owner@example.org',
      generatedAt: new Date().toISOString(),
    })
    const byId = new Map(guidance.checklist.map((item) => [item.id, item]))
    expect(byId.get('publish-home')?.state).toBe('done')
    expect(byId.get('contact')?.state).toBe('done')

    // The visitor arrives: consent first, then the page view is
    // recorded through the real collect route.
    const grant = await consentRequest({
      necessary: true,
      analytics: true,
      personalization: false,
      marketing: false,
    })
    expect(grant.status).toBe(200)
    consentCookie = (grant.headers.get('set-cookie') ?? '').split(';')[0]
    expect(consentCookie).toContain('renegade-consent=')
    const view = await collectRequest(
      { id: randomUUID(), eventType: 'page_view', occurredAt: new Date().toISOString() },
      consentCookie,
    )
    expect(view.status).toBe(201)

    // The genuine synthetic inquiry: the installed quote form
    // submits and its intake actions record the lead.
    const forms = await payload.find({
      collection: 'form-definitions',
      where: { and: [{ site: { equals: siteId } }, { name: { equals: 'Quote Request' } }] },
      limit: 1,
      overrideAccess: true,
    } as never)
    const formDef = forms.docs[0] as any
    const loaded = await loadPublicForm(payload, String(formDef.id), siteId)
    expect(loaded).not.toBeNull()
    const email = `ce07-visitor-${suffix}@example.test`
    const submitted = await submitPublicForm(payload, {
      formId: formDef.id,
      schema: loaded!.snapshot,
      values: {
        name: 'Robin Homeowner',
        email,
        service: 'Bathroom remodel',
        details: 'CE-07 synthetic inquiry: honest scope, honest budget.',
        consent: true,
      },
      siteId,
      ipDigest: audienceDigest('127.0.0.1'),
      idempotencyKey: `ce07-${suffix}`,
    })
    expect(submitted.errors).toBeUndefined()
    const states = await runFormActions(payload, {
      submission: submitted.submission,
      form: loaded!.form as never,
      schema: loaded!.snapshot as never,
    })
    expect(states.every((state) => state.status === 'completed')).toBe(true)
    const contacts = await payload.find({
      collection: 'contacts',
      where: { site: { equals: siteId } },
      limit: 10,
      overrideAccess: true,
    } as never)
    expect(
      (contacts.docs as any[]).some((doc) => doc.email === email && doc.status === 'lead'),
    ).toBe(true)

    // The trusted outcome, recorded the way the forms route records
    // it — the only leg the goal engine counts as canonical.
    const outcomeRequest = new Request(`http://${HOST}/api/forms/${formDef.id}`, {
      method: 'POST',
      headers: { host: HOST, cookie: consentCookie, 'user-agent': UA },
    })
    await recordBrowserOutcome(payload, outcomeRequest, siteId, {
      id: String(submitted.submission.id),
      eventType: 'form_submit',
      collection: 'form-submissions',
    })

    // Reconciliation: the owner's goal over the walked funnel.
    await payload.create({
      collection: 'analytics-goals',
      data: {
        site: siteId,
        key: 'visit-to-inquiry',
        name: 'Visit to inquiry',
        eventTypes: ['page_view', 'form_submit'],
        definition: 'Land on the site, then send a genuine inquiry.',
        enabled: true,
      },
      overrideAccess: true,
    } as never)
    const window = {
      start: new Date(Date.now() - 3_600_000).toISOString(),
      end: new Date(Date.now() + 3_600_000).toISOString(),
    }
    const report = await loadGoalFunnels(payload, siteId, window)
    expect(report.invalid).toEqual([])
    const funnel = report.funnels.find((entry) => entry.key === 'visit-to-inquiry')
    expect(funnel).toBeDefined()
    expect(funnel!.steps.map((step) => step.reachedSubjects)).toEqual([1, 1])
    expect(funnel!.steps[1].canonical).toBe(true)
  }, 600_000)
})
