import { describe, expect, it } from 'vitest'

import { getModuleBoundaryRecords, type ModuleId } from '../../src/modules/module-registry'
import { RENEGADE_PRESENTATION_VERSION } from '../../src/modules/presentation/contracts'
import { starterDefinitions } from '../../src/modules/starters/definitions'
import type { StarterDefinition, StarterLayoutDef } from '../../src/modules/starters/contracts'
import {
  collectLayoutBlocks,
  deriveEnabledModules,
  evaluateStarterPreflight,
  moduleOwningCollection,
  type InstallProfile,
} from '../../src/modules/starters/preflight'

/**
 * SITE-02 PX-11 — capability preflight fixtures. The evaluator is a
 * pure function over (starter declaration, install profile), so the
 * profiles here are explicit data: the floor profile names only the
 * collections a lean install registers; the full profile adds every
 * module-owned collection from the registry's own boundary records.
 */

const FLOOR_COLLECTIONS = [
  'sites',
  'members',
  'profiles',
  'publications',
  'media-assets',
  'content',
  'page-layouts',
]

const ALL_COLLECTIONS = [
  ...FLOOR_COLLECTIONS,
  ...Object.values(getModuleBoundaryRecords()).flatMap((record) => [
    ...record.collections,
    ...record.globals,
  ]),
]

const floorProfile: InstallProfile = {
  presentationVersion: RENEGADE_PRESENTATION_VERSION,
  registeredCollections: FLOOR_COLLECTIONS,
  providerStates: {},
}

const fullProfile: InstallProfile = {
  presentationVersion: RENEGADE_PRESENTATION_VERSION,
  registeredCollections: ALL_COLLECTIONS,
  configuredModules: Object.values(getModuleBoundaryRecords()).map((record) => record.id),
  providerStates: {},
}

const layout = (blocks: StarterLayoutDef['blocks']): StarterLayoutDef => ({
  path: '/synthetic',
  name: 'Synthetic layout',
  surface: 'page',
  slot: 'main',
  blocks,
  status: 'published',
})

const syntheticStarter = (overrides: Partial<StarterDefinition>): StarterDefinition => ({
  ...(starterDefinitions['publication-community'] as StarterDefinition),
  id: 'publication-community',
  name: 'Synthetic starter',
  pages: [],
  articles: [],
  members: [],
  media: [],
  templates: [],
  patterns: [],
  globals: [],
  layouts: [],
  products: undefined,
  donationCampaign: undefined,
  requirements: {
    presentation: '^1.0.0',
    requiredModules: [],
    optionalModules: [],
    requiredCollections: [...FLOOR_COLLECTIONS],
    optionalProviders: [],
  },
  ...overrides,
})

const block = (
  component: string,
  componentVersion: number,
  props: Record<string, unknown> = {},
) => ({
  id: `block-${component}-${componentVersion}`,
  component,
  componentVersion,
  props,
})

describe('PX-11 preflight: module derivation', () => {
  it('derives no optional modules on the floor profile and all of them on the full profile', () => {
    expect(deriveEnabledModules(FLOOR_COLLECTIONS).size).toBe(0)
    const all = deriveEnabledModules(ALL_COLLECTIONS, fullProfile.configuredModules)
    for (const record of Object.values(getModuleBoundaryRecords()))
      expect(all.has(record.id)).toBe(true)
  })

  it('requires explicit configuration for collectionless modules without enabling missing collections', () => {
    expect(deriveEnabledModules(ALL_COLLECTIONS).has('app-builder')).toBe(false)
    expect(
      deriveEnabledModules(FLOOR_COLLECTIONS, ['app-builder', 'commerce']).has('app-builder'),
    ).toBe(true)
    expect(deriveEnabledModules(FLOOR_COLLECTIONS, ['commerce']).has('commerce')).toBe(false)
  })

  it('names the owning module for gated collections', () => {
    expect(moduleOwningCollection('products')).toBe('commerce')
    expect(moduleOwningCollection('donation-campaigns')).toBe('commerce')
    expect(moduleOwningCollection('content')).toBeUndefined()
  })
})

describe('PX-11 preflight: the shipped starters', () => {
  it('publication-community is ready on the lean floor, with no findings', () => {
    const report = evaluateStarterPreflight(
      starterDefinitions['publication-community'],
      floorProfile,
    )
    expect(report.verdict).toBe('ready')
    expect(report.findings).toEqual([])
  })

  it('campaign-commerce is REFUSED on the lean floor, naming the Commerce module and the exact fix', () => {
    const report = evaluateStarterPreflight(starterDefinitions['campaign-commerce'], floorProfile)
    expect(report.verdict).toBe('refused')
    const blockers = report.findings.filter((finding) => finding.severity === 'blocker')
    expect(blockers.map((finding) => finding.code)).toContain('module-required')
    expect(blockers.map((finding) => finding.code)).toContain('collection-missing')
    const moduleBlocker = blockers.find((finding) => finding.code === 'module-required')
    expect(moduleBlocker?.message).toContain('Commerce')
    expect(moduleBlocker?.nextAction).toContain('RENEGADE_MODULES')
    // The refusal replaces the old silent skip: products and the
    // donation campaign are named as what would be left out.
    const collectionBlockers = blockers.filter((finding) => finding.code === 'collection-missing')
    expect(collectionBlockers.map((finding) => finding.message).join(' ')).toContain('products')
    expect(collectionBlockers.map((finding) => finding.message).join(' ')).toContain(
      'donation-campaigns',
    )
  })

  it('campaign-commerce on a full install warns only about the unconfigured payment provider', () => {
    const report = evaluateStarterPreflight(starterDefinitions['campaign-commerce'], fullProfile)
    expect(report.verdict).toBe('ready-with-warnings')
    expect(report.findings).toHaveLength(1)
    expect(report.findings[0].code).toBe('provider-unconfigured')
    expect(report.findings[0].nextAction).toContain('Commerce')
  })

  it('campaign-commerce is fully ready once a payment provider is configured', () => {
    const report = evaluateStarterPreflight(starterDefinitions['campaign-commerce'], {
      ...fullProfile,
      providerStates: { 'payment-provider': true },
    })
    expect(report.verdict).toBe('ready')
    expect(report.findings).toEqual([])
  })

  it('a module-off block that the starter does not require warns instead of refusing', () => {
    // Commerce enabled (required), newsletter off: the starter's one
    // newsletter-cta block degrades honestly, so preflight warns.
    const newsletterCollections: readonly string[] =
      getModuleBoundaryRecords().newsletter.collections
    const withoutNewsletter = ALL_COLLECTIONS.filter(
      (slug) => !newsletterCollections.includes(slug),
    )
    const report = evaluateStarterPreflight(starterDefinitions['campaign-commerce'], {
      ...fullProfile,
      registeredCollections: withoutNewsletter,
      providerStates: { 'payment-provider': true },
    })
    expect(report.verdict).toBe('ready-with-warnings')
    const codes = report.findings.map((finding) => finding.code)
    expect(codes).toContain('module-off-block')
    expect(codes).toContain('module-optional')
    expect(report.findings.some((finding) => finding.severity === 'blocker')).toBe(false)
  })

  it('records dependency provenance for starter- and block-level requirements', () => {
    const report = evaluateStarterPreflight(starterDefinitions['campaign-commerce'], floorProfile)
    const moduleEntries = report.provenance.filter(
      (entry) => entry.kind === 'module' && entry.id === 'commerce',
    )
    expect(moduleEntries.length).toBeGreaterThan(0)
    expect(moduleEntries.every((entry) => entry.satisfied === false)).toBe(true)
    expect(
      report.provenance.some(
        (entry) => entry.kind === 'provider' && entry.id === 'payment-provider',
      ),
    ).toBe(true)
  })
})

describe('PX-11 preflight: contract and component rules (synthetic starters)', () => {
  it('refuses a starter whose presentation range excludes the running contract', () => {
    const starter = syntheticStarter({
      requirements: {
        presentation: '>=2.0.0',
        requiredModules: [],
        optionalModules: [],
        requiredCollections: [...FLOOR_COLLECTIONS],
        optionalProviders: [],
      },
    })
    const report = evaluateStarterPreflight(starter, fullProfile)
    expect(report.verdict).toBe('refused')
    expect(report.findings[0].code).toBe('presentation-version')
  })

  it('refuses a block whose component this install does not provide', () => {
    const starter = syntheticStarter({
      layouts: [layout([block('publisher.no-such-component', 1)] as never)],
    })
    const report = evaluateStarterPreflight(starter, fullProfile)
    expect(report.verdict).toBe('refused')
    expect(report.findings.map((finding) => finding.code)).toContain('component-missing')
  })

  it('refuses a block whose component version disagrees with the registry', () => {
    const starter = syntheticStarter({
      layouts: [layout([block('publisher.hero', 99)] as never)],
    })
    const report = evaluateStarterPreflight(starter, fullProfile)
    expect(report.verdict).toBe('refused')
    expect(report.findings.map((finding) => finding.code)).toContain('component-version')
  })

  it('refuses a named-variant selection the component does not declare (PX-03/PX-04 filed-forward)', () => {
    const starter = syntheticStarter({
      layouts: [layout([block('publisher.hero', 1, { variant: 'billboard' })] as never)],
    })
    const report = evaluateStarterPreflight(starter, fullProfile)
    expect(report.verdict).toBe('refused')
    const finding = report.findings.find((entry) => entry.code === 'variant-undeclared')
    expect(finding?.message).toContain('billboard')
  })

  it('accepts a named-variant selection the component declares', () => {
    const starter = syntheticStarter({
      layouts: [layout([block('publisher.hero', 1, { variant: 'contained' })] as never)],
    })
    const report = evaluateStarterPreflight(starter, fullProfile)
    expect(report.findings.filter((finding) => finding.code === 'variant-undeclared')).toEqual([])
    expect(report.verdict).toBe('ready')
  })

  it('warns for a block whose module is off when the starter does not require that module', () => {
    const starter = syntheticStarter({
      layouts: [layout([block('publisher.form', 1)] as never)],
    })
    const report = evaluateStarterPreflight(starter, floorProfile)
    expect(report.verdict).toBe('ready-with-warnings')
    const finding = report.findings.find((entry) => entry.code === 'module-off-block')
    expect(finding?.message).toContain('Forms')
    expect(finding?.nextAction).toContain('RENEGADE_MODULES')
  })

  it('surfaces an optional provider requirement with its next action (the appointment-CTA mechanism)', () => {
    const starter = syntheticStarter({
      requirements: {
        presentation: '^1.0.0',
        requiredModules: [],
        optionalModules: [],
        requiredCollections: [...FLOOR_COLLECTIONS],
        optionalProviders: [
          {
            id: 'appointment-booking',
            label: 'Appointment booking provider',
            nextAction:
              'Connect an appointment booking provider in Integrations before offering booking; until then the booking button stays hidden.',
          },
        ],
      },
    })
    const unconfigured = evaluateStarterPreflight(starter, fullProfile)
    expect(unconfigured.verdict).toBe('ready-with-warnings')
    const finding = unconfigured.findings.find((entry) => entry.code === 'provider-unconfigured')
    expect(finding?.nextAction).toContain('appointment booking provider')
    const configured = evaluateStarterPreflight(starter, {
      ...fullProfile,
      providerStates: { 'appointment-booking': true },
    })
    expect(configured.verdict).toBe('ready')
  })

  it('walks nested container children and pattern bodies when collecting blocks', () => {
    const nested = layout([
      block('publisher.section', 1, {
        slots: {
          main: [block('publisher.hero', 1, { variant: 'contained' })],
        },
        patternResolution: { blocks: [block('publisher.cta', 1)] },
      }),
    ] as never)
    const blocks = collectLayoutBlocks(nested)
    expect(blocks.map((entry) => entry.component)).toEqual([
      'publisher.section',
      'publisher.hero',
      'publisher.cta',
    ])
  })
})

describe('PX-11 declarations stay honest against the shipped definitions', () => {
  it('campaign-commerce declares the collections its install actually writes', () => {
    const starter = starterDefinitions['campaign-commerce']
    expect(starter.products?.length).toBeGreaterThan(0)
    expect(starter.donationCampaign).toBeDefined()
    expect(starter.requirements.requiredModules).toContain('commerce')
    expect(starter.requirements.requiredCollections).toContain('products')
    expect(starter.requirements.requiredCollections).toContain('donation-campaigns')
  })

  it('every module a shipped starter requires exists in the module registry', () => {
    const known = new Set(Object.keys(getModuleBoundaryRecords()))
    for (const starter of Object.values(starterDefinitions)) {
      for (const moduleId of [
        ...starter.requirements.requiredModules,
        ...starter.requirements.optionalModules,
      ])
        expect(known.has(moduleId)).toBe(true)
      for (const slug of starter.requirements.requiredCollections)
        expect(typeof slug).toBe('string')
    }
  })

  it('module ids in declarations are ModuleId values', () => {
    const ids: ModuleId[] = [
      ...starterDefinitions['campaign-commerce'].requirements.requiredModules,
    ]
    expect(ids).toEqual(['commerce'])
  })
})
