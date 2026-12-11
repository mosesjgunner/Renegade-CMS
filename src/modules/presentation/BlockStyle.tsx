import type { ReactNode } from 'react'
import type { LayoutBlock } from '../public/page-builder'
import type { ResponsivePolicyId } from './contracts'
import { compileBlockStyle, styleApplies } from './style-engine'

/**
 * Applies a block's revision-R1 style overrides (SITE-02 PX-02), the
 * style sibling of BlockVisibility. The wrapper is layout-transparent
 * (`display: contents`, the `.rg-styled` rules in starter.css) and
 * carries only the compiler's presence classes + scoped custom
 * properties; the stylesheet's consumption rules do the rest.
 *
 * Zero-change guarantee: under policy v1, with no policy, with no
 * overrides, or with nothing compilable, children render unwrapped —
 * the DOM is byte-identical to the pre-PX-02 renderer.
 */
export function BlockStyleScope({
  block,
  policy,
  children,
}: {
  block: LayoutBlock
  policy?: ResponsivePolicyId
  children: ReactNode
}) {
  if (!styleApplies(policy) || !block.style) return <>{children}</>
  const compiled = compileBlockStyle(block.style)
  if (!compiled.className) return <>{children}</>
  return (
    <div
      className={`rg-styled ${compiled.className}`}
      style={compiled.style}
      data-block-id={block.id}
    >
      {children}
    </div>
  )
}
