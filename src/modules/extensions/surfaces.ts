/**
 * EXTENSION-PRO A07: native UI and content surfaces.
 *
 * The host side of the A01 contribution model. Six host slots (menu,
 * dashboard, settings, account, public theme, Puck) accept placements
 * that reference contributions by their stable plugin-qualified IDs.
 * Placements are HOST data: they are stored by the host, keyed by
 * contribution ID, and they survive the plugin being disabled, removed
 * and reinstalled — rendering resolves whatever the currently enabled
 * extensions actually provide and falls back exactly as the A01 freeze
 * specifies (error node on staff surfaces, omission + logged code on
 * public surfaces). Nothing here injects Payload schema at runtime:
 * custom records live in one scoped generic store, validated against
 * versioned definitions registered in code.
 */
import { randomUUID } from 'node:crypto'

import {
  applyPropMigrationsV1,
  canonicalJsonV1,
  resolveContributionV1,
  validateExtensionDescriptorV1,
  type ContributionSurfaceV1,
  type ExtensionContributionV1,
  type ExtensionDescriptorV1,
  type ViewNodeV1,
} from './contract-v1'
import type { ExtensionRecord } from './lifecycle'
import type { LayoutBlock, PageLayout } from '../public/page-builder'
import {
  bindFormValues,
  bindStoredProps,
  renderViewNodeHtml,
  sanitizeViewNodeV1,
  type SanitizedViewNode,
} from './view-render'

export class SurfaceError extends Error {
  readonly code: string
  readonly status: number
  readonly details?: readonly { field: string; message: string }[]

  constructor(
    code: string,
    message: string,
    status = 422,
    details?: readonly { field: string; message: string }[],
  ) {
    super(message)
    this.name = 'SurfaceError'
    this.code = code
    this.status = status
    this.details = details
  }
}

/* ------------------------------------------------------------------ */
/* Slots                                                               */
/* ------------------------------------------------------------------ */

export type SurfaceSlotId = 'menu' | 'dashboard' | 'settings' | 'account' | 'public-theme' | 'puck'

export type SurfaceSlot = {
  id: SurfaceSlotId
  surface: ContributionSurfaceV1
  label: string
  /** Theme slots a placement on this slot may target (public-theme only). */
  themeSlots?: readonly string[]
}

export const SURFACE_SLOTS: readonly SurfaceSlot[] = [
  { id: 'menu', surface: 'admin', label: 'Admin menu' },
  { id: 'dashboard', surface: 'admin', label: 'Admin dashboard' },
  { id: 'settings', surface: 'admin', label: 'Extension settings' },
  { id: 'account', surface: 'account', label: 'Member account' },
  {
    id: 'public-theme',
    surface: 'public',
    label: 'Public theme',
    themeSlots: ['header', 'footer', 'announcement', 'cta', 'main'],
  },
  { id: 'puck', surface: 'public', label: 'Puck editor' },
]

export function surfaceSlot(id: string): SurfaceSlot | undefined {
  return SURFACE_SLOTS.find((slot) => slot.id === id)
}

/* ------------------------------------------------------------------ */
/* Identity grammar (mirrors the frozen A01 grammar)                   */
/* ------------------------------------------------------------------ */

const SEGMENT = '[a-z0-9]+(?:-[a-z0-9]+)*'
const PLUGIN_KEY_PATTERN = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT})+$`)
const CONTRIBUTION_ID_PATTERN = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT}){2,}$`)
const RECORD_NAME_PATTERN = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT})*$`)
const FIELD_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/

export const pluginOfContribution = (contributionId: string): string =>
  contributionId.split('.').slice(0, -1).join('.')

const byteLength = (value: unknown): number =>
  new TextEncoder().encode(canonicalJsonV1(value)).length

/** Placement props are instance data, bounded well under the message budget. */
export const MAX_PLACEMENT_PROPS_BYTES = 16_384
/** Custom record payloads are bounded the same way, with headroom. */
export const MAX_RECORD_DATA_BYTES = 32_768

/* ------------------------------------------------------------------ */
/* Placements                                                          */
/* ------------------------------------------------------------------ */

export type SurfacePlacementStatus = 'draft' | 'published'

export type SurfacePlacement = {
  id: string
  slot: SurfaceSlotId
  themeSlot: string | null
  contributionId: string
  plugin: string
  siteId: string | null
  props: Record<string, unknown>
  propsVersion: number
  status: SurfacePlacementStatus
  position: number
  createdAt: string
  updatedAt: string
}

export interface SurfacePlacementStore {
  loadAll(): Promise<readonly SurfacePlacement[]>
  save(placement: SurfacePlacement): Promise<SurfacePlacement>
  remove(id: string): Promise<void>
  unavailableReason(): string | null
}

export class InMemorySurfacePlacementStore implements SurfacePlacementStore {
  private readonly placements = new Map<string, SurfacePlacement>()

  async loadAll(): Promise<readonly SurfacePlacement[]> {
    return [...this.placements.values()].map((placement) => structuredClone(placement))
  }

  async save(placement: SurfacePlacement): Promise<SurfacePlacement> {
    this.placements.set(placement.id, structuredClone(placement))
    return structuredClone(placement)
  }

  async remove(id: string): Promise<void> {
    this.placements.delete(id)
  }

  unavailableReason(): string | null {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* Custom record definitions and records                               */
/* ------------------------------------------------------------------ */

export type CustomRecordFieldType = 'text' | 'number' | 'boolean' | 'date' | 'select' | 'json'

export type CustomRecordField = {
  name: string
  type: CustomRecordFieldType
  required?: boolean
  options?: readonly string[]
}

export type CustomRecordDefinition = {
  plugin: string
  name: string
  version: number
  fields: readonly CustomRecordField[]
}

export type CustomRecord = {
  id: string
  plugin: string
  definition: string
  definitionVersion: number
  siteId: string | null
  key: string
  data: Record<string, unknown>
  revision: number
  createdAt: string
  updatedAt: string
}

export interface CustomRecordStore {
  loadAll(): Promise<readonly CustomRecord[]>
  save(record: CustomRecord): Promise<CustomRecord>
  remove(id: string): Promise<void>
  unavailableReason(): string | null
}

export class InMemoryCustomRecordStore implements CustomRecordStore {
  private readonly records = new Map<string, CustomRecord>()

  async loadAll(): Promise<readonly CustomRecord[]> {
    return [...this.records.values()].map((record) => structuredClone(record))
  }

  async save(record: CustomRecord): Promise<CustomRecord> {
    this.records.set(record.id, structuredClone(record))
    return structuredClone(record)
  }

  async remove(id: string): Promise<void> {
    this.records.delete(id)
  }

  unavailableReason(): string | null {
    return null
  }
}

const RECORD_FIELD_TYPES: readonly string[] = [
  'text',
  'number',
  'boolean',
  'date',
  'select',
  'json',
]

const definitionRegistry = new Map<string, CustomRecordDefinition>()
const definitionKey = (plugin: string, name: string, version: number) =>
  `${plugin}\n${name}\n${version}`

/**
 * Record definitions are versioned code artifacts, registered by the
 * owning plugin's host-side module — never accepted over the wire and
 * never turned into Payload schema. Re-registering the identical
 * definition is a no-op; a different shape under the same
 * (plugin, name, version) is a conflict, never a silent pick.
 */
export function registerRecordDefinition(definition: CustomRecordDefinition): void {
  if (!PLUGIN_KEY_PATTERN.test(definition.plugin))
    throw new SurfaceError(
      'records.invalid_definition',
      `Record definition plugin ${JSON.stringify(definition.plugin)} is not a plugin key.`,
      400,
    )
  if (!RECORD_NAME_PATTERN.test(definition.name))
    throw new SurfaceError(
      'records.invalid_definition',
      `Record definition name ${JSON.stringify(definition.name)} violates the ID grammar.`,
      400,
    )
  if (!Number.isInteger(definition.version) || definition.version < 1)
    throw new SurfaceError(
      'records.invalid_definition',
      'Record definition version must be a positive integer.',
      400,
    )
  if (!Array.isArray(definition.fields) || definition.fields.length > 64)
    throw new SurfaceError(
      'records.invalid_definition',
      'Record definitions carry at most 64 fields.',
      400,
    )
  const seen = new Set<string>()
  for (const field of definition.fields) {
    if (!FIELD_NAME_PATTERN.test(field.name) || seen.has(field.name))
      throw new SurfaceError(
        'records.invalid_definition',
        `Record field ${JSON.stringify(field.name)} is invalid or duplicated.`,
        400,
      )
    seen.add(field.name)
    if (!RECORD_FIELD_TYPES.includes(field.type))
      throw new SurfaceError(
        'records.invalid_definition',
        `Record field ${field.name} has unknown type ${JSON.stringify(field.type)}.`,
        400,
      )
    if (field.type === 'select' && (!field.options || field.options.length === 0))
      throw new SurfaceError(
        'records.invalid_definition',
        `Select field ${field.name} requires options.`,
        400,
      )
  }
  const key = definitionKey(definition.plugin, definition.name, definition.version)
  const existing = definitionRegistry.get(key)
  if (existing) {
    if (canonicalJsonV1(existing) === canonicalJsonV1(definition)) return
    throw new SurfaceError(
      'records.conflicting_definition',
      `Record definition ${definition.plugin}/${definition.name} v${definition.version} is already registered with a different shape.`,
      409,
    )
  }
  definitionRegistry.set(key, definition)
}

export function recordDefinition(
  plugin: string,
  name: string,
  version?: number,
): CustomRecordDefinition | null {
  if (version !== undefined)
    return definitionRegistry.get(definitionKey(plugin, name, version)) ?? null
  let latest: CustomRecordDefinition | null = null
  for (const definition of definitionRegistry.values()) {
    if (definition.plugin !== plugin || definition.name !== name) continue
    if (!latest || definition.version > latest.version) latest = definition
  }
  return latest
}

export function recordDefinitions(): readonly CustomRecordDefinition[] {
  return [...definitionRegistry.values()]
}

function validateRecordData(
  definition: CustomRecordDefinition,
  data: Record<string, unknown>,
): { field: string; message: string }[] {
  const errors: { field: string; message: string }[] = []
  for (const field of definition.fields) {
    const present = field.name in data && data[field.name] !== undefined
    if (!present) {
      if (field.required) errors.push({ field: field.name, message: `${field.name} is required` })
      continue
    }
    const value = data[field.name]
    switch (field.type) {
      case 'text':
        if (typeof value !== 'string' || value.length > 10_000)
          errors.push({
            field: field.name,
            message: `${field.name} must be text of at most 10000 characters`,
          })
        break
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value))
          errors.push({ field: field.name, message: `${field.name} must be a finite number` })
        break
      case 'boolean':
        if (typeof value !== 'boolean')
          errors.push({ field: field.name, message: `${field.name} must be true or false` })
        break
      case 'date':
        if (typeof value !== 'string' || Number.isNaN(Date.parse(value)))
          errors.push({ field: field.name, message: `${field.name} must be an ISO date` })
        break
      case 'select':
        if (typeof value !== 'string' || !(field.options ?? []).includes(value))
          errors.push({
            field: field.name,
            message: `${field.name} must be one of ${(field.options ?? []).join(', ')}`,
          })
        break
      case 'json':
        break
    }
  }
  return errors
}

/* ------------------------------------------------------------------ */
/* Native descriptor registry                                          */
/* ------------------------------------------------------------------ */

const nativeDescriptorRegistry = new Map<string, ExtensionDescriptorV1>()

/**
 * In-tree extensions ship their descriptors in code, next to their
 * manifests. Registration validates against the frozen A01 rules;
 * an invalid descriptor never enters the registry.
 */
export function registerNativeDescriptor(descriptor: ExtensionDescriptorV1): void {
  const validation = validateExtensionDescriptorV1(descriptor)
  if (!validation.ok) {
    const first = validation.issues[0]
    throw new SurfaceError(
      first?.code ?? 'descriptor.malformed',
      `Native descriptor for ${descriptor.plugin} is invalid: ${first?.message ?? 'unknown issue'}`,
      422,
    )
  }
  nativeDescriptorRegistry.set(descriptor.plugin, descriptor)
}

export function nativeDescriptors(): ReadonlyMap<string, ExtensionDescriptorV1> {
  return nativeDescriptorRegistry
}

/* ------------------------------------------------------------------ */
/* Inspector                                                           */
/* ------------------------------------------------------------------ */

export type InspectorField = {
  name: string
  label: string
  type: 'text' | 'number' | 'boolean' | 'select' | 'json'
  options?: readonly string[]
  required: boolean
}

/**
 * The typed inspector model for one contribution. Form views expose
 * their declared fields (the values an operator actually edits); every
 * other view exposes its root props with their JSON types. Unknown
 * props are never part of the inspector — they are preserved in
 * storage, not edited blind.
 */
export function inspectorFieldsFor(contribution: ExtensionContributionV1): InspectorField[] {
  const view = contribution.view
  if (view.primitive === 'form' && Array.isArray(view.props.fields)) {
    return (view.props.fields as Record<string, unknown>[]).map((field) => {
      const name = String(field.name)
      const type = String(field.type)
      const base: InspectorField = {
        name,
        label: typeof field.label === 'string' ? field.label : name,
        type: 'text',
        required: field.required === true,
      }
      if (type === 'select' || type === 'radio')
        return { ...base, type: 'select' as const, options: (field.options as string[]) ?? [] }
      if (type === 'number') return { ...base, type: 'number' as const }
      if (type === 'checkbox') return { ...base, type: 'boolean' as const }
      return base
    })
  }
  return Object.entries(view.props).map(([name, value]) => ({
    name,
    label: name,
    type: (typeof value === 'string'
      ? 'text'
      : typeof value === 'number'
        ? 'number'
        : typeof value === 'boolean'
          ? 'boolean'
          : 'json') as InspectorField['type'],
    required: true,
  }))
}

/* ------------------------------------------------------------------ */
/* The surface service                                                 */
/* ------------------------------------------------------------------ */

export type ResolvedContributionView =
  | { state: 'rendered'; view: SanitizedViewNode; plugin: string }
  | { state: 'missing'; code: 'contribution.missing'; fallback: ViewNodeV1; plugin: string }
  | {
      state: 'unmigratable'
      code: 'contribution.props_unmigratable'
      fallback: ViewNodeV1
      plugin: string
    }
  | { state: 'invalid'; code: string; fallback: ViewNodeV1; plugin: string }

export type RenderedSlotEntry = {
  placementId: string
  contributionId: string
  plugin: string
  state: ResolvedContributionView['state']
  /** The sanitized tree that was rendered (the fallback tree when not rendered). */
  view: SanitizedViewNode | null
  html: string | null
  code?: string
}

export type SlotRenderResult = {
  slot: SurfaceSlotId
  entries: readonly RenderedSlotEntry[]
  diagnostics: readonly { code: string; contributionId: string; message: string }[]
}

export type SurfaceServiceDeps = {
  lifecycle: { records(): readonly ExtensionRecord[] }
  descriptors: () => ReadonlyMap<string, ExtensionDescriptorV1>
  placements: SurfacePlacementStore
  records: CustomRecordStore
  now?: () => string
  createId?: () => string
}

const fallbackView = (code: string, contributionId: string, message: string): ViewNodeV1 => ({
  primitive: 'error',
  props: { code, contributionId, message },
})

export class ExtensionSurfaceService {
  private readonly now: () => string
  private readonly createId: () => string

  constructor(private readonly deps: SurfaceServiceDeps) {
    this.now = deps.now ?? (() => new Date().toISOString())
    this.createId = deps.createId ?? (() => randomUUID())
  }

  /* -- availability ------------------------------------------------- */

  enabledPlugins(): ReadonlySet<string> {
    // records() already derives effective state (A02): only an
    // effectively-enabled extension exposes contributions.
    return new Set(
      this.deps.lifecycle
        .records()
        .filter((record) => record.state === 'enabled')
        .map((record) => record.manifest.key),
    )
  }

  availableContributions(): readonly { plugin: string; contribution: ExtensionContributionV1 }[] {
    const enabled = this.enabledPlugins()
    const available: { plugin: string; contribution: ExtensionContributionV1 }[] = []
    for (const [plugin, descriptor] of this.deps.descriptors()) {
      if (!enabled.has(plugin)) continue
      for (const contribution of descriptor.contributions) available.push({ plugin, contribution })
    }
    return available
  }

  contributionById(
    contributionId: string,
  ): {
    plugin: string
    descriptor: ExtensionDescriptorV1
    contribution: ExtensionContributionV1
  } | null {
    const plugin = pluginOfContribution(contributionId)
    const descriptor = this.deps.descriptors().get(plugin)
    const contribution = descriptor?.contributions.find((entry) => entry.id === contributionId)
    if (!descriptor || !contribution) return null
    return { plugin, descriptor, contribution }
  }

  /* -- view resolution ----------------------------------------------- */

  resolveContributionView(
    contributionId: string,
    storedProps: Record<string, unknown>,
    storedPropsVersion: number,
  ): ResolvedContributionView {
    const plugin = pluginOfContribution(contributionId)
    const enabled = this.enabledPlugins()
    const found = this.contributionById(contributionId)
    if (!found || !enabled.has(plugin)) {
      // The frozen missing behaviour (A01 §7): absent plugin, disabled
      // plugin and undeclared contribution are the same surface fact.
      const resolution = resolveContributionV1(null, contributionId)
      return {
        state: 'missing',
        code: 'contribution.missing',
        fallback:
          resolution.found === false
            ? resolution.fallback
            : fallbackView(
                'contribution.missing',
                contributionId,
                `Contribution ${contributionId} is not provided by an enabled extension.`,
              ),
        plugin,
      }
    }
    const { descriptor, contribution } = found
    const migrated = applyPropMigrationsV1(
      descriptor,
      contributionId,
      storedPropsVersion,
      storedProps,
    )
    if (!migrated.ok) {
      return {
        state: 'unmigratable',
        code: 'contribution.props_unmigratable',
        fallback: fallbackView(
          'contribution.props_unmigratable',
          contributionId,
          `Stored props for ${contributionId} are at version ${storedPropsVersion} with no migration chain to ${contribution.propsVersion}.`,
        ),
        plugin,
      }
    }
    const bound = bindFormValues(bindStoredProps(contribution.view, migrated.props), migrated.props)
    const sanitized = sanitizeViewNodeV1(bound, {
      declaredActions: new Set(descriptor.commands.map((command) => command.id)),
    })
    if (!sanitized.ok) {
      const first = sanitized.issues[0]
      return {
        state: 'invalid',
        code: first?.code ?? 'descriptor.malformed',
        fallback: fallbackView(
          first?.code ?? 'descriptor.malformed',
          contributionId,
          `Contribution ${contributionId} could not be rendered: ${first?.message ?? 'invalid view'}`,
        ),
        plugin,
      }
    }
    return { state: 'rendered', view: sanitized.node, plugin }
  }

  /* -- placements ----------------------------------------------------- */

  private async loadPlacements(): Promise<readonly SurfacePlacement[]> {
    const placements = await this.deps.placements.loadAll()
    const unavailable = this.deps.placements.unavailableReason()
    if (unavailable) throw new SurfaceError('surface.store_unavailable', unavailable, 503)
    return placements
  }

  async listPlacements(
    filter: { slot?: SurfaceSlotId; siteId?: string | null } = {},
  ): Promise<readonly SurfacePlacement[]> {
    const placements = await this.loadPlacements()
    return placements
      .filter((placement) => filter.slot === undefined || placement.slot === filter.slot)
      .filter((placement) => filter.siteId === undefined || placement.siteId === filter.siteId)
      .sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt))
  }

  async place(input: {
    slot: SurfaceSlotId
    themeSlot?: string | null
    contributionId: string
    siteId?: string | null
    props?: Record<string, unknown>
    propsVersion?: number
    status?: SurfacePlacementStatus
    position?: number
  }): Promise<SurfacePlacement> {
    const slot = surfaceSlot(input.slot)
    if (!slot)
      throw new SurfaceError(
        'surface.unknown_slot',
        `Unknown surface slot ${JSON.stringify(input.slot)}.`,
        400,
      )
    let themeSlot: string | null = null
    if (slot.themeSlots) {
      themeSlot = input.themeSlot ?? 'main'
      if (!slot.themeSlots.includes(themeSlot))
        throw new SurfaceError(
          'surface.invalid_theme_slot',
          `Slot ${slot.id} targets theme slots ${slot.themeSlots.join(', ')}; got ${JSON.stringify(input.themeSlot)}.`,
          400,
        )
    } else if (input.themeSlot !== undefined && input.themeSlot !== null) {
      throw new SurfaceError(
        'surface.invalid_theme_slot',
        `Slot ${slot.id} does not target a theme slot.`,
        400,
      )
    }
    if (!CONTRIBUTION_ID_PATTERN.test(input.contributionId))
      throw new SurfaceError(
        'surface.invalid_contribution_id',
        `Contribution ID ${JSON.stringify(input.contributionId)} violates the frozen ID grammar.`,
        400,
      )
    const known = this.contributionById(input.contributionId)
    if (known && known.contribution.surface !== slot.surface)
      throw new SurfaceError(
        'surface.surface_mismatch',
        `Contribution ${input.contributionId} is a ${known.contribution.surface} contribution; slot ${slot.id} renders ${slot.surface} contributions.`,
      )
    const props = input.props ?? {}
    if (typeof props !== 'object' || props === null || Array.isArray(props))
      throw new SurfaceError('surface.invalid_props', 'Placement props must be a JSON object.', 400)
    if (byteLength(props) > MAX_PLACEMENT_PROPS_BYTES)
      throw new SurfaceError(
        'surface.props_too_large',
        `Placement props exceed ${MAX_PLACEMENT_PROPS_BYTES} bytes.`,
      )
    const propsVersion = input.propsVersion ?? known?.contribution.propsVersion ?? 1
    if (!Number.isInteger(propsVersion) || propsVersion < 1)
      throw new SurfaceError(
        'surface.invalid_props',
        'propsVersion must be a positive integer.',
        400,
      )
    if (input.status !== undefined && input.status !== 'draft' && input.status !== 'published')
      throw new SurfaceError(
        'surface.invalid_status',
        'Placement status must be draft or published.',
        400,
      )

    const existing = await this.loadPlacements()
    const position =
      input.position ??
      existing
        .filter((placement) => placement.slot === slot.id)
        .reduce((max, placement) => Math.max(max, placement.position), -1) + 1
    const timestamp = this.now()
    const placement: SurfacePlacement = {
      id: this.createId(),
      slot: slot.id,
      themeSlot,
      contributionId: input.contributionId,
      plugin: pluginOfContribution(input.contributionId),
      siteId: input.siteId ?? null,
      props: structuredClone(props),
      propsVersion,
      status: input.status ?? 'draft',
      position,
      createdAt: timestamp,
      updatedAt: timestamp,
    }
    return this.deps.placements.save(placement)
  }

  async updatePlacement(
    id: string,
    patch: {
      props?: Record<string, unknown>
      propsVersion?: number
      status?: SurfacePlacementStatus
      position?: number
      themeSlot?: string | null
    },
  ): Promise<SurfacePlacement> {
    const placements = await this.loadPlacements()
    const existing = placements.find((placement) => placement.id === id)
    if (!existing)
      throw new SurfaceError(
        'surface.placement_not_found',
        `No surface placement with id ${id}.`,
        404,
      )
    const next: SurfacePlacement = { ...existing, updatedAt: this.now() }
    if (patch.props !== undefined) {
      if (typeof patch.props !== 'object' || patch.props === null || Array.isArray(patch.props))
        throw new SurfaceError(
          'surface.invalid_props',
          'Placement props must be a JSON object.',
          400,
        )
      if (byteLength(patch.props) > MAX_PLACEMENT_PROPS_BYTES)
        throw new SurfaceError(
          'surface.props_too_large',
          `Placement props exceed ${MAX_PLACEMENT_PROPS_BYTES} bytes.`,
        )
      next.props = structuredClone(patch.props)
    }
    if (patch.propsVersion !== undefined) {
      if (!Number.isInteger(patch.propsVersion) || patch.propsVersion < 1)
        throw new SurfaceError(
          'surface.invalid_props',
          'propsVersion must be a positive integer.',
          400,
        )
      next.propsVersion = patch.propsVersion
    }
    if (patch.status !== undefined) {
      if (patch.status !== 'draft' && patch.status !== 'published')
        throw new SurfaceError(
          'surface.invalid_status',
          'Placement status must be draft or published.',
          400,
        )
      next.status = patch.status
    }
    if (patch.position !== undefined) {
      if (!Number.isInteger(patch.position) || patch.position < 0)
        throw new SurfaceError(
          'surface.invalid_position',
          'Placement position must be a non-negative integer.',
          400,
        )
      next.position = patch.position
    }
    if (patch.themeSlot !== undefined) {
      const slot = surfaceSlot(existing.slot)
      if (
        !slot?.themeSlots ||
        patch.themeSlot === null ||
        !slot.themeSlots.includes(patch.themeSlot)
      )
        throw new SurfaceError(
          'surface.invalid_theme_slot',
          `Slot ${existing.slot} targets theme slots ${slot?.themeSlots?.join(', ') ?? 'none'}.`,
          400,
        )
      next.themeSlot = patch.themeSlot
    }
    return this.deps.placements.save(next)
  }

  async removePlacement(id: string): Promise<void> {
    const placements = await this.loadPlacements()
    if (!placements.some((placement) => placement.id === id))
      throw new SurfaceError(
        'surface.placement_not_found',
        `No surface placement with id ${id}.`,
        404,
      )
    await this.deps.placements.remove(id)
  }

  /* -- rendering ------------------------------------------------------- */

  async renderSlot(
    slotId: SurfaceSlotId,
    options: { siteId?: string | null; themeSlot?: string | null; mode: 'public' | 'preview' },
  ): Promise<SlotRenderResult> {
    const slot = surfaceSlot(slotId)
    if (!slot)
      throw new SurfaceError(
        'surface.unknown_slot',
        `Unknown surface slot ${JSON.stringify(slotId)}.`,
        400,
      )
    const effectiveThemeSlot = slot.themeSlots ? (options.themeSlot ?? 'main') : null
    const placements = (await this.loadPlacements())
      .filter((placement) => placement.slot === slotId)
      .filter((placement) => !slot.themeSlots || placement.themeSlot === effectiveThemeSlot)
      .filter(
        (placement) =>
          placement.siteId === null ||
          (options.siteId !== undefined &&
            options.siteId !== null &&
            placement.siteId === options.siteId),
      )
      .filter((placement) => options.mode === 'preview' || placement.status === 'published')
      .sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt))

    const entries: RenderedSlotEntry[] = []
    const diagnostics: { code: string; contributionId: string; message: string }[] = []
    for (const placement of placements) {
      const resolved = this.resolveContributionView(
        placement.contributionId,
        placement.props,
        placement.propsVersion,
      )
      if (resolved.state === 'rendered') {
        entries.push({
          placementId: placement.id,
          contributionId: placement.contributionId,
          plugin: placement.plugin,
          state: 'rendered',
          view: resolved.view,
          html: renderViewNodeHtml(resolved.view),
        })
        continue
      }
      // Not rendered: the frozen fallback. Public surfaces omit the node
      // and log the code; staff previews render the fallback in place.
      diagnostics.push({
        code: resolved.code,
        contributionId: placement.contributionId,
        message: `Contribution ${placement.contributionId} resolved as ${resolved.state} (${resolved.code}).`,
      })
      if (options.mode === 'public') continue
      const fallbackSanitized = sanitizeViewNodeV1(resolved.fallback)
      entries.push({
        placementId: placement.id,
        contributionId: placement.contributionId,
        plugin: placement.plugin,
        state: resolved.state,
        view: fallbackSanitized.ok ? fallbackSanitized.node : null,
        html: fallbackSanitized.ok ? renderViewNodeHtml(fallbackSanitized.node) : null,
        code: resolved.code,
      })
    }
    return { slot: slotId, entries, diagnostics }
  }

  /* -- inspector + editor insertion ------------------------------------ */

  inspector(contributionId: string): {
    contribution: ExtensionContributionV1
    fields: readonly InspectorField[]
    propsVersion: number
  } | null {
    const found = this.contributionById(contributionId)
    if (!found) return null
    return {
      contribution: found.contribution,
      fields: inspectorFieldsFor(found.contribution),
      propsVersion: found.contribution.propsVersion,
    }
  }

  validateContributionProps(
    contributionId: string,
    props: Record<string, unknown>,
  ): { ok: boolean; errors: readonly { field: string; message: string }[] } {
    const found = this.contributionById(contributionId)
    if (!found)
      return {
        ok: false,
        errors: [{ field: 'contributionId', message: `Unknown contribution ${contributionId}` }],
      }
    const errors: { field: string; message: string }[] = []
    for (const field of inspectorFieldsFor(found.contribution)) {
      if (!(field.name in props)) continue
      const value = props[field.name]
      switch (field.type) {
        case 'text':
          if (typeof value !== 'string')
            errors.push({ field: field.name, message: `${field.name} must be text` })
          break
        case 'number':
          if (typeof value !== 'number' || !Number.isFinite(value))
            errors.push({ field: field.name, message: `${field.name} must be a number` })
          break
        case 'boolean':
          if (typeof value !== 'boolean')
            errors.push({ field: field.name, message: `${field.name} must be true or false` })
          break
        case 'select':
          if (typeof value !== 'string' || !(field.options ?? []).includes(value))
            errors.push({
              field: field.name,
              message: `${field.name} must be one of ${(field.options ?? []).join(', ')}`,
            })
          break
        case 'json':
          break
      }
    }
    return { ok: errors.length === 0, errors }
  }

  /**
   * The typed editor insertion: build the Puck contribution block for a
   * layout. Props are validated against the contribution's inspector
   * model before anything is written; the block itself is a stable
   * reference (contribution ID + props version + JSON-encoded values),
   * so a layout never embeds plugin code or a rendered copy.
   */
  buildContributionBlock(
    contributionId: string,
    props: Record<string, unknown>,
    options: { blockId?: string } = {},
  ): LayoutBlock {
    const found = this.contributionById(contributionId)
    if (!found)
      throw new SurfaceError(
        'contribution.missing',
        `Contribution ${contributionId} is not declared by any known extension.`,
        404,
      )
    const validation = this.validateContributionProps(contributionId, props)
    if (!validation.ok)
      throw new SurfaceError(
        'surface.invalid_props',
        `Props for ${contributionId} failed typed validation.`,
        422,
        validation.errors,
      )
    const valuesJson = JSON.stringify(props)
    if (valuesJson.length > 10_000)
      throw new SurfaceError(
        'surface.props_too_large',
        'Contribution props exceed the layout system\u2019s 10000-character text bound.',
      )
    return {
      id: options.blockId ?? `ext-${contributionId.replaceAll('.', '-')}`,
      component: 'extension.contribution',
      componentVersion: 1,
      props: {
        contributionId,
        propsVersion: found.contribution.propsVersion,
        valuesJson,
      },
    }
  }

  /* -- custom records ---------------------------------------------------- */

  private async loadRecords(): Promise<readonly CustomRecord[]> {
    const records = await this.deps.records.loadAll()
    const unavailable = this.deps.records.unavailableReason()
    if (unavailable) throw new SurfaceError('records.store_unavailable', unavailable, 503)
    return records
  }

  async putRecord(input: {
    plugin: string
    definition: string
    definitionVersion?: number
    siteId?: string | null
    key: string
    data: Record<string, unknown>
    expectedRevision?: number
  }): Promise<CustomRecord> {
    const definition = recordDefinition(input.plugin, input.definition, input.definitionVersion)
    if (!definition)
      throw new SurfaceError(
        'records.unknown_definition',
        `No record definition ${input.plugin}/${input.definition}${input.definitionVersion ? ` v${input.definitionVersion}` : ''} is registered.`,
        404,
      )
    if (typeof input.data !== 'object' || input.data === null || Array.isArray(input.data))
      throw new SurfaceError(
        'records.validation_failed',
        'Record data must be a JSON object.',
        422,
        [{ field: 'data', message: 'data must be an object' }],
      )
    if (byteLength(input.data) > MAX_RECORD_DATA_BYTES)
      throw new SurfaceError(
        'records.data_too_large',
        `Record data exceeds ${MAX_RECORD_DATA_BYTES} bytes.`,
      )
    const errors = validateRecordData(definition, input.data)
    if (errors.length > 0)
      throw new SurfaceError(
        'records.validation_failed',
        `Record ${input.key} failed validation against ${definition.plugin}/${definition.name} v${definition.version}.`,
        422,
        errors,
      )
    const siteId = input.siteId ?? null
    const records = await this.loadRecords()
    const existing = records.find(
      (record) =>
        record.plugin === input.plugin &&
        record.definition === input.definition &&
        record.siteId === siteId &&
        record.key === input.key,
    )
    if (existing) {
      if (input.expectedRevision !== undefined && input.expectedRevision !== existing.revision)
        throw new SurfaceError(
          'records.revision_conflict',
          `Record ${input.key} is at revision ${existing.revision}; the writer expected ${input.expectedRevision}.`,
          409,
        )
      const next: CustomRecord = {
        ...existing,
        definitionVersion: definition.version,
        data: structuredClone(input.data),
        revision: existing.revision + 1,
        updatedAt: this.now(),
      }
      return this.deps.records.save(next)
    }
    if (input.expectedRevision !== undefined && input.expectedRevision !== 0)
      throw new SurfaceError(
        'records.revision_conflict',
        `Record ${input.key} does not exist; the writer expected revision ${input.expectedRevision}.`,
        409,
      )
    const timestamp = this.now()
    const record: CustomRecord = {
      id: this.createId(),
      plugin: input.plugin,
      definition: input.definition,
      definitionVersion: definition.version,
      siteId,
      key: input.key,
      data: structuredClone(input.data),
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    }
    return this.deps.records.save(record)
  }

  async getRecord(
    plugin: string,
    definition: string,
    siteId: string | null,
    key: string,
  ): Promise<CustomRecord | null> {
    const records = await this.loadRecords()
    // Scoped reads hide existence across scopes: another plugin's or
    // another site's record is indistinguishable from an absent one.
    return (
      records.find(
        (record) =>
          record.plugin === plugin &&
          record.definition === definition &&
          record.siteId === siteId &&
          record.key === key,
      ) ?? null
    )
  }

  async listRecords(filter: {
    plugin: string
    definition: string
    siteId?: string | null
  }): Promise<readonly CustomRecord[]> {
    const records = await this.loadRecords()
    return records
      .filter(
        (record) => record.plugin === filter.plugin && record.definition === filter.definition,
      )
      .filter((record) => filter.siteId === undefined || record.siteId === filter.siteId)
      .sort((a, b) => a.key.localeCompare(b.key))
  }

  async removeRecord(
    plugin: string,
    definition: string,
    siteId: string | null,
    key: string,
  ): Promise<boolean> {
    const existing = await this.getRecord(plugin, definition, siteId, key)
    if (!existing) return false
    await this.deps.records.remove(existing.id)
    return true
  }
}

/**
 * Insert a block into a layout draft: appends the block and advances
 * the layout revision, exactly like the editor's own actions. Block
 * IDs are stable and unique per layout — a duplicate is a conflict,
 * never a silent overwrite.
 */
export function insertBlockIntoLayout(layout: PageLayout, block: LayoutBlock): PageLayout {
  if (layout.blocks.some((candidate) => candidate.id === block.id))
    throw new SurfaceError(
      'surface.duplicate_block_id',
      `Layout already contains a block with id ${block.id}.`,
      409,
    )
  return { ...layout, blocks: [...layout.blocks, block], revision: layout.revision + 1 }
}
