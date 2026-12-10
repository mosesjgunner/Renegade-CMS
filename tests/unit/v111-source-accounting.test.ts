import { createHash } from 'node:crypto'
import { parse } from '@wordpress/block-serialization-default-parser'
import { describe, expect, it } from 'vitest'

import { convertWordpressBlocks } from '../../src/modules/portability/legacy-migration/wordpress-blocks'
import type { LayoutBlock } from '../../src/modules/public/page-builder'

function parsedLocations(source: string): string[] {
  type Node = ReturnType<typeof parse>[number]
  const walk = (nodes: Node[], prefix: string): string[] =>
    nodes.flatMap((node, index) => {
      const path = `${prefix}[${index}]`
      return [path, ...walk(node.innerBlocks, `${path}.innerBlocks`)]
    })
  return walk(parse(source), 'blocks').sort()
}

function nativeIds(blocks: LayoutBlock[]): string[] {
  return blocks.flatMap((block) => [
    block.id,
    ...['column0', 'column1'].flatMap((key) => {
      const children = (block.props as Record<string, unknown>)[key]
      return Array.isArray(children) ? nativeIds(children as LayoutBlock[]) : []
    }),
  ])
}

const structured = [
  '<!-- wp:group --><div class="wp-block-group">',
  '<!-- wp:heading {"level":5} --><h5>About the garden</h5><!-- /wp:heading -->',
  '<!-- wp:paragraph --><p>Open on Saturdays.</p><!-- /wp:paragraph -->',
  '<!-- wp:paragraph --><p>&nbsp;</p><!-- /wp:paragraph -->',
  '<!-- wp:separator --><hr /><!-- /wp:separator -->',
  '<!-- wp:example/booking --><div>Booking calendar</div><!-- /wp:example/booking -->',
  '</div><!-- /wp:group -->',
].join('')
const freeform = '<h2>Garden club</h2><p>Bring a trowel.</p><p>Meet at the south gate.</p>'

describe('V1-11 offline source accounting', () => {
  it.each([
    { name: 'structured blocks', source: structured },
    { name: 'static HTML', source: freeform },
  ])('reconciles parsed paths with report and native output for $name', ({ source }) => {
    const first = convertWordpressBlocks(source)
    expect(convertWordpressBlocks(source)).toEqual(first)
    expect(first.report.map((region) => region.location).sort()).toEqual(parsedLocations(source))

    const ids = nativeIds(first.blocks)
    expect(new Set(ids).size).toBe(ids.length)
    expect([...new Set(first.report.flatMap((region) => region.targetIds))].sort()).toEqual(
      [...ids].sort(),
    )
    for (const region of first.report) {
      expect(region.sourceHash).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(region.sourceBytes).toBeGreaterThan(0)
      if (['approximated', 'omitted', 'quarantined'].includes(region.outcome)) {
        expect(region.reason).toBeTruthy()
      }
      if (['omitted', 'quarantined', 'dropped-empty'].includes(region.outcome)) {
        expect(region.targetIds).toEqual([])
      }
    }

    const counts = first.coverage
    expect(counts.regions).toBe(first.report.length)
    expect(counts.regions).toBe(
      counts.converted +
        counts.approximated +
        counts.omitted +
        counts.quarantined +
        counts.droppedEmpty,
    )
    const digest = (blocks: LayoutBlock[]) =>
      createHash('sha256').update(JSON.stringify(blocks)).digest('hex')
    expect(digest(convertWordpressBlocks(source).blocks)).toBe(digest(first.blocks))
  })

  it('distinguishes text preservation from recreating behavior', () => {
    const result = convertWordpressBlocks(structured)
    expect(
      Object.fromEntries(result.report.map((region) => [region.blockName, region.outcome])),
    ).toMatchObject({
      'core/group': 'approximated',
      'core/heading': 'approximated',
      'core/separator': 'omitted',
      'example/booking': 'quarantined',
    })
    expect(
      result.report
        .filter((region) => region.blockName === 'core/paragraph')
        .map((region) => region.outcome),
    ).toEqual(['converted', 'dropped-empty'])
    expect(JSON.stringify(result.blocks)).not.toContain('Booking calendar')
    expect(
      result.report.find((region) => region.blockName === 'example/booking')?.rawSource,
    ).toContain('Booking calendar')
    const html = convertWordpressBlocks(freeform)
    expect(html.report).toHaveLength(1)
    expect(html.report[0]?.reason).toContain('markup is not carried over')
    expect(JSON.stringify(html.blocks)).toContain('Bring a trowel.')
  })
})

const twoColumns = (left: string, right: string) => {
  const column = (text: string) =>
    `<!-- wp:column --><div class="wp-block-column"><!-- wp:paragraph --><p>${text}</p><!-- /wp:paragraph --></div><!-- /wp:column -->`
  return `<!-- wp:columns --><div class="wp-block-columns">${column(left)}${column(right)}</div><!-- /wp:columns -->`
}

describe('V1-11 WordPress column wrapper accounting gap', () => {
  const source = twoColumns('Saturday', 'Sunday')

  it('retains both paragraphs as editable native column children', () => {
    const result = convertWordpressBlocks(source)
    expect(result.blocks).toHaveLength(1)
    expect(result.blocks[0]?.component).toBe('publisher.columns')
    const props = result.blocks[0]?.props as Record<string, LayoutBlock[]>
    expect(props.column0).toHaveLength(1)
    expect(props.column1).toHaveLength(1)
    expect(JSON.stringify(props.column0)).toContain('Saturday')
    expect(JSON.stringify(props.column1)).toContain('Sunday')
    expect(nativeIds(result.blocks)).toHaveLength(3)
  })

  // Known failure, not an acceptance pass. Remove .fails with the fix.
  it.fails('reports every parsed node, including both column wrappers', () => {
    expect(
      convertWordpressBlocks(source)
        .report.map((region) => region.location)
        .sort(),
    ).toEqual(parsedLocations(source))
  })
})
