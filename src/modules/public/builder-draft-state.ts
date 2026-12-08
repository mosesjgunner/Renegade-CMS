import type { LayoutBlock } from './page-builder'

function label(block: LayoutBlock) {
  return typeof block.props.title === 'string' && block.props.title.trim()
    ? block.props.title.trim()
    : block.component
}

/** A comparison for people, not a merge: the server revision still guards every save. */
export function compareBuilderDrafts(local: LayoutBlock[], server: LayoutBlock[]) {
  const stored = new Map(server.map((block, index) => [block.id, { block, index }]))
  const localIds = new Set(local.map((block) => block.id))
  return {
    localOnly: local.filter((block) => !stored.has(block.id)).map(label),
    serverOnly: server.filter((block) => !localIds.has(block.id)).map(label),
    changed: local.flatMap((block, index) => {
      const found = stored.get(block.id)
      return found &&
        (found.index !== index || JSON.stringify(found.block) !== JSON.stringify(block))
        ? [label(block)]
        : []
    }),
  }
}
