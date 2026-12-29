import type { PayloadRegistrations } from './core/payload-domains'
import {
  OPTIONAL_MODULES,
  assertCollectionCountWithinLimit,
  gatePayloadRegistrations,
  parseEnabledModules,
  type ModuleId,
} from './module-registry'

/**
 * EXTENSION-PRO A05 — the registry-backed module adapter.
 *
 * The module registry (`module-registry.ts`) decides what a deployment
 * registers, but until this pass nothing could *show* the difference
 * between the profile an operator asked for and the profile that is
 * actually running, nor plan a change before applying it. This adapter
 * is that read/plan layer. Everything here is derived from executable
 * registrations — the composed `PayloadRegistrations` plus the
 * manifest — never from a hand-maintained copy of the module list.
 *
 * Vocabulary, kept distinct on purpose (A02's lifecycle-truth split,
 * applied to native modules):
 * - requested: the profile an operator asked for (target state).
 * - registered: what the currently running profile actually registers
 *   (observed by gating the composed registrations with the running
 *   profile).
 * - effective: 'registered' when requested and registered agree for a
 *   module, 'drift' when they differ — a profile change only takes
 *   effect at restart, so drift is the normal state between an apply
 *   and the restart it schedules.
 *
 * Dependencies between native modules are not declared in the
 * manifest (the manifest type has no dependency field). They are
 * derived here from the registrations themselves: a module depends on
 * another module when one of its collections/globals carries a
 * relationship or upload field pointing at a collection the other
 * module owns. The gate prunes such fields when the target module is
 * off, so a missing dependency degrades the dependent module (fields
 * pruned) instead of breaking the boot — the plan reports both the
 * closure and exactly which fields would be pruned.
 */

export type ModuleDiagnostic = {
  severity: 'error' | 'warning'
  code: string
  module?: ModuleId
  message: string
}

export type ModuleDependencyEdge = {
  from: ModuleId
  to: ModuleId
  /** Slugs of `from`'s collections/globals that reference `to`'s collections. */
  via: string[]
}

type FieldLike = {
  name?: string
  type?: string
  relationTo?: string | string[]
  fields?: FieldLike[]
  blocks?: { fields?: FieldLike[] }[]
  tabs?: { fields?: FieldLike[] }[]
}

function ownershipMaps(): {
  collections: Map<string, ModuleId>
  globals: Map<string, ModuleId>
} {
  const collections = new Map<string, ModuleId>()
  const globals = new Map<string, ModuleId>()
  for (const entry of OPTIONAL_MODULES) {
    for (const slug of entry.collections) collections.set(slug, entry.id)
    for (const slug of entry.globals ?? []) globals.set(slug, entry.id)
  }
  return { collections, globals }
}

function walkFields(
  fields: readonly FieldLike[] | undefined,
  visit: (field: FieldLike) => void,
): void {
  for (const field of fields ?? []) {
    visit(field)
    walkFields(field.fields, visit)
    for (const block of field.blocks ?? []) walkFields(block.fields, visit)
    for (const tab of field.tabs ?? []) walkFields(tab.fields, visit)
  }
}

/** Derive cross-module dependency edges from the composed registrations. */
export function deriveModuleDependencies(full: PayloadRegistrations): {
  edges: ModuleDependencyEdge[]
  dependencies: Map<ModuleId, Set<ModuleId>>
} {
  const { collections, globals } = ownershipMaps()
  const ownerOf = (slug: string) => collections.get(slug) ?? globals.get(slug)
  const via = new Map<string, Set<string>>()
  const dependencies = new Map<ModuleId, Set<ModuleId>>()

  const scan = (owner: ModuleId | undefined, slug: string, fields: readonly FieldLike[]) => {
    if (!owner) return
    walkFields(fields, (field) => {
      if ((field.type !== 'relationship' && field.type !== 'upload') || !field.relationTo) return
      const targets = Array.isArray(field.relationTo) ? field.relationTo : [field.relationTo]
      for (const target of targets) {
        const targetOwner = ownerOf(target)
        if (!targetOwner || targetOwner === owner) continue
        if (!dependencies.has(owner)) dependencies.set(owner, new Set())
        dependencies.get(owner)!.add(targetOwner)
        const key = `${owner}->${targetOwner}`
        if (!via.has(key)) via.set(key, new Set())
        via.get(key)!.add(slug)
      }
    })
  }

  for (const collection of full.collections)
    scan(collections.get(collection.slug), collection.slug, collection.fields as FieldLike[])
  for (const global of full.globals)
    scan(globals.get(global.slug), global.slug, global.fields as FieldLike[])

  const edges: ModuleDependencyEdge[] = [...dependencies.entries()].flatMap(([from, targets]) =>
    [...targets].map((to) => ({ from, to, via: [...(via.get(`${from}->${to}`) ?? [])].sort() })),
  )
  edges.sort((a, b) => `${a.from}->${a.to}`.localeCompare(`${b.from}->${b.to}`))
  return { edges, dependencies }
}

/** Transitive closure of the requested set over the dependency map (cycle-safe, includes the requested ids). */
export function dependencyClosure(
  requested: ReadonlySet<ModuleId>,
  dependencies: ReadonlyMap<ModuleId, ReadonlySet<ModuleId>>,
): Set<ModuleId> {
  const closure = new Set<ModuleId>(requested)
  const queue = [...requested]
  while (queue.length) {
    const current = queue.shift()!
    for (const next of dependencies.get(current) ?? []) {
      if (!closure.has(next)) {
        closure.add(next)
        queue.push(next)
      }
    }
  }
  return closure
}

export type PrunedField = {
  collection: string
  field: string
  targets: string[]
}

/** Relationship/upload fields of `moduleId`'s entities that the gate would prune under `profile`. */
function prunedFieldsFor(
  full: PayloadRegistrations,
  moduleId: ModuleId,
  profile: ReadonlySet<ModuleId>,
): PrunedField[] {
  const { collections, globals } = ownershipMaps()
  let gatedCollections: PayloadRegistrations['collections'] = []
  try {
    gatedCollections = gatePayloadRegistrations(full, {
      enabled: new Set(profile),
    }).collections
  } catch {
    // A set that cannot be gated is reported by the caller's own
    // schema diagnostics; pruning detail is unavailable for it.
    return []
  }
  const registered = new Set(gatedCollections.map((c) => c.slug))
  const isRegistered = (slug: string) => registered.has(slug) || slug.startsWith('payload-')
  const pruned: PrunedField[] = []
  const scan = (slug: string, fields: readonly FieldLike[]) =>
    walkFields(fields, (field) => {
      if ((field.type !== 'relationship' && field.type !== 'upload') || !field.relationTo) return
      const targets = Array.isArray(field.relationTo) ? field.relationTo : [field.relationTo]
      const missing = targets.filter((target) => !isRegistered(target))
      if (missing.length && (targets.length === 1 || missing.length === targets.length))
        pruned.push({ collection: slug, field: field.name ?? '(unnamed)', targets: missing })
    })
  for (const collection of full.collections)
    if (collections.get(collection.slug) === moduleId)
      scan(collection.slug, collection.fields as FieldLike[])
  for (const global of full.globals)
    if (globals.get(global.slug) === moduleId) scan(global.slug, global.fields as FieldLike[])
  return pruned
}

export type ModuleStateReport = {
  id: ModuleId
  title: string
  requestedState: 'enabled' | 'disabled'
  registeredState: 'registered' | 'unregistered' | 'partial'
  effectiveState: 'registered' | 'unregistered' | 'drift'
  dependencies: ModuleId[]
  dependencyClosure: ModuleId[]
  missingDependencies: ModuleId[]
  prunedFields: PrunedField[]
  collections: number
  globals: number
  tasks: number
}

export type ModuleProfileDiff = {
  addedModules: ModuleId[]
  removedModules: ModuleId[]
  addedCollections: string[]
  removedCollections: string[]
  addedGlobals: string[]
  removedGlobals: string[]
  addedTasks: string[]
  removedTasks: string[]
}

export type AffectedSite = {
  id: string
  name?: string
  impact: 'gains-features' | 'loses-features' | 'mixed' | 'unchanged'
}

export type ModuleProfilePlan = {
  current: ModuleId[]
  requested: ModuleId[]
  modules: ModuleStateReport[]
  diff: ModuleProfileDiff
  migrationRequired: boolean
  migrationReason: string
  restartRequired: boolean
  restartReason: string
  affectedSites: AffectedSite[]
  diagnostics: ModuleDiagnostic[]
}

export type ModuleSiteInput = { id: string; name?: string }

function slugDiff(before: readonly string[], after: readonly string[]) {
  const beforeSet = new Set(before)
  const afterSet = new Set(after)
  return {
    added: after.filter((slug) => !beforeSet.has(slug)).sort(),
    removed: before.filter((slug) => !afterSet.has(slug)).sort(),
  }
}

/**
 * Plan a profile change: requested vs registered per module, dependency
 * closure, configuration diff, affected sites, and migration/restart
 * requirements. Never throws for a bad profile — problems are returned
 * as diagnostics so an operator (or the apply job's preflight) can show
 * them. `current` is the running profile; `requested` (or
 * `requestedRaw`, parsed with the registry's own parser) is the target.
 */
export function planModuleProfile(input: {
  full: PayloadRegistrations
  current: ReadonlySet<ModuleId>
  requested?: ReadonlySet<ModuleId>
  requestedRaw?: string
  sites?: readonly ModuleSiteInput[]
}): ModuleProfilePlan {
  const diagnostics: ModuleDiagnostic[] = []
  let requested: Set<ModuleId>
  if (input.requested) {
    requested = new Set(input.requested)
  } else {
    try {
      requested = parseEnabledModules(input.requestedRaw)
    } catch (error) {
      diagnostics.push({
        severity: 'error',
        code: 'unknown-module',
        message: error instanceof Error ? error.message : String(error),
      })
      // Keep planning with the parseable remainder so the operator sees
      // the rest of the picture alongside the error.
      const remainder = (input.requestedRaw ?? '')
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry) => entry && entry !== 'all')
      requested = new Set()
      for (const entry of OPTIONAL_MODULES)
        if (remainder.includes(entry.id)) requested.add(entry.id)
      if ((input.requestedRaw ?? '').trim().toLowerCase() === 'all')
        requested = new Set(OPTIONAL_MODULES.map((entry) => entry.id))
    }
  }

  // Schema compatibility: every manifest slug must exist in the composed
  // registrations (the registry's build-time assert, surfaced as a
  // diagnostic instead of a throw).
  const fullCollections = new Set(input.full.collections.map((c) => c.slug))
  const fullGlobals = new Set(input.full.globals.map((g) => g.slug))
  const fullTasks = new Set(input.full.tasks.map((t) => t.slug))
  for (const entry of OPTIONAL_MODULES) {
    for (const slug of entry.collections)
      if (!fullCollections.has(slug))
        diagnostics.push({
          severity: 'error',
          code: 'schema-incompatible',
          module: entry.id,
          message: `Module "${entry.id}" claims collection "${slug}", which is not in the composed registrations. The registry manifest is out of sync with the codebase.`,
        })
    for (const slug of entry.globals ?? [])
      if (!fullGlobals.has(slug))
        diagnostics.push({
          severity: 'error',
          code: 'schema-incompatible',
          module: entry.id,
          message: `Module "${entry.id}" claims global "${slug}", which is not in the composed registrations.`,
        })
    for (const slug of entry.tasks ?? [])
      if (!fullTasks.has(slug))
        diagnostics.push({
          severity: 'error',
          code: 'schema-incompatible',
          module: entry.id,
          message: `Module "${entry.id}" claims task "${slug}", which is not in the composed registrations.`,
        })
  }

  const { dependencies } = deriveModuleDependencies(input.full)
  const closure = dependencyClosure(requested, dependencies)

  // Gating itself asserts manifest/registration agreement and throws on
  // a broken set; the planner's job is to *report* that, so gate
  // defensively and fall back to empty registration sets for the diff.
  const gateSafely = (enabled: Set<ModuleId>): PayloadRegistrations => {
    try {
      return gatePayloadRegistrations(input.full, { enabled })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!diagnostics.some((entry) => entry.message === message))
        diagnostics.push({
          severity: 'error',
          code: 'schema-incompatible',
          message: `The composed registrations cannot be gated: ${message}`,
        })
      return { collections: [], globals: [], tasks: [] }
    }
  }
  const currentGated = gateSafely(new Set(input.current))
  const requestedGated = gateSafely(requested)
  const currentCollections = new Set(currentGated.collections.map((c) => c.slug))
  const requestedCollections = new Set(requestedGated.collections.map((c) => c.slug))
  const currentGlobals = new Set(currentGated.globals.map((g) => g.slug))
  const currentTasks = new Set(currentGated.tasks.map((t) => t.slug))

  const modules: ModuleStateReport[] = OPTIONAL_MODULES.map((entry) => {
    // Registration is measured across every claim kind, not just
    // collections: a tasks-only module (APP-PRO's app-builder, which
    // claims no collections) is registered when its tasks are gated
    // in and unregistered when they are not.
    const claims = [
      ...entry.collections.map((slug) => currentCollections.has(slug)),
      ...(entry.globals ?? []).map((slug) => currentGlobals.has(slug)),
      ...(entry.tasks ?? []).map((slug) => currentTasks.has(slug)),
    ]
    const owned = claims.filter(Boolean).length
    const registeredState =
      owned === 0 ? 'unregistered' : owned === claims.length ? 'registered' : 'partial'
    const requestedState = requested.has(entry.id) ? 'enabled' : 'disabled'
    const agrees =
      (requestedState === 'enabled' && registeredState === 'registered') ||
      (requestedState === 'disabled' && registeredState === 'unregistered')
    const direct = [...(dependencies.get(entry.id) ?? [])].sort()
    const ownClosure = dependencyClosure(new Set([entry.id]), dependencies)
    ownClosure.delete(entry.id)
    return {
      id: entry.id,
      title: entry.title,
      requestedState,
      registeredState,
      effectiveState: agrees
        ? registeredState === 'registered'
          ? 'registered'
          : 'unregistered'
        : 'drift',
      dependencies: direct,
      dependencyClosure: [...ownClosure].sort(),
      missingDependencies: requested.has(entry.id)
        ? [...ownClosure].filter((id) => !requested.has(id)).sort()
        : [],
      prunedFields: requested.has(entry.id) ? prunedFieldsFor(input.full, entry.id, requested) : [],
      collections: entry.collections.length,
      globals: (entry.globals ?? []).length,
      tasks: (entry.tasks ?? []).length,
    }
  })

  for (const report of modules)
    if (report.missingDependencies.length)
      diagnostics.push({
        severity: 'error',
        code: 'missing-dependencies',
        module: report.id,
        message:
          `Module "${report.id}" references collections owned by ${report.missingDependencies.join(', ')}, ` +
          `which the requested profile does not enable. The gate would prune those relationship fields, ` +
          `leaving "${report.id}" degraded. Add the missing modules or explicitly accept the pruning.`,
      })

  const collections = slugDiff(
    currentGated.collections.map((c) => c.slug),
    requestedGated.collections.map((c) => c.slug),
  )
  const globals = slugDiff(
    currentGated.globals.map((g) => g.slug),
    requestedGated.globals.map((g) => g.slug),
  )
  const tasks = slugDiff(
    currentGated.tasks.map((t) => t.slug),
    requestedGated.tasks.map((t) => t.slug),
  )
  const addedModules = modules
    .filter((entry) => entry.requestedState === 'enabled' && entry.registeredState !== 'registered')
    .map((entry) => entry.id)
  const removedModules = modules
    .filter(
      (entry) => entry.requestedState === 'disabled' && entry.registeredState === 'registered',
    )
    .map((entry) => entry.id)

  const hasDiff =
    addedModules.length > 0 ||
    removedModules.length > 0 ||
    collections.added.length > 0 ||
    collections.removed.length > 0
  const restartRequired = hasDiff

  // Collection-count guard on the requested profile, as a diagnostic.
  try {
    assertCollectionCountWithinLimit(
      requestedGated.collections.filter((c) => c.lockDocuments !== false).length,
      {
        warn: (message) =>
          diagnostics.push({ severity: 'warning', code: 'collection-count', message }),
      },
    )
  } catch (error) {
    diagnostics.push({
      severity: 'error',
      code: 'collection-limit',
      message: error instanceof Error ? error.message : String(error),
    })
  }

  const impact: AffectedSite['impact'] = !hasDiff
    ? 'unchanged'
    : addedModules.length && removedModules.length
      ? 'mixed'
      : addedModules.length
        ? 'gains-features'
        : 'loses-features'

  return {
    current: [...input.current].sort(),
    requested: [...requested].sort(),
    modules,
    diff: {
      addedModules,
      removedModules,
      addedCollections: collections.added,
      removedCollections: collections.removed,
      addedGlobals: globals.added,
      removedGlobals: globals.removed,
      addedTasks: tasks.added,
      removedTasks: tasks.removed,
    },
    migrationRequired: false,
    migrationReason:
      'Migrations cover the full schema independent of profile (gated-off module tables remain in the database), so a profile change is a registration change only and never requires a new migration.',
    restartRequired,
    restartReason: restartRequired
      ? 'The module profile is read once at boot (payload.config), so a changed profile takes effect only after a controlled restart.'
      : 'Requested profile matches the running profile; no restart required.',
    // Modules are deployment-scoped registrations: a profile change
    // reaches every site on the deployment. Per-site preferences can
    // only restrict from there (resolveSiteModules).
    affectedSites: (input.sites ?? []).map((site) => ({ id: site.id, name: site.name, impact })),
    diagnostics,
  }
}

/**
 * Preflight: the plan's error diagnostics. Missing-dependency errors
 * can be downgraded by an operator who explicitly accepts the gate's
 * field pruning; every other error always blocks.
 */
export function preflightModuleProfile(
  plan: ModuleProfilePlan,
  options: { acceptMissingDependencies?: boolean } = {},
): ModuleDiagnostic[] {
  return plan.diagnostics.filter(
    (diagnostic) =>
      diagnostic.severity === 'error' &&
      !(options.acceptMissingDependencies && diagnostic.code === 'missing-dependencies'),
  )
}

export type SiteModulePreference = {
  /** Registered modules this site turns off for itself. */
  restrict?: readonly string[]
  /** Modules this site asks to have. Only registered modules can ever be effective. */
  enable?: readonly string[]
}

export type SiteModuleResolution = {
  effective: ModuleId[]
  denied: { module: string; reason: string }[]
}

/**
 * Resolve per-site module preferences against the deployment's
 * registered set. A preference may only restrict a registered feature;
 * it can never make an unregistered module effective (no tables, no
 * authority created). Resolution is per site by construction — one
 * site's preference is never read while resolving another's.
 */
export function resolveSiteModules(
  registered: ReadonlySet<ModuleId>,
  preferences: Readonly<Record<string, SiteModulePreference>>,
): { sites: Record<string, SiteModuleResolution>; diagnostics: ModuleDiagnostic[] } {
  const validIds = new Set<string>(OPTIONAL_MODULES.map((entry) => entry.id))
  const sites: Record<string, SiteModuleResolution> = {}
  const diagnostics: ModuleDiagnostic[] = []
  for (const [siteId, preference] of Object.entries(preferences)) {
    const denied: SiteModuleResolution['denied'] = []
    const effective = new Set<ModuleId>(registered)
    for (const id of preference.restrict ?? []) {
      if (!validIds.has(id)) {
        diagnostics.push({
          severity: 'error',
          code: 'unknown-module',
          message: `Site "${siteId}" restricts unknown module "${id}".`,
        })
        continue
      }
      effective.delete(id as ModuleId)
    }
    for (const id of preference.enable ?? []) {
      if (!validIds.has(id)) {
        denied.push({ module: id, reason: `Unknown module "${id}".` })
        continue
      }
      if (!registered.has(id as ModuleId))
        denied.push({
          module: id,
          reason:
            `Module "${id}" is not registered on this deployment. A site preference cannot ` +
            `register a module, create its tables, or grant authority; an operator must enable ` +
            `it in the deployment profile first.`,
        })
    }
    sites[siteId] = { effective: [...effective].sort(), denied }
  }
  return { sites, diagnostics }
}

/** The exportable, self-host profile config. Deterministic: modules sorted, stable key order. */
export function exportModuleProfile(requested: ReadonlySet<ModuleId>): string {
  const modules = [...requested].sort()
  return `${JSON.stringify(
    {
      version: 1,
      modules,
      env: `RENEGADE_MODULES=${modules.join(',')}`,
      source: 'module-registry',
    },
    null,
    2,
  )}\n`
}

/** Parse an exported profile config back into a module set. Throws on unsupported version or unknown ids. */
export function parseModuleProfileExport(text: string): Set<ModuleId> {
  const parsed = JSON.parse(text) as { version?: unknown; modules?: unknown }
  if (parsed.version !== 1)
    throw new Error(
      `Unsupported module profile export version: ${JSON.stringify(parsed.version)}. Expected 1.`,
    )
  if (!Array.isArray(parsed.modules) || parsed.modules.some((entry) => typeof entry !== 'string'))
    throw new Error('Module profile export must carry a "modules" array of module id strings.')
  return parseEnabledModules(parsed.modules.join(','))
}
