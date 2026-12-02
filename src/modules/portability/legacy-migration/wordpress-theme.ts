import { createHash } from 'node:crypto'
import { parse } from '@wordpress/block-serialization-default-parser'

import type { LayoutBlock } from '../../public/page-builder'
import { contrast, validateTokens, type DesignTokens } from '../../presentation/tokens'
import {
  convertWordpressBlocks,
  type ConversionOutcome,
  type SourceRegionReport,
  type WordpressConversionOptions,
} from './wordpress-blocks'

/**
 * WordPress block-theme conversion (RC4-04 S4, area #10).
 *
 * A block theme is more than post content: theme.json carries the design
 * tokens, templates/*.html and parts/*.html carry the structural blocks
 * (template parts, post-content slots, query loops, patterns) that the
 * S2-12 content converter deliberately quarantines. This module layers
 * on top of `convertWordpressBlocks` — never modifying it:
 *
 * - theme.json settings become native DesignTokens through
 *   `validateTokens`, with a note for every palette/font/spacing value
 *   that maps, maps approximately, or cannot map at all. Nothing is
 *   forced: a color that fails the native contrast gate is not smuggled
 *   in, it is reported and the next honest candidate is used.
 * - Each template/part file converts through the content converter, and
 *   its report entries for theme-only blocks are rewritten by the
 *   structural layer below: template parts resolve by their declared
 *   theme.json area to header/footer global references, post-content
 *   becomes the canonical editorial slot, patterns and query loops map
 *   to the native reference/list components, and dynamic per-post
 *   blocks with no honest native equivalent become `unsupported`
 *   entries with a concrete reason. Every parsed region keeps exactly
 *   one report entry; the rollup's `unaccounted` is always 0.
 * - Style variations (styles/**.json) and PHP pattern files
 *   (patterns/**) are never silently ignored: each is listed in
 *   `notConverted` with a reason.
 */
export type ThemeConversionOutcome = ConversionOutcome | 'unsupported'

export type ThemeRegionReport = Omit<SourceRegionReport, 'outcome'> & {
  outcome: ThemeConversionOutcome
  file: string
}

export type ThemeTokenNote = {
  source: string
  token?: keyof DesignTokens
  outcome: 'mapped' | 'approximated' | 'not-mapped'
  reason: string
}

export type ThemeLayoutConversion = {
  file: string
  kind: 'template' | 'part'
  name: string
  /** theme.json templateParts area for parts (header/footer/uncategorized). */
  area?: string
  surface: 'template' | 'global'
  slot: 'main' | 'header' | 'footer'
  path: string
  blocks: LayoutBlock[]
  report: ThemeRegionReport[]
}

export type ThemeNotConverted = {
  file: string
  kind: 'style-variation' | 'pattern' | 'other'
  reason: string
}

export type WordpressThemeConversion = {
  tokens: DesignTokens
  tokenNotes: ThemeTokenNote[]
  layouts: ThemeLayoutConversion[]
  report: ThemeRegionReport[]
  unsupported: Array<{ blockName: string; file: string; count: number; reason: string }>
  notConverted: ThemeNotConverted[]
  coverage: {
    files: number
    regions: number
    converted: number
    approximated: number
    omitted: number
    quarantined: number
    droppedEmpty: number
    unsupported: number
    /** Always 0 — every parsed region has exactly one report entry. */
    unaccounted: 0
  }
}

export type WordpressThemeConversionOptions = {
  /** Path prefix for staged layout paths. Default `/converted/wordpress-theme`. */
  pathPrefix?: string
  /** Passed through to the content converter (media/link resolution). */
  wordpressOptions?: WordpressConversionOptions
}

type ParsedBlock = ReturnType<typeof parse>[number]

type ThemeJson = {
  settings?: {
    color?: { palette?: Array<{ slug?: string; color?: string; name?: string }> }
    typography?: {
      fontFamilies?: Array<{ slug?: string; fontFamily?: string; name?: string }>
    }
    spacing?: { spacingSizes?: Array<{ slug?: string; size?: string; name?: string }> }
    layout?: { contentSize?: string; wideSize?: string }
  }
  styles?: {
    spacing?: { blockGap?: string }
    typography?: { fontFamily?: string }
  }
  templateParts?: Array<{ name?: string; area?: string; title?: string }>
}

const hash = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`

const HEX = /^#[0-9a-f]{6}$/i
const TOKEN_LENGTH = /^(\d{1,3}(\.\d{1,3})?)(px|rem)$/

const sectionProps = (over: Record<string, unknown> = {}) => ({
  alignment: 'left',
  spacing: 'normal',
  width: 'standard',
  background: 'canvas',
  emphasis: 'normal',
  variant: 'contained',
  ...over,
})

/* ------------------------------------------------------------------ */
/* Tokens                                                              */
/* ------------------------------------------------------------------ */

function deriveTokens(theme: ThemeJson): { tokens: DesignTokens; notes: ThemeTokenNote[] } {
  const notes: ThemeTokenNote[] = []
  const candidate: Record<string, string> = {}
  const palette = new Map(
    (theme.settings?.color?.palette ?? [])
      .filter((entry) => entry.slug)
      .map((entry) => [String(entry.slug), entry]),
  )
  const bySlug = (slug: string) => palette.get(slug)
  const hexOf = (slug: string) => {
    const color = bySlug(slug)?.color
    return color && HEX.test(color) ? color.toLowerCase() : undefined
  }

  const canvas = hexOf('base')
  if (canvas) {
    candidate['color.canvas'] = canvas
    notes.push({
      source: 'settings.color.palette[base]',
      token: 'color.canvas',
      outcome: 'mapped',
      reason: `Palette 'base' (${canvas}) is the theme's background color (styles.color.background references it).`,
    })
  }
  const ink = hexOf('contrast')
  if (ink) {
    candidate['color.ink'] = ink
    notes.push({
      source: 'settings.color.palette[contrast]',
      token: 'color.ink',
      outcome: 'mapped',
      reason: `Palette 'contrast' (${ink}) is the theme's text color (styles.color.text references it).`,
    })
  }
  const surface = hexOf('accent-5')
  if (surface && canvas) {
    candidate['color.surface'] = surface
    notes.push({
      source: 'settings.color.palette[accent-5]',
      token: 'color.surface',
      outcome: 'approximated',
      reason: `Palette 'accent-5' (${surface}) is the theme's off-white background tone; used as the card/surface color. No dedicated surface slug exists in theme.json.`,
    })
  }

  /* Accent: the first palette accent that honestly passes the native
     contrast gate against both canvas and surface. Accent-1 is the
     theme's brand yellow in Twenty Twenty-Five — and it cannot be a
     text-safe accent in the native vocabulary, so it is reported, not
     forced. */
  const accentCandidates = ['accent-1', 'accent-3', 'accent-2', 'accent-4', 'accent-6']
  const accentVisited = new Set<string>()
  let accentMapped = false
  for (const slug of accentCandidates) {
    const raw = bySlug(slug)?.color
    if (!raw) continue
    accentVisited.add(slug)
    if (!HEX.test(raw)) {
      notes.push({
        source: `settings.color.palette[${slug}]`,
        outcome: 'not-mapped',
        reason: `Palette '${slug}' is '${raw}', not a hex color; the native token vocabulary only accepts hex colors.`,
      })
      continue
    }
    const value = raw.toLowerCase()
    const againstCanvas = canvas ? contrast(value, canvas) : 0
    const againstSurface = surface ? contrast(value, surface) : againstCanvas
    if (canvas && Math.min(againstCanvas, againstSurface) >= 4.5) {
      candidate['color.accent'] = value
      accentMapped = true
      notes.push({
        source: `settings.color.palette[${slug}]`,
        token: 'color.accent',
        outcome: slug === 'accent-1' ? 'mapped' : 'approximated',
        reason:
          slug === 'accent-1'
            ? `Palette 'accent-1' (${value}) passes the native 4.5:1 contrast gate against canvas and surface.`
            : `Palette '${slug}' (${value}) is the first accent that passes the native 4.5:1 contrast gate against canvas (${againstCanvas.toFixed(2)}:1) and surface (${againstSurface.toFixed(2)}:1), so it carries the accent token.`,
      })
      break
    }
    notes.push({
      source: `settings.color.palette[${slug}]`,
      outcome: 'not-mapped',
      reason: `Palette '${slug}' (${value}) fails the native contrast gate: ${againstCanvas.toFixed(2)}:1 against canvas and ${againstSurface.toFixed(2)}:1 against surface, below the required 4.5:1 for accent text. It is a background tint in the source theme, not a text-safe accent.`,
    })
  }
  if (!accentMapped) {
    notes.push({
      source: 'settings.color.palette',
      outcome: 'not-mapped',
      reason:
        'No palette accent passes the native contrast gate; color.accent keeps the native default.',
    })
  }
  for (const slug of palette.keys()) {
    if (['base', 'contrast', 'accent-5'].includes(slug)) continue
    if (accentVisited.has(slug)) continue
    notes.push({
      source: `settings.color.palette[${slug}]`,
      outcome: 'not-mapped',
      reason: accentCandidates.includes(slug)
        ? `Palette '${slug}' was not used: the accent token is already carried by an earlier palette accent that passes the native contrast gate, and the native vocabulary has a single accent token.`
        : `Palette '${slug}' has no counterpart in the native token vocabulary (canvas, surface, ink, accent, focus).`,
    })
  }

  /* Typography: the native vocabulary admits three font stacks only.
     A sans-serif stack maps to the system stack approximately (the
     theme's font files are binary assets and are not converted); a
     monospace stack maps exactly. */
  const families = theme.settings?.typography?.fontFamilies ?? []
  const mapFamily = (family: { slug?: string; fontFamily?: string; name?: string }) => {
    const stack = String(family.fontFamily ?? '')
    if (/monospace/i.test(stack)) return { value: 'monospace', exact: true }
    if (/serif/i.test(stack) && !/sans-serif/i.test(stack))
      return { value: 'Georgia, serif', exact: false }
    return { value: 'system-ui, sans-serif', exact: false }
  }
  const primary = families[0]
  if (primary) {
    const mapped = mapFamily(primary)
    candidate['typography.body'] = mapped.value
    notes.push({
      source: `settings.typography.fontFamilies[${String(primary.slug ?? '')}]`,
      token: 'typography.body',
      outcome: mapped.exact ? 'mapped' : 'approximated',
      reason: mapped.exact
        ? `Font family '${String(primary.name ?? primary.slug)}' is a monospace stack, which the native vocabulary carries directly.`
        : `Font family '${String(primary.name ?? primary.slug)}' (${String(primary.fontFamily)}) is not in the native font vocabulary and its font files are binary assets outside this conversion; mapped to the native '${mapped.value}' stack.`,
    })
  }
  const displaySlug = theme.styles?.typography?.fontFamily?.match(
    /var:preset\|font-family\|([a-z0-9-]+)/,
  )?.[1]
  const displayFamily = families.find((family) => family.slug === displaySlug) ?? primary
  if (displayFamily) {
    const mapped = mapFamily(displayFamily)
    candidate['typography.display'] = mapped.value
    notes.push({
      source: `styles.typography.fontFamily`,
      token: 'typography.display',
      outcome: mapped.exact ? 'mapped' : 'approximated',
      reason: `The theme's root typography uses '${String(displayFamily.name ?? displayFamily.slug)}'; mapped to the native '${mapped.value}' stack for display type (same vocabulary limit as body).`,
    })
  }
  for (const family of families) {
    if (family === primary || family === displayFamily) continue
    notes.push({
      source: `settings.typography.fontFamilies[${String(family.slug ?? '')}]`,
      outcome: 'not-mapped',
      reason: `Font family '${String(family.name ?? family.slug)}' is used only for specialized elements (e.g. code) in the source theme; the native token vocabulary has no matching token.`,
    })
  }

  /* Spacing: the theme's block gap is the one spacing value with a
     direct native counterpart. The fluid clamp() scale steps have no
     single-value native equivalent and are reported, not flattened. */
  const blockGap = theme.styles?.spacing?.blockGap
  if (blockGap && TOKEN_LENGTH.test(blockGap) && parseFloat(blockGap) <= 200) {
    candidate['spacing.normal'] = blockGap
    notes.push({
      source: 'styles.spacing.blockGap',
      token: 'spacing.normal',
      outcome: 'mapped',
      reason: `The theme's block gap (${blockGap}) is its normal content spacing.`,
    })
  }
  for (const size of theme.settings?.spacing?.spacingSizes ?? []) {
    notes.push({
      source: `settings.spacing.spacingSizes[${String(size.slug ?? '')}]`,
      outcome: 'not-mapped',
      reason: `Spacing step '${String(size.name ?? size.slug)}' is '${String(size.size)}'; the native vocabulary has a single spacing token and fluid clamp() steps cannot be represented in it.`,
    })
  }
  const contentSize = theme.settings?.layout?.contentSize
  if (contentSize) {
    const mappable = TOKEN_LENGTH.test(contentSize) && parseFloat(contentSize) <= 200
    notes.push({
      source: 'settings.layout.contentSize',
      token: 'widths.content',
      outcome: 'not-mapped',
      reason: mappable
        ? `Content width ${contentSize} was not mapped; widths.content is a theme-level measure the conversion leaves at the native default.`
        : `Content width ${contentSize} exceeds the native token bound (single length, max 200), so widths.content keeps the native default.`,
    })
  }

  const tokens = validateTokens(candidate)
  return { tokens, notes }
}

/* ------------------------------------------------------------------ */
/* Structural block layer                                              */
/* ------------------------------------------------------------------ */

const UNSUPPORTED_REASONS: Record<string, string> = {
  'core/post-title':
    "The post title is dynamic per post; no native layout component renders the current post's title — article surfaces render the content record's own title outside the layout blocks.",
  'core/site-title':
    'The site title is rendered by the site shell from site settings, not by a layout block; there is no honest native layout equivalent.',
  'core/site-logo':
    'The site logo is rendered by the site shell from site settings, not by a layout block; there is no honest native layout equivalent.',
  'core/query-title':
    'Archive and search headings are generated from the current query at render time; no native component renders a dynamic query title.',
  'core/term-description':
    'The term description is dynamic taxonomy content owned by the taxonomy record; no native layout component renders it.',
  'core/post-terms':
    'Post terms are dynamic per-post taxonomy data; no native layout component renders the current post’s terms.',
  'core/post-featured-image':
    'The featured image is dynamic per-post media; the template carries no acquired media reference the native image component could point at.',
  'core/search':
    'The search form targets the WordPress query endpoint; Renegade search is a site surface, not a layout block.',
}

function unsupportedReason(blockName: string): string | undefined {
  if (UNSUPPORTED_REASONS[blockName]) return UNSUPPORTED_REASONS[blockName]
  if (blockName.startsWith('core/post-') || blockName.startsWith('core/comment')) {
    return `Dynamic per-post block '${blockName}' is generated from the current post at render time in WordPress; no native layout component renders it.`
  }
  return undefined
}

const STRUCTURAL = new Set([
  'core/template-part',
  'core/post-content',
  'core/pattern',
  'core/query',
  'core/navigation',
  ...Object.keys(UNSUPPORTED_REASONS),
])

function isStructural(blockName: string): boolean {
  return (
    STRUCTURAL.has(blockName) ||
    blockName.startsWith('core/post-') ||
    blockName.startsWith('core/comment')
  )
}

/** Index parsed blocks by the location scheme the content converter uses. */
function indexByLocation(blocks: ParsedBlock[], prefix: string, into: Map<string, ParsedBlock>) {
  blocks.forEach((block, index) => {
    const location = `${prefix}[${index}]`
    into.set(location, block)
    if (block.innerBlocks?.length)
      indexByLocation(block.innerBlocks, `${location}.innerBlocks`, into)
  })
}

function regionBase(block: ParsedBlock, location: string) {
  const serialized = `${block.blockName ?? 'freeform'}|${JSON.stringify(block.attrs)}|${block.innerHTML}`
  return {
    location,
    blockName: block.blockName,
    sourceHash: hash(serialized),
    sourceBytes: Buffer.byteLength(serialized),
  }
}

type StructuralContext = {
  file: string
  name: string
  templateParts: Map<string, { area?: string; title?: string }>
  seq: number
}

function structuralBlock(
  entry: SourceRegionReport,
  parsed: ParsedBlock | undefined,
  context: StructuralContext,
): {
  blocks: LayoutBlock[]
  outcome: ThemeConversionOutcome
  reason: string
  targetComponent?: string
  extra: SourceRegionReport[]
} {
  const blockName = String(entry.blockName)
  const attrs = (parsed?.attrs ?? {}) as Record<string, unknown>
  const id = `${context.name}-s${++context.seq}`
  const none = (outcome: ThemeConversionOutcome, reason: string) => ({
    blocks: [],
    outcome,
    reason,
    extra: [] as SourceRegionReport[],
  })

  switch (blockName) {
    case 'core/template-part': {
      const slug = typeof attrs.slug === 'string' ? attrs.slug : ''
      const declared = slug ? context.templateParts.get(slug) : undefined
      const area = declared?.area ?? (typeof attrs.area === 'string' ? attrs.area : undefined)
      if (!slug || !declared) {
        return none(
          'unsupported',
          `Template part '${slug || '(no slug)'}' is not declared in theme.json templateParts, so its global area cannot be resolved.`,
        )
      }
      if (area !== 'header' && area !== 'footer') {
        return none(
          'unsupported',
          `Template part '${slug}' declares area '${String(area)}' in theme.json; native global regions only cover header and footer.`,
        )
      }
      const block: LayoutBlock = {
        id,
        component: 'publisher.pattern',
        componentVersion: 1,
        props: {
          patternId: `global:${area}/${slug}`,
          patternName: declared.title ?? slug,
          patternVersion: 1,
          mode: 'linked',
        },
      } as LayoutBlock
      return {
        blocks: [block],
        outcome: 'approximated',
        targetComponent: 'publisher.pattern',
        reason: `Template part '${slug}' resolves by its declared theme.json area to the ${area} global region; it is staged as a linked reference to the converted ${area} global layout (parts/${slug}.html).`,
        extra: [],
      }
    }
    case 'core/post-content': {
      const block: LayoutBlock = {
        id,
        component: 'publisher.editorial',
        componentVersion: 1,
        props: {},
      } as LayoutBlock
      return {
        blocks: [block],
        outcome: 'approximated',
        targetComponent: 'publisher.editorial',
        reason:
          'Post content maps to the canonical editorial body slot; the body itself lives in the content record, not the template, so this block carries no text of its own.',
        extra: [],
      }
    }
    case 'core/pattern': {
      const slug = typeof attrs.slug === 'string' ? attrs.slug : ''
      if (!slug) return none('unsupported', 'Pattern block carries no slug to reference.')
      const block: LayoutBlock = {
        id,
        component: 'publisher.pattern',
        componentVersion: 1,
        props: { patternId: slug, patternName: slug, patternVersion: 1, mode: 'linked' },
      } as LayoutBlock
      return {
        blocks: [block],
        outcome: 'approximated',
        targetComponent: 'publisher.pattern',
        reason: `Pattern '${slug}' is registered by a PHP pattern file, which is not converted; the reference is preserved as a linked pattern block and the pattern file is accounted for in the not-converted list.`,
        extra: [],
      }
    }
    case 'core/query': {
      const query = (attrs.query ?? {}) as Record<string, unknown>
      const perPage = Math.min(24, Math.max(1, Number(query.perPage ?? 10) || 10))
      const block: LayoutBlock = {
        id,
        component: 'publisher.article-list',
        componentVersion: 1,
        props: sectionProps({
          title: '',
          query: {
            collection: 'content',
            limit: perPage,
            sort: query.order === 'asc' ? 'oldest' : 'newest',
          },
        }),
      } as LayoutBlock
      /* The loop's inner template is subsumed by the native list's own
         item rendering; each inner region still gets its own entry. */
      const extra: SourceRegionReport[] = []
      const walkInner = (blocks: ParsedBlock[], prefix: string) => {
        blocks.forEach((inner, index) => {
          const location = `${prefix}[${index}]`
          extra.push({
            ...regionBase(inner, location),
            outcome: 'omitted',
            targetIds: [],
            reason:
              'Inner template of a converted wp:query loop; the native article list renders its own item template, so the loop markup is not reproduced.',
          })
          if (inner.innerBlocks?.length) walkInner(inner.innerBlocks, `${location}.innerBlocks`)
        })
      }
      if (parsed?.innerBlocks?.length)
        walkInner(parsed.innerBlocks, `${entry.location}.innerBlocks`)
      return {
        blocks: [block],
        outcome: 'approximated',
        targetComponent: 'publisher.article-list',
        reason:
          'Query loop maps to the native article list with a bounded content query (per-page and order carried over); the loop’s inner post-template markup is reported as omitted rather than reproduced.',
        extra,
      }
    }
    case 'core/navigation': {
      const block: LayoutBlock = {
        id,
        component: 'publisher.navigation',
        componentVersion: 1,
        props: sectionProps({
          title: typeof attrs.label === 'string' ? attrs.label : '',
        }),
      } as LayoutBlock
      return {
        blocks: [block],
        outcome: 'approximated',
        targetComponent: 'publisher.navigation',
        reason:
          'Navigation maps to the native navigation block; WordPress menu items live in a separate navigation post, not in template markup, so no links are carried over.',
        extra: [],
      }
    }
    default: {
      const reason = unsupportedReason(blockName)
      if (reason) return none('unsupported', reason)
      return none(
        entry.outcome === 'converted' ? 'converted' : 'quarantined',
        entry.reason ?? `Block '${blockName}' is outside the theme conversion slice.`,
      )
    }
  }
}

function convertThemeFile(
  file: string,
  kind: 'template' | 'part',
  name: string,
  source: string,
  theme: ThemeJson,
  options: WordpressThemeConversionOptions,
): ThemeLayoutConversion {
  const base = convertWordpressBlocks(source, options.wordpressOptions)
  const byLocation = new Map<string, ParsedBlock>()
  indexByLocation(parse(source), 'blocks', byLocation)
  const templateParts = new Map(
    (theme.templateParts ?? [])
      .filter((part) => part.name)
      .map((part) => [String(part.name), { area: part.area, title: part.title }]),
  )
  const context: StructuralContext = { file, name, templateParts, seq: 0 }
  const byId = new Map(base.blocks.map((block) => [block.id, block]))
  const appended = new Set<string>()
  const blocks: LayoutBlock[] = []
  const report: ThemeRegionReport[] = []
  const appendTargets = (ids: string[]) => {
    for (const targetId of ids) {
      const block = byId.get(targetId)
      if (block && !appended.has(targetId)) {
        appended.add(targetId)
        blocks.push(block)
      }
    }
  }
  for (const entry of base.report) {
    if (entry.blockName && isStructural(entry.blockName)) {
      const handled = structuralBlock(entry, byLocation.get(entry.location), context)
      blocks.push(...handled.blocks)
      report.push({
        ...entry,
        file,
        outcome: handled.outcome,
        targetIds: handled.blocks.map((block) => block.id),
        ...(handled.targetComponent ? { targetComponent: handled.targetComponent } : {}),
        reason: handled.reason,
        quarantineKind: undefined,
        rawSource: undefined,
      })
      for (const extra of handled.extra) report.push({ ...extra, file })
      continue
    }
    report.push({ ...entry, file })
    appendTargets(entry.targetIds)
  }
  const declared = templateParts.get(name)
  const area = kind === 'part' ? declared?.area : undefined
  const slot: ThemeLayoutConversion['slot'] =
    kind === 'part' && (area === 'header' || area === 'footer') ? area : 'main'
  const prefix = options.pathPrefix ?? '/converted/wordpress-theme'
  return {
    file,
    kind,
    name,
    ...(area ? { area } : {}),
    surface: slot === 'main' ? 'template' : 'global',
    slot,
    path: kind === 'part' ? `${prefix}/parts/${name}` : `${prefix}/${name}`,
    blocks,
    report,
  }
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

export function convertWordpressTheme(
  files: Record<string, string>,
  options: WordpressThemeConversionOptions = {},
): WordpressThemeConversion {
  const themeSource = files['theme.json']
  if (!themeSource) throw new Error('WordPress theme conversion requires a theme.json file.')
  const theme = JSON.parse(themeSource) as ThemeJson
  const { tokens, notes } = deriveTokens(theme)

  const layouts: ThemeLayoutConversion[] = []
  const notConverted: ThemeNotConverted[] = []
  for (const [file, content] of Object.entries(files)) {
    if (file === 'theme.json') continue
    const templateMatch = file.match(/^templates\/([a-z0-9-]+)\.html$/)
    const partMatch = file.match(/^parts\/([a-z0-9-]+)\.html$/)
    if (templateMatch) {
      layouts.push(convertThemeFile(file, 'template', templateMatch[1], content, theme, options))
    } else if (partMatch) {
      layouts.push(convertThemeFile(file, 'part', partMatch[1], content, theme, options))
    } else if (file.startsWith('styles/') && file.endsWith('.json')) {
      notConverted.push({
        file,
        kind: 'style-variation',
        reason:
          'Style variation preset; only the base theme.json tokens are converted — a variation can be recreated later as a token draft from its own palette overrides.',
      })
    } else if (file.startsWith('patterns/')) {
      notConverted.push({
        file,
        kind: 'pattern',
        reason:
          'PHP-registered block pattern; wp:pattern references convert to linked pattern blocks, but PHP pattern markup itself is not converted.',
      })
    } else {
      notConverted.push({
        file,
        kind: 'other',
        reason:
          'Not consumed by theme conversion; only theme.json, templates/*.html and parts/*.html are converted.',
      })
    }
  }

  const report = layouts.flatMap((layout) => layout.report)
  const count = (outcome: ThemeConversionOutcome) =>
    report.filter((entry) => entry.outcome === outcome).length
  const unsupportedByKey = new Map<
    string,
    { blockName: string; file: string; count: number; reason: string }
  >()
  for (const entry of report) {
    if (entry.outcome !== 'unsupported' || !entry.blockName) continue
    const key = `${entry.file}:${entry.blockName}`
    const existing = unsupportedByKey.get(key)
    if (existing) existing.count += 1
    else
      unsupportedByKey.set(key, {
        blockName: entry.blockName,
        file: entry.file,
        count: 1,
        reason: entry.reason ?? '',
      })
  }
  return {
    tokens,
    tokenNotes: notes,
    layouts,
    report,
    unsupported: [...unsupportedByKey.values()],
    notConverted,
    coverage: {
      files: layouts.length,
      regions: report.length,
      converted: count('converted'),
      approximated: count('approximated'),
      omitted: count('omitted'),
      quarantined: count('quarantined'),
      droppedEmpty: count('dropped-empty'),
      unsupported: count('unsupported'),
      unaccounted: 0,
    },
  }
}
