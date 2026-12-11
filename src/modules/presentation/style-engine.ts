import type { CSSProperties } from 'react'
import type {
  BlockStyleOverrides,
  ComponentDefinition,
  LayoutBlock,
  StyleProperty,
  StylePropertyMap,
} from '../public/page-builder'
import type { ResponsivePolicyId } from './contracts'

/**
 * Style resolution engine and safe compiler (SITE-02 PX-02, draft §3.2).
 *
 * The cascade, lowest to highest precedence:
 *   component defaults → named-variant layer (`ComponentDefinition.variantStyles`)
 *   → instance props → revision-R1 breakpoint overrides → state overrides.
 * CSS carries the last two steps on the public path: breakpoint rules sit
 * in media queries and state rules carry pseudo-class specificity, so a
 * state beats a breakpoint for the same property exactly as the resolved
 * maps below say it does. Nothing here ever turns data into raw CSS: the
 * compiler maps an allowlisted option name to the same `var(--presentation-*)`
 * references starter.css already consumes, emitted as scoped custom
 * properties on the block's own wrapper — subtree-scoped by construction,
 * so one block's overrides can never leak into another block or site.
 */

export const STYLE_PROPERTIES: readonly StyleProperty[] = [
  'background',
  'spacing',
  'alignment',
  'width',
  'emphasis',
]
export const STYLE_BREAKPOINTS = ['mobile', 'tablet', 'desktop'] as const
export type StyleBreakpoint = (typeof STYLE_BREAKPOINTS)[number]
export const STYLE_STATES = ['hover', 'focus-visible', 'active', 'disabled'] as const
export type StyleState = (typeof STYLE_STATES)[number]
export type StyleGroup = StyleBreakpoint | StyleState

/**
 * The defaults the shared component factory renders with (themes/components
 * `simple()` fallbacks and the `common` field set). Bespoke components may
 * pass their own via the `defaults` argument; the cascade is unchanged.
 */
export const STYLE_DEFAULTS: StylePropertyMap = {
  background: 'canvas',
  spacing: 'normal',
  alignment: 'left',
  width: 'standard',
  emphasis: 'normal',
}

/** Style properties the component actually declares with an option list. */
export function styleableProperties(definition: ComponentDefinition): StyleProperty[] {
  return STYLE_PROPERTIES.filter((property) => {
    const field = definition.fields[property]
    return (
      field !== undefined &&
      (field.type === 'select' || field.type === 'token' || field.type === 'alignment') &&
      field.options.length > 0
    )
  })
}

export type ResolvedBlockStyle = {
  /** Defaults + variant layer + instance props. */
  base: StylePropertyMap
  /** Base with one breakpoint group's overrides applied (present only for groups the block declares). */
  breakpoints: Partial<Record<StyleBreakpoint, StylePropertyMap>>
  /** Base with one state group's overrides applied (present only for groups the block declares). */
  states: Partial<Record<StyleState, StylePropertyMap>>
}

export function resolveBlockStyle(
  definition: ComponentDefinition,
  block: LayoutBlock,
  defaults: StylePropertyMap = STYLE_DEFAULTS,
): ResolvedBlockStyle {
  const base: StylePropertyMap = { ...defaults }
  const variant = typeof block.props.variant === 'string' ? block.props.variant : undefined
  const variantLayer = variant ? definition.variantStyles?.[variant] : undefined
  if (variantLayer) Object.assign(base, variantLayer)
  for (const property of STYLE_PROPERTIES) {
    const value = block.props[property]
    if (typeof value === 'string' && value) base[property] = value
  }
  const breakpoints: ResolvedBlockStyle['breakpoints'] = {}
  for (const breakpoint of STYLE_BREAKPOINTS) {
    const overrides = block.style?.breakpoints?.[breakpoint]
    if (overrides) breakpoints[breakpoint] = { ...base, ...overrides }
  }
  const states: ResolvedBlockStyle['states'] = {}
  for (const state of STYLE_STATES) {
    const overrides = block.style?.states?.[state]
    if (overrides) states[state] = { ...base, ...overrides }
  }
  return { base, breakpoints, states }
}

/**
 * The single effective map for one render context, mirroring the CSS
 * cascade: base, then the breakpoint group's raw overrides, then the
 * state group's raw overrides (states beat breakpoints).
 */
export function effectiveBlockStyle(
  definition: ComponentDefinition,
  block: LayoutBlock,
  context: { breakpoint?: StyleBreakpoint; state?: StyleState } = {},
  defaults: StylePropertyMap = STYLE_DEFAULTS,
): StylePropertyMap {
  const { base } = resolveBlockStyle(definition, block, defaults)
  const effective: StylePropertyMap = { ...base }
  if (context.breakpoint) Object.assign(effective, block.style?.breakpoints?.[context.breakpoint])
  if (context.state) Object.assign(effective, block.style?.states?.[context.state])
  return effective
}

export function hasBlockStyle(style: BlockStyleOverrides | undefined): boolean {
  if (!style) return false
  const groups = [...Object.values(style.breakpoints ?? {}), ...Object.values(style.states ?? {})]
  return groups.some((group) => group && Object.keys(group).length > 0)
}

function cloneStyle(style: BlockStyleOverrides | undefined): BlockStyleOverrides {
  const next: BlockStyleOverrides = {}
  if (style?.breakpoints) {
    next.breakpoints = Object.fromEntries(
      Object.entries(style.breakpoints).map(([group, map]) => [group, { ...map }]),
    )
  }
  if (style?.states) {
    next.states = Object.fromEntries(
      Object.entries(style.states).map(([group, map]) => [group, { ...map }]),
    )
  }
  return next
}

function pruneStyle(style: BlockStyleOverrides): BlockStyleOverrides | undefined {
  const next: BlockStyleOverrides = {}
  for (const kind of ['breakpoints', 'states'] as const) {
    const groups = style[kind]
    if (!groups) continue
    const kept = Object.fromEntries(
      Object.entries(groups).filter(([, map]) => map && Object.keys(map).length > 0),
    )
    if (Object.keys(kept).length > 0) next[kind] = kept
  }
  return Object.keys(next).length > 0 ? next : undefined
}

function groupBucket(style: BlockStyleOverrides, group: StyleGroup): 'breakpoints' | 'states' {
  return (STYLE_BREAKPOINTS as readonly string[]).includes(group) ? 'breakpoints' : 'states'
}

/** Sets one override; returns the new map (the input is never mutated). */
export function withStyleOverride(
  style: BlockStyleOverrides | undefined,
  group: StyleGroup,
  property: StyleProperty,
  value: string,
): BlockStyleOverrides {
  const next = cloneStyle(style)
  const bucket = groupBucket(next, group)
  const groups = (next[bucket] ??= {})
  const map = ((groups as Record<string, StylePropertyMap>)[group] ??= {})
  map[property] = value
  return next
}

export type StyleResetTarget =
  | { scope: 'all' }
  | { scope: 'group'; group: StyleGroup }
  | { scope: 'property'; group: StyleGroup; property: StyleProperty }

/**
 * Reset semantics: removing an override restores inheritance — the
 * cascade falls through to the lower layers, never to a hard-coded
 * value. Empty groups prune away and a fully reset block returns
 * `undefined` (inherit-by-absence: no `style` key, no wrapper, no CSS).
 */
export function resetBlockStyle(
  style: BlockStyleOverrides | undefined,
  target: StyleResetTarget,
): BlockStyleOverrides | undefined {
  if (!style || target.scope === 'all') return undefined
  const next = cloneStyle(style)
  const bucket = groupBucket(next, target.group)
  const groups = next[bucket] as Record<string, StylePropertyMap> | undefined
  if (!groups?.[target.group]) return pruneStyle(next)
  if (target.scope === 'group') delete groups[target.group]
  else delete groups[target.group][target.property]
  return pruneStyle(next)
}

/**
 * The compiler's allowlist: option name → the exact CSS value starter.css
 * uses for that option (the `var(--presentation-*)` token references, or
 * the token-free constants the stylesheet hard-codes). An option outside
 * this table is never emitted — unknown data degrades to no override,
 * never to injected CSS. Background brand/accent also flips the ink to
 * white, mirroring the `[data-bg='brand']` rule.
 */
const VALUE_TABLE: Record<StyleProperty, Record<string, { value: string; ink?: string }>> = {
  background: {
    canvas: { value: 'var(--presentation-canvas, var(--color-bg-canvas))' },
    surface: { value: 'var(--presentation-surface, var(--color-bg-surface))' },
    muted: { value: 'var(--color-bg-subtle)' },
    brand: { value: 'var(--presentation-accent, var(--color-accent))', ink: '#ffffff' },
    accent: { value: 'var(--presentation-accent, var(--color-accent))', ink: '#ffffff' },
  },
  spacing: {
    compact: { value: 'var(--presentation-spacing-compact, 0.75rem)' },
    normal: { value: 'var(--presentation-spacing-normal, 1.5rem)' },
    relaxed: { value: 'var(--presentation-spacing-relaxed, 3rem)' },
  },
  alignment: {
    left: { value: 'left' },
    center: { value: 'center' },
    right: { value: 'right' },
  },
  width: {
    standard: { value: 'var(--presentation-widths-content, 72rem)' },
    wide: { value: '90rem' },
    full: { value: 'none' },
  },
  emphasis: {
    subtle: { value: '500' },
    normal: { value: '600' },
    bold: { value: '800' },
  },
}

const GROUP_CLASS: Record<StyleGroup, string> = {
  mobile: 'm',
  tablet: 't',
  desktop: 'd',
  hover: 'hover',
  'focus-visible': 'focus',
  active: 'active',
  disabled: 'disabled',
}
const PROPERTY_CLASS: Record<StyleProperty, string> = {
  background: 'bg',
  spacing: 'spacing',
  alignment: 'align',
  width: 'width',
  emphasis: 'emphasis',
}

export type CompiledBlockStyle = { className?: string; style?: CSSProperties }

/**
 * Compiles an override map into presence classes + scoped custom
 * properties for the block's wrapper. Deterministic: groups and
 * properties emit in vocabulary order regardless of input key order.
 * Returns an empty object when nothing compilable remains.
 */
export function compileBlockStyle(style: BlockStyleOverrides | undefined): CompiledBlockStyle {
  if (!hasBlockStyle(style)) return {}
  const classes: string[] = []
  const vars: Record<string, string> = {}
  const emit = (group: StyleGroup, map: StylePropertyMap | undefined) => {
    if (!map) return
    for (const property of STYLE_PROPERTIES) {
      const option = map[property]
      if (!option) continue
      const entry = VALUE_TABLE[property][option]
      if (!entry) continue
      const key = `rg-o-${GROUP_CLASS[group]}-${PROPERTY_CLASS[property]}`
      classes.push(key)
      vars[`--${key}`] = entry.value
      if (entry.ink) {
        classes.push(`${key}ink`)
        vars[`--${key}ink`] = entry.ink
      }
    }
  }
  for (const breakpoint of STYLE_BREAKPOINTS) emit(breakpoint, style?.breakpoints?.[breakpoint])
  for (const state of STYLE_STATES) emit(state, style?.states?.[state])
  if (classes.length === 0) return {}
  return { className: classes.join(' '), style: vars as CSSProperties }
}

/** Overrides apply only under `core-responsive-v2`; v1 preserves them unapplied. */
export function styleApplies(policy: ResponsivePolicyId | undefined): boolean {
  return policy === 'core-responsive-v2'
}
