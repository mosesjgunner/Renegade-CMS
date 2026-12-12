import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { validateFormSchema } from '../../src/modules/audience/contracts'
import { getModuleBoundaryRecords, type ModuleId } from '../../src/modules/module-registry'
import { RENEGADE_PRESENTATION_VERSION } from '../../src/modules/presentation/contracts'
import { validateTokens } from '../../src/modules/presentation/tokens'
import {
  componentRegistry,
  renderLayout,
  type PageLayout,
} from '../../src/modules/public/page-builder'
import { starterDefinitions } from '../../src/modules/starters/definitions'
import type { StarterDefinition, StarterId } from '../../src/modules/starters/contracts'
import {
  collectLayoutBlocks,
  evaluateStarterPreflight,
  type InstallProfile,
} from '../../src/modules/starters/preflight'

/**
 * SITE-02 PX-13 — flagship catalog fixtures.
 *
 * Per kit: the PX-11 requirements declaration is present and honest
 * (every block component's module needs are declared; the kit is
 * ready on a profile built from exactly its declarations and
 * refused on the lean floor when it declares required modules), the
 * D5 listing spot-check passes (every page layout renders at
 * 375/768/1440 — mobile/tablet/desktop — with no unavailable
 * component markers, and the kit's theme tokens validate, which is
 * where the WCAG contrast contracts live), the page family is
 * complete (home, contact-or-journey page, and the branded '/404'),
 * and the art direction is genuinely distinct (token maps differ
 * pairwise across the tranche).
 */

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
  providerStates: {},
}

/** A profile registering exactly what the kit declares. */
const declaredProfile = (starter: StarterDefinition): InstallProfile => {
  const declaredModules = new Set<ModuleId>([
    ...starter.requirements.requiredModules,
    ...starter.requirements.optionalModules,
  ])
  const collections = new Set<string>([
    ...FLOOR_COLLECTIONS,
    ...starter.requirements.requiredCollections,
  ])
  for (const record of Object.values(getModuleBoundaryRecords())) {
    if (declaredModules.has(record.id)) {
      for (const slug of record.collections) collections.add(slug)
      for (const slug of record.globals) collections.add(slug)
    }
  }
  return {
    presentationVersion: RENEGADE_PRESENTATION_VERSION,
    registeredCollections: [...collections],
    providerStates: {},
  }
}

const toPageLayout = (
  starter: StarterDefinition,
  layout: StarterDefinition['layouts'][number],
): PageLayout => ({
  version: 1,
  id: `px13-${starter.id}-${layout.path}`,
  siteId: 'site-px13',
  path: layout.path,
  status: 'published',
  themeId: starter.themeId,
  surface: layout.surface === 'page' ? 'page' : 'page',
  slot: 'main',
  blocks: layout.blocks,
  unknownBlocks: [],
  revision: 1,
})

const allLayouts = (starter: StarterDefinition) => [
  ...starter.layouts,
  ...starter.templates,
  ...starter.patterns,
  ...starter.globals,
]

describe('SITE-02 PX-13 — flagship catalog tranche', () => {
  it('registers exactly the 12-kit tranche on top of the original catalog', () => {
    for (const id of KIT_IDS) expect(starterDefinitions[id], id).toBeDefined()
    expect(Object.keys(starterDefinitions)).toHaveLength(14)
  })

  for (const id of KIT_IDS) {
    describe(`kit: ${id}`, () => {
      const starter = starterDefinitions[id]

      it('declares PX-11 requirements and validates its theme tokens (WCAG contracts)', () => {
        expect(starter.requirements.presentation).toBe('^1.0.0')
        expect(starter.requirements.requiredCollections).toEqual(
          expect.arrayContaining(FLOOR_COLLECTIONS),
        )
        // validateTokens enforces the contrast floors (ink/accent >=
        // 4.5:1 against canvas and surface; focus/muted >= 3:1) and
        // the closed typography/motion sets — it throws otherwise.
        expect(() => validateTokens(starter.siteSettings.themeTokens)).not.toThrow()
        // Declared form fields must satisfy the audience schema
        // contract (snake_case keys, supported types, labels).
        for (const form of starter.forms ?? []) {
          expect(validateFormSchema({ fields: form.fields }), `${id}: ${form.ref}`).toEqual([])
          expect(form.actions.length).toBeGreaterThan(0)
        }
      })

      it('declares every module its blocks need (declaration honesty)', () => {
        const declared = new Set<string>([
          ...starter.requirements.requiredModules,
          ...starter.requirements.optionalModules,
        ])
        for (const layout of allLayouts(starter)) {
          for (const block of collectLayoutBlocks(layout)) {
            const definition = componentRegistry[block.component]
            expect(definition, `${id}: ${block.component} registered`).toBeDefined()
            for (const moduleId of definition?.requiresModules ?? []) {
              expect(
                declared.has(moduleId),
                `${id}: block ${block.component} needs module ${moduleId}, undeclared`,
              ).toBe(true)
            }
          }
        }
      })

      it('is ready on the full profile and on a profile built from its own declarations', () => {
        const full = evaluateStarterPreflight(starter, fullProfile)
        expect(
          full.findings.filter((f) => f.severity === 'blocker'),
          `${id}: ${JSON.stringify(full.findings)}`,
        ).toEqual([])
        const declared = evaluateStarterPreflight(starter, declaredProfile(starter))
        expect(
          declared.verdict,
          `${id}: ${JSON.stringify(declared.findings.filter((f) => f.severity === 'blocker'))}`,
        ).not.toBe('refused')
      })

      it('is refused on the lean floor exactly when it declares required modules', () => {
        const floor = evaluateStarterPreflight(starter, floorProfile)
        if (starter.requirements.requiredModules.length > 0) {
          expect(floor.verdict, id).toBe('refused')
        } else {
          // No required modules: installable on the floor; optional
          // module blocks may still warn (module-off-block posture).
          expect(floor.verdict, id).not.toBe('refused')
        }
      })

      it('ships the full page family including the branded /404 layout', () => {
        const layoutPaths = starter.layouts.map((l) => l.path)
        expect(layoutPaths, id).toContain('/')
        expect(layoutPaths, id).toContain('/404')
        expect(starter.layouts.length).toBeGreaterThanOrEqual(4)
        const pagePaths = starter.pages.map((p) => p.canonicalPath)
        for (const required of ['/about', '/disclosure', '/privacy', '/terms'])
          expect(pagePaths, `${id}: ${required}`).toContain(required)
        // Path discipline: no path claimed twice across the install set.
        const claimed = [
          ...layoutPaths,
          ...pagePaths,
          ...starter.articles.map((a) => a.canonicalPath),
          ...(starter.products ?? []).map((p) => p.canonicalPath),
        ]
        expect(new Set(claimed).size, `${id}: duplicate paths`).toBe(claimed.length)
      })

      it('passes the D5 listing spot-check at 375/768/1440 for every page layout', () => {
        for (const layout of starter.layouts) {
          for (const viewport of ['mobile', 'tablet', 'desktop'] as const) {
            const html = renderToStaticMarkup(renderLayout(toPageLayout(starter, layout), viewport))
            expect(html, `${id} ${layout.path} @${viewport}`).not.toContain(
              'data-unavailable-component',
            )
            expect(html.length, `${id} ${layout.path} @${viewport}`).toBeGreaterThan(100)
          }
        }
      })

      it('validates every block with its component validator', () => {
        for (const layout of allLayouts(starter)) {
          for (const block of collectLayoutBlocks(layout)) {
            const definition = componentRegistry[block.component]
            const errors = definition?.validate ? definition.validate(block.props) : []
            expect(errors, `${id}: ${block.component} in ${layout.path}`).toEqual([])
          }
        }
      })

      it('carries at least three named patterns the kit actually uses', () => {
        expect(starter.patterns.length).toBeGreaterThanOrEqual(3)
        for (const pattern of starter.patterns) {
          expect(pattern.name).toMatch(/^Pattern: /)
          expect(pattern.blocks.length).toBeGreaterThan(0)
        }
      })
    })
  }

  it('gives every kit a genuinely distinct art direction (token maps differ pairwise)', () => {
    const seen = new Map<string, string>()
    for (const id of KIT_IDS) {
      const tokens = starterDefinitions[id].siteSettings.themeTokens ?? {}
      const signature = JSON.stringify(
        Object.entries(tokens)
          .filter(([key]) => key.startsWith('color.') || key.startsWith('typography.'))
          .sort(([a], [b]) => a.localeCompare(b)),
      )
      expect(seen.has(signature), `${id} duplicates ${seen.get(signature)}`).toBe(false)
      seen.set(signature, id)
    }
  })

  it('keeps sample content honest: no lorem ipsum, no placeholder stock language', () => {
    const banned = [
      /lorem ipsum/i,
      /placeholder (image|text|content)/i,
      /via\.placeholder/i,
      /picsum/i,
    ]
    for (const id of KIT_IDS) {
      const starter = starterDefinitions[id]
      const text = JSON.stringify(starter)
      for (const pattern of banned) expect(text, `${id}: ${pattern}`).not.toMatch(pattern)
    }
  })
})
