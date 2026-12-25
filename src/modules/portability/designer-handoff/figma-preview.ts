import { createHash } from 'node:crypto'
import { validateLayout, type LayoutBlock, type PageLayout } from '../../public/page-builder'
import { validateTokens, type DesignTokens } from '../../presentation/tokens'
import { typographyChoices } from '../../presentation/typography-catalog'

/**
 * Read-only local Figma file JSON to native layout preview (SP-12E).
 * The installed layout renderer is the only destination. Unrecognized
 * content, images, links and geometry remain in the accounting, not raw
 * HTML/SVG/CSS or invented canonical references. No persistence/network.
 */
const LIMITS = { bytes: 1_048_576, nodes: 300, depth: 12, text: 4000, name: 120 }
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
type Obj = Record<string, unknown>
type PreviewTarget = { frameId: string; siteId: string; path: string; themeId: string }
type Outcome = 'mapped' | 'approximated' | 'unsupported' | 'excluded'
type Report = {
  sourceId: string
  sourceType: string
  sourceHash: string
  sourceBytes: number
  outcome: Outcome
  targetIds: string[]
  reason: string
}
type Node = {
  id: string
  type: string
  name: string
  hidden: boolean
  raw: Obj
  children: Node[]
}
export type FigmaHandoffPreview = {
  version: 1
  source: { kind: 'figma-file-json'; revision: string; frameId: string; sha256: string }
  layout: PageLayout
  proposedTokens: DesignTokens
  tokenNotes: string[]
  report: Report[]
  coverage: Record<Outcome, number> & { total: number }
  confidence: 'structural-review-only'
}
const object = (value: unknown): Obj => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a design JSON object.')
  return value as Obj
}
const boundedId = (value: unknown) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9:;._-]{1,120}$/.test(value))
    throw new Error('Invalid or oversized design identifier.')
  return value
}
const nodeType = (value: unknown) => {
  if (typeof value !== 'string' || !/^[A-Z][A-Z_0-9]{0,63}$/.test(value))
    throw new Error('Invalid design node type.')
  return value
}
const str = (value: unknown, max: number) =>
  typeof value === 'string' && value.length <= max ? value.trim() : ''
const style = (node: Node) =>
  node.raw.style && typeof node.raw.style === 'object' && !Array.isArray(node.raw.style)
    ? (node.raw.style as Obj)
    : {}
const blockId = (node: Node) => `figma-${hash(node.id).slice(0, 24)}`
const layoutMode = (node: Node) => node.raw.layoutMode
const container = (node: Node) => node.type === 'FRAME' || node.type === 'GROUP'
const headingLevel = (node: Node) => {
  const match = /^(?:h|heading\s*)([1-4])(?:\b|\s|$)/i.exec(node.name)
  return match ? `h${match[1]}` : undefined
}
const gap = (node: Node) =>
  typeof node.raw.itemSpacing !== 'number'
    ? 'normal'
    : node.raw.itemSpacing <= 12
      ? 'compact'
      : node.raw.itemSpacing >= 32
        ? 'relaxed'
        : 'normal'

function parseTree(value: unknown, seen: Set<string>, depth: number): Node {
  if (depth > LIMITS.depth || seen.size >= LIMITS.nodes)
    throw new Error('Design exceeds the supported node or depth limit.')
  const raw = object(value)
  const id = boundedId(raw.id)
  if (seen.has(id)) throw new Error('Duplicate design node identifier.')
  seen.add(id)
  const type = nodeType(raw.type)
  const children = raw.children
  if (children !== undefined && !Array.isArray(children))
    throw new Error('Invalid design children.')
  return {
    id,
    type,
    name: str(raw.name, LIMITS.name),
    hidden: raw.visible === false,
    raw,
    children: (children ?? []).map((child: unknown) => parseTree(child, seen, depth + 1)),
  }
}
function findFrame(root: Node, id: string, hidden = false): Node | undefined {
  if (root.id === id) {
    if (root.type !== 'FRAME' || hidden || root.hidden)
      throw new Error('Select one visible FRAME for a native preview.')
    return root
  }
  for (const child of root.children) {
    const found = findFrame(child, id, hidden || root.hidden)
    if (found) return found
  }
}

function opaqueSolid(node: Node): string | undefined {
  const fills = node.raw.fills
  if (!Array.isArray(fills) || fills.length !== 1) return
  const paint = fills[0]
  if (!paint || typeof paint !== 'object' || Array.isArray(paint)) return
  const p = paint as Obj
  if (
    p.type !== 'SOLID' ||
    p.visible === false ||
    (p.opacity !== undefined && p.opacity !== 1) ||
    !p.color ||
    typeof p.color !== 'object'
  )
    return
  const c = p.color as Obj
  if (c.a !== undefined && c.a !== 1) return
  const values = [c.r, c.g, c.b]
  if (values.some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1)) return
  return (
    '#' +
    values
      .map((v) =>
        Math.round((v as number) * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}

function mappingReport(node: Node, outcome: Outcome, targetIds: string[], reason: string): Report {
  const source = JSON.stringify(node.raw)
  return {
    sourceId: node.id,
    sourceType: node.type,
    sourceHash: `sha256:${hash(source)}`,
    sourceBytes: Buffer.byteLength(source),
    outcome,
    targetIds,
    reason,
  }
}

function excludedSubtree(node: Node, report: Report[], reason: string, outcome: Outcome) {
  report.push(mappingReport(node, outcome, [], reason))
  for (const child of node.children) excludedSubtree(child, report, reason, outcome)
}

function draftLayout(target: PreviewTarget, blocks: LayoutBlock[]): PageLayout {
  return {
    version: 1,
    id: `figma-preview-${hash(target.frameId).slice(0, 24)}`,
    siteId: target.siteId,
    path: target.path,
    status: 'draft',
    surface: 'page',
    slot: 'main',
    themeId: target.themeId,
    blocks,
    unknownBlocks: [],
    revision: 1,
  }
}

function leaf(node: Node, report: Report[], target: PreviewTarget): LayoutBlock | undefined {
  if (node.hidden) {
    excludedSubtree(node, report, 'Hidden source layer excluded from the preview.', 'excluded')
    return
  }
  if (node.type !== 'TEXT' || node.children.length) {
    excludedSubtree(
      node,
      report,
      node.type === 'RECTANGLE' &&
        Array.isArray(node.raw.fills) &&
        node.raw.fills.some((p) => p && typeof p === 'object' && (p as Obj).type === 'IMAGE')
        ? 'Image requires explicit rights review and a canonical media reference; no URL or bytes imported.'
        : 'Unsupported source layer or component instance; no raw geometry or code carried over.',
      'unsupported',
    )
    return
  }
  const content = str(node.raw.characters, LIMITS.text)
  if (!content) {
    report.push(
      mappingReport(
        node,
        'unsupported',
        [],
        'Empty or oversized text layer requires manual review.',
      ),
    )
    return
  }
  const level = headingLevel(node)
  if (level && content.length > 160) {
    report.push(
      mappingReport(
        node,
        'unsupported',
        [],
        'Heading exceeds native heading length; review manually.',
      ),
    )
    return
  }
  const align = style(node).textAlignHorizontal
  const result: LayoutBlock = {
    id: blockId(node),
    component: 'publisher.rich-content',
    componentVersion: 1,
    props: {
      title: level ? content : node.name || 'Text',
      ...(level ? { headingLevel: level } : { body: content }),
      alignment: align === 'CENTER' ? 'center' : align === 'RIGHT' ? 'right' : 'left',
      spacing: 'normal',
      variant: 'default',
    },
  }
  if (validateLayout(draftLayout(target, [result])).errors.length) {
    report.push(
      mappingReport(
        node,
        'unsupported',
        [],
        'Text or label refused by the native layout safety gate; review manually.',
      ),
    )
    return
  }
  const notes = [
    level
      ? 'Text retained as a native semantic heading.'
      : 'Text retained as plain body; layer name supplies a reviewable native heading.',
    'Typography, geometry and effects use native layout, not source pixels.',
  ]
  if (style(node).hyperlink || node.raw.interactions || node.raw.characterStyleOverrides)
    notes.push(
      'Link, inline style or interaction requires separate review; no source URL or executable behavior carried.',
    )
  report.push(mappingReport(node, 'approximated', [result.id], notes.join(' ')))
  return result
}

function mapNode(
  node: Node,
  report: Report[],
  target: PreviewTarget,
  withinContainer = false,
): LayoutBlock[] {
  if (node.hidden) {
    excludedSubtree(node, report, 'Hidden source layer excluded from the preview.', 'excluded')
    return []
  }
  if (!container(node)) {
    const mapped = leaf(node, report, target)
    return mapped ? [mapped] : []
  }
  // Layouts have a hard one-container depth. Flatten deeper source frames
  // in document order and account for them instead of creating invalid IR.
  const children = node.children.flatMap((child) => mapNode(child, report, target, true))
  if (!children.length) {
    report.push(
      mappingReport(node, 'unsupported', [], 'No supported visible content in this frame.'),
    )
    return []
  }
  if (withinContainer || children.length > 20) {
    report.push(
      mappingReport(
        node,
        'approximated',
        children.map((child) => child.id),
        'Nested or large source group flattened to fit native layout limits.',
      ),
    )
    return children
  }
  const horizontal = layoutMode(node) === 'HORIZONTAL'
  const vertical = layoutMode(node) === 'VERTICAL'
  const component = horizontal
    ? 'publisher.flex'
    : vertical
      ? 'publisher.stack'
      : 'publisher.section'
  const result: LayoutBlock = {
    id: blockId(node),
    component,
    componentVersion: 1,
    props: {
      ...(horizontal ? { wrap: true, justify: 'start' } : {}),
      ...(horizontal || vertical ? { gap: gap(node) } : {}),
      ...(node.name ? { title: node.name } : {}),
      children,
    },
  }
  if (validateLayout(draftLayout(target, [result])).errors.length) {
    report.push(
      mappingReport(
        node,
        'approximated',
        children.map((child) => child.id),
        'Container could not pass native layout validation; supported children retained without its label or nesting.',
      ),
    )
    return children
  }
  report.push(
    mappingReport(
      node,
      'approximated',
      [result.id],
      horizontal || vertical
        ? 'Auto-layout mapped to native responsive flow; exact spacing, dimensions and breakpoint fidelity require review.'
        : 'Frame/group mapped in source order; absolute positioning and effects are not reproduced.',
    ),
  )
  return [result]
}

function deriveTokens(frame: Node, visibleText: Node[]) {
  const candidate: DesignTokens = {}
  const tokenNotes: string[] = []
  const fill = opaqueSolid(frame)
  if (fill) candidate['color.canvas'] = fill
  else
    tokenNotes.push('No single opaque frame background supported; current theme canvas retained.')
  const heading = visibleText.find((node) => headingLevel(node))
  const body = visibleText.find((node) => !headingLevel(node))
  const ink = opaqueSolid(body ?? heading ?? frame)
  if (ink) candidate['color.ink'] = ink
  for (const [key, node] of [
    ['typography.display', heading],
    ['typography.body', body],
  ] as const) {
    if (!node) continue
    const family = style(node).fontFamily
    const label = typeof family === 'string' ? `${family} (local)` : ''
    const known = typographyChoices.find((choice) => choice.label === label)
    if (known) candidate[key] = known.value
    else
      tokenNotes.push(
        `${key} source family not in the verified local catalog; keep theme fallback.`,
      )
  }
  try {
    validateTokens(candidate)
  } catch {
    tokenNotes.push(
      'Source color proposal fails the native contrast/token gate; colors withheld for review.',
    )
    delete candidate['color.canvas']
    delete candidate['color.ink']
    validateTokens(candidate)
  }
  return { proposedTokens: candidate, tokenNotes }
}

export function previewFigmaFile(json: string, target: PreviewTarget): FigmaHandoffPreview {
  if (typeof json !== 'string' || Buffer.byteLength(json) > LIMITS.bytes)
    throw new Error('Design JSON exceeds the 1 MiB input limit.')
  const envelope = object(JSON.parse(json))
  const revision = boundedId(envelope.version)
  const frameId = boundedId(target.frameId)
  const root = parseTree(envelope.document, new Set(), 0)
  if (root.type !== 'DOCUMENT') throw new Error('Expected a Figma DOCUMENT export.')
  const frame = findFrame(root, frameId)
  if (!frame) throw new Error('Selected frame not found.')
  if (
    !target.siteId ||
    !(target.path === '/' || /^\/[a-z0-9]+(?:[a-z0-9/-]*[a-z0-9])?$/.test(target.path)) ||
    target.path.includes('//') ||
    target.path.length > 200
  )
    throw new Error('Select a valid site and a reviewed local destination path.')
  const report: Report[] = []
  const blocks = frame.children.flatMap((node) => mapNode(node, report, target))
  report.push(
    mappingReport(
      frame,
      'approximated',
      blocks.map((b) => b.id),
      'Selected frame maps to a native page draft in source order, not pixel geometry.',
    ),
  )
  if (!blocks.length) throw new Error('No editable native content could be mapped from this frame.')
  const input = draftLayout(target, blocks)
  const validated = validateLayout(input)
  if (validated.errors.length) throw new Error(`Native preview refused: ${validated.errors[0]}`)
  const visibleText: Node[] = []
  function gather(node: Node) {
    if (node.hidden) return
    if (node.type === 'TEXT' && !node.children.length) visibleText.push(node)
    if (container(node)) node.children.forEach(gather)
  }
  gather(frame)
  const coverage = { total: report.length, mapped: 0, approximated: 0, unsupported: 0, excluded: 0 }
  for (const row of report) coverage[row.outcome]++
  const count = (node: Node): number =>
    1 + node.children.reduce((sum, child) => sum + count(child), 0)
  if (
    coverage.total !== count(frame) ||
    new Set(report.map((row) => row.sourceId)).size !== coverage.total
  )
    throw new Error('Design source accounting failed.')
  return {
    version: 1,
    source: { kind: 'figma-file-json', revision, frameId, sha256: hash(json) },
    layout: validated.layout,
    ...deriveTokens(frame, visibleText),
    report,
    coverage,
    confidence: 'structural-review-only',
  }
}
