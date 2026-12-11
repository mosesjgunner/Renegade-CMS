/**
 * Portable page-composition IR. This is deliberately independent of Puck (or any
 * other canvas): an editor is an adapter over this data, never its persistence
 * format. Canonical content continues to live in Payload collections.
 */
import type { ReactNode } from 'react'
import { renderPresentation } from '../presentation/document'
import type { ResponsivePolicyId } from '../presentation/contracts'

import { canRenderPublic, resolveTheme, themes, type ThemeId } from './contracts'

export const PAGE_LAYOUT_VERSION = 1 as const
export const BUILDER_COMPATIBILITY_VERSION = 1 as const

export type BuilderPermission =
  | 'layout:edit'
  | 'layout:publish'
  | 'layout:global-blocks'
  | 'layout:advanced-css'
  | 'layout:developer-register'

export type ResponsiveVisibility = { desktop?: boolean; tablet?: boolean; mobile?: boolean }
export type GraphicPlaceholder = {
  purpose: string
  aspectRatio: string
  recommendedDimensions: string
  subject: string
  style: string
  composition: string
  placement: string
  textSafeArea: string
  accessibilityReminder: string
  actions: Array<
    'upload' | 'media-browse' | 'idea-generation' | 'prompt-generation' | 'replace-later'
  >
}
export type LayoutBlock = {
  id: string
  component: string
  componentVersion: number
  props: Record<string, unknown>
  visible?: ResponsiveVisibility
  hidden?: boolean
  placeholder?: GraphicPlaceholder
  /**
   * Per-breakpoint / per-state style overrides (SITE-02 PX-01 contract
   * revision R1). Values are validated against the component's own
   * declared fields, so an override can only restate an option the
   * component already exposes. Renderers preserve the map losslessly;
   * it is *applied* only under responsive policy `core-responsive-v2`
   * (PX-02) — under v1 it rides along unapplied, never an error.
   */
  style?: BlockStyleOverrides
  /**
   * Typed binding to canonical data (revision R1): a canonical reference
   * or a bounded content query. Content is resolved independently by
   * id/revision, never embedded — the same rule the document IR follows.
   * Which bindings a converter may emit is a pending-counterparty item
   * (CAT-01 G-series); native authoring uses this vocabulary as-is.
   */
  binding?: BlockBinding
  /**
   * Typed interaction recipes (revision R1): bounded trigger/action
   * pairs with an optional named motion recipe. Data only — no code,
   * selectors, or expressions. Executed by the PX-06 runtime
   * (presentation/BlockInteraction + InteractionRuntime) wherever the
   * public renderer emits them; renderers that do not execute them
   * (the editor canvas) preserve them losslessly.
   */
  interactions?: readonly BlockInteraction[]
}

/**
 * Style-override vocabulary (revision R1). The property set is the
 * cascade surface the draft §3.2 names for instance overrides; each
 * property corresponds to a same-named typed field on the component
 * (token / select / alignment), and a value is valid only when the
 * component's field declares it as an option.
 */
export type StyleProperty = 'background' | 'spacing' | 'alignment' | 'width' | 'emphasis'
export type StylePropertyMap = Partial<Record<StyleProperty, string>>
export type BlockStyleOverrides = {
  breakpoints?: Partial<Record<'mobile' | 'tablet' | 'desktop', StylePropertyMap>>
  states?: Partial<Record<'hover' | 'focus-visible' | 'active' | 'disabled', StylePropertyMap>>
}
export type BlockBinding =
  | { kind: 'reference'; reference: ReferenceValue }
  | { kind: 'query'; query: ContentQueryValue }
export type BlockInteraction = {
  trigger: 'load' | 'viewport-enter' | 'click' | 'focus' | 'hover' | 'scroll-progress'
  action: 'show' | 'hide' | 'toggle' | 'animate' | 'scroll-to-anchor' | 'open-overlay'
  /** 'self', or the id of another block in the same layout (checked layout-wide). */
  target: string
  /** Named motion recipe id; timing comes from the motion.duration token scale. */
  recipe?: string
  duration?: '0ms' | '50ms' | '100ms' | '150ms' | '200ms'
}
export const MAX_INTERACTIONS_PER_BLOCK = 4
export type LayoutSurface = 'page' | 'global' | 'template' | 'pattern'
export type LayoutSlot = 'main' | 'header' | 'footer' | 'announcement' | 'cta'
export type TemplateInheritanceMode = 'inherited' | 'explicit' | 'detached'

export type PageLayout = {
  version: typeof PAGE_LAYOUT_VERSION
  id: string
  siteId: string
  spaceId?: string
  name?: string
  path: string
  status: 'draft' | 'published'
  themeId: ThemeId
  /** Page layouts edit main; global documents edit one approved shell region; templates edit main; patterns may target any slot. */
  surface?: LayoutSurface
  slot?: LayoutSlot
  templateId?: string
  templateVersion?: number
  templateMode?: TemplateInheritanceMode
  isRetired?: boolean
  category?: string
  blocks: LayoutBlock[]
  unknownBlocks?: LayoutBlock[]
  revision: number
  publishedRevision?: number
}

export type ReferenceValue = { id: string; siteId: string; label: string; href?: string }
export type ContentQueryValue = {
  collection: 'content' | 'events' | 'albums' | 'discussions'
  limit: number
  sort: 'newest' | 'oldest' | 'title'
  tag?: string
}
export type PresentationField =
  | { type: 'text' | 'long-text'; label: string; maxLength?: number }
  | { type: 'link'; label: string }
  | { type: 'media'; label: string }
  | { type: 'content-query'; label: string }
  | { type: 'slot'; label: string }
  | { type: 'boolean' | 'number'; label: string; min?: number; max?: number }
  | { type: 'select' | 'alignment' | 'token'; label: string; options: string[] }

/** Nesting bounds for slot (child) blocks: one level of containers, ever. */
export const MAX_CHILDREN_PER_SLOT = 20
export const MAX_TOTAL_LAYOUT_BLOCKS = 150

export function slotFieldNames(definition: ComponentDefinition): string[] {
  return Object.entries(definition.fields)
    .filter(([, field]) => field.type === 'slot')
    .map(([name]) => name)
}

export function isContainerDefinition(definition: ComponentDefinition): boolean {
  return slotFieldNames(definition).length > 0
}

/** Components that may never appear as slot children: containers (no nesting) and the canonical editorial body (prose stays in the dedicated editor). */
export function isAllowedChildComponent(definition: ComponentDefinition | undefined): boolean {
  if (!definition) return false
  if (definition.id === 'publisher.editorial') return false
  return !isContainerDefinition(definition)
}

export type ComponentDefinition = {
  id: string
  version: number
  label: string
  category: string
  permissions: BuilderPermission[]
  capabilities: string[]
  /**
   * Installation modules this component cannot function without
   * (SITE-02 PX-01 contract revision R1). Declarative metadata for the
   * starter capability preflight (PX-11): absence means the component
   * renders on the lean floor with no optional module. Validated
   * against the module registry by `validateManifest`. Nothing gates
   * rendering on it — a block whose module is off still resolves
   * through the frozen hydration `*Unavailable` reasons.
   */
  requiresModules?: readonly string[]
  /**
   * Named variants this component declares (revision R1). Selection
   * stays the existing typed `variant` prop where the component
   * declares one; this list is the declaration layer a theme package's
   * `componentVariants` approvals must name from (`validatePackage`
   * rejects approvals of undeclared names). Absence means the
   * component has no named variants.
   */
  variants?: readonly string[]
  /**
   * Per-variant style layer (SITE-02 PX-02). A named variant may carry a
   * property map from the revision-R1 style vocabulary; the style engine
   * resolves it between the component defaults and the block's instance
   * props in the §3.2 cascade. Declaration only — the selection stays
   * the typed `variant` prop, and a variant with no entry here contributes
   * nothing. Shipped components declare none yet: their variants are
   * structural and already styled via data-variant CSS; adoption by
   * shipped components is PX-04's work.
   */
  variantStyles?: Partial<Record<string, StylePropertyMap>>
  fields: Record<string, PresentationField>
  validate: (props: Record<string, unknown>) => string[]
  render: (props: Record<string, unknown>) => ReactNode
  fallback: (block: LayoutBlock) => ReactNode
}

export { starterComponents as componentRegistry } from '../presentation/themes/components'
import { starterComponents as componentRegistry } from '../presentation/themes/components'

// Custom React registrations are trusted, deploy-time code only. A browser/user cannot register one.
export function registerDeveloperComponent(
  definition: ComponentDefinition,
  actor: BuilderPermission[],
) {
  if (!actor.includes('layout:developer-register'))
    throw new Error('Developer registration permission is required.')
  if (!definition.id.includes('.') || definition.version < 1)
    throw new Error('Component requires a stable namespaced id and version.')
  return Object.freeze({ ...componentRegistry, [definition.id]: definition })
}

const STYLE_PROPERTIES: readonly string[] = [
  'background',
  'spacing',
  'alignment',
  'width',
  'emphasis',
]
const STYLE_BREAKPOINTS: readonly string[] = ['mobile', 'tablet', 'desktop']
const STYLE_STATES: readonly string[] = ['hover', 'focus-visible', 'active', 'disabled']
/** The closed interaction vocabularies (revision R1), exported so the
 * editor's interaction controls (PX-06) offer exactly the sets the
 * validator enforces — one source of truth. */
export const INTERACTION_TRIGGERS: readonly string[] = [
  'load',
  'viewport-enter',
  'click',
  'focus',
  'hover',
  'scroll-progress',
]
export const INTERACTION_ACTIONS: readonly string[] = [
  'show',
  'hide',
  'toggle',
  'animate',
  'scroll-to-anchor',
  'open-overlay',
]
export const INTERACTION_DURATIONS: readonly string[] = ['0ms', '50ms', '100ms', '150ms', '200ms']
const BLOCK_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/

/**
 * Validates the revision-R1 block vocabulary (style overrides, binding,
 * interactions) on a block whose component is known. Unknown or
 * version-mismatched blocks never reach this function — they are
 * preserved verbatim under the frozen failure semantics, vocabulary
 * included. Interaction targets are collected and checked layout-wide
 * by the caller once every block id is known.
 */
function validateBlockVocabulary(
  block: LayoutBlock,
  definition: ComponentDefinition,
  siteId: string,
  errors: string[],
  interactionTargets: { from: string; target: string }[],
): void {
  if (block.style !== undefined) {
    if (unsafeJson(block.style)) errors.push(`${block.id}: style contains unsafe content`)
    const style = block.style as Record<string, unknown>
    if (!style || typeof style !== 'object' || Array.isArray(style)) {
      errors.push(`${block.id}: style must be an object`)
    } else {
      for (const [group, members] of [
        ['breakpoints', STYLE_BREAKPOINTS],
        ['states', STYLE_STATES],
      ] as const) {
        const rawGroup = style[group]
        if (rawGroup === undefined) continue
        if (!rawGroup || typeof rawGroup !== 'object' || Array.isArray(rawGroup)) {
          errors.push(`${block.id}: style.${group} must be an object`)
          continue
        }
        for (const [member, rawMap] of Object.entries(rawGroup)) {
          if (!members.includes(member)) {
            errors.push(`${block.id}: unknown style ${group} member ${member}`)
            continue
          }
          if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
            errors.push(`${block.id}: style.${group}.${member} must be an object`)
            continue
          }
          for (const [property, value] of Object.entries(rawMap)) {
            if (!STYLE_PROPERTIES.includes(property)) {
              errors.push(`${block.id}: unknown style property ${property}`)
              continue
            }
            const field = definition.fields[property]
            if (
              !field ||
              (field.type !== 'token' && field.type !== 'select' && field.type !== 'alignment')
            ) {
              errors.push(`${block.id}: ${definition.id} does not expose a ${property} override`)
              continue
            }
            if (typeof value !== 'string' || !field.options.includes(value))
              errors.push(`${block.id}: style ${property} value is not theme-approved`)
          }
        }
      }
      for (const key of Object.keys(style))
        if (key !== 'breakpoints' && key !== 'states')
          errors.push(`${block.id}: unknown style group ${key}`)
    }
  }
  if (block.binding !== undefined) {
    if (unsafeJson(block.binding)) errors.push(`${block.id}: binding contains unsafe content`)
    const binding = block.binding as unknown as Record<string, unknown>
    if (!binding || typeof binding !== 'object' || Array.isArray(binding)) {
      errors.push(`${block.id}: binding must be an object`)
    } else if (binding.kind === 'reference') {
      if (Object.keys(binding).sort().join(',') !== 'kind,reference')
        errors.push(`${block.id}: reference binding carries unknown fields`)
      const reference = binding.reference as Partial<ReferenceValue> | null
      if (
        !reference ||
        typeof reference !== 'object' ||
        reference.siteId !== siteId ||
        !reference.id ||
        !reference.label
      )
        errors.push(`${block.id}: binding reference must be selected from this site`)
    } else if (binding.kind === 'query') {
      if (Object.keys(binding).sort().join(',') !== 'kind,query')
        errors.push(`${block.id}: query binding carries unknown fields`)
      const query = binding.query as Partial<ContentQueryValue> | null
      if (
        !query ||
        typeof query !== 'object' ||
        !['content', 'events', 'albums', 'discussions'].includes(String(query.collection)) ||
        !Number.isInteger(query.limit) ||
        Number(query.limit) < 1 ||
        Number(query.limit) > 24 ||
        !['newest', 'oldest', 'title'].includes(String(query.sort)) ||
        (query.tag !== undefined && typeof query.tag !== 'string')
      )
        errors.push(`${block.id}: binding must be a bounded content query`)
    } else {
      errors.push(`${block.id}: unknown binding kind`)
    }
  }
  if (block.interactions !== undefined) {
    if (unsafeJson(block.interactions))
      errors.push(`${block.id}: interactions contain unsafe content`)
    if (!Array.isArray(block.interactions)) {
      errors.push(`${block.id}: interactions must be an array`)
    } else {
      if (block.interactions.length > MAX_INTERACTIONS_PER_BLOCK)
        errors.push(`${block.id}: at most ${MAX_INTERACTIONS_PER_BLOCK} interactions per component`)
      for (const raw of block.interactions as unknown as Array<Record<string, unknown>>) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          errors.push(`${block.id}: interaction must be an object`)
          continue
        }
        if (
          Object.keys(raw).some(
            (key) => !['trigger', 'action', 'target', 'recipe', 'duration'].includes(key),
          )
        )
          errors.push(`${block.id}: interaction carries unknown fields`)
        if (!INTERACTION_TRIGGERS.includes(String(raw.trigger)))
          errors.push(`${block.id}: unknown interaction trigger`)
        if (!INTERACTION_ACTIONS.includes(String(raw.action)))
          errors.push(`${block.id}: unknown interaction action`)
        if (
          typeof raw.target !== 'string' ||
          (raw.target !== 'self' && !BLOCK_ID_PATTERN.test(raw.target))
        )
          errors.push(`${block.id}: interaction target must be 'self' or a component id`)
        else if (raw.target !== 'self')
          interactionTargets.push({ from: block.id, target: raw.target })
        if (
          raw.recipe !== undefined &&
          (typeof raw.recipe !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(raw.recipe))
        )
          errors.push(`${block.id}: interaction recipe must be a bounded identifier`)
        if (raw.duration !== undefined && !INTERACTION_DURATIONS.includes(String(raw.duration)))
          errors.push(`${block.id}: interaction duration is not on the motion token scale`)
      }
    }
  }
}

export function validateLayout(input: PageLayout): { layout: PageLayout; errors: string[] } {
  const errors: string[] = []
  if (
    !Array.isArray(input.blocks) ||
    (input.unknownBlocks !== undefined && !Array.isArray(input.unknownBlocks))
  )
    return {
      layout: { ...input, blocks: [], unknownBlocks: [] },
      errors: ['Blocks must be arrays.'],
    }
  if (JSON.stringify(input).length > 256_000) errors.push('Layout exceeds the 256 KB limit.')
  if (!Number.isInteger(input.revision) || input.revision < 1) errors.push('Invalid revision.')
  if (input.blocks.length > 100) errors.push('Layouts may contain at most 100 components.')
  if (input.version !== PAGE_LAYOUT_VERSION) errors.push('Unsupported layout schema version.')
  if (!Object.hasOwn(themes, input.themeId)) errors.push('Unknown theme id.')
  const theme = resolveTheme(input.themeId)
  const slot = input.slot ?? 'main'
  const surface = input.surface ?? 'page'
  if (
    surface === 'global' &&
    slot !== 'header' &&
    slot !== 'footer' &&
    slot !== 'announcement' &&
    slot !== 'cta'
  )
    errors.push('Global layouts must target header, footer, announcement, or cta.')
  if ((surface === 'page' || surface === 'template') && slot !== 'main')
    errors.push('Pages and templates may only edit the main template slot.')
  if (input.templateMode && !['inherited', 'explicit', 'detached'].includes(input.templateMode))
    errors.push('Invalid template inheritance mode.')
  const template = theme.templateRegistry.layout
  const allowed = new Set(
    surface === 'pattern'
      ? Object.keys(theme.componentRegistry)
      : (template.slots[slot]?.allowedComponents ?? []),
  )
  const unknownBlocks: LayoutBlock[] = [...(input.unknownBlocks ?? [])]
  const ids = new Set<string>()
  const interactionTargets: { from: string; target: string }[] = []
  const counter = { total: input.blocks.length }
  const blocks = input.blocks.flatMap((block) => {
    if (
      !block ||
      typeof block !== 'object' ||
      Array.isArray(block) ||
      typeof block.id !== 'string' ||
      typeof block.component !== 'string' ||
      !Number.isInteger(block.componentVersion) ||
      !block.props ||
      typeof block.props !== 'object' ||
      Array.isArray(block.props)
    ) {
      errors.push('Invalid component schema.')
      return []
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(block.id) || ids.has(block.id)) {
      errors.push(`Invalid or duplicate component id: ${block.id}`)
      return []
    }
    ids.add(block.id)
    validateVisibilityRules(block, errors)
    const definition = theme.componentRegistry[block.component]
    if (!definition || definition.version !== block.componentVersion) {
      unknownBlocks.push(block)
      errors.push(`Unavailable component preserved: ${block.component}@${block.componentVersion}`)
      return []
    }
    if (!allowed.has(block.component)) {
      errors.push(`${block.id}: ${block.component} is not allowed in ${slot}.`)
      return []
    }
    const propErrors = validateComponentProps(definition, block.props, input.siteId)
    errors.push(...propErrors.map((error) => `${block.id}: ${error}`))
    errors.push(...definition.validate(block.props).map((error) => `${block.id}: ${error}`))
    validateBlockVocabulary(block, definition, input.siteId, errors, interactionTargets)
    return [
      validateSlotChildren(block, definition, {
        theme,
        siteId: input.siteId,
        ids,
        errors,
        counter,
        interactionTargets,
      }),
    ]
  })
  if (counter.total > MAX_TOTAL_LAYOUT_BLOCKS)
    errors.push(`Layout may contain at most ${MAX_TOTAL_LAYOUT_BLOCKS} components in total.`)
  for (const { from, target } of interactionTargets)
    if (!ids.has(target)) errors.push(`${from}: interaction target ${target} is not in this layout`)
  return { layout: { ...input, blocks, unknownBlocks }, errors }
}

function validateVisibilityRules(block: LayoutBlock, errors: string[]): void {
  if (block.visible === undefined) return
  if (typeof block.visible !== 'object' || block.visible === null || Array.isArray(block.visible)) {
    errors.push(`${block.id}: visible must be an object`)
    return
  }
  const { desktop, tablet, mobile, ...rest } = block.visible as Record<string, unknown>
  if (Object.keys(rest).length > 0) errors.push(`${block.id}: unknown visibility rule`)
  if (desktop !== undefined && typeof desktop !== 'boolean')
    errors.push(`${block.id}: desktop visibility must be boolean`)
  if (tablet !== undefined && typeof tablet !== 'boolean')
    errors.push(`${block.id}: tablet visibility must be boolean`)
  if (mobile !== undefined && typeof mobile !== 'boolean')
    errors.push(`${block.id}: mobile visibility must be boolean`)
}

/**
 * Validates the child blocks held in a container's slot fields. Children
 * follow the same schema/id/visibility/prop rules as top-level blocks and
 * share the layout-wide id set and total budget, with three deliberate
 * differences: unavailable children are preserved in place (their column
 * position is content), containers and the editorial body may not be
 * children (deterministic error, child dropped), and nesting stops here —
 * a child's own slot fields are never read.
 */
function validateSlotChildren(
  block: LayoutBlock,
  definition: ComponentDefinition,
  context: {
    theme: ReturnType<typeof resolveTheme>
    siteId: string
    ids: Set<string>
    errors: string[]
    counter: { total: number }
    interactionTargets: { from: string; target: string }[]
  },
): LayoutBlock {
  const fields = slotFieldNames(definition)
  if (fields.length === 0) return block
  const { theme, siteId, ids, errors, counter, interactionTargets } = context
  const props = { ...block.props }
  for (const field of fields) {
    const raw = props[field]
    if (raw === undefined) {
      props[field] = []
      continue
    }
    if (!Array.isArray(raw)) {
      errors.push(`${block.id}: ${field} must be an array of components`)
      props[field] = []
      continue
    }
    if (raw.length > MAX_CHILDREN_PER_SLOT)
      errors.push(`${block.id}: ${field} may contain at most ${MAX_CHILDREN_PER_SLOT} components`)
    const children: LayoutBlock[] = []
    for (const child of raw.slice(0, MAX_CHILDREN_PER_SLOT)) {
      counter.total += 1
      if (
        !child ||
        typeof child !== 'object' ||
        Array.isArray(child) ||
        typeof child.id !== 'string' ||
        typeof child.component !== 'string' ||
        !Number.isInteger(child.componentVersion) ||
        !child.props ||
        typeof child.props !== 'object' ||
        Array.isArray(child.props)
      ) {
        errors.push(`${block.id}: invalid child component schema`)
        continue
      }
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(child.id) || ids.has(child.id)) {
        errors.push(`${block.id}: invalid or duplicate child component id: ${child.id}`)
        continue
      }
      ids.add(child.id)
      validateVisibilityRules(child, errors)
      const childDefinition = theme.componentRegistry[child.component]
      if (!childDefinition || childDefinition.version !== child.componentVersion) {
        errors.push(`Unavailable component preserved: ${child.component}@${child.componentVersion}`)
        children.push(child)
        continue
      }
      if (!isAllowedChildComponent(childDefinition)) {
        errors.push(`${block.id}: ${child.id} ${child.component} is not allowed in a container`)
        continue
      }
      const propErrors = validateComponentProps(childDefinition, child.props, siteId)
      errors.push(...propErrors.map((error) => `${child.id}: ${error}`))
      errors.push(...childDefinition.validate(child.props).map((error) => `${child.id}: ${error}`))
      validateBlockVocabulary(child, childDefinition, siteId, errors, interactionTargets)
      children.push(child)
    }
    props[field] = children
  }
  return { ...block, props }
}

const unsafeKey = /^(?:__proto__|prototype|constructor)$/
const unsafeMarkup = /<\/?(?:script|style|iframe|object|embed|link|meta)\b|\son\w+\s*=|javascript:/i

function unsafeJson(value: unknown, depth = 0): boolean {
  if (depth > 8) return true
  if (typeof value === 'string') return value.length > 10_000 || unsafeMarkup.test(value)
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value))
    return value.length > 100 || value.some((item) => unsafeJson(item, depth + 1))
  return Object.entries(value).some(
    ([key, child]) => unsafeKey.test(key) || unsafeJson(child, depth + 1),
  )
}

function validateComponentProps(
  definition: ComponentDefinition,
  props: Record<string, unknown>,
  siteId: string,
): string[] {
  const errors: string[] = []
  if (!props || typeof props !== 'object' || Array.isArray(props))
    return ['props must be an object']
  if (unsafeJson(props)) errors.push('props contain unsafe markup or invalid nesting')
  for (const [name, value] of Object.entries(props)) {
    if (unsafeKey.test(name) || !Object.hasOwn(definition.fields, name)) {
      errors.push(`unknown property ${name}`)
      continue
    }
    const field = definition.fields[name]
    const maxLength = 'maxLength' in field ? (field.maxLength ?? 4000) : 4000
    if (typeof value === 'string' && (value.length > maxLength || unsafeMarkup.test(value)))
      errors.push(`${name} contains unsafe or oversized text`)
    if (field.type === 'text' || field.type === 'long-text') {
      if (typeof value !== 'string') errors.push(`${name} must be text`)
    } else if (field.type === 'boolean') {
      if (typeof value !== 'boolean') errors.push(`${name} must be true or false`)
    } else if (field.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value))
        errors.push(`${name} must be a number`)
      if (typeof value === 'number' && field.min !== undefined && value < field.min)
        errors.push(`${name} is too small`)
      if (typeof value === 'number' && field.max !== undefined && value > field.max)
        errors.push(`${name} is too large`)
    } else if (field.type === 'select' || field.type === 'alignment' || field.type === 'token') {
      if (typeof value !== 'string' || !field.options.includes(value))
        errors.push(`${name} is not theme-approved`)
    } else if (field.type === 'media' || field.type === 'link') {
      const reference = value as Partial<ReferenceValue> | null
      if (
        !reference ||
        typeof reference !== 'object' ||
        reference.siteId !== siteId ||
        !reference.id ||
        !reference.label
      )
        errors.push(`${name} must be selected from this site's ${field.type} chooser`)
      if (field.type === 'link' && reference?.href && !/^\/(?!\/)/.test(reference.href))
        errors.push(`${name} must use an internal path`)
      if (field.type === 'media' && reference?.href && !/^\/(?!\/)/.test(reference.href))
        errors.push(`${name} must use a canonical media path`)
    } else if (field.type === 'slot') {
      // Child blocks are validated structurally by validateLayout, which
      // owns the theme, the layout-wide id set and the size budget.
      if (!Array.isArray(value)) errors.push(`${name} must be an array of components`)
    } else if (field.type === 'content-query') {
      const query = value as Partial<ContentQueryValue> | null
      if (
        !query ||
        typeof query !== 'object' ||
        !['content', 'events', 'albums', 'discussions'].includes(String(query.collection)) ||
        !Number.isInteger(query.limit) ||
        Number(query.limit) < 1 ||
        Number(query.limit) > 24 ||
        !['newest', 'oldest', 'title'].includes(String(query.sort))
      )
        errors.push(`${name} must be a bounded content query`)
    }
  }
  return errors
}

export function migrateLayout(layout: PageLayout): PageLayout {
  if (layout.version !== PAGE_LAYOUT_VERSION)
    throw new Error('Unsupported layout version; original preserved.')
  const { layout: migrated } = validateLayout(layout)
  return migrated
}
/**
 * Deep-copies a block for the duplicate action (SITE-02 PX-03). The
 * historical shallow copy shared a container's slot arrays with the
 * original, so a duplicated container aliased its children — and kept
 * their ids, which the layout validator then rejected as duplicates.
 * The clone's slot children receive fresh, layout-unique ids
 * (deterministic `-copy` suffixing); every other value is preserved
 * deep-equal.
 */
function cloneBlockForDuplicate(
  block: LayoutBlock,
  newId: string,
  siblings: LayoutBlock[],
): LayoutBlock {
  const taken = new Set<string>([newId])
  const collect = (candidate: LayoutBlock) => {
    taken.add(candidate.id)
    const definition = componentRegistry[candidate.component]
    if (!definition) return
    for (const field of slotFieldNames(definition)) {
      const children = candidate.props[field]
      if (!Array.isArray(children)) continue
      for (const child of children as LayoutBlock[])
        if (child && typeof child === 'object' && typeof child.id === 'string') collect(child)
    }
  }
  for (const sibling of siblings) collect(sibling)
  const clone = structuredClone(block)
  clone.id = newId
  const definition = componentRegistry[clone.component]
  if (definition) {
    for (const field of slotFieldNames(definition)) {
      const children = clone.props[field]
      if (!Array.isArray(children)) continue
      for (const child of children as LayoutBlock[]) {
        if (!child || typeof child !== 'object' || typeof child.id !== 'string') continue
        let candidate = `${child.id}-copy`
        let suffix = 2
        while (taken.has(candidate)) candidate = `${child.id}-copy-${suffix++}`
        child.id = candidate
        taken.add(candidate)
      }
    }
  }
  return clone
}

export function applyLayoutAction(
  layout: PageLayout,
  action:
    | { type: 'select'; id: string }
    | { type: 'edit'; id: string; props: Record<string, unknown> }
    | { type: 'move'; id: string; to: number }
    | { type: 'duplicate'; id: string; newId: string }
    | { type: 'toggle-hidden'; id: string }
    | { type: 'delete'; id: string }
    | { type: 'undo-delete'; block: LayoutBlock; at: number }
    | { type: 'replace-placeholder'; id: string; mediaId: string },
): PageLayout {
  const blocks = [...layout.blocks]
  const index = 'id' in action ? blocks.findIndex((block) => block.id === action.id) : -1
  if (action.type === 'edit' && index >= 0)
    blocks[index] = { ...blocks[index], props: { ...blocks[index].props, ...action.props } }
  if (action.type === 'move' && index >= 0) {
    const [block] = blocks.splice(index, 1)
    blocks.splice(Math.max(0, Math.min(action.to, blocks.length)), 0, block)
  }
  if (action.type === 'duplicate' && index >= 0)
    blocks.splice(index + 1, 0, cloneBlockForDuplicate(blocks[index], action.newId, blocks))
  if (action.type === 'toggle-hidden' && index >= 0)
    blocks[index] = { ...blocks[index], hidden: !blocks[index].hidden }
  if (action.type === 'delete' && index >= 0) blocks.splice(index, 1)
  if (action.type === 'undo-delete') blocks.splice(action.at, 0, action.block)
  if (action.type === 'replace-placeholder' && index >= 0)
    blocks[index] = {
      ...blocks[index],
      props: {
        ...blocks[index].props,
        media: {
          id: action.mediaId,
          siteId: layout.siteId,
          label: 'Selected media',
          href: `/api/media-assets/file/${encodeURIComponent(action.mediaId)}`,
        },
      },
      placeholder: undefined,
    }
  return { ...layout, blocks, revision: layout.revision + 1 }
}

export function publishLayout(layout: PageLayout, permissions: BuilderPermission[]): PageLayout {
  if (!permissions.includes('layout:publish')) throw new Error('Publish permission is required.')
  const { layout: safe, errors } = validateLayout(layout)
  if (errors.some((error) => !error.startsWith('Unavailable component preserved:')))
    throw new Error(errors.join(' '))
  return { ...safe, status: 'published', publishedRevision: safe.revision }
}

export function renderLayout(
  layout: PageLayout,
  viewport: keyof Required<ResponsiveVisibility> | 'all' = 'desktop',
  options?: { responsivePolicy?: ResponsivePolicyId },
): ReactNode {
  if (layout.version !== PAGE_LAYOUT_VERSION)
    throw new Error('Unsupported layout version; original preserved.')
  const theme = resolveTheme(layout.themeId)
  const allBlocks = [...layout.blocks, ...(layout.unknownBlocks ?? [])]
  // 'all' is the public mode: one HTML stream serves every viewport, so
  // blocks keep their visibility map and renderPresentation expresses it
  // as CSS. A named viewport is the authenticated preview's device
  // emulation: filter server-side and strip the map so the CSS layer does
  // not re-hide blocks at the browser's real width.
  const blocks =
    viewport === 'all'
      ? allBlocks
      : allBlocks
          .filter((block) => block.visible?.[viewport] !== false)
          .map((block) => (block.visible ? { ...block, visible: undefined } : block))
  return renderPresentation(
    {
      version: 1,
      siteId: layout.siteId,
      theme: { id: theme.id, version: theme.version },
      template: { id: 'layout', version: '1.0.0' },
      surface: 'layout',
      slots: {
        main: [],
        [layout.slot ?? 'main']: blocks,
      },
    },
    theme,
    options,
  )
}

export function canRenderLayout(layout: PageLayout, state: Parameters<typeof canRenderPublic>[0]) {
  return layout.status === 'published' && canRenderPublic(state)
}

export type StarterRecipe = {
  id: string
  label: string
  themeId: ThemeId
  capabilities: string[]
  nextActions: string[]
  blocks: string[]
}
export const starterRecipes: StarterRecipe[] = [
  {
    id: 'member-profile',
    label: 'Simple member profile',
    themeId: 'neutral-starter',
    capabilities: ['profile'],
    nextActions: ['Add your bio', 'Choose a cover', 'Publish profile'],
    blocks: ['publisher.profile-bio', 'publisher.profile-status-and-links'],
  },
  {
    id: 'writer-blogger',
    label: 'Writer and blogger',
    themeId: 'neutral-starter',
    capabilities: ['profile', 'publication'],
    nextActions: ['Name your publication', 'Write an introduction', 'Publish your first post'],
    blocks: ['publisher.hero', 'publisher.article-list', 'publisher.newsletter-cta'],
  },
  {
    id: 'photographer-portfolio',
    label: 'Photographer portfolio',
    themeId: 'neutral-starter',
    capabilities: ['profile', 'albums'],
    nextActions: ['Add a gallery', 'Replace image guide', 'Publish portfolio'],
    blocks: ['publisher.hero', 'publisher.album-and-gallery'],
  },
  {
    id: 'community-forum',
    label: 'Discussion forum and community',
    themeId: 'neutral-starter',
    capabilities: ['forum'],
    nextActions: ['Name your forum', 'Set discussion rules', 'Invite members'],
    blocks: [
      'publisher.hero',
      'publisher.forum-activity',
      'publisher.unanswered-and-solved-threads',
    ],
  },
  {
    id: 'creator-support',
    label: 'Creator support page',
    themeId: 'neutral-starter',
    capabilities: ['profile', 'donations'],
    nextActions: ['Tell your story', 'Choose a support message', 'Preview page'],
    blocks: ['publisher.hero', 'publisher.donation'],
  },
  {
    id: 'organization',
    label: 'Organization',
    themeId: 'renegade-party',
    capabilities: ['publication', 'events'],
    nextActions: ['Add your mission', 'Set an upcoming event', 'Publish home page'],
    blocks: ['publisher.hero', 'publisher.team', 'publisher.event-list'],
  },
  {
    id: 'maximalist-social-space',
    label: 'Maximalist social Space',
    themeId: 'renegade-party',
    capabilities: ['profile', 'publication', 'albums', 'forum'],
    nextActions: ['Set your style', 'Add an activity feed', 'Preview your Space'],
    blocks: [
      'publisher.profile-status-and-links',
      'publisher.personal-post-feed',
      'publisher.album-and-gallery',
      'publisher.forum-activity',
    ],
  },
]
export const guidedRecipes = [
  ['independent-publication', 'writer-blogger'],
  ['community-forum', 'community-forum'],
  ['creator-portfolio', 'photographer-portfolio'],
  ['podcast-media-outlet', 'writer-blogger'],
  ['nonprofit-campaign', 'organization'],
  ['local-business', 'organization'],
  ['research-civic-project', 'organization'],
  ['store-supporter-site', 'creator-support'],
] as const
export function previewRecipe(id: string, siteId: string): PageLayout {
  const recipe = starterRecipes.find((item) => item.id === id)
  if (!recipe) throw new Error('Unknown starter recipe.')
  return {
    version: 1,
    id: `starter:${id}`,
    siteId,
    path: '/',
    status: 'draft',
    themeId: recipe.themeId,
    revision: 1,
    blocks: recipe.blocks.map((component, index) => ({
      id: `${id}-${index + 1}`,
      component,
      componentVersion: 1,
      props: { title: index === 0 ? 'Make this space yours' : componentRegistry[component].label },
      placeholder:
        index === 0
          ? {
              purpose: 'Welcome image',
              aspectRatio: '16:9',
              recommendedDimensions: '1600 � 900 px',
              subject: 'Your work or community',
              style: 'Authentic and accessible',
              composition: 'Clear focal point',
              placement: 'Hero',
              textSafeArea: 'Keep the lower-left area clear',
              accessibilityReminder: 'Add meaningful alt text before publishing.',
              actions: [
                'upload',
                'media-browse',
                'idea-generation',
                'prompt-generation',
                'replace-later',
              ],
            }
          : undefined,
    })),
  }
}
export function installRecipe(
  existing: PageLayout | undefined,
  recipeId: string,
  siteId: string,
): PageLayout {
  // Deliberately one-time: applying a recipe to an existing page does not merge or duplicate canonical content.
  if (existing)
    throw new Error(
      'A starter layout already exists; preview a different recipe or create a new page.',
    )
  return previewRecipe(recipeId, siteId)
}
