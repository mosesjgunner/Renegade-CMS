import { describe, expect, it } from 'vitest'

import { loadConfig } from '../../src/modules/core/config'
import { registeredPayloadDomains } from '../../src/modules/payload-domains'
import {
  dependencyClosure,
  deriveModuleDependencies,
  planModuleProfile,
} from '../../src/modules/module-adapter'
import {
  OPTIONAL_MODULES,
  assertManifestMatchesRegistrations,
  gatePayloadRegistrations,
  parseEnabledModules,
  type ModuleId,
} from '../../src/modules/module-registry'

/**
 * EXTENSION-PRO A10 — prove existing Renegade features fit.
 *
 * Every current native module is mapped to the shared inventory (the
 * A00 baseline map) and run through the shared effective-state checks
 * (the A05 module adapter over the real composed registrations):
 *
 *  - alone-with-its-dependency-closure gating reproduces exactly
 *    floor + the closure's manifest claims (no more, no less);
 *  - disabled (floor) gating contains none of the module's claimed
 *    slugs — the claims partition the non-floor set (A00 arithmetic);
 *  - the adapter's plan names drift and missing dependencies for a
 *    lone request, and a closure-complete request plans clean;
 *  - profile totals still close against the A00 boot baseline, with
 *    the EXTENSION-PRO deltas (A07 +2, A08 +2, A09 +5 collections;
 *    A08 +2, A09 +1 tasks, all claimed by `integrations`) named.
 *
 * Registration-level evidence: A00 proved boot counts equal gated
 * counts plus the five Payload-internal collections and the
 * payload-jobs-stats global the config adds after gating; the A10 PG
 * suite re-verifies the boot side on this HEAD.
 */

const testEnv = {
  DATABASE_URL: 'postgresql://postgres@127.0.0.1:54341/a10_release_acceptance',
  PAYLOAD_SECRET: 'a10-fit-secret-a10-fit-secret-0123456789',
  APP_URL: 'http://localhost:3000',
}

const full = registeredPayloadDomains(loadConfig(testEnv as never))
const { dependencies } = deriveModuleDependencies(full)

const gate = (enabled: ReadonlySet<ModuleId>) =>
  gatePayloadRegistrations(full, { enabled: new Set(enabled) })
const counts = (regs: ReturnType<typeof gate>) => ({
  collections: regs.collections.length,
  globals: regs.globals.length,
  tasks: regs.tasks.length,
})

const floor = gate(new Set<ModuleId>())
const floorCounts = counts(floor)
const floorCollectionSlugs = new Set(floor.collections.map((c) => c.slug))
const floorGlobalSlugs = new Set(floor.globals.map((g) => g.slug))
const floorTaskSlugs = new Set(floor.tasks.map((t) => t.slug))

const claimsOf = (ids: ReadonlySet<ModuleId>) => {
  let collections = 0
  let globals = 0
  let tasks = 0
  for (const entry of OPTIONAL_MODULES) {
    if (!ids.has(entry.id)) continue
    collections += entry.collections.length
    globals += (entry.globals ?? []).length
    tasks += (entry.tasks ?? []).length
  }
  return { collections, globals, tasks }
}

// The historical 18, exactly as mapped in the A00 inventory (§2),
// plus 'app-builder' — the APP-PRO module that landed on main after
// the platform forked (tasks-only: it claims no collections).
const HISTORICAL_18: ModuleId[] = [
  'app-builder',
  'collaboration',
  'community',
  'events',
  'sources',
  'media-studio',
  'social',
  'network',
  'integrations',
  'releases',
  'forms',
  'crm',
  'newsletter',
  'notifications',
  'analytics',
  'experiences',
  'quality',
  'commerce',
  'monetization',
]

describe('A10 fit map — the shared inventory still holds every native module', () => {
  it('the module set is exactly the historical 18 from the A00 inventory plus app-builder', () => {
    expect(OPTIONAL_MODULES.map((entry) => entry.id).sort()).toEqual([...HISTORICAL_18].sort())
  })

  it('manifest claims still match the composed registrations (no silent drift)', () => {
    expect(() => assertManifestMatchesRegistrations(full)).not.toThrow()
  })

  it('profile totals close against the A00 baseline with the EXTENSION-PRO deltas named', () => {
    // A00 boot baseline (collections/globals/tasks): floor 92/2/30,
    // selected 131/2/39, all 289/3/63. Boot counts = gated counts +
    // the 5 Payload-internal collections and 1 jobs-stats global the
    // config adds after gating, so the gated A00 equivalents are
    // floor 87/1/30, selected 126/1/39, all 284/2/63. AI-EDIT slice 1
    // (2026-12-28) then adds its pair — `ai-edit-requests` and
    // `ai-edit-spend` — as deliberate FLOOR residents (ungated, inert
    // until the owner connects a provider key; see module-registry.ts),
    // so every profile's collection count rises by exactly 2:
    // floor 89, selected 128, all 295. No globals, no tasks.
    // CARP-09 (2027-01-01) then adds one FLOOR task — `graphic-render`,
    // the queued server reference render for graphic derivatives, in
    // the media domain — so every profile's task count rises by
    // exactly 1: floor 31, selected 40, all 68.
    expect(floorCounts).toEqual({ collections: 89, globals: 1, tasks: 31 })
    expect(counts(gate(parseEnabledModules('commerce,newsletter')))).toEqual({
      collections: 128,
      globals: 1,
      tasks: 40,
    })
    // All-profile delta since A00 is exactly the EXTENSION-PRO passes'
    // additions, every one claimed by the `integrations` module:
    // A07 surfaces +2 collections, A08 workflows +2 collections/+2
    // tasks, A09 commerce +5 collections/+1 task → 284+9 / 63+3 —
    // plus APP-PRO's app-builder module on main: +1 task, no
    // collections → tasks 63+3+1 = 67 — plus the AI-EDIT floor pair
    // above: collections 293+2 = 295 — plus CARP-09's floor task
    // above: tasks 67+1 = 68.
    expect(counts(gate(parseEnabledModules('all')))).toEqual({
      collections: 295,
      globals: 2,
      tasks: 68,
    })
    const integrations = OPTIONAL_MODULES.find((entry) => entry.id === 'integrations')!
    expect(integrations.collections).toHaveLength(15)
    expect(integrations.tasks).toHaveLength(4)
  })
})

describe('A10 fit map — each module alone with its required dependencies, and disabled', () => {
  for (const entry of OPTIONAL_MODULES) {
    it(`${entry.id}: alone+closure gates to exactly floor + closure claims; disabled leaves nothing at floor`, () => {
      const closure = dependencyClosure(new Set<ModuleId>([entry.id]), dependencies)
      const gated = gate(closure)
      const claims = claimsOf(closure)
      expect(counts(gated)).toEqual({
        collections: floorCounts.collections + claims.collections,
        globals: floorCounts.globals + claims.globals,
        tasks: floorCounts.tasks + claims.tasks,
      })
      const gatedSlugs = new Set(gated.collections.map((c) => c.slug))
      for (const slug of entry.collections) expect(gatedSlugs.has(slug)).toBe(true)
      // Disabled: the module's claims partition the non-floor set, so
      // none of its slugs may appear in the floor registration.
      for (const slug of entry.collections) expect(floorCollectionSlugs.has(slug)).toBe(false)
      for (const slug of entry.globals ?? []) expect(floorGlobalSlugs.has(slug)).toBe(false)
      for (const slug of entry.tasks ?? []) expect(floorTaskSlugs.has(slug)).toBe(false)
    })
  }
})

describe('A10 fit map — effective-state checks through the shared module adapter', () => {
  for (const entry of OPTIONAL_MODULES) {
    it(`${entry.id}: lone request plans as drift with its missing dependencies named; closure-complete request plans clean`, () => {
      const closure = dependencyClosure(new Set<ModuleId>([entry.id]), dependencies)
      const deps = [...closure].filter((id) => id !== entry.id)

      const lone = planModuleProfile({
        full,
        current: new Set<ModuleId>(),
        requested: new Set<ModuleId>([entry.id]),
        sites: [],
      })
      const loneReport = lone.modules.find((report) => report.id === entry.id)!
      expect(loneReport.requestedState).toBe('enabled')
      expect(loneReport.registeredState).toBe('unregistered')
      expect(loneReport.effectiveState).toBe('drift')
      expect([...loneReport.missingDependencies].sort()).toEqual([...deps].sort())
      // A profile change never requires a migration: migrations cover
      // the full schema and disabling unregisters without dropping
      // tables or data (A05 semantics, re-verified here per module).
      expect(lone.migrationRequired).toBe(false)

      const complete = planModuleProfile({
        full,
        current: new Set<ModuleId>(),
        requested: closure,
        sites: [],
      })
      const completeReport = complete.modules.find((report) => report.id === entry.id)!
      expect(completeReport.missingDependencies).toEqual([])
      expect(complete.diff.addedCollections.length).toBe(claimsOf(closure).collections)
    })
  }

  it('with the all profile running, every module reports registered with no drift', () => {
    const plan = planModuleProfile({
      full,
      current: parseEnabledModules('all'),
      requested: parseEnabledModules('all'),
      sites: [],
    })
    for (const report of plan.modules) {
      expect(report.effectiveState, report.id).toBe('registered')
    }
    expect(plan.restartRequired).toBe(false)
  })

  it('site preferences stay restrict-only for every module: a preference cannot create a registration', () => {
    // The workbook contract, checked across the whole map at once:
    // requesting every module for one site while the deployment runs
    // floor must leave the site's effective set empty (all denied),
    // because a site preference may restrict a registered feature but
    // cannot create tables or grant authority.
    const plan = planModuleProfile({
      full,
      current: new Set<ModuleId>(),
      requested: new Set<ModuleId>(),
      sites: [{ id: 'site-a10' }],
    })
    expect(plan.modules.every((report) => report.effectiveState === 'unregistered')).toBe(true)
  })
})
