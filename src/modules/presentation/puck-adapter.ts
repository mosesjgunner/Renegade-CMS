import type { Data } from '@puckeditor/core'
import type { ThemeManifest, ThemeSlot, VisualEditor } from './contracts'
import { resolveTemplate, resolveTheme } from './registry'
import { slotFieldNames, type LayoutBlock } from '../public/page-builder'

export type PaletteCategory = { id: string; label: string; components: string[] }

function resolveActiveSlot(slots: Record<string, unknown>): ThemeSlot {
  if (slots.main) return 'main'
  if (slots.header) return 'header'
  if (slots.footer) return 'footer'
  if (slots.announcement) return 'announcement'
  if (slots.cta) return 'cta'
  return (Object.keys(slots)[0] as ThemeSlot) ?? 'main'
}

/** The palette is derived from the selected theme, template and slot; the client cannot expand it. */
export function paletteFor(
  document: Parameters<VisualEditor<Data>['toEditor']>[0],
): PaletteCategory[] {
  const theme = resolveTheme(document.theme.id)
  const template = resolveTemplate(theme, document.surface, document.template.id)
  const slot = resolveActiveSlot(document.slots)
  const allowed = new Set(template.slots[slot]?.allowedComponents ?? [])
  const grouped = new Map<string, string[]>()
  for (const component of Object.values(theme.componentRegistry)) {
    if (!allowed.has(component.id) || component.id === 'publisher.editorial') continue
    // SITE-02 PX-04: the contact-form placeholder is retired — it stays
    // registered so published snapshots keep rendering, but new blocks
    // are built with the real `publisher.form`, so it leaves the palette.
    if (component.id === 'publisher.contact-form-placeholder') continue
    const list = grouped.get(component.category) ?? []
    list.push(component.id)
    grouped.set(component.category, list)
  }
  return [...grouped.entries()].map(([label, components]) => ({
    id: label.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-'),
    label,
    components,
  }))
}

type EditorItem = { type: string; props: Record<string, unknown> }

function blockToEditorItem(block: LayoutBlock, theme: ThemeManifest): EditorItem {
  const props: Record<string, unknown> = { ...block.props, id: block.id }
  // Revision-R1 style overrides ride the editor as the `__style`
  // pseudo-prop (SITE-02 PX-02): Puck only edits props, so the block's
  // style map surfaces as one custom field and is extracted back onto
  // the block in editorItemToBlock — never persisted as a prop.
  if (block.style) props.__style = block.style
  // Revision-R1 interaction declarations ride the same way as the
  // `__interactions` pseudo-prop (SITE-02 PX-06): one custom field
  // (the InteractionsInspector), extracted back onto the block in
  // editorItemToBlock — never persisted as a prop.
  if (block.interactions) props.__interactions = block.interactions
  const definition = theme.componentRegistry[block.component]
  if (definition) {
    for (const field of slotFieldNames(definition)) {
      const children = Array.isArray(block.props[field])
        ? (block.props[field] as LayoutBlock[])
        : []
      props[field] = children.map((child) => blockToEditorItem(child, theme))
    }
  }
  return { type: block.component, props }
}

function editorItemToBlock(
  item: EditorItem,
  context: {
    theme: ThemeManifest
    previousBlocks: LayoutBlock[]
    seen: Set<string>
    topLevel: boolean
  },
): LayoutBlock {
  // Puck prefixes generated ids with namespaced types (publisher.hero).
  // Portable block ids use underscores; keep the mapping stable across edits.
  const rawId = String(item.props.id).replaceAll('.', '_')
  if (!rawId || rawId === 'undefined') throw new Error('Editor block ids must be unique.')
  let id = rawId
  if (context.seen.has(id)) {
    // Top-level duplicates are corrupt editor data and keep the historical
    // hard failure. Duplicated containers legitimately clone child ids, so
    // children are uniquified deterministically instead of losing the edit.
    if (context.topLevel) throw new Error('Editor block ids must be unique.')
    let suffix = 2
    while (context.seen.has(`${rawId}-${suffix}`)) suffix += 1
    id = `${rawId}-${suffix}`
  }
  context.seen.add(id)
  const previous = context.previousBlocks.find((block) => block.id === rawId)
  const props: Record<string, unknown> = { ...item.props }
  delete props.id
  // Extract the `__style` pseudo-prop back onto the block. Presence of
  // the key is the signal: an explicit undefined (the inspector's reset)
  // clears the stored map; absence leaves the previous block's map
  // untouched via the `...previous` spread below.
  const hasStyle = Object.hasOwn(props, '__style')
  const styleValue = props.__style
  delete props.__style
  const style =
    styleValue && typeof styleValue === 'object' && !Array.isArray(styleValue)
      ? (styleValue as LayoutBlock['style'])
      : undefined
  // Extract the `__interactions` pseudo-prop back onto the block,
  // with the same presence semantics as `__style`: an explicit
  // undefined (the inspector's clear) removes the declarations;
  // absence leaves the previous block's declarations untouched via
  // the `...previous` spread below.
  const hasInteractions = Object.hasOwn(props, '__interactions')
  const interactionsValue = props.__interactions
  delete props.__interactions
  const interactions =
    Array.isArray(interactionsValue) && interactionsValue.length > 0
      ? (interactionsValue as LayoutBlock['interactions'])
      : undefined
  const definition = context.theme.componentRegistry[item.type]
  if (definition) {
    for (const field of slotFieldNames(definition)) {
      const children = Array.isArray(props[field]) ? (props[field] as EditorItem[]) : []
      const previousChildren =
        previous && Array.isArray(previous.props[field])
          ? (previous.props[field] as LayoutBlock[])
          : []
      props[field] = children.map((child) =>
        editorItemToBlock(child, {
          theme: context.theme,
          previousBlocks: previousChildren,
          seen: context.seen,
          topLevel: false,
        }),
      )
    }
  }
  return {
    ...previous,
    ...(hasStyle ? { style } : {}),
    ...(hasInteractions ? { interactions } : {}),
    id,
    component: item.type,
    componentVersion: previous?.component === item.type ? previous.componentVersion : 1,
    props,
  }
}

/** Puck edits main; other slots and opaque block metadata remain lossless. */
export const puckVisualEditor: VisualEditor<Data> = {
  id: 'puck',
  version: '1.0.0',
  toEditor(document) {
    const slot = resolveActiveSlot(document.slots)
    const theme = resolveTheme(document.theme.id)
    return {
      content: (document.slots[slot] ?? []).map((block) => blockToEditorItem(block, theme)),
      root: { props: {} },
    } as Data
  },
  fromEditor(original, data) {
    const document = structuredClone(original)
    const slot = resolveActiveSlot(document.slots)
    const theme = resolveTheme(document.theme.id)
    const seen = new Set<string>()
    const previousBlocks = document.slots[slot] ?? []
    document.slots[slot] = (data.content as unknown as EditorItem[]).map((item) =>
      editorItemToBlock(item, { theme, previousBlocks, seen, topLevel: true }),
    )
    return document
  },
}
