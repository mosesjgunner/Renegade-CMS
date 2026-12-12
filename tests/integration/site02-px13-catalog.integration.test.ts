/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { audienceDigest } from '../../src/modules/audience/contracts'
import { loadPublicForm } from '../../src/modules/audience/form-runtime'
import { runFormActions, submitPublicForm } from '../../src/modules/audience/service'
import { getModuleBoundaryRecords } from '../../src/modules/module-registry'
import { getRecipeRun } from '../../src/modules/operations/recipe-execution'
import {
  deriveInstallProfile,
  installStarter,
  preflightStarterInstall,
} from '../../src/modules/starters/service'
import type { StarterId } from '../../src/modules/starters/contracts'
import type { InstallProfile } from '../../src/modules/starters/preflight'

/**
 * SITE-02 PX-13 — flagship catalog, proven against the real install
 * machinery on the all-modules harness:
 *
 * 1. Every one of the 12 kits installs ONLY through the
 *    preflight/install gate and returns a post-install verification
 *    report with verified === true (which includes the PX-13 form
 *    checks for the kits that ship working forms).
 * 2. The local-services lead journey end to end: the installed
 *    quote form resolves for its own site only, a visitor
 *    submission lands, and the intake actions create the contact
 *    and the follow-up task.
 * 3. A commerce-required kit is REFUSED under a module-off profile
 *    before any write: the site stays byte-identical and no recipe
 *    run exists.
 */

let payload: Payload
const suffix = randomUUID().slice(0, 8)

const KIT_IDS: StarterId[] = [
  'local-services',
  'restaurant-cafe',
  'agency-consulting',
  'creator-portfolio',
  'podcast-media',
  'magazine',
  'retail-storefront',
  'professional-practice',
  'nonprofit',
  'membership-community',
  'events-venue',
  'saas-launch',
]

const makeFreshSite = async (label: string) => {
  const site = (await payload.create({
    collection: 'sites',
    data: {
      name: `PX13 ${label} ${suffix}`,
      slug: `px13-${label}-${suffix}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
    },
    overrideAccess: true,
  } as never)) as Record<string, any>
  return String(site.id)
}

const countFor = async (collection: string, siteId: string) =>
  (
    await payload.count({
      collection,
      where: { site: { equals: siteId } },
      overrideAccess: true,
    } as never)
  ).totalDocs

const withoutCommerce = async (siteId: string): Promise<InstallProfile> => {
  const derived = await deriveInstallProfile(payload, siteId)
  const commerceCollections: readonly string[] = getModuleBoundaryRecords().commerce.collections
  return {
    ...derived,
    registeredCollections: derived.registeredCollections.filter(
      (slug) => !commerceCollections.includes(slug),
    ),
  }
}

beforeAll(async () => {
  payload = await getPayload({ config })
}, 120_000)

afterAll(async () => {
  if (payload) await payload.destroy()
})

describe('PX-13 flagship catalog installs', () => {
  for (const starterId of KIT_IDS) {
    it(`installs ${starterId} through the gate with verification`, async () => {
      const siteId = await makeFreshSite(starterId)
      const preflight = await preflightStarterInstall(payload, { siteId, starterId })
      expect(preflight.verdict).not.toBe('refused')

      const result = await installStarter(payload, { siteId, starterId })
      expect(result.success).toBe(true)
      expect(result.verification?.verified).toBe(true)
      const failed = result.verification?.checks.filter((check) => !check.ok) ?? []
      expect(failed).toEqual([])
      expect(await countFor('page-layouts', siteId)).toBeGreaterThan(8)
      expect(await countFor('content', siteId)).toBeGreaterThan(3)
    }, 300_000)
  }

  it('runs the local-services lead journey: installed form -> submission -> contact + task', async () => {
    const siteId = await makeFreshSite('lead')
    const result = await installStarter(payload, { siteId, starterId: 'local-services' })
    expect(result.success).toBe(true)

    const forms = await payload.find({
      collection: 'form-definitions',
      where: { and: [{ site: { equals: siteId } }, { name: { equals: 'Quote Request' } }] },
      limit: 1,
      overrideAccess: true,
    } as never)
    const formDef = forms.docs[0] as any
    expect(formDef).toBeDefined()
    // The declared path, or its site-suffixed disambiguation when an
    // earlier install on another site already owns the declared one
    // (the publicPath unique index is global by design).
    expect(String(formDef.publicPath)).toMatch(/^\/forms\/quote-request(-[0-9a-f]{8})?$/)

    const loaded = await loadPublicForm(payload, String(formDef.id), siteId)
    expect(loaded).not.toBeNull()
    expect(await loadPublicForm(payload, String(formDef.id), 'another-site')).toBeNull()

    const email = `lead-${suffix}@example.test`
    const submitted = await submitPublicForm(payload, {
      formId: formDef.id,
      schema: loaded!.snapshot,
      values: {
        name: 'Pat Homeowner',
        email,
        service: 'Kitchen remodel',
        details: 'Cabinets from 1978, one wall to move, honest budget.',
        consent: true,
      },
      siteId,
      ipDigest: audienceDigest('127.0.0.1'),
      idempotencyKey: `px13-lead-${suffix}`,
    })
    expect(submitted.errors).toBeUndefined()
    expect(submitted.submission).toBeDefined()

    const states = await runFormActions(payload, {
      submission: submitted.submission,
      form: loaded!.form as never,
      schema: loaded!.snapshot as never,
    })
    expect(states).toHaveLength(2)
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

    const tasks = await payload.find({
      collection: 'workflow-items',
      where: { type: { equals: 'form-intake' } },
      limit: 50,
      overrideAccess: true,
    } as never)
    const task = (tasks.docs as any[]).find((doc) =>
      (doc.sourceReferences ?? []).some(
        (ref: any) => ref.collection === 'form-submissions' && ref.id === submitted.submission.id,
      ),
    )
    expect(task).toBeDefined()
    expect(task.status).toBe('open')
  }, 300_000)

  it('refuses the commerce-required retail kit under a module-off profile, site byte-identical', async () => {
    const siteId = await makeFreshSite('refused')
    const before = await payload.findByID({
      collection: 'sites',
      id: siteId,
      depth: 0,
      overrideAccess: true,
    } as never)
    const countsBefore = {
      content: await countFor('content', siteId),
      layouts: await countFor('page-layouts', siteId),
      products: await countFor('products', siteId),
    }

    const profile = await withoutCommerce(siteId)
    const preflight = await preflightStarterInstall(payload, {
      siteId,
      starterId: 'retail-storefront',
      profile,
    })
    expect(preflight.verdict).toBe('refused')

    await expect(
      installStarter(payload, { siteId, starterId: 'retail-storefront', profile }),
    ).rejects.toThrow(/cannot be installed on this install yet/)

    const after = await payload.findByID({
      collection: 'sites',
      id: siteId,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
    expect({
      content: await countFor('content', siteId),
      layouts: await countFor('page-layouts', siteId),
      products: await countFor('products', siteId),
    }).toEqual(countsBefore)
    const run = await getRecipeRun(payload, siteId, 'retail-storefront', '1.0.0')
    expect(run).toBeNull()
  }, 180_000)
})
