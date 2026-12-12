/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SITE-02 PX-10 — goal funnels over the real store, end to end.
 *
 * The CX-00 §5 fixture for PX-10, at the level this repo's harness
 * runs it: a visitor grants analytics consent through the real
 * consent route; a page view and a popup overlay open arrive through
 * the real collect route (the PX-10 event stream — same consent
 * gating as every client observation, dedupe on replay, refusal
 * without consent); a form submission lands through the canonical
 * audience path and its trusted outcome is recorded by
 * `recordBrowserOutcome`; an owner-defined goal in the existing
 * `analytics-goals` store then evaluates over the operator report's
 * verified event set into an ordered funnel with accurate
 * denominators. An invalid goal definition is refused at write time,
 * and withdrawing consent empties the funnel — withdrawn traffic is
 * unknown, never attributed. Browser journeys are NOT RUN (no
 * harness); see the PX-10 RESULT.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { POST as handleCollect } from '../../src/app/(frontend)/api/analytics/collect/route'
import { POST as handleConsent } from '../../src/app/(frontend)/api/analytics/consent/route'
import { recordBrowserOutcome } from '../../src/modules/analytics/browser-events'
import { loadGoalFunnels } from '../../src/modules/analytics/funnels'
import { audienceDigest, type FormSchemaSnapshot } from '../../src/modules/audience/contracts'
import { loadPublicForm } from '../../src/modules/audience/form-runtime'
import { submitPublicForm } from '../../src/modules/audience/service'

const suffix = randomUUID().slice(0, 8)
const HOST = `px10-${suffix}.test`
const ORIGIN = `http://${HOST}`
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)'

describe('SITE-02 PX-10 — goal funnels (collect stream -> canonical outcome -> goal evaluation)', () => {
  let payload: Payload
  let siteId: string
  let consentCookie: string
  let savedOrigins: unknown
  let savedPrivacy: unknown

  const snapshot: FormSchemaSnapshot = {
    version: 1,
    locale: 'en',
    consentText: 'I agree to be contacted about my enquiry.',
    consentRevision: '2026.1',
    fields: [
      { key: 'name', type: 'text', label: 'Your name', required: true },
      { key: 'email', type: 'email', label: 'Email', required: true },
      { key: 'consent', type: 'checkbox', label: 'Consent', required: true },
    ],
  } as FormSchemaSnapshot

  const consentRequest = (choices: Record<string, boolean>, cookie?: string) =>
    handleConsent(
      new Request(`http://${HOST}/api/analytics/consent`, {
        method: 'POST',
        headers: {
          host: HOST,
          origin: ORIGIN,
          'content-type': 'application/json',
          'user-agent': UA,
          ...(cookie ? { cookie } : {}),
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
        body: JSON.stringify({ siteId, path: '/px10-landing', ...body }),
      }),
    )

  const eventsOf = async (eventType: string) =>
    (
      await payload.find({
        collection: 'analytics-events',
        where: {
          and: [{ site: { equals: siteId } }, { eventType: { equals: eventType } }],
        },
        limit: 100,
        depth: 0,
        overrideAccess: true,
      } as never)
    ).docs as any[]

  beforeAll(async () => {
    payload = await getPayload({ config })
    const site = (await payload.create({
      collection: 'sites',
      data: {
        name: `PX-10 ${suffix}`,
        slug: `px10-${suffix}`,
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

    const grant = await consentRequest({
      necessary: true,
      analytics: true,
      personalization: false,
      marketing: false,
    })
    expect(grant.status).toBe(200)
    consentCookie = (grant.headers.get('set-cookie') ?? '').split(';')[0]
    expect(consentCookie).toContain('renegade-consent=')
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

  it('refuses overlay events without consent and with a malformed content id', async () => {
    const noConsent = await collectRequest({
      id: randomUUID(),
      eventType: 'overlay_open',
      contentId: 'popup-1',
      occurredAt: new Date().toISOString(),
    })
    expect(noConsent.status).toBe(202)
    expect(((await noConsent.json()) as any).reason).toBe('consent-required')
    const malformed = await collectRequest(
      {
        id: randomUUID(),
        eventType: 'overlay_open',
        contentId: 'bad id!',
        occurredAt: new Date().toISOString(),
      },
      consentCookie,
    )
    expect(malformed.status).toBe(400)
    expect(await eventsOf('overlay_open')).toHaveLength(0)
  })

  it('records page view and overlay open through the collect route, deduped on replay', async () => {
    const view = await collectRequest(
      { id: randomUUID(), eventType: 'page_view', occurredAt: new Date().toISOString() },
      consentCookie,
    )
    expect(view.status).toBe(201)
    const openId = randomUUID()
    const open = await collectRequest(
      {
        id: openId,
        eventType: 'overlay_open',
        contentId: 'popup-1',
        occurredAt: new Date().toISOString(),
      },
      consentCookie,
    )
    expect(open.status).toBe(201)
    const replay = await collectRequest(
      {
        id: openId,
        eventType: 'overlay_open',
        contentId: 'popup-1',
        occurredAt: new Date().toISOString(),
      },
      consentCookie,
    )
    expect(replay.status).toBe(202)
    expect(((await replay.json()) as any).deduplicated).toBe(true)
    const opens = await eventsOf('overlay_open')
    expect(opens).toHaveLength(1)
    expect(opens[0].trusted).toBe(false)
    expect((opens[0].context as any).contentId).toBe('popup-1')
    expect(opens[0].consentBasis).toBe('analytics-consent')
  })

  it('evaluates the owner goal over the verified canonical submission — and empties on withdrawal', async () => {
    // The canonical leg: a real form, a real submission, and the
    // trusted outcome recorded the way the forms route records it.
    const formDef = (await payload.create({
      collection: 'form-definitions',
      data: {
        site: siteId,
        name: `PX-10 Lead ${suffix}`,
        title: 'Talk to us',
        template: 'contact',
        publicPath: `/forms/px10-${suffix}`,
        visibility: 'public',
        settings: { allowedEmbedOrigins: [ORIGIN] },
        actions: [{ type: 'create-contact', emailField: 'email', nameField: 'name' }],
      },
      overrideAccess: true,
    } as never)) as any
    const formSchema = (await payload.create({
      collection: 'form-schemas',
      data: {
        site: siteId,
        form: formDef.id,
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
      id: formDef.id,
      data: { activeSchema: formSchema.id },
      overrideAccess: true,
    } as never)
    const loaded = await loadPublicForm(payload, String(formDef.id), siteId)
    const submitted = await submitPublicForm(payload, {
      formId: String(formDef.id),
      schema: loaded!.snapshot,
      values: { name: 'Pat Lead', email: `px10-${suffix}@example.test`, consent: true },
      siteId,
      ipDigest: audienceDigest(`px10:${suffix}`),
      idempotencyKey: `px10-${suffix}-key`,
    })
    expect(submitted.errors).toBeUndefined()
    const outcomeRequest = new Request(`http://${HOST}/api/forms/${formDef.id}`, {
      method: 'POST',
      headers: { host: HOST, cookie: consentCookie, 'user-agent': UA },
    })
    await recordBrowserOutcome(payload, outcomeRequest, siteId, {
      id: String(submitted.submission.id),
      eventType: 'form_submit',
      collection: 'form-submissions',
    })
    const submits = await eventsOf('form_submit')
    expect(submits).toHaveLength(1)
    expect(submits[0].trusted).toBe(true)

    // The owner-defined goal, in the existing store.
    await payload.create({
      collection: 'analytics-goals',
      data: {
        site: siteId,
        key: 'overlay-to-lead',
        name: 'Overlay to lead',
        eventTypes: [
          'page_view',
          { eventType: 'overlay_open', contentId: 'popup-1' },
          'form_submit',
        ],
        definition: 'View, open the popup, submit the form.',
        enabled: true,
      },
      overrideAccess: true,
    } as never)
    // A malformed definition is refused at write time, not silently stored.
    await expect(
      payload.create({
        collection: 'analytics-goals',
        data: {
          site: siteId,
          key: 'broken-goal',
          name: 'Broken',
          eventTypes: ['page_view', 'teleport'],
          definition: 'Never fires.',
          enabled: true,
        },
        overrideAccess: true,
      } as never),
    ).rejects.toThrow()

    const window = {
      start: new Date(Date.now() - 3_600_000).toISOString(),
      end: new Date(Date.now() + 3_600_000).toISOString(),
    }
    const report = await loadGoalFunnels(payload, siteId, window)
    expect(report.invalid).toEqual([])
    expect(report.definitions.map((goal) => goal.key)).toEqual(['overlay-to-lead'])
    expect(report.presets.map((preset) => preset.key)).toContain('product-purchase')
    const funnel = report.funnels.find((entry) => entry.key === 'overlay-to-lead')
    expect(funnel).toBeDefined()
    expect(funnel!.steps.map((step) => step.reachedSubjects)).toEqual([1, 1, 1])
    expect(funnel!.steps[1].denominator).toBe(1)
    expect(funnel!.steps[2].denominator).toBe(1)
    expect(funnel!.steps[2].canonical).toBe(true)
    expect(funnel!.completionRate).toBe('100.0')

    // Withdrawal: the same subject's journey leaves the report.
    const withdraw = await consentRequest(
      { necessary: true, analytics: false, personalization: false, marketing: false },
      consentCookie,
    )
    expect(withdraw.status).toBe(200)
    const after = await loadGoalFunnels(payload, siteId, window)
    const emptied = after.funnels.find((entry) => entry.key === 'overlay-to-lead')
    expect(emptied!.entrants).toBe(0)
    expect(emptied!.completions).toBe(0)
  })
})
