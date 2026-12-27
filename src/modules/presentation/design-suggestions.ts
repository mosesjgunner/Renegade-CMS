import { resolveTheme } from '../public/contracts'
import { validateLayout, type LayoutBlock, type PageLayout } from '../public/page-builder'

/** Original curated compositions, expressed solely as the existing typed layout
 * fields. These are not imported templates and require no provider or account. */
const DESIGNS = [
  {
    id: 'editorial',
    label: 'Editorial',
    hero: {
      alignment: 'left',
      width: 'wide',
      variant: 'split',
      background: 'surface',
      spacing: 'relaxed',
      emphasis: 'normal',
    },
    section: {
      alignment: 'left',
      width: 'standard',
      variant: 'contained',
      background: 'canvas',
      spacing: 'normal',
      emphasis: 'normal',
    },
  },
  {
    id: 'centered',
    label: 'Centered and spacious',
    hero: {
      alignment: 'center',
      width: 'full',
      variant: 'default',
      background: 'muted',
      spacing: 'relaxed',
      emphasis: 'bold',
    },
    section: {
      alignment: 'center',
      width: 'standard',
      variant: 'contained',
      background: 'surface',
      spacing: 'relaxed',
      emphasis: 'normal',
    },
  },
  {
    id: 'compact',
    label: 'Practical and compact',
    hero: {
      alignment: 'left',
      width: 'wide',
      variant: 'contained',
      background: 'canvas',
      spacing: 'normal',
      emphasis: 'bold',
    },
    section: {
      alignment: 'left',
      width: 'wide',
      variant: 'default',
      background: 'muted',
      spacing: 'compact',
      emphasis: 'normal',
    },
  },
  {
    id: 'showcase',
    label: 'Showcase',
    hero: {
      alignment: 'center',
      width: 'full',
      variant: 'split',
      background: 'surface',
      spacing: 'relaxed',
      emphasis: 'bold',
    },
    section: {
      alignment: 'left',
      width: 'wide',
      variant: 'split',
      background: 'canvas',
      spacing: 'relaxed',
      emphasis: 'subtle',
    },
  },
] as const
export type DesignSuggestionId = (typeof DESIGNS)[number]['id']
export const designSuggestions = DESIGNS.map(({ id, label }) => ({ id, label }))

/** No canonical IDs, copy, references, visibility, interactions, nested content,
 * custom responsive styles, theme package, or published state can be modified.
 * Only declared top-level component options are suggested. The caller previews
 * this in memory; accepting goes through the ordinary draft save flow. */
export function suggestNativeDesign(input: {
  layout: PageLayout
  design: DesignSuggestionId
  lockedBlockIds?: readonly string[]
  selectedBlockId?: string
}): { proposal: PageLayout; changedBlockIds: string[] } {
  const { layout } = input
  if (
    layout.isRetired ||
    (layout.surface && layout.surface !== 'page') ||
    (layout.slot && layout.slot !== 'main')
  ) {
    throw new Error('Design suggestions are available for editable main page layouts only.')
  }
  const design = DESIGNS.find((option) => option.id === input.design)
  if (!design) throw new Error('Unknown original design suggestion.')
  const locked = new Set(input.lockedBlockIds ?? [])
  const ids = new Set(layout.blocks.map((block) => block.id))
  if (
    locked.size > layout.blocks.length ||
    [...locked].some((id) => !ids.has(id)) ||
    (input.selectedBlockId && !ids.has(input.selectedBlockId))
  ) {
    throw new Error('The selected or locked block is no longer in the draft.')
  }
  const theme = resolveTheme(layout.themeId)
  const changedBlockIds: string[] = []
  const blocks = layout.blocks.map((block): LayoutBlock => {
    if (locked.has(block.id) || (input.selectedBlockId && input.selectedBlockId !== block.id))
      return block
    const definition = theme.componentRegistry[block.component]
    if (!definition || definition.version !== block.componentVersion) return block
    const options = block.component === 'publisher.hero' ? design.hero : design.section
    const props = { ...block.props }
    let changed = false
    for (const [key, value] of Object.entries(options)) {
      const field = definition.fields[key]
      if (
        !field ||
        !['token', 'select', 'alignment'].includes(field.type) ||
        !('options' in field) ||
        !field.options.includes(value)
      )
        continue
      if (props[key] !== value) {
        props[key] = value
        changed = true
      }
    }
    if (!changed) return block
    changedBlockIds.push(block.id)
    return { ...block, props }
  })
  const proposal = { ...layout, blocks }
  const checked = validateLayout(proposal)
  if (checked.errors.length)
    throw new Error(
      'The suggested design is not valid for this layout: ' + checked.errors.join('; '),
    )
  return { proposal, changedBlockIds }
}
