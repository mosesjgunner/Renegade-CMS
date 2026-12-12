/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SITE-04 CE-01 — competitive reconstruction fixtures, Renegade side.
 *
 * Builds the three mandatory fixtures frozen by CE-00 §5 end-to-end
 * through the customer install path only (preflight gate -> install ->
 * post-install verification), then checks each fixture against its
 * brief using the starter definition itself as the brief's machine-
 * readable form: every declared published page must exist as published
 * content, every declared layout/template/pattern/global must exist,
 * every primary navigation href must resolve to a surface the fixture
 * actually has, and the declared working form must resolve publicly
 * for its own site only.
 *
 * Fixture-specific mandatory legs:
 * - F01 (local home services): the quote-request submission lands as
 *   an owner-visible lead (contact + open follow-up task).
 * - F02 (restaurant): the reservation surface is a REQUEST — its
 *   declared intake actions are only create-contact / create-task,
 *   and a submission produces a lead and a task, never a booking
 *   record in any booking-like collection (no false confirmed
 *   booking, per the CE-00 fixture freeze).
 * - F03 (creative portfolio): the gallery template and the declared
 *   portfolio content land, and the commission form resolves.
 *
 * Competitor-side matched builds are an OWNER LEG (trial accounts)
 * and are NOT RUN here; nothing in this file is a parity claim.
 * Feature classifications from these runs live in the CE-01 evidence
 * (docs/v1/site/evidence/SITE-04-CE-01/FIXTURES.md).
 */
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { audienceDigest } from '../../src/modules/audience/contracts'
import { loadPublicForm } from '../../src/modules/audience/form-runtime'
import { runFormActions, submitPublicForm } from '../../src/modules/audience/service'
import { starterDefinitions } from '../../src/modules/starters/definitions'
import { installStarter, preflightStarterInstall } from '../../src/modules/starters/service'
import type { StarterId } from '../../src/modules/starters/contracts'

let payload: Payload
const suffix = randomUUID().slice(0, 8)

const FIXTURES: Array<{ fixture: string; starterId: StarterId }> = [
  { fixture: 'F01', starterId: 'local-services' },
  { fixture: 'F02', starterId: 'restaurant-cafe' },
  { fixture: 'F03', starterId: 'creator-portfolio' },
]

const makeFreshSite = async (label: string) => {
  const site = (await payload.create({
    collection: 'sites',
    data: {
      name: `CE01 ${label} ${suffix}`,
      slug: `ce01-${label}-${suffix}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
    },
    overrideAccess: true,
  } as never)) as Record<string, any>
  return String(site.id)
}

const findForSite = async (collection: string, siteId: string, where: Record<string, unknown>) =>
  (
    await payload.find({
      collection: collection as never,
      where: { and: [{ site: { equals: siteId } }, where] } as never,
      limit: 100,
      pagination: false,
      overrideAccess: true,
    } as never)
  ).docs as any[]

const valuesFor = (snapshot: any, email: string) => {
  const values: Record<string, unknown> = {}
  for (const field of snapshot.fields ?? []) {
    if (field.type === 'email') values[field.key] = email
    else if (field.type === 'checkbox') values[field.key] = true
    else if (field.type === 'select')
      values[field.key] = field.options?.[0]?.value ?? field.options?.[0] ?? 'General enquiry'
    else if (field.type === 'number') values[field.key] = 2
    else if (field.type === 'date') values[field.key] = '2027-02-14'
    else if (field.type === 'datetime') values[field.key] = '2027-02-14T18:30:00.000Z'
    else if (field.type === 'time') values[field.key] = '18:30'
    else values[field.key] = `CE-01 fixture ${field.key}`
  }
  return values
}

describe('SITE-04 CE-01 — fixture builds (Renegade side)', () => {
  beforeAll(async () => {
    payload = await getPayload({ config })
  }, 180_000)

  afterAll(async () => {
    await payload.db.destroy?.().catch(() => undefined)
  })

  for (const { fixture, starterId } of FIXTURES) {
    it(`${fixture} (${starterId}) builds through the gate and matches its brief`, async () => {
      const definition = starterDefinitions[starterId]
      expect(definition).toBeDefined()
      const siteId = await makeFreshSite(`${fixture}-${starterId}`)

      const preflight = await preflightStarterInstall(payload, { siteId, starterId })
      expect(preflight.verdict).not.toBe('refused')

      const result = await installStarter(payload, { siteId, starterId })
      expect(result.success).toBe(true)
      expect(result.verification?.verified).toBe(true)
      expect(result.verification?.checks.filter((check) => !check.ok) ?? []).toEqual([])

      // Brief: every declared published page exists as content.
      for (const page of definition.pages.filter((entry) => entry.status === 'published')) {
        const docs = await findForSite('content', siteId, { slug: { equals: page.slug } })
        expect(docs.length, `${fixture} missing published page ${page.slug}`).toBeGreaterThan(0)
      }

      // Brief: every declared layout surface exists by name.
      const declaredLayouts = [
        ...definition.layouts,
        ...definition.templates,
        ...definition.patterns,
        ...definition.globals,
      ]
      for (const layout of declaredLayouts) {
        const docs = await findForSite('page-layouts', siteId, {
          name: { equals: layout.name },
        })
        expect(docs.length, `${fixture} missing layout ${layout.name}`).toBeGreaterThan(0)
      }

      // Brief: primary navigation never points at a surface the
      // fixture does not have (declared layout paths, page paths,
      // form paths, and the articles archive route).
      const surfaces = new Set<string>(['/articles'])
      for (const layout of declaredLayouts) surfaces.add(layout.path)
      for (const page of definition.pages) surfaces.add(page.canonicalPath)
      for (const form of definition.forms ?? []) surfaces.add(form.publicPath)
      for (const item of definition.navigation.primary) {
        expect(
          surfaces.has(item.href),
          `${fixture} nav "${item.label}" -> ${item.href} resolves to no installed surface`,
        ).toBe(true)
      }

      // Brief: the declared working form resolves for its own site
      // only (the fixture's primary CTA path).
      const formDef = (definition.forms ?? [])[0]
      expect(formDef, `${fixture} declares no working form`).toBeDefined()
      const forms = await findForSite('form-definitions', siteId, {
        name: { equals: formDef!.name },
      })
      expect(forms).toHaveLength(1)
      const loaded = await loadPublicForm(payload, String(forms[0].id), siteId)
      expect(loaded).not.toBeNull()
      expect(await loadPublicForm(payload, String(forms[0].id), 'another-site')).toBeNull()
    }, 300_000)
  }

  it('F01 mandatory leg: quote submission lands as an owner-visible lead', async () => {
    const siteId = await makeFreshSite('f01-lead')
    const result = await installStarter(payload, { siteId, starterId: 'local-services' })
    expect(result.success).toBe(true)
    const forms = await findForSite('form-definitions', siteId, {
      name: { equals: 'Quote Request' },
    })
    const loaded = await loadPublicForm(payload, String(forms[0].id), siteId)
    const email = `ce01-f01-${suffix}@example.test`
    const submitted = await submitPublicForm(payload, {
      formId: forms[0].id,
      schema: loaded!.snapshot,
      values: valuesFor(loaded!.snapshot, email),
      siteId,
      ipDigest: audienceDigest('127.0.0.1'),
      idempotencyKey: `ce01-f01-${suffix}`,
    })
    expect(submitted.errors).toBeUndefined()
    const states = await runFormActions(payload, {
      submission: submitted.submission,
      form: loaded!.form as never,
      schema: loaded!.snapshot as never,
    })
    expect(states.every((state) => state.status === 'completed')).toBe(true)
    const contacts = await findForSite('contacts', siteId, {})
    expect(contacts.some((doc) => doc.email === email && doc.status === 'lead')).toBe(true)
    const tasks = (
      await payload.find({
        collection: 'workflow-items',
        where: { type: { equals: 'form-intake' } },
        limit: 100,
        overrideAccess: true,
      } as never)
    ).docs as any[]
    const task = tasks.find((doc) =>
      (doc.sourceReferences ?? []).some(
        (ref: any) => ref.collection === 'form-submissions' && ref.id === submitted.submission.id,
      ),
    )
    expect(task?.status).toBe('open')
  }, 300_000)

  it('F02 honesty leg: reservation is a request — no confirmed booking exists', async () => {
    const definition = starterDefinitions['restaurant-cafe']
    const formDef = (definition.forms ?? [])[0]
    // The declared intake surface can only record a lead and a task.
    expect(formDef.actions.map((action) => action.type).sort()).toEqual([
      'create-contact',
      'create-task',
    ])

    const siteId = await makeFreshSite('f02-request')
    const result = await installStarter(payload, { siteId, starterId: 'restaurant-cafe' })
    expect(result.success).toBe(true)
    const forms = await findForSite('form-definitions', siteId, {
      name: { equals: formDef.name },
    })
    const loaded = await loadPublicForm(payload, String(forms[0].id), siteId)
    const email = `ce01-f02-${suffix}@example.test`
    const submitted = await submitPublicForm(payload, {
      formId: forms[0].id,
      schema: loaded!.snapshot,
      values: valuesFor(loaded!.snapshot, email),
      siteId,
      ipDigest: audienceDigest('127.0.0.1'),
      idempotencyKey: `ce01-f02-${suffix}`,
    })
    expect(submitted.errors).toBeUndefined()
    const states = await runFormActions(payload, {
      submission: submitted.submission,
      form: loaded!.form as never,
      schema: loaded!.snapshot as never,
    })
    expect(states.every((state) => state.status === 'completed')).toBe(true)

    // A request was recorded (contact + the "confirm with the guest"
    // follow-up task) — and no booking-like record exists anywhere.
    const contacts = await findForSite('contacts', siteId, {})
    expect(contacts.some((doc) => doc.email === email)).toBe(true)
    const bookingCollections = Object.keys(payload.collections ?? {}).filter((name) =>
      /booking|reservation/i.test(name),
    )
    for (const collection of bookingCollections) {
      const count = await payload.count({
        collection: collection as never,
        where: { site: { equals: siteId } } as never,
        overrideAccess: true,
      } as never)
      expect(count.totalDocs, `${collection} must hold no F02 records`).toBe(0)
    }
  }, 300_000)
})
