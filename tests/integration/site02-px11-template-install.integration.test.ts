/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { getModuleBoundaryRecords } from '../../src/modules/module-registry'
import { getRecipeRun } from '../../src/modules/operations/recipe-execution'
import {
  deriveInstallProfile,
  getStarterStatus,
  installStarter,
  planStarterInstallWithPreflight,
  preflightStarterInstall,
} from '../../src/modules/starters/service'
import { verifyStarterInstall } from '../../src/modules/starters/verification'
import type { InstallProfile } from '../../src/modules/starters/preflight'

/**
 * SITE-02 PX-11 — template capability preflight and install, proven
 * against the real install machinery:
 *
 * 1. A floor starter installs through the new gate and returns a
 *    post-install verification report that re-rendered every layout;
 *    the recipe journal records the preflight and verify steps.
 * 2. The commerce starter installs fully (products + donation
 *    campaign present, verified) on this all-modules harness.
 * 3. A module-off profile REFUSES the commerce starter before any
 *    write: the site stays byte-identical and no recipe run exists.
 * 4. The pre-existing non-empty refusal still aborts with the
 *    collision plan and leaves the site's own record untouched.
 * 5. Module-off recovery: after a successful install, verification
 *    against a profile whose Commerce module is off fails with the
 *    recovery next action — the content itself is untouched.
 */

let payload: Payload
const suffix = randomUUID().slice(0, 8)

const makeFreshSite = async (label: string) => {
  const site = (await payload.create({
    collection: 'sites',
    data: {
      name: `PX11 ${label} ${suffix}`,
      slug: `px11-${label}-${suffix}`,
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

const rowCounts = async (siteId: string) => ({
  content: await countFor('content', siteId),
  layouts: await countFor('page-layouts', siteId),
  media: await countFor('media-assets', siteId),
  products: await countFor('products', siteId),
})

/** The derived profile of this harness with the Commerce module removed. */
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

describe('PX-11 preflight and install', () => {
  it('installs the floor starter through the gate, with verification and journal steps', async () => {
    const siteId = await makeFreshSite('floor')
    const preflight = await preflightStarterInstall(payload, {
      siteId,
      starterId: 'publication-community',
    })
    expect(preflight.verdict).toBe('ready')

    const result = await installStarter(payload, {
      siteId,
      starterId: 'publication-community',
    })
    expect(result.success).toBe(true)
    expect(result.verification?.verified).toBe(true)
    const renderCheck = result.verification?.checks.find((check) => check.id === 'render-layouts')
    expect(renderCheck?.ok).toBe(true)

    const run = await getRecipeRun(payload, siteId, 'publication-community', '1.0.0')
    expect(run?.status).toBe('completed')
    expect(run?.steps.preflight?.status).toBe('done')
    expect(run?.steps.preflight?.detail).toContain('ready')
    expect(run?.steps.verify?.status).toBe('done')
  }, 300_000)

  it('installs the commerce starter fully and verifies products and the donation campaign', async () => {
    const siteId = await makeFreshSite('commerce')
    const plan = await planStarterInstallWithPreflight(payload, {
      siteId,
      starterId: 'campaign-commerce',
    })
    expect(plan.empty).toBe(true)
    // The harness has no merchant connection for the fresh site, so
    // the plan warns about the payment provider — and nothing else.
    expect(plan.preflight.verdict).toBe('ready-with-warnings')
    expect(plan.preflight.findings.map((finding) => finding.code)).toEqual([
      'provider-unconfigured',
    ])

    const result = await installStarter(payload, { siteId, starterId: 'campaign-commerce' })
    expect(result.success).toBe(true)
    expect(result.verification?.verified).toBe(true)
    const status = await getStarterStatus(payload, siteId)
    expect(status.stats.productsCount).toBeGreaterThan(0)
    expect(status.stats.donationsCount).toBe(1)
  }, 300_000)

  it('refuses the commerce starter under a module-off profile and leaves the site byte-identical', async () => {
    const siteId = await makeFreshSite('refused')
    const before = await payload.findByID({
      collection: 'sites',
      id: siteId,
      depth: 0,
      overrideAccess: true,
    } as never)
    const countsBefore = await rowCounts(siteId)

    await expect(
      installStarter(payload, {
        siteId,
        starterId: 'campaign-commerce',
        profile: await withoutCommerce(siteId),
      }),
    ).rejects.toThrow(/cannot be installed on this install yet/)

    const after = await payload.findByID({
      collection: 'sites',
      id: siteId,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
    expect(await rowCounts(siteId)).toEqual(countsBefore)
    // The refusal happens before the journal opens a run.
    const run = await getRecipeRun(payload, siteId, 'campaign-commerce', '1.0.0')
    expect(run).toBeNull()
  }, 180_000)

  it('keeps the non-empty refusal: collision plan attached, existing record untouched', async () => {
    const siteId = await makeFreshSite('nonempty')
    // A pre-existing layout makes the site non-empty; the product's
    // own guard refuses inside the provisioning transaction.
    const existing = (await payload.create({
      collection: 'page-layouts',
      data: {
        site: siteId,
        name: 'Operator layout',
        path: '/pre-existing',
        themeId: 'neutral-starter',
        layoutVersion: 1,
        status: 'draft',
        visibility: 'public',
        blocks: [],
        unknownBlocks: [],
        revision: 1,
        revisionHistory: [],
      },
      overrideAccess: true,
    } as never)) as Record<string, any>
    const before = JSON.stringify(
      await payload.findByID({
        collection: 'page-layouts',
        id: existing.id,
        depth: 0,
        overrideAccess: true,
      } as never),
    )

    await expect(
      installStarter(payload, { siteId, starterId: 'publication-community' }),
    ).rejects.toThrow(/Collision plan:/)

    const after = JSON.stringify(
      await payload.findByID({
        collection: 'page-layouts',
        id: existing.id,
        depth: 0,
        overrideAccess: true,
      } as never),
    )
    expect(after).toBe(before)
    expect(await countFor('content', siteId)).toBe(0)
    expect(await countFor('page-layouts', siteId)).toBe(1)
    expect(await countFor('media-assets', siteId)).toBe(0)
  }, 180_000)

  it('module-off recovery: verification names the recovery action and the content is untouched', async () => {
    const siteId = await makeFreshSite('recovery')
    const installed = await installStarter(payload, {
      siteId,
      starterId: 'campaign-commerce',
    })
    expect(installed.verification?.verified).toBe(true)
    const countsBefore = await rowCounts(siteId)

    const report = await verifyStarterInstall(payload, {
      siteId,
      starterId: 'campaign-commerce',
      status: await getStarterStatus(payload, siteId),
      profile: await withoutCommerce(siteId),
    })
    expect(report.verified).toBe(false)
    const recovery = report.checks.filter((check) => check.id.startsWith('recovery-'))
    expect(recovery.length).toBeGreaterThan(0)
    expect(recovery.map((check) => check.detail).join(' ')).toContain('RENEGADE_MODULES')
    expect(recovery.map((check) => check.detail).join(' ')).toContain('no reinstall needed')
    // Recovery is a configuration change, not a data repair: the
    // installed records are exactly as they were.
    expect(await rowCounts(siteId)).toEqual(countsBefore)
  }, 300_000)
})
