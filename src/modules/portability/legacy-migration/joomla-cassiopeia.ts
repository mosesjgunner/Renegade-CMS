import { createHash } from 'node:crypto'

import type { LayoutBlock } from '../../public/page-builder'

/**
 * Joomla Cassiopeia template conversion with complete source accounting
 * (RC4-04, area #10 Joomla leg — separable slice).
 *
 * This module stands alone: it does not import or edit the WordPress
 * converter. It reads a Cassiopeia template package (a map of relative
 * path → file text, as vendored from joomla/joomla-cms) and produces:
 *
 * - template metadata parsed from `templateDetails.xml` (name, version,
 *   declared module positions);
 * - a mapping of Cassiopeia module positions (the `jdoc:include
 *   type="modules"` statements in the PHP layouts) to native layout
 *   slots where an honest equivalent exists;
 * - native `LayoutBlock[]` converted from the static HTML regions of
 *   `index.php` / `component.php` (the real Cassiopeia layouts contain
 *   no literal text nodes at all — every visible string is produced by
 *   PHP or a module — so on the real template those regions honestly
 *   convert to zero blocks and are accounted as structural markup);
 * - a complete accounting report in the same spirit as the WordPress
 *   converter's `SourceRegionReport`: every construct found in the PHP
 *   layouts (PHP blocks, `jdoc:include` tags, static HTML regions) and
 *   the manifest produces exactly one report entry — converted,
 *   approximated with a reason, or unsupported with a reason. PHP code,
 *   dynamic module rendering and Joomla-specific head/message tags are
 *   honestly unsupported: they are named in the report, never silently
 *   dropped. `converted + approximated + unsupported` always equals the
 *   total constructs found, and `unaccounted` is always 0.
 *
 * Deleting this file, its unit test and the `cassiopeia-*` fixture
 * removes the Joomla leg without touching any other converter.
 */

export type CassiopeiaOutcome = 'converted' | 'approximated' | 'unsupported'

export type CassiopeiaConstructKind =
  | 'template-metadata'
  | 'php'
  | 'jdoc-modules'
  | 'jdoc-component'
  | 'jdoc-head'
  | 'jdoc-message'
  | 'jdoc-other'
  | 'static-html'

export type CassiopeiaRegionReport = {
  /** Ordinal path inside the source file: `index.php:constructs[4]`. */
  location: string
  file: string
  kind: CassiopeiaConstructKind
  /** The jdoc type or module position name when the construct carries one. */
  detail?: string
  sourceHash: string
  sourceBytes: number
  outcome: CassiopeiaOutcome
  targetIds: string[]
  reason?: string
}

export type CassiopeiaMetadata = {
  name: string | null
  version: string | null
  author: string | null
  creationDate: string | null
  description: string | null
  /** Positions declared in templateDetails.xml, in manifest order. */
  positions: string[]
}

/** Native layout slots a Cassiopeia position can honestly map to. */
export type CassiopeiaSlot = 'header' | 'footer' | 'main' | 'sidebar' | 'announcement'

export type CassiopeiaPositionMapping = {
  position: string
  /** Null when no honest native equivalent exists. */
  slot: CassiopeiaSlot | null
  reason: string
  declaredInManifest: boolean
  /** Layout files whose jdoc statements render this position. */
  renderedIn: string[]
}

export type CassiopeiaConversion = {
  metadata: CassiopeiaMetadata
  positionMap: CassiopeiaPositionMapping[]
  blocks: LayoutBlock[]
  report: CassiopeiaRegionReport[]
  coverage: {
    total: number
    converted: number
    approximated: number
    unsupported: number
    /** Always 0 — every construct found has exactly one report entry. */
    unaccounted: 0
  }
}

const hash = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`

const decodeEntities = (value: string) =>
  value
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")

/**
 * Text content of an HTML fragment: tags removed, entities decoded.
 * Cassiopeia tags are routinely split by embedded PHP (`<html lang="<?php
 * … ?>" dir="…">`), so unterminated tag fragments, tag tails and bare
 * attribute assignments are removed too — attribute debris is not text.
 */
const textOf = (html: string): string =>
  decodeEntities(
    html
      .replace(/<[^>]*>/g, ' ')
      .replace(/<[^>]*$/g, ' ')
      .replace(/^[^<]*>/g, ' ')
      .replace(/[a-zA-Z_:][-\w:.]*\s*=\s*("[^"]*"?|'[^']*'?|[^\s>]+)/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()

const TEXT_FIELD_LIMIT = 3800

/** Split text into field-bounded chunks at word boundaries; lossless. */
function chunkText(text: string): string[] {
  if (text.length <= TEXT_FIELD_LIMIT) return [text]
  const chunks: string[] = []
  let rest = text
  while (rest.length > TEXT_FIELD_LIMIT) {
    const window = rest.slice(0, TEXT_FIELD_LIMIT)
    const breakAt = Math.max(window.lastIndexOf(' '), TEXT_FIELD_LIMIT / 2)
    chunks.push(rest.slice(0, breakAt).trim())
    rest = rest.slice(breakAt).trim()
  }
  if (rest) chunks.push(rest)
  return chunks
}

function richContent(id: string, body: string): LayoutBlock {
  return {
    id,
    component: 'publisher.rich-content',
    componentVersion: 1,
    props: {
      alignment: 'left',
      spacing: 'normal',
      width: 'standard',
      background: 'canvas',
      emphasis: 'normal',
      variant: 'contained',
      title: '',
      body,
    },
  } as LayoutBlock
}

/**
 * Position → native slot mapping. Only positions with an honest layout
 * equivalent get a slot; the rest map to null with the reason recorded.
 * `sidebar` names the native sidebar concept: Renegade layouts render
 * sidebar regions as main-column sibling regions, so a sidebar position
 * is preserved as a sidebar assignment rather than folded into main.
 */
const POSITION_SLOTS: Record<string, { slot: CassiopeiaSlot | null; reason: string }> = {
  topbar: { slot: 'header', reason: 'Top bar renders above the site header.' },
  'below-top': { slot: 'header', reason: 'Region directly under the top bar, inside the header.' },
  menu: { slot: 'header', reason: 'Primary navigation renders in the header.' },
  search: { slot: 'header', reason: 'Search renders in the header navigation row.' },
  banner: { slot: 'announcement', reason: 'Full-width banner above the content grid.' },
  'top-a': { slot: 'main', reason: 'Content region above the component area.' },
  'top-b': { slot: 'main', reason: 'Content region above the component area.' },
  breadcrumbs: { slot: 'main', reason: 'Breadcrumbs render at the top of the main column.' },
  'main-top': { slot: 'main', reason: 'Region at the top of the main column.' },
  'main-bottom': { slot: 'main', reason: 'Region at the bottom of the main column.' },
  'sidebar-left': { slot: 'sidebar', reason: 'Left sidebar column beside the main content.' },
  'sidebar-right': { slot: 'sidebar', reason: 'Right sidebar column beside the main content.' },
  'bottom-a': { slot: 'main', reason: 'Content region below the component area.' },
  'bottom-b': { slot: 'main', reason: 'Content region below the component area.' },
  footer: { slot: 'footer', reason: 'Footer position renders in the site footer.' },
  debug: {
    slot: null,
    reason: 'Debug output is a Joomla runtime diagnostic; no native layout equivalent exists.',
  },
  'error-403': {
    slot: null,
    reason: 'Error-page-only position; Renegade error pages are not layout slots.',
  },
  'error-404': {
    slot: null,
    reason: 'Error-page-only position; Renegade error pages are not layout slots.',
  },
}

const LAYOUT_FILES = ['index.php', 'component.php', 'error.php', 'offline.php'] as const
/** Only these layouts contribute static blocks; error/offline text is accounted, not placed. */
const BLOCK_SOURCE_FILES = new Set<string>(['index.php', 'component.php'])

function parseMetadata(xml: string | undefined): CassiopeiaMetadata {
  if (!xml)
    return {
      name: null,
      version: null,
      author: null,
      creationDate: null,
      description: null,
      positions: [],
    }
  const tag = (name: string) => {
    const match = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))
    return match ? decodeEntities(match[1].trim()) : null
  }
  const positionsBlock = xml.match(/<positions>([\s\S]*?)<\/positions>/)?.[1] ?? ''
  const positions = [...positionsBlock.matchAll(/<position>([^<]+)<\/position>/g)].map((match) =>
    match[1].trim(),
  )
  return {
    name: tag('name'),
    version: tag('version'),
    author: tag('author'),
    creationDate: tag('creationDate'),
    description: tag('description'),
    positions,
  }
}

type Construct = {
  kind: CassiopeiaConstructKind
  detail?: string
  raw: string
}

const JDOC_PATTERN = /<jdoc:include\b(?:[^>"']|"[^"]*"|'[^']*')*\/?>/
const PHP_PATTERN = /<\?php[\s\S]*?\?>/

/**
 * Split one PHP layout into its constructs in source order: PHP blocks,
 * jdoc:include tags, and the static HTML between them. Whitespace-only
 * static spans are not constructs (they carry nothing to account for).
 */
function tokenize(source: string): Construct[] {
  const constructs: Construct[] = []
  let rest = source
  const pushStatic = (text: string) => {
    if (text.trim()) constructs.push({ kind: 'static-html', raw: text })
  }
  while (rest.length) {
    const phpAt = rest.search(PHP_PATTERN)
    const jdocAt = rest.search(JDOC_PATTERN)
    if (phpAt === -1 && jdocAt === -1) {
      pushStatic(rest)
      break
    }
    const isPhp = jdocAt === -1 || (phpAt !== -1 && phpAt < jdocAt)
    const at = isPhp ? phpAt : jdocAt
    pushStatic(rest.slice(0, at))
    const match = rest.slice(at).match(isPhp ? PHP_PATTERN : JDOC_PATTERN)
    if (!match) break
    const raw = match[0]
    if (isPhp) {
      constructs.push({ kind: 'php', raw })
    } else {
      const type = raw.match(/\btype="([^"]*)"/)?.[1] ?? ''
      const name = raw.match(/\bname="([^"]*)"/)?.[1]
      const kind: CassiopeiaConstructKind =
        type === 'modules'
          ? 'jdoc-modules'
          : type === 'component'
            ? 'jdoc-component'
            : type === 'metas' || type === 'styles' || type === 'scripts'
              ? 'jdoc-head'
              : type === 'message'
                ? 'jdoc-message'
                : 'jdoc-other'
      constructs.push({ kind, detail: name ? `${type}:${name}` : type, raw })
    }
    rest = rest.slice(at + raw.length)
  }
  return constructs
}

export function convertCassiopeiaTemplate(files: Record<string, string>): CassiopeiaConversion {
  const report: CassiopeiaRegionReport[] = []
  const blocks: LayoutBlock[] = []
  const metadata = parseMetadata(files['templateDetails.xml'])

  if (files['templateDetails.xml']) {
    const raw = files['templateDetails.xml']
    report.push({
      location: 'templateDetails.xml:constructs[0]',
      file: 'templateDetails.xml',
      kind: 'template-metadata',
      detail: metadata.name ?? undefined,
      sourceHash: hash(raw),
      sourceBytes: Buffer.byteLength(raw),
      outcome: 'converted',
      targetIds: [],
      reason:
        'Template name, version and declared module positions are parsed into native template metadata.',
    })
  }

  /** position name → layout files rendering it (from real jdoc statements). */
  const renderedIn = new Map<string, string[]>()
  const noteRendered = (position: string, file: string) => {
    const list = renderedIn.get(position) ?? []
    if (!list.includes(file)) list.push(file)
    renderedIn.set(position, list)
  }

  for (const file of LAYOUT_FILES) {
    const source = files[file]
    if (!source) continue
    const fileKey = file.replace(/\.php$/, '')
    tokenize(source).forEach((construct, index) => {
      const base = {
        location: `${file}:constructs[${index}]`,
        file,
        kind: construct.kind,
        ...(construct.detail ? { detail: construct.detail } : {}),
        sourceHash: hash(construct.raw),
        sourceBytes: Buffer.byteLength(construct.raw),
      }
      switch (construct.kind) {
        case 'php': {
          report.push({
            ...base,
            outcome: 'unsupported',
            targetIds: [],
            reason:
              'PHP code is never converted or executed; it depends on the Joomla runtime (Factory, WebAssetManager, template params).',
          })
          return
        }
        case 'jdoc-head': {
          report.push({
            ...base,
            outcome: 'unsupported',
            targetIds: [],
            reason:
              'Joomla head includes (metas/styles/scripts) are rendered by the Joomla document pipeline; Renegade manages head assets through its theme system.',
          })
          return
        }
        case 'jdoc-message': {
          report.push({
            ...base,
            outcome: 'unsupported',
            targetIds: [],
            reason:
              'System messages are Joomla runtime state rendered at request time; there is no static content to convert.',
          })
          return
        }
        case 'jdoc-component': {
          report.push({
            ...base,
            outcome: 'approximated',
            targetIds: [],
            reason:
              'The component include is the dynamic content outlet; it maps to the native main content region rather than a static block.',
          })
          return
        }
        case 'jdoc-modules': {
          const position = construct.detail?.split(':')[1] ?? ''
          if (position.includes('<?php')) {
            report.push({
              ...base,
              outcome: 'unsupported',
              targetIds: [],
              reason: `Module position name is computed by PHP at runtime ('${position}'), so no fixed position can be mapped.`,
            })
            return
          }
          noteRendered(position, file)
          const mapping = POSITION_SLOTS[position]
          if (mapping?.slot) {
            report.push({
              ...base,
              outcome: 'approximated',
              targetIds: [],
              reason: `Module position '${position}' is preserved as the native '${mapping.slot}' slot assignment; the modules themselves render dynamically in Joomla and are not converted to static blocks.`,
            })
          } else {
            report.push({
              ...base,
              outcome: 'unsupported',
              targetIds: [],
              reason:
                mapping?.reason ?? `Module position '${position}' has no native layout equivalent.`,
            })
          }
          return
        }
        case 'static-html': {
          const extracted = textOf(construct.raw)
          // Debris-only extractions (quotes, punctuation from tags split
          // by PHP) carry no text: the region is structural, not content.
          const text = /[a-zA-Z0-9]/.test(extracted) ? extracted : ''
          if (!text) {
            report.push({
              ...base,
              outcome: 'approximated',
              targetIds: [],
              reason:
                'Structural markup only (wrappers, classes, empty elements): it carries no content; the structure is expressed by the native layout slots.',
            })
            return
          }
          if (!BLOCK_SOURCE_FILES.has(file)) {
            report.push({
              ...base,
              outcome: 'approximated',
              targetIds: [],
              reason: `Static text from ${file} is accounted here but not placed: only index.php/component.php regions convert into page layout blocks.`,
            })
            return
          }
          const chunks = chunkText(text)
          const ids = chunks.map((chunk, chunkIndex) => {
            const id = `cassiopeia-${fileKey}-${index}${chunks.length > 1 ? `-${chunkIndex + 1}` : ''}`
            blocks.push(richContent(id, chunk))
            return id
          })
          report.push({
            ...base,
            outcome: 'approximated',
            targetIds: ids,
            reason:
              'Static HTML region reduced to its text in a rich content block; Cassiopeia markup and classes are not carried over.',
          })
          return
        }
        default: {
          report.push({
            ...base,
            outcome: 'unsupported',
            targetIds: [],
            reason: `Joomla-specific include type '${construct.detail ?? ''}' has no native equivalent.`,
          })
        }
      }
    })
  }

  const positionNames = [...new Set([...metadata.positions, ...renderedIn.keys()])]
  const positionMap: CassiopeiaPositionMapping[] = positionNames.map((position) => {
    const mapping = POSITION_SLOTS[position]
    return {
      position,
      slot: mapping?.slot ?? null,
      reason: mapping?.reason ?? 'Position is not part of the known Cassiopeia layout grid.',
      declaredInManifest: metadata.positions.includes(position),
      renderedIn: renderedIn.get(position) ?? [],
    }
  })

  const coverage = {
    total: report.length,
    converted: report.filter((entry) => entry.outcome === 'converted').length,
    approximated: report.filter((entry) => entry.outcome === 'approximated').length,
    unsupported: report.filter((entry) => entry.outcome === 'unsupported').length,
    unaccounted: 0 as const,
  }
  return { metadata, positionMap, blocks, report, coverage }
}
