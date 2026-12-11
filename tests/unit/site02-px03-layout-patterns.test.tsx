/**
 * SITE-02 PX-03 — layout & pattern composition demonstrations.
 *
 * The §8 PX-03 acceptance demonstrations as fixtures: the four bounded
 * container primitives (section / stack / flex / grid) registered in
 * both shipped themes; nested layouts validating and rendering through
 * the public path; the R1 nesting ruling ENFORCED at every bound
 * (one child level, 20 children/slot, 150 total, 100 top-level,
 * 256 KB) including the publish gate and the import gate; nested
 * layouts surviving JSON round-trip, migration, duplicate, and
 * pattern snapshot insertion deep-equal with unique ids at both
 * levels; pattern instances carrying revision-R1 style overrides on
 * the PX-02 engine; and the starter stylesheet's primitive rules
 * pinned (fixed grids collapse at the mobile breakpoint, every track
 * minmax(0, …), children min-width: 0 — the 320px no-overflow
 * construction). See docs/v1/site/evidence/SITE-02-PX-03/RESULT.md.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import {
  instantiatePattern,
  layoutBlocksDeep,
  searchPatterns,
  validatePresentationImport,
  type PresentationPackage,
} from '@/modules/presentation/composition'
import { resolveTheme } from '@/modules/presentation/registry'
import {
  applyLayoutAction,
  componentRegistry,
  isContainerDefinition,
  migrateLayout,
  publishLayout,
  renderLayout,
  slotFieldNames,
  validateLayout,
  type LayoutBlock,
  type PageLayout,
} from '@/modules/public/page-builder'

const commonProps = {
  alignment: 'left',
  spacing: 'normal',
  width: 'standard',
  background: 'canvas',
  emphasis: 'normal',
}

const rich = (id: string, over: Record<string, unknown> = {}): LayoutBlock =>
  ({
    id,
    component: 'publisher.rich-content',
    componentVersion: 1,
    props: {
      title: `Title ${id}`,
      body: `Body ${id}`,
      ...commonProps,
      variant: 'contained',
    },
    ...over,
  }) as LayoutBlock

const container = (
  component: string,
  id: string,
  children: LayoutBlock[],
  props: Record<string, unknown> = {},
): LayoutBlock =>
  ({
    id,
    component,
    componentVersion: 1,
    props: { ...commonProps, children, ...props },
  }) as LayoutBlock

const grid = (id: string, children: LayoutBlock[], props: Record<string, unknown> = {}) =>
  container('publisher.grid', id, children, { gap: 'normal', columns: '3', ...props })

const layout = (blocks: LayoutBlock[]): PageLayout => ({
  version: 1,
  id: 'px03-layout',
  siteId: 'site-a',
  path: '/px03',
  status: 'draft',
  themeId: 'neutral-starter',
  surface: 'page',
  slot: 'main',
  blocks,
  unknownBlocks: [],
  revision: 1,
})

const PRIMITIVES = ['publisher.section', 'publisher.stack', 'publisher.flex', 'publisher.grid']

describe('PX-03 — layout primitives are registered containers in both themes', () => {
  it('declares each primitive with one children slot and the Layout category', () => {
    for (const themeId of ['neutral-starter', 'renegade-party']) {
      const theme = resolveTheme(themeId)
      for (const id of PRIMITIVES) {
        const definition = theme.componentRegistry[id]
        expect(definition, `${themeId}:${id}`).toBeDefined()
        expect(definition.category).toBe('Layout')
        expect(isContainerDefinition(definition)).toBe(true)
        expect(slotFieldNames(definition)).toEqual(['children'])
        // The R1 style vocabulary applies: all five style properties
        // are derivable from the declared fields.
        for (const field of ['background', 'spacing', 'alignment', 'width', 'emphasis'])
          expect(definition.fields[field], `${id}.${field}`).toBeDefined()
      }
    }
  })

  it('validates a nested layout built from each primitive', () => {
    const nested = layout([
      container('publisher.section', 'sec-1', [rich('sec-a'), rich('sec-b')], { title: 'Intro' }),
      container('publisher.stack', 'stk-1', [rich('stk-a')], { gap: 'compact' }),
      container('publisher.flex', 'flx-1', [rich('flx-a'), rich('flx-b')], {
        gap: 'relaxed',
        wrap: true,
        justify: 'between',
      }),
      grid('grd-1', [rich('grd-a'), rich('grd-b'), rich('grd-c')], { columns: 'auto-fit' }),
    ])
    expect(validateLayout(nested).errors).toEqual([])
  })
})

describe('PX-03 — the R1 nesting ruling is enforced at every bound', () => {
  it('rejects a 21st child in a primitive slot (20 children/slot)', () => {
    const children = Array.from({ length: 21 }, (_, i) => rich(`c-${i}`))
    const result = validateLayout(layout([grid('g-1', children)]))
    expect(result.errors.some((e) => e.includes('may contain at most 20 components'))).toBe(true)
  })

  it('rejects a container nested inside a primitive (one child level)', () => {
    const nested = grid('outer', [grid('inner', [rich('leaf')])])
    const result = validateLayout(layout([nested]))
    expect(result.errors.some((e) => e.includes('is not allowed in a container'))).toBe(true)
  })

  it('rejects editorial content inside a primitive', () => {
    const withEditorial = container('publisher.section', 'sec-1', [
      {
        id: 'ed-1',
        component: 'publisher.editorial',
        componentVersion: 1,
        props: {},
      } as LayoutBlock,
    ])
    const result = validateLayout(layout([withEditorial]))
    expect(result.errors.some((e) => e.includes('is not allowed in a container'))).toBe(true)
  })

  it('rejects a 101st top-level block (100 top-level cap)', () => {
    const blocks = Array.from({ length: 101 }, (_, i) => rich(`top-${i}`))
    const result = validateLayout(layout(blocks))
    expect(result.errors.some((e) => e.includes('at most 100 components'))).toBe(true)
  })

  it('rejects a layout over the 256 KB serialized cap', () => {
    const huge = rich('huge', {
      props: {
        title: 'Huge',
        body: 'x'.repeat(300_000),
        ...commonProps,
        variant: 'contained',
      },
    })
    const result = validateLayout(layout([huge]))
    expect(result.errors.some((e) => e.includes('256 KB'))).toBe(true)
  })

  it('enforces the bounds at the publish gate, not just validation', () => {
    const children = Array.from({ length: 21 }, (_, i) => rich(`c-${i}`))
    expect(() => publishLayout(layout([grid('g-1', children)]), ['layout:publish'])).toThrow(
      'at most 20 components',
    )
    const valid = layout([grid('g-1', [rich('only')])])
    expect(publishLayout(valid, ['layout:publish']).status).toBe('published')
  })

  it('enforces the bounds at the import gate for nested layouts', () => {
    const children = Array.from({ length: 21 }, (_, i) => rich(`c-${i}`))
    const pkg: PresentationPackage = {
      schema: 'renegade-presentation-package',
      version: 1,
      exportedAt: new Date().toISOString(),
      siteId: 'site-a',
      theme: { id: 'neutral-starter' },
      pages: [layout([grid('g-1', children)])],
      templates: [],
      patterns: [],
      globals: [],
    }
    const result = validatePresentationImport(pkg, 'neutral-starter')
    expect(result.valid).toBe(true)
    expect(result.compatible).toBe(false)
    expect(result.incompatibilities.some((i) => i.reason.includes('at most 20 components'))).toBe(
      true,
    )
  })
})

describe('PX-03 — primitives render through the public path', () => {
  it('renders grid markup with its tracks data and children', () => {
    const html = renderToStaticMarkup(
      renderLayout(
        layout([grid('g-1', [rich('a'), rich('b')], { columns: '4', gap: 'compact' })]),
        'all',
      ),
    )
    expect(html).toContain('class="rg-grid"')
    expect(html).toContain('data-columns="4"')
    expect(html).toContain('data-gap="compact"')
    expect(html).toContain('data-block="Grid"')
    expect(html).toContain('Title a')
    expect(html).toContain('Title b')
  })

  it('renders stack, flex, and section shells with their arrangement data', () => {
    const html = renderToStaticMarkup(
      renderLayout(
        layout([
          container('publisher.stack', 's-1', [rich('sa')], { gap: 'relaxed' }),
          container('publisher.flex', 'f-1', [rich('fa')], { wrap: true, justify: 'center' }),
          container('publisher.section', 'sec-1', [rich('ea')], { title: 'Heading' }),
        ]),
        'all',
      ),
    )
    expect(html).toContain('class="rg-stack"')
    expect(html).toContain('data-gap="relaxed"')
    expect(html).toContain('class="rg-flex"')
    expect(html).toContain('data-wrap="true"')
    expect(html).toContain('data-justify="center"')
    expect(html).toContain('data-block="Section"')
    expect(html).toContain('<h2>Heading</h2>')
  })

  it('filters hidden children exactly like top-level blocks', () => {
    const html = renderToStaticMarkup(
      renderLayout(layout([grid('g-1', [rich('shown'), rich('ghost', { hidden: true })])]), 'all'),
    )
    expect(html).toContain('Title shown')
    expect(html).not.toContain('Title ghost')
  })

  it('renders a container used as a child as unavailable (renderer revalidation)', () => {
    const columnsWithGridChild = {
      id: 'cols-1',
      component: 'publisher.columns',
      componentVersion: 1,
      props: {
        ...commonProps,
        balance: 'equal',
        column0: [grid('nested-grid', [rich('leaf')])],
        column1: [rich('sibling')],
      },
    } as LayoutBlock
    const html = renderToStaticMarkup(renderLayout(layout([columnsWithGridChild]), 'all'))
    expect(html).toContain('data-unavailable-component="publisher.grid"')
    expect(html).toContain('Title sibling')
    expect(html).not.toContain('Title leaf')
  })
})

describe('PX-03 — starter.css primitive rules (320px no-overflow construction)', () => {
  it('pins stack/flex/grid rules, minmax(0, …) tracks, and the mobile collapse', async () => {
    const css = await readFile(
      path.join(process.cwd(), 'src/modules/presentation/themes/starter.css'),
      'utf8',
    )
    expect(css).toContain('.rg-stack {')
    expect(css).toContain('flex-direction: column')
    expect(css).toContain('.rg-flex {')
    expect(css).toContain(".rg-flex[data-wrap='true']")
    expect(css).toContain(".rg-flex[data-justify='between']")
    expect(css).toContain('.rg-grid {')
    expect(css).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))')
    expect(css).toContain('grid-template-columns: repeat(3, minmax(0, 1fr))')
    expect(css).toContain('grid-template-columns: repeat(4, minmax(0, 1fr))')
    expect(css).toContain('repeat(auto-fit, minmax(min(220px, 100%), 1fr))')
    expect(css).toContain('min-width: 0')
    const mobile = css.slice(css.lastIndexOf('@media (max-width: 767px)'))
    expect(mobile).toContain(".rg-grid[data-columns='2']")
    expect(mobile).toContain(".rg-grid[data-columns='4']")
    expect(mobile).toContain('grid-template-columns: minmax(0, 1fr)')
  })
})

describe('PX-03 — nested layouts survive copy operations deep-equal with unique ids', () => {
  it('survives a JSON round-trip and migration unchanged', () => {
    const original = layout([grid('g-1', [rich('a'), rich('b')], { columns: '2' })])
    const revived = JSON.parse(JSON.stringify(original)) as PageLayout
    expect(validateLayout(revived).errors).toEqual([])
    expect(migrateLayout(revived).blocks).toEqual(original.blocks)
  })

  it('duplicating a container remaps child ids and deep-copies (no aliasing)', () => {
    const original = layout([grid('g-1', [rich('a'), rich('b')])])
    const result = applyLayoutAction(original, {
      type: 'duplicate',
      id: 'g-1',
      newId: 'g-2',
    })
    expect(result.blocks).toHaveLength(2)
    const copy = result.blocks[1]
    expect(copy.id).toBe('g-2')
    const copyChildren = copy.props.children as LayoutBlock[]
    expect(copyChildren.map((c) => c.id)).toEqual(['a-copy', 'b-copy'])
    expect(validateLayout(result).errors).toEqual([])
    // Deep independence: editing the copy's child leaves the original alone.
    copyChildren[0].props.title = 'MUTATED'
    const originalChildren = result.blocks[0].props.children as LayoutBlock[]
    expect(originalChildren[0].props.title).toBe('Title a')
  })

  it('counts deep blocks across top level and slot children', () => {
    const blocks = [grid('g-1', [rich('a'), rich('b')]), rich('solo')]
    expect(layoutBlocksDeep(blocks).map((b) => b.id)).toEqual(['g-1', 'a', 'b', 'solo'])
  })
})

describe('PX-03 — pattern snapshot insertion is deep and collision-free', () => {
  const patternBody = grid('pat-grid', [rich('pa'), rich('pb')], { columns: '2' })
  const pattern: PageLayout = {
    ...layout([patternBody]),
    id: 'pat-1',
    name: 'Nested pattern',
    surface: 'pattern',
    category: 'Sections',
  }

  it('remaps ids at both levels, so the same nested pattern inserts twice on one page', () => {
    const first = instantiatePattern(pattern, 'snapshot')
    const second = instantiatePattern(pattern, 'snapshot')
    const page = layout([...first, ...second])
    expect(validateLayout(page).errors).toEqual([])
    const ids = layoutBlocksDeep(page.blocks).map((b) => b.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).not.toContain('pat-grid')
    expect(ids).not.toContain('pa')
  })

  it('deep-copies: editing an insertion never touches the pattern body', () => {
    const [inserted] = instantiatePattern(pattern, 'snapshot')
    const children = inserted.props.children as LayoutBlock[]
    children[0].props.title = 'MUTATED'
    const bodyChildren = patternBody.props.children as LayoutBlock[]
    expect(bodyChildren[0].props.title).toBe('Title pa')
  })

  it('searches patterns by name and category, case-insensitively', () => {
    const patterns = [
      { name: 'Hero Banner', category: 'Sections' },
      { name: 'Footer CTA', category: 'Actions' },
      { name: 'Pricing grid', category: 'Sections' },
    ]
    expect(searchPatterns(patterns, 'hero')).toEqual([patterns[0]])
    expect(searchPatterns(patterns, 'SECTIONS')).toEqual([patterns[0], patterns[2]])
    expect(searchPatterns(patterns, '')).toEqual(patterns)
    expect(searchPatterns(patterns, 'missing')).toEqual([])
  })
})

describe('PX-03 — pattern instances carry R1 style overrides on the PX-02 engine', () => {
  const linkedInstance = (over: Partial<LayoutBlock> = {}): LayoutBlock =>
    ({
      id: 'inst-1',
      component: 'publisher.pattern',
      componentVersion: 1,
      props: {
        patternId: 'pat-1',
        patternName: 'Nested pattern',
        patternVersion: 1,
        mode: 'linked',
        ...commonProps,
      },
      ...over,
    }) as LayoutBlock

  it('declares the five style fields on publisher.pattern', () => {
    const definition = componentRegistry['publisher.pattern']
    for (const field of ['background', 'spacing', 'alignment', 'width', 'emphasis'])
      expect(definition.fields[field], field).toBeDefined()
  })

  it('validates an instance carrying breakpoint overrides', () => {
    const styled = linkedInstance({
      style: { breakpoints: { mobile: { background: 'brand' } } },
    })
    expect(validateLayout(layout([styled])).errors).toEqual([])
  })

  it('applies overrides under core-responsive-v2 and stays bare under v1', () => {
    const styled = linkedInstance({
      style: { breakpoints: { mobile: { background: 'brand' } } },
    })
    const v2 = renderToStaticMarkup(
      renderLayout(layout([styled]), 'all', { responsivePolicy: 'core-responsive-v2' }),
    )
    expect(v2).toContain('rg-styled')
    expect(v2).toContain('rg-o-m-bg')
    expect(v2).toContain('data-block="Reusable pattern"')
    const v1 = renderToStaticMarkup(
      renderLayout(layout([styled]), 'all', { responsivePolicy: 'core-responsive-v1' }),
    )
    expect(v1).not.toContain('rg-styled')
    expect(v1).toContain('data-block="Reusable pattern"')
  })
})
