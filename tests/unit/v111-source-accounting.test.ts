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

const column = (text: string) =>
  `<!-- wp:column --><div class="wp-block-column"><!-- wp:paragraph --><p>${text}</p><!-- /wp:paragraph --></div><!-- /wp:column -->`
const columns = (...children: string[]) =>
  `<!-- wp:columns --><div class="wp-block-columns">${children.join('')}</div><!-- /wp:columns -->`

describe('V1-11 WordPress column wrapper accounting', () => {
  const source = columns(column('Saturday'), column('Sunday'))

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

  it.each([
    { label: 'two native slots', input: source, outcome: 'converted', wrappers: 2 },
    {
      label: 'three flattened columns',
      input: columns(column('A'), column('B'), column('C')),
      outcome: 'approximated',
      wrappers: 3,
    },
    {
      label: 'flattened mixed children',
      input: columns(column('A'), '<!-- wp:paragraph --><p>B</p><!-- /wp:paragraph -->'),
      outcome: 'approximated',
      wrappers: 1,
    },
    {
      label: 'two slots flattened because one contains a nested layout',
      input: columns(
        `<!-- wp:column --><div class="wp-block-column">${source}</div><!-- /wp:column -->`,
        column('Third paragraph'),
      ),
      outcome: 'approximated',
      wrappers: 2,
    },
  ])('reports each original wrapper and actual path for $label', ({ input, outcome, wrappers }) => {
    const result = convertWordpressBlocks(input)
    expect(result.report.map((region) => region.location).sort()).toEqual(parsedLocations(input))
    expect(result.coverage.unaccounted).toBe(0)
    const outerWrappers = result.report.filter(
      (region) =>
        region.blockName === 'core/column' &&
        /^blocks\[0\]\.innerBlocks\[\d+\]$/.test(region.location),
    )
    expect(outerWrappers).toHaveLength(wrappers)
    const targets = new Set(nativeIds(result.blocks))
    for (const wrapper of outerWrappers) {
      expect(wrapper.outcome).toBe(outcome)
      expect(wrapper.reason).toBeTruthy()
      expect(wrapper.targetIds.length).toBeGreaterThan(0)
      expect(wrapper.targetIds.every((id) => targets.has(id))).toBe(true)
    }
  })

  it('counts an unreported child inside a quarantined wrapper instead of claiming full coverage', () => {
    const input =
      '<!-- wp:example/widget --><div><!-- wp:paragraph --><p>Example copy</p><!-- /wp:paragraph --></div><!-- /wp:example/widget -->'
    const result = convertWordpressBlocks(input)
    expect(parsedLocations(input)).toHaveLength(2)
    expect(result.report).toHaveLength(1)
    expect(result.report[0]?.outcome).toBe('quarantined')
    expect(result.coverage.unaccounted).toBe(1)
    expect(result.blocks).toEqual([])
  })
})
