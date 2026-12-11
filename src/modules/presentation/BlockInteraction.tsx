import type { ReactNode } from 'react'
import type { LayoutBlock } from '../public/page-builder'
import { compileBlockInteractions } from './interaction-engine'
import { InteractionRuntime } from './InteractionRuntime'

/**
 * Gives a block its interaction surface (SITE-02 PX-06), the
 * execution sibling of BlockStyleScope. The wrapper is
 * layout-transparent (`display: contents`, the `.rg-interactions`
 * rule in starter.css) and carries the block's addressable id plus,
 * for blocks that declare interactions, the compiled declaration
 * payload the public runtime executes.
 *
 * A block is wrapped only when it participates in the layout's
 * interaction graph: it declares interactions itself, or another
 * block's declaration targets it (the renderer computes that set —
 * see document.tsx). Every other block renders unwrapped, so a
 * layout with no interactions is byte-identical to the pre-PX-06
 * renderer, and a block that is merely a target gains an id hook and
 * nothing else.
 *
 * The runtime island is rendered by every scope that carries
 * declarations; installation is idempotent, so duplicates are inert.
 * Execution is not responsive-policy gated: the freeze (R1.2/R1.4)
 * gates only style *application* on v2, and assigns interaction
 * execution to PX-06 unconditionally.
 */
export function BlockInteractionScope({
  block,
  addressable,
  children,
}: {
  block: LayoutBlock
  addressable: boolean
  children: ReactNode
}) {
  const compiled = compileBlockInteractions(block)
  if (!addressable && compiled === undefined) return <>{children}</>
  return (
    <div
      className="rg-interactions"
      data-block-id={block.id}
      {...(compiled !== undefined ? { 'data-interactions': compiled } : {})}
    >
      {compiled !== undefined ? <InteractionRuntime /> : null}
      {children}
    </div>
  )
}
