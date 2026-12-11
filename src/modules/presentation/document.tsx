import { Fragment, type ReactNode } from 'react'
import type { PresentationDocument, ResponsivePolicyId, ThemeManifest } from './contracts'
import { BlockInteractionScope } from './BlockInteraction'
import { BlockStyleScope } from './BlockStyle'
import { interactionAddressableIds } from './interaction-engine'
import { BlockVisibility } from './responsive'
import { resolveTemplate } from './registry'
import {
  isAllowedChildComponent,
  isContainerDefinition,
  slotFieldNames,
  type LayoutBlock,
} from '../public/page-builder'

function unavailableSection(component: string): ReactNode {
  return <section data-unavailable-component={component}>This section is unavailable.</section>
}

/**
 * Flatten a document's blocks — top level, container slot children,
 * and resolved pattern bodies, recursively — so the interaction
 * addressability set (SITE-02 PX-06) sees the same graph the
 * renderer walks. Pattern bodies matter: a pattern instance's
 * children render through renderBlock like any other block, and a
 * declaration may target any of them.
 */
function collectBlocks(blocks: LayoutBlock[], theme: ThemeManifest, into: LayoutBlock[]): void {
  for (const block of blocks) {
    into.push(block)
    const definition = Object.hasOwn(theme.componentRegistry, block.component)
      ? theme.componentRegistry[block.component]
      : undefined
    if (definition) {
      for (const field of slotFieldNames(definition)) {
        const children = block.props[field]
        if (Array.isArray(children)) collectBlocks(children as LayoutBlock[], theme, into)
      }
    }
    if (block.component === 'publisher.pattern') {
      const resolution = block.props.patternResolution as { blocks?: LayoutBlock[] } | undefined
      if (Array.isArray(resolution?.blocks)) collectBlocks(resolution.blocks, theme, into)
    }
  }
}

/**
 * Renders a document. `responsivePolicy` is the site configuration's
 * derived policy (SITE-02 PX-02): omitted or `core-responsive-v1` keeps
 * the exact pre-PX-02 output (style overrides preserved, never applied);
 * `core-responsive-v2` additionally wraps blocks that carry overrides
 * in a BlockStyleScope. Preview and public paths pass the same policy
 * for the same configuration, which is what makes their output equal.
 * Never edits the input or upgrades a missing component implicitly.
 */
export function renderPresentation(
  document: PresentationDocument,
  theme: ThemeManifest,
  options?: { responsivePolicy?: ResponsivePolicyId },
) {
  if (
    document.version !== 1 ||
    document.theme.id !== theme.id ||
    document.theme.version !== theme.version
  )
    throw new Error('Presentation migration required; original preserved.')
  const template = resolveTemplate(theme, document.surface, document.template.id)
  if (template.id === document.template.id && template.version !== document.template.version)
    throw new Error('Template migration required; original preserved.')

  // SITE-02 PX-06: the interaction graph for this document — blocks
  // that declare interactions and blocks those declarations target
  // get an addressable BlockInteractionScope; all other blocks render
  // exactly as before (the scope returns its children unwrapped).
  const allBlocks: LayoutBlock[] = []
  for (const blocks of Object.values(document.slots)) collectBlocks(blocks ?? [], theme, allBlocks)
  const interactionAddressable = interactionAddressableIds(allBlocks)
  const withInteractions = (block: LayoutBlock, node: ReactNode): ReactNode => (
    <BlockInteractionScope block={block} addressable={interactionAddressable.has(block.id)}>
      {node}
    </BlockInteractionScope>
  )

  const renderChild = (child: LayoutBlock): ReactNode => {
    const definition = Object.hasOwn(theme.componentRegistry, child.component)
      ? theme.componentRegistry[child.component]
      : undefined
    const available =
      definition &&
      isAllowedChildComponent(definition) &&
      definition.version === child.componentVersion &&
      !definition.validate(child.props).length
    if (!available || !definition) return unavailableSection(child.component)
    // A resolved pattern renders its body wherever it sits, columns included.
    if (
      child.component === 'publisher.pattern' &&
      (child.props.patternResolution || typeof child.props.patternUnavailable === 'string')
    )
      return renderBlock(child, null)
    return definition.render(child.props)
  }

  const renderBlock = (block: LayoutBlock, allowedComponents: string[] | null): ReactNode => {
    const component = Object.hasOwn(theme.componentRegistry, block.component)
      ? theme.componentRegistry[block.component]
      : undefined
    const available =
      component &&
      (allowedComponents === null || allowedComponents.includes(block.component)) &&
      component.version === block.componentVersion &&
      !component.validate(block.props).length
    if (!available || !component) return unavailableSection(block.component)
    if (block.component === 'publisher.pattern') {
      // Linked patterns render their resolved published body (S2-07);
      // without a resolution the component's reference card is the
      // editor-facing state, and an explicit resolver reason wins.
      const resolution = block.props.patternResolution as
        | { name: string; version: number; blocks: LayoutBlock[] }
        | undefined
      if (resolution) {
        // The instance root carries the shared [data-block] attribute set
        // (SITE-02 PX-03) so the base cascade layer paints a pattern
        // instance like any other block; revision-R1 overrides compile
        // onto the same root through BlockStyleScope.
        const propText = (key: string, fallback: string) =>
          typeof block.props[key] === 'string' && block.props[key]
            ? String(block.props[key])
            : fallback
        return (
          <div
            data-block="Reusable pattern"
            data-align={propText('alignment', 'left')}
            data-spacing={propText('spacing', 'normal')}
            data-width={propText('width', 'standard')}
            data-bg={propText('background', 'canvas')}
            data-emphasis={propText('emphasis', 'normal')}
            data-pattern-instance={String(block.props.patternId ?? '')}
            data-pattern-name={resolution.name}
            data-pattern-mode="linked"
            data-pattern-version={resolution.version}
            data-pattern-policy="latest-published"
            className="pattern-instance"
          >
            {resolution.blocks
              .filter((child) => !child.hidden)
              .map((child) => (
                <Fragment key={child.id}>
                  <BlockVisibility block={child}>
                    <BlockStyleScope block={child} policy={options?.responsivePolicy}>
                      {withInteractions(child, renderBlock(child, null))}
                    </BlockStyleScope>
                  </BlockVisibility>
                </Fragment>
              ))}
          </div>
        )
      }
      if (typeof block.props.patternUnavailable === 'string') {
        return (
          <div
            data-pattern-instance={String(block.props.patternId ?? '')}
            data-pattern-unavailable={block.props.patternUnavailable}
            className="pattern-instance"
          >
            <p>{block.props.patternUnavailable}</p>
          </div>
        )
      }
    }
    if (!isContainerDefinition(component)) return component.render(block.props)
    // Container: pre-render each slot's children with the same availability
    // and visibility policy, then hand the container rendered nodes.
    const renderedProps: Record<string, unknown> = { ...block.props }
    for (const field of slotFieldNames(component)) {
      const children = Array.isArray(block.props[field])
        ? (block.props[field] as LayoutBlock[])
        : []
      renderedProps[field] = children
        .filter((child) => !child.hidden)
        .map((child) => (
          <Fragment key={child.id}>
            <BlockVisibility block={child}>
              <BlockStyleScope block={child} policy={options?.responsivePolicy}>
                {withInteractions(child, renderChild(child))}
              </BlockStyleScope>
            </BlockVisibility>
          </Fragment>
        ))
    }
    return component.render(renderedProps)
  }

  const slots = Object.fromEntries(
    Object.entries(template.slots).map(([name, definition]) => {
      if (definition.required && !Object.hasOwn(document.slots, name))
        throw new Error(`Required slot missing: ${name}`)
      const blocks = document.slots[name as keyof typeof document.slots] ?? []
      return [
        name,
        blocks
          .filter((block) => !block.hidden)
          .map((block) => (
            <Fragment key={block.id}>
              <BlockVisibility block={block}>
                <BlockStyleScope block={block} policy={options?.responsivePolicy}>
                  {withInteractions(block, renderBlock(block, definition.allowedComponents))}
                </BlockStyleScope>
              </BlockVisibility>
            </Fragment>
          )),
      ]
    }),
  )
  return template.render(slots)
}
export function migratePresentation(
  document: PresentationDocument,
  target: ThemeManifest,
): PresentationDocument {
  if (document.version !== 1 || document.theme.id !== target.id)
    throw new Error('Unsupported presentation migration.')
  if (document.theme.version === target.version) return structuredClone(document)
  const migration = target.migrations.find(
    (item) => item.from === document.theme.version && item.to === target.version,
  )
  if (!migration) throw new Error('Missing explicit migration; original preserved.')
  const next = migration.migrate(structuredClone(document))
  if (
    next.siteId !== document.siteId ||
    next.contentId !== document.contentId ||
    next.theme.id !== target.id ||
    next.theme.version !== target.version
  )
    throw new Error('Invalid migration result.')
  renderPresentation(next, target)
  return next
}
