import { suggestNativeDesign, type DesignSuggestionId } from './design-suggestions'
import { validateLayout, type LayoutBlock, type PageLayout } from '../public/page-builder'
import {
  validateAiDesignPlan,
  validateAiDesignSection,
  type AiDesignSectionKind,
} from './ai-design-plan'

const componentFor: Record<AiDesignSectionKind, string> = {
  hero: 'publisher.hero',
  story: 'publisher.rich-content',
  features: 'publisher.rich-content',
  'call-to-action': 'publisher.cta',
}

function assertEditable(layout: PageLayout) {
  if (
    layout.isRetired ||
    (layout.surface && layout.surface !== 'page') ||
    (layout.slot && layout.slot !== 'main')
  )
    throw new Error('Choose an editable main page layout.')
}

function checked(layout: PageLayout) {
  const result = validateLayout(layout)
  if (result.errors.some((error) => !error.startsWith('Unavailable component preserved:')))
    throw new Error('The proposal cannot be represented in this native layout.')
  return layout
}

/** The generated plan describes drafts, never publishes and never takes IDs
 * or links from a provider. The caller must allocate new page record IDs and
 * check path collisions inside the authoritative save transaction. */
export function compileAiDesignDrafts(
  anchor: PageLayout,
  raw: unknown,
  allocatePageId: (path: string) => string,
): Array<{ layout: PageLayout; assetSuggestions: { blockId: string; query: string }[] }> {
  assertEditable(anchor)
  if (
    anchor.path !== '/' ||
    anchor.blocks.length ||
    anchor.publishedRevision ||
    anchor.status !== 'draft' ||
    anchor.unknownBlocks?.length
  )
    throw new Error('Start a site proposal from a blank unpublished home page.')
  const plan = validateAiDesignPlan(raw)
  return plan.pages.map((page) => {
    const assetSuggestions: { blockId: string; query: string }[] = []
    const blocks = page.sections.map((section, index): LayoutBlock => {
      const id = 'ai-section-' + (index + 1)
      if (section.assetSearch) assetSuggestions.push({ blockId: id, query: section.assetSearch })
      return {
        id,
        component: componentFor[section.kind],
        componentVersion: 1,
        props: {
          title: section.heading,
          body: section.body,
          headingLevel: index === 0 ? 'h1' : 'h2',
          alignment: 'left',
          spacing: 'normal',
          width: 'standard',
          background: 'canvas',
          emphasis: 'normal',
          variant: 'contained',
        },
      }
    })
    const baseLayout: PageLayout = checked({
      version: 1,
      id: page.path === '/' ? anchor.id : allocatePageId(page.path),
      siteId: anchor.siteId,
      path: page.path,
      name: page.title,
      status: 'draft',
      themeId: anchor.themeId,
      surface: 'page',
      slot: 'main',
      revision: page.path === '/' ? anchor.revision + 1 : 1,
      blocks,
      unknownBlocks: [],
    })
    const designByStyle: Record<string, DesignSuggestionId> = {
      editorial: 'editorial',
      professional: 'compact',
      natural: 'centered',
      studio: 'showcase',
    }
    return {
      layout: plan.styleSuggestion
        ? suggestNativeDesign({ layout: baseLayout, design: designByStyle[plan.styleSuggestion] })
            .proposal
        : baseLayout,
      assetSuggestions,
    }
  })
}

/** A section improvement may change its reviewed plain heading/body only.
 * It cannot change the component type, identity, media, links, style, bindings,
 * interactions, visibility, or a different section. */
export function compileAiSectionImprovement(
  layout: PageLayout,
  blockId: string,
  raw: unknown,
): PageLayout {
  assertEditable(layout)
  const output = validateAiDesignSection(raw)
  const current = layout.blocks.find((block) => block.id === blockId)
  if (
    !current ||
    current.component !== componentFor[output.kind] ||
    current.componentVersion !== 1 ||
    typeof current.props.title !== 'string' ||
    typeof current.props.body !== 'string'
  )
    throw new Error('The selected section is unavailable or no longer matches this proposal.')
  return checked({
    ...layout,
    blocks: layout.blocks.map((block) =>
      block.id === blockId
        ? { ...block, props: { ...block.props, title: output.heading, body: output.body } }
        : block,
    ),
    revision: layout.revision + 1,
  })
}
