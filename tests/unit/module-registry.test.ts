import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it, vi } from 'vitest'

import { loadConfig } from '../../src/modules/core/config'
import { registeredPayloadDomains } from '../../src/modules/payload-domains'
import {
  COLLECTION_WARN_THRESHOLD,
  OPTIONAL_MODULES,
  POSTGRES_FUNCTION_ARG_LIMIT,
  assertCollectionCountWithinLimit,
  floorCollectionSlugs,
  gatePayloadRegistrations,
  parseEnabledModules,
} from '../../src/modules/module-registry'

const testEnv = {
  DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5432/renegade',
  PAYLOAD_SECRET: '0123456789012345678901234567890123456789012345678',
  APP_URL: 'http://localhost:3000',
}

const fullRegistrations = () => registeredPayloadDomains(loadConfig(testEnv))

describe('progressive module registry', () => {
  it('registers only the lean floor by default and stays well below the PostgreSQL limit', () => {
    const full = fullRegistrations()
    const floor = gatePayloadRegistrations(full, { enabled: new Set() })

    // The default install must register far fewer collections than the raw set.
    expect(full.collections.length).toBeGreaterThan(POSTGRES_FUNCTION_ARG_LIMIT)
    expect(floor.collections.length).toBeLessThan(COLLECTION_WARN_THRESHOLD)

    const floorSlugs = floor.collections.map((collection) => collection.slug)
    // Everything needed to set up, log in, write and publish is present.
    for (const slug of [
      'users',
      'sites',
      'publications',
      'page-layouts',
      'content',
      'media-assets',
      'media-usages',
      'categories',
      'public-redirects',
    ])
      expect(floorSlugs).toContain(slug)

    // Outer-ring collections are gated off by default.
    for (const slug of ['products', 'books', 'subscribers', 'experiments', 'network-signing-keys'])
      expect(floorSlugs).not.toContain(slug)

    // RC2-DEBT-09: the AI family is floor BY DESIGN (see the disposition in
    // module-registry.ts) — inert until a provider connection is configured.
    // If a future change claims these under a module, this test fails on
    // purpose: that is a product decision, not a registry cleanup.
    for (const slug of ['ai-connections', 'ai-credentials', 'ai-proposals'])
      expect(floorSlugs).toContain(slug)

    // RC2-DEBT-08: the donation/subscription family gates WITH commerce —
    // at floor its payment leg is unregistered and the donate route threw
    // a donor-facing 500 (proven on the rig, Nov 16 2026).
    for (const slug of [
      'donation-campaigns',
      'donation-intents',
      'donations',
      'donation-events',
      'subscriptions',
      'subscription-events',
    ])
      expect(floorSlugs).not.toContain(slug)

    // The floor global survives; an optional-module global does not.
    expect(floor.globals.map((global) => global.slug)).toContain('site-settings')
    expect(floor.globals.map((global) => global.slug)).not.toContain('network-settings')
  })

  it('accounts for every collection: floor + all module collections === full set, with no overlap', () => {
    const full = fullRegistrations()
    const floor = new Set(floorCollectionSlugs(full))
    const owned = new Set<string>()
    for (const entry of OPTIONAL_MODULES)
      for (const slug of entry.collections) {
        expect(owned.has(slug)).toBe(false) // no collection claimed by two modules
        expect(floor.has(slug)).toBe(false) // no collection both floor and optional
        owned.add(slug)
      }
    expect(floor.size + owned.size).toBe(full.collections.length)
  })

  it("enabling an optional module registers exactly that module's collections", () => {
    const full = fullRegistrations()
    const floor = gatePayloadRegistrations(full, { enabled: new Set() })
    const commerce = OPTIONAL_MODULES.find((entry) => entry.id === 'commerce')!

    const withCommerce = gatePayloadRegistrations(full, {
      enabled: parseEnabledModules('commerce'),
    })

    expect(withCommerce.collections.length).toBe(
      floor.collections.length + commerce.collections.length,
    )
    const slugs = withCommerce.collections.map((collection) => collection.slug)
    for (const slug of commerce.collections) expect(slugs).toContain(slug)
    // A different module's collections remain gated off.
    expect(slugs).not.toContain('books')
  })

  it('enabling a module also registers its owned globals and tasks', () => {
    const full = fullRegistrations()
    const withNetwork = gatePayloadRegistrations(full, { enabled: parseEnabledModules('network') })
    expect(withNetwork.globals.map((global) => global.slug)).toContain('network-settings')
    expect(withNetwork.tasks.map((task) => task.slug)).toContain('network-delivery')

    const floor = gatePayloadRegistrations(full, { enabled: new Set() })
    expect(floor.tasks.map((task) => task.slug)).not.toContain('network-delivery')
    expect(floor.tasks.map((task) => task.slug)).not.toContain('app-builder-run')
    const appBuilder = gatePayloadRegistrations(full, {
      enabled: parseEnabledModules('app-builder'),
    })
    expect(appBuilder.tasks.map((task) => task.slug)).toEqual([
      ...floor.tasks.map((task) => task.slug),
      'app-builder-run',
    ])
  })

  it('preserves the established collection registration order when gating', () => {
    const full = fullRegistrations()
    const fullOrder = full.collections.map((collection) => collection.slug)
    const withCommerce = gatePayloadRegistrations(full, {
      enabled: parseEnabledModules('commerce'),
    }).collections.map((collection) => collection.slug)

    // The gated list is a subsequence of the full ordered list (order intact).
    let cursor = 0
    for (const slug of withCommerce) {
      cursor = fullOrder.indexOf(slug, cursor)
      expect(cursor).toBeGreaterThanOrEqual(0)
      cursor += 1
    }
  })

  it('keeps the full module set registered while bounding Payload lock metadata', () => {
    const full = fullRegistrations()
    const all = gatePayloadRegistrations(full, {
      enabled: parseEnabledModules('all'),
      warn: () => {},
    })
    expect(all.collections.length).toBe(full.collections.length)
    expect(
      all.collections.filter((collection) => collection.lockDocuments !== false).length,
    ).toBeLessThan(POSTGRES_FUNCTION_ARG_LIMIT)
    expect(
      all.collections.find((collection) => collection.slug === 'products')?.lockDocuments,
    ).toBe(false)
    expect(
      all.collections.find((collection) => collection.slug === 'content')?.lockDocuments,
    ).not.toBe(false)

    // Exactly at the limit throws; one below only warns.
    expect(() => assertCollectionCountWithinLimit(POSTGRES_FUNCTION_ARG_LIMIT)).toThrow(
      /PostgreSQL/i,
    )
    const warn = vi.fn()
    assertCollectionCountWithinLimit(POSTGRES_FUNCTION_ARG_LIMIT - 1, { warn })
    expect(warn).toHaveBeenCalledOnce()
  })

  it('warns as the count approaches the limit but does not throw', () => {
    const warn = vi.fn()
    assertCollectionCountWithinLimit(COLLECTION_WARN_THRESHOLD, { warn })
    expect(warn).toHaveBeenCalledOnce()

    const quiet = vi.fn()
    assertCollectionCountWithinLimit(COLLECTION_WARN_THRESHOLD - 1, { warn: quiet })
    expect(quiet).not.toHaveBeenCalled()
  })

  it('prunes relationship fields that point at gated-off collections, and restores them when the owning module is enabled', () => {
    const full = fullRegistrations()
    full.collections
      .find((entry) => entry.slug === 'media-assets')!
      .fields.push({
        name: 'optionalProduct',
        type: 'relationship',
        relationTo: 'products',
      })

    // Recursively locate a top-level relationship field by name on a collection.
    const findField = (
      registrations: ReturnType<typeof gatePayloadRegistrations>,
      slug: string,
      fieldName: string,
    ) => {
      const collection = registrations.collections.find((entry) => entry.slug === slug)
      if (!collection) return undefined
      return (collection.fields as { name?: string }[]).find(
        (field) => field.name === fieldName,
      ) as { relationTo?: string | string[] } | undefined
    }

    const floor = gatePayloadRegistrations(full, { enabled: new Set() })
    // Collections are core hierarchy, while relationships into optional modules
    // still need pruning to prevent dangling Payload configuration.
    expect(floor.collections.map((c) => c.slug)).toContain('media-assets')
    expect(floor.collections.map((c) => c.slug)).toContain('albums')
    expect(findField(floor, 'media-assets', 'collections')?.relationTo).toBe('albums')
    expect(findField(floor, 'media-assets', 'optionalProduct')).toBeUndefined()
    const withCommerce = gatePayloadRegistrations(full, {
      enabled: parseEnabledModules('commerce'),
    })
    expect(findField(withCommerce, 'media-assets', 'optionalProduct')?.relationTo).toBe('products')

    // Media studio must reuse the same collection and relationship.
    const withMedia = gatePayloadRegistrations(full, {
      enabled: parseEnabledModules('media-studio'),
    })
    const restored = findField(withMedia, 'media-assets', 'collections')
    expect(restored).toBeDefined()
    expect(restored?.relationTo).toBe('albums')

    // Pruning never touches a relationship whose target is itself on the floor.
    expect(findField(floor, 'media-assets', 'tags')?.relationTo).toBe('tags')

    // Payload's internal collections (payload-*) are always considered present.
    expect(findField(floor, 'scheduled-publish-jobs', 'job')?.relationTo).toBe('payload-jobs')
  })

  it('parses the RENEGADE_MODULES env var tolerantly and rejects unknown ids', () => {
    expect(parseEnabledModules(undefined).size).toBe(0)
    expect(parseEnabledModules('').size).toBe(0)
    expect(parseEnabledModules('  Commerce , MEDIA-STUDIO ')).toEqual(
      new Set(['commerce', 'media-studio']),
    )
    expect(parseEnabledModules('all').size).toBe(OPTIONAL_MODULES.length)
    expect(() => parseEnabledModules('commerce,bogus')).toThrow(/Unknown RENEGADE_MODULES/i)
  })

  // V1-PERF-02: registration golden snapshot + Lean/all-modules parity gate.
  // Composition is pure config-object construction — no database is needed
  // or used. The golden file (tests/fixtures/perf02-registration-golden.json)
  // pins the ordered slug lists executed at candidate 76a47a3; a deliberate
  // registry change updates it in the same change.
  describe('registration parity gate (V1-PERF-02)', () => {
    const golden = JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          '..',
          'fixtures',
          'perf02-registration-golden.json',
        ),
        'utf8',
      ),
    ) as {
      lean: { collections: string[]; globals: string[]; tasks: string[] }
      all: { collections: string[]; globals: string[]; tasks: string[] }
    }

    const slugs = (registrations: ReturnType<typeof gatePayloadRegistrations>) => ({
      collections: registrations.collections.map((entry) => entry.slug),
      globals: registrations.globals.map((entry) => entry.slug),
      tasks: registrations.tasks.map((entry) => entry.slug),
    })

    const isSubsequence = (sub: string[], full: string[]): boolean => {
      let cursor = 0
      for (const slug of sub) {
        const found = full.indexOf(slug, cursor)
        if (found < 0) return false
        cursor = found + 1
      }
      return true
    }

    it('matches the golden snapshot exactly: Lean 87/1/30, all-modules 284/2/64', () => {
      const full = fullRegistrations()
      const lean = slugs(gatePayloadRegistrations(full, { enabled: new Set() }))
      const all = slugs(
        gatePayloadRegistrations(full, { enabled: parseEnabledModules('all'), warn: () => {} }),
      )

      expect(lean.collections).toHaveLength(87)
      expect(lean.globals).toHaveLength(1)
      expect(lean.tasks).toHaveLength(30)
      expect(all.collections).toHaveLength(284)
      expect(all.globals).toHaveLength(2)
      expect(all.tasks).toHaveLength(64)

      expect(lean).toEqual(golden.lean)
      expect(all).toEqual(golden.all)
      // All-modules gated output is exactly the full composition.
      expect(all.collections).toEqual(full.collections.map((entry) => entry.slug))
      expect(all.globals).toEqual(full.globals.map((entry) => entry.slug))
      expect(all.tasks).toEqual(full.tasks.map((entry) => entry.slug))
    })

    it("keeps Lean's ordered lists as exact subsequences of the full order", () => {
      const full = fullRegistrations()
      const lean = slugs(gatePayloadRegistrations(full, { enabled: new Set() }))
      const all = slugs(
        gatePayloadRegistrations(full, { enabled: parseEnabledModules('all'), warn: () => {} }),
      )
      expect(isSubsequence(lean.collections, all.collections)).toBe(true)
      expect(isSubsequence(lean.globals, all.globals)).toBe(true)
      expect(isSubsequence(lean.tasks, all.tasks)).toBe(true)
    })

    it('makes the Lean/all difference exactly the optional set declared in module-registry.ts', () => {
      const full = fullRegistrations()
      const lean = slugs(gatePayloadRegistrations(full, { enabled: new Set() }))
      const all = slugs(
        gatePayloadRegistrations(full, { enabled: parseEnabledModules('all'), warn: () => {} }),
      )
      // The optional set is derived from the registry's own declarations
      // (OPTIONAL_MODULES in src/modules/module-registry.ts), not hard-coded.
      const declared = {
        collections: new Set(OPTIONAL_MODULES.flatMap((entry) => [...entry.collections])),
        globals: new Set(OPTIONAL_MODULES.flatMap((entry) => [...(entry.globals ?? [])])),
        tasks: new Set(OPTIONAL_MODULES.flatMap((entry) => [...(entry.tasks ?? [])])),
      }
      const difference = {
        collections: new Set(all.collections.filter((slug) => !lean.collections.includes(slug))),
        globals: new Set(all.globals.filter((slug) => !lean.globals.includes(slug))),
        tasks: new Set(all.tasks.filter((slug) => !lean.tasks.includes(slug))),
      }
      expect(difference.collections).toEqual(declared.collections)
      expect(difference.globals).toEqual(declared.globals)
      expect(difference.tasks).toEqual(declared.tasks)
      // Nothing is in Lean that is absent from all-modules.
      for (const slug of lean.collections) expect(all.collections).toContain(slug)
      for (const slug of lean.globals) expect(all.globals).toContain(slug)
      for (const slug of lean.tasks) expect(all.tasks).toContain(slug)
    })
  })

  it('registers identical floor collections in both Lean and Standard deployment profiles', () => {
    const leanConfig = loadConfig({ ...testEnv, DEPLOYMENT_PROFILE: 'Lean' })
    const stdConfig = loadConfig({ ...testEnv, DEPLOYMENT_PROFILE: 'Standard' })
    const leanRegs = gatePayloadRegistrations(registeredPayloadDomains(leanConfig), {
      enabled: new Set(),
    })
    const stdRegs = gatePayloadRegistrations(registeredPayloadDomains(stdConfig), {
      enabled: new Set(),
    })
    expect(leanRegs.collections.map((c) => c.slug)).toEqual(stdRegs.collections.map((c) => c.slug))
    expect(leanRegs.globals.map((g) => g.slug)).toEqual(stdRegs.globals.map((g) => g.slug))
    expect(leanRegs.tasks.map((t) => t.slug)).toEqual(stdRegs.tasks.map((t) => t.slug))
  })
})
