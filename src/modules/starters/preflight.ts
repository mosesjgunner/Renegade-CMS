import { satisfies } from 'semver'

import { getModuleBoundaryRecords, parseEnabledModules, type ModuleId } from '../module-registry'
import { RENEGADE_PRESENTATION_VERSION } from '../presentation/contracts'
import { themes } from '../public/contracts'
import { componentRegistry, type LayoutBlock } from '../public/page-builder'
import type { StarterDefinition, StarterLayoutDef } from './contracts'

/**
 * SITE-02 PX-11 — starter capability preflight.
 *
 * The evaluator is a pure function over (starter declaration, target
 * install profile): no Payload, no I/O, so every rule is fixtureable
 * against synthetic profiles. The service layer derives the profile
 * from the running install (starters/service.ts `deriveInstallProfile`)
 * and the install path refuses on a `refused` verdict BEFORE anything
 * is staged, journaled, or written — a refused install leaves the
 * target site byte-identical by construction.
 *
 * Rules implement draft §6: resolve declared required/optional
 * modules, provider configuration, supported component versions and
 * assets; present the plan before mutation; never enable an
 * unauthorized module, install executable code, or silently produce a
 * nonfunctional demo. Every finding is plain language with the exact
 * next action where one exists.
 */

export type InstallProfile = {
  /** The running presentation contract version (RENEGADE_PRESENTATION_VERSION). */
  presentationVersion: string
  /** Collection slugs registered in the running Payload config. */
  registeredCollections: readonly string[]
  /** Explicit deployment state for optional modules that own no Payload collections. */
  configuredModules?: readonly ModuleId[]
  /**
   * Provider configuration probed by the service layer, keyed by the
   * provider ids starter declarations name. A missing key probes as
   * unconfigured.
   */
  providerStates: Readonly<Record<string, boolean>>
}

export type PreflightFinding = {
  severity: 'blocker' | 'warning'
  code:
    | 'presentation-version'
    | 'theme-missing'
    | 'component-missing'
    | 'component-version'
    | 'component-props'
    | 'variant-undeclared'
    | 'module-required'
    | 'module-optional'
    | 'module-off-block'
    | 'collection-missing'
    | 'provider-unconfigured'
  message: string
  nextAction?: string
}

/** Dependency provenance (draft §6): where each requirement came from. */
export type PreflightProvenanceEntry = {
  kind: 'module' | 'collection' | 'component' | 'provider'
  id: string
  required: boolean
  source: string
  satisfied: boolean
}

export type StarterPreflightReport = {
  starterId: StarterDefinition['id']
  starterVersion: string
  verdict: 'ready' | 'ready-with-warnings' | 'refused'
  findings: PreflightFinding[]
  provenance: PreflightProvenanceEntry[]
}

const moduleTitle = (id: string): string =>
  (getModuleBoundaryRecords() as Record<string, { title?: string }>)[id]?.title ?? id

const moduleEnableAction = (id: string): string =>
  `Enable the ${moduleTitle(id)} module (add "${id}" to RENEGADE_MODULES) and restart the application, then install again.`

/**
 * Collection-backed modules require every owned collection to be registered.
 * Collectionless modules cannot be inferred from collections and require
 * explicit, server-derived deployment configuration.
 */
export function deriveEnabledModules(
  registeredCollections: readonly string[],
  configuredModules: readonly ModuleId[] = [],
): ReadonlySet<ModuleId> {
  const registered = new Set(registeredCollections)
  const enabled = new Set<ModuleId>()
  for (const record of Object.values(getModuleBoundaryRecords())) {
    if (
      record.collections.length === 0
        ? configuredModules.includes(record.id)
        : record.collections.every((slug) => registered.has(slug))
    )
      enabled.add(record.id)
  }
  return enabled
}

/** The module that owns a collection slug, if any (for precise messages). */
export function moduleOwningCollection(slug: string): ModuleId | undefined {
  for (const record of Object.values(getModuleBoundaryRecords()))
    if ((record.collections as readonly string[]).includes(slug)) return record.id
  return undefined
}

function isBlockShape(value: unknown): value is LayoutBlock {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as { component?: unknown; componentVersion?: unknown }
  return typeof candidate.component === 'string' && Number.isInteger(candidate.componentVersion)
}

/**
 * Every block in a layout definition, recursively: container slot
 * children and resolved pattern bodies nest blocks inside props, so
 * the walk follows the whole object graph and collects anything
 * block-shaped. Cycle-safe via a visited set.
 */
export function collectLayoutBlocks(layout: StarterLayoutDef): LayoutBlock[] {
  const blocks: LayoutBlock[] = []
  const visited = new Set<object>()
  const walk = (value: unknown): void => {
    if (!value || typeof value !== 'object' || visited.has(value)) return
    visited.add(value)
    if (isBlockShape(value)) blocks.push(value)
    for (const entry of Object.values(value as Record<string, unknown>)) walk(entry)
  }
  walk(layout.blocks)
  return blocks
}

export function evaluateStarterPreflight(
  starter: StarterDefinition,
  profile: InstallProfile,
): StarterPreflightReport {
  const findings: PreflightFinding[] = []
  const provenance: PreflightProvenanceEntry[] = []
  const registered = new Set(profile.registeredCollections)
  const enabledModules = deriveEnabledModules(
    profile.registeredCollections,
    profile.configuredModules,
  )
  const requirements = starter.requirements

  // 1. Presentation contract range.
  const presentationOk = satisfies(profile.presentationVersion, requirements.presentation, {
    includePrerelease: true,
  })
  if (!presentationOk)
    findings.push({
      severity: 'blocker',
      code: 'presentation-version',
      message: `"${starter.name}" needs presentation contract ${requirements.presentation}, but this install runs ${profile.presentationVersion}.`,
      nextAction:
        'Upgrade the application to a release whose presentation contract satisfies the starter, then install again.',
    })

  // 2. The starter's theme must be registered on this install.
  const themeOk = Object.hasOwn(themes, starter.themeId)
  if (!themeOk)
    findings.push({
      severity: 'blocker',
      code: 'theme-missing',
      message: `"${starter.name}" is built for the "${starter.themeId}" theme, which this install does not provide.`,
      nextAction: 'Install a build that ships the theme, or choose a different starter.',
    })

  // 3. Starter-level module requirements.
  for (const moduleId of requirements.requiredModules) {
    const satisfiedModule = enabledModules.has(moduleId)
    provenance.push({
      kind: 'module',
      id: moduleId,
      required: true,
      source: `starter "${starter.id}" requirements`,
      satisfied: satisfiedModule,
    })
    if (!satisfiedModule)
      findings.push({
        severity: 'blocker',
        code: 'module-required',
        message: `"${starter.name}" needs the ${moduleTitle(moduleId)} module, which is not enabled on this install. Installing now would leave its ${moduleTitle(moduleId).toLowerCase()} content out entirely.`,
        nextAction: moduleEnableAction(moduleId),
      })
  }
  for (const moduleId of requirements.optionalModules) {
    const satisfiedModule = enabledModules.has(moduleId)
    provenance.push({
      kind: 'module',
      id: moduleId,
      required: false,
      source: `starter "${starter.id}" requirements`,
      satisfied: satisfiedModule,
    })
    if (!satisfiedModule)
      findings.push({
        severity: 'warning',
        code: 'module-optional',
        message: `The ${moduleTitle(moduleId)} module is not enabled, so the parts of "${starter.name}" that use it will show their unavailable state until it is.`,
        nextAction: moduleEnableAction(moduleId),
      })
  }

  // 4. Required collections.
  for (const slug of requirements.requiredCollections) {
    const present = registered.has(slug)
    provenance.push({
      kind: 'collection',
      id: slug,
      required: true,
      source: `starter "${starter.id}" requirements`,
      satisfied: present,
    })
    if (!present) {
      const owner = moduleOwningCollection(slug)
      findings.push({
        severity: 'blocker',
        code: 'collection-missing',
        message: owner
          ? `"${starter.name}" stores content in "${slug}", which belongs to the ${moduleTitle(owner)} module — and that module is not enabled on this install.`
          : `"${starter.name}" stores content in "${slug}", which this install does not register.`,
        nextAction: owner
          ? moduleEnableAction(owner)
          : 'Upgrade the application to a release that registers this collection, then install again.',
      })
    }
  }

  // 5. Per-block component checks across every layout the starter installs.
  const layouts: Array<{ layout: StarterLayoutDef }> = [
    ...starter.templates.map((layout) => ({ layout })),
    ...starter.patterns.map((layout) => ({ layout })),
    ...starter.globals.map((layout) => ({ layout })),
    ...starter.layouts.map((layout) => ({ layout })),
  ]
  const seenComponentFindings = new Set<string>()
  for (const { layout } of layouts) {
    for (const block of collectLayoutBlocks(layout)) {
      const where = `${layout.surface} "${layout.name}" (${layout.path}), block ${block.id}`
      const definition = Object.hasOwn(componentRegistry, block.component)
        ? componentRegistry[block.component]
        : undefined
      if (!definition) {
        provenance.push({
          kind: 'component',
          id: `${block.component}@${block.componentVersion}`,
          required: true,
          source: where,
          satisfied: false,
        })
        const key = `missing:${block.component}`
        if (!seenComponentFindings.has(key)) {
          seenComponentFindings.add(key)
          findings.push({
            severity: 'blocker',
            code: 'component-missing',
            message: `The ${where} uses component "${block.component}", which this install does not provide. It would render as an unavailable section.`,
            nextAction:
              'Upgrade the application to a release that provides this component, or choose a different starter.',
          })
        }
        continue
      }
      if (definition.version !== block.componentVersion) {
        provenance.push({
          kind: 'component',
          id: `${block.component}@${block.componentVersion}`,
          required: true,
          source: where,
          satisfied: false,
        })
        const key = `version:${block.component}@${block.componentVersion}`
        if (!seenComponentFindings.has(key)) {
          seenComponentFindings.add(key)
          findings.push({
            severity: 'blocker',
            code: 'component-version',
            message: `The ${where} uses "${block.component}" version ${block.componentVersion}, but this install provides version ${definition.version}.`,
            nextAction:
              'Upgrade the application (or the starter) so the component versions agree, then install again.',
          })
        }
        continue
      }
      let propErrors: string[] = []
      try {
        propErrors = definition.validate(block.props)
      } catch (error) {
        propErrors = [error instanceof Error ? error.message : 'Component validation failed.']
      }
      for (const propError of propErrors)
        findings.push({
          severity: 'blocker',
          code: 'component-props',
          message: `The ${where} would not render: ${propError}`,
          nextAction: 'Fix the starter definition so the block validates, then install again.',
        })
      // Named-variant selection (PX-03/PX-04 filed forward): a block
      // may select a variant by the typed `variant` prop; the
      // selection is installable only when the component declares
      // that name — the same rule validatePackage applies to theme
      // package approvals.
      const selectedVariant = block.props?.variant
      if (typeof selectedVariant === 'string' && selectedVariant) {
        const declared = definition.variants ?? []
        if (!declared.includes(selectedVariant))
          findings.push({
            severity: 'blocker',
            code: 'variant-undeclared',
            message: `The ${where} selects the "${selectedVariant}" variant of "${block.component}", but this install's component declares only ${declared.length ? declared.map((name) => `"${name}"`).join(', ') : 'no named variants'}. The selection would be silently ignored.`,
            nextAction:
              'Change the starter to a declared variant, or upgrade the application to a component that declares it.',
          })
      }
      for (const moduleId of definition.requiresModules ?? []) {
        const satisfiedModule = enabledModules.has(moduleId as ModuleId)
        provenance.push({
          kind: 'module',
          id: moduleId,
          required: requirements.requiredModules.includes(moduleId as ModuleId),
          source: `${where} ("${definition.label}")`,
          satisfied: satisfiedModule,
        })
        if (satisfiedModule) continue
        if (requirements.requiredModules.includes(moduleId as ModuleId)) {
          // Already reported once at starter level (check 3); do not
          // repeat the blocker per block.
          continue
        }
        const key = `block-module:${block.component}:${moduleId}`
        if (seenComponentFindings.has(key)) continue
        seenComponentFindings.add(key)
        findings.push({
          severity: 'warning',
          code: 'module-off-block',
          message: `"${definition.label}" blocks (used in ${layout.surface} "${layout.name}") need the ${moduleTitle(moduleId)} module, which is not enabled. Those blocks will show their unavailable state until it is.`,
          nextAction: moduleEnableAction(moduleId),
        })
      }
      provenance.push({
        kind: 'component',
        id: `${block.component}@${block.componentVersion}`,
        required: true,
        source: where,
        satisfied: true,
      })
    }
  }

  // 6. Optional provider configuration.
  for (const provider of requirements.optionalProviders) {
    const configured = profile.providerStates[provider.id] === true
    provenance.push({
      kind: 'provider',
      id: provider.id,
      required: false,
      source: `starter "${starter.id}" requirements`,
      satisfied: configured,
    })
    if (!configured)
      findings.push({
        severity: 'warning',
        code: 'provider-unconfigured',
        message: `No ${provider.label.toLowerCase()} is configured for this site yet. "${starter.name}" installs fully without one, but the related feature stays in its unconfigured state until you set it up.`,
        nextAction: provider.nextAction,
      })
  }

  const verdict = findings.some((finding) => finding.severity === 'blocker')
    ? 'refused'
    : findings.length > 0
      ? 'ready-with-warnings'
      : 'ready'
  return { starterId: starter.id, starterVersion: starter.version, verdict, findings, provenance }
}

/** The profile of the install this process is running (no site probes). */
export function currentInstallProfile(registeredCollections: readonly string[]): InstallProfile {
  return {
    presentationVersion: RENEGADE_PRESENTATION_VERSION,
    registeredCollections,
    configuredModules: [...parseEnabledModules(process.env.RENEGADE_MODULES)],
    providerStates: {},
  }
}
