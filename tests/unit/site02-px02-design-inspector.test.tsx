import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { resolveTheme } from '../../src/modules/presentation/registry'
import { renderPresentation } from '../../src/modules/presentation/document'
import { preflight } from '../../src/modules/presentation/lifecycle'
import { discoverThemes } from '../../src/modules/presentation/packages'
import { puckVisualEditor } from '../../src/modules/presentation/puck-adapter'
import { BlockStyleScope } from '../../src/modules/presentation/BlockStyle'
import { StyleInspector } from '../../src/modules/presentation/StyleInspector'
import {
  STYLE_DEFAULTS,
  compileBlockStyle,
  effectiveBlockStyle,
  hasBlockStyle,
  resetBlockStyle,
  resolveBlockStyle,
  styleableProperties,
  withStyleOverride,
} from '../../src/modules/presentation/style-engine'
import { tokenDefaults, tokenStyle, validateTokens } from '../../src/modules/presentation/tokens'
import type { PresentationDocument } from '../../src/modules/presentation/contracts'
import {
  componentRegistry,
  renderLayout,
  type BlockStyleOverrides,
  type ComponentDefinition,
  type LayoutBlock,
  type PageLayout,
} from '../../src/modules/public/page-builder'

/**
 * SITE-02 PX-02 — design system & responsive inspector demonstrations.
 * The §8 acceptance demonstrations as fixtures: the §3.2 cascade, the
 * safe compiler, reset semantics, brand-change propagation through the
 * PERF-09 token contract, accessible-state emission, preview/publish
 * equivalence, the v1 zero-change guarantee, the editor round-trip of
 * the `__style` pseudo-prop, and preflight's policy derivation. See
 * docs/v1/site/evidence/SITE-02-PX-02/RESULT.md.
 */

const theme = resolveTheme('neutral-starter')
const hero = componentRegistry['publisher.hero']

const styledHero = (
  style?: LayoutBlock['style'],
  props: Record<string, unknown> = {},
): LayoutBlock => ({
  id: 'hero',
  component: 'publisher.hero',
  componentVersion: 1,
  props: { title: 'Styled hero', ...props },
  ...(style ? { style } : {}),
})

const documentWith = (blocks: LayoutBlock[]): PresentationDocument => ({
  version: 1,
  siteId: 'site-a',
  theme: { id: theme.id, version: theme.version },
  template: { id: 'layout', version: '1.0.0' },
  surface: 'layout',
  slots: { main: blocks },
})

const layoutWith = (blocks: LayoutBlock[]): PageLayout => ({
  version: 1,
  id: 'px02-layout',
  siteId: 'site-a',
  path: '/px02',
  status: 'draft',
  themeId: 'neutral-starter',
  surface: 'page',
  slot: 'main',
  revision: 1,
  blocks,
})

describe('PX-02 — cascade resolution (defaults → variant → instance → breakpoint → state)', () => {
  const variantDefinition: ComponentDefinition = {
    ...hero,
    variantStyles: { split: { background: 'surface', spacing: 'relaxed' } },
  }
  const block = styledHero(
    {
      breakpoints: { mobile: { background: 'muted' } },
      states: { hover: { background: 'brand' } },
    },
    { variant: 'split', background: 'canvas', alignment: 'center' },
  )

  it('layers defaults, the variant layer, and instance props into the base', () => {
    const resolved = resolveBlockStyle(variantDefinition, block)
    // spacing comes from the variant layer (instance does not set it);
    // background is restated by the instance prop over the variant layer;
    // alignment is the instance prop; width/emphasis fall to defaults.
    expect(resolved.base).toEqual({
      background: 'canvas',
      spacing: 'relaxed',
      alignment: 'center',
      width: 'standard',
      emphasis: 'normal',
    })
  })

  it('applies breakpoint overrides over the base and state overrides over breakpoints', () => {
    expect(effectiveBlockStyle(variantDefinition, block, { breakpoint: 'mobile' }).background).toBe(
      'muted',
    )
    expect(
      effectiveBlockStyle(variantDefinition, block, { breakpoint: 'mobile', state: 'hover' })
        .background,
    ).toBe('brand')
    expect(effectiveBlockStyle(variantDefinition, block, { state: 'hover' }).background).toBe(
      'brand',
    )
    expect(effectiveBlockStyle(variantDefinition, block).background).toBe('canvas')
  })

  it('uses the shipped factory defaults when no layer speaks', () => {
    expect(resolveBlockStyle(hero, styledHero()).base).toEqual(STYLE_DEFAULTS)
  })
})

describe('PX-02 — reset semantics (inherit-by-absence)', () => {
  it('sets, resets per property and per group, and prunes to undefined', () => {
    let style = withStyleOverride(undefined, 'mobile', 'background', 'surface')
    style = withStyleOverride(style, 'mobile', 'spacing', 'compact')
    style = withStyleOverride(style, 'hover', 'background', 'brand')
    expect(hasBlockStyle(style)).toBe(true)
    const afterProperty = resetBlockStyle(style, {
      scope: 'property',
      group: 'mobile',
      property: 'background',
    })
    expect(afterProperty).toEqual({
      breakpoints: { mobile: { spacing: 'compact' } },
      states: { hover: { background: 'brand' } },
    })
    const afterGroup = resetBlockStyle(afterProperty, { scope: 'group', group: 'mobile' })
    expect(afterGroup).toEqual({ states: { hover: { background: 'brand' } } })
    expect(resetBlockStyle(afterGroup, { scope: 'all' })).toBeUndefined()
    expect(resetBlockStyle(afterGroup, { scope: 'group', group: 'hover' })).toBeUndefined()
  })

  it('never mutates the input map', () => {
    const style: BlockStyleOverrides = { breakpoints: { mobile: { background: 'surface' } } }
    const snapshot = JSON.stringify(style)
    withStyleOverride(style, 'tablet', 'width', 'full')
    resetBlockStyle(style, { scope: 'group', group: 'mobile' })
    expect(JSON.stringify(style)).toBe(snapshot)
  })
})

describe('PX-02 — safe compiler', () => {
  it('compiles a mobile-only override to mobile classes and scoped vars only', () => {
    const compiled = compileBlockStyle({ breakpoints: { mobile: { background: 'surface' } } })
    expect(compiled.className).toBe('rg-o-m-bg')
    expect(compiled.style).toEqual({
      '--rg-o-m-bg': 'var(--presentation-surface, var(--color-bg-surface))',
    })
  })

  it('is deterministic regardless of input key order', () => {
    const a = compileBlockStyle({
      states: { hover: { background: 'brand' } },
      breakpoints: { mobile: { spacing: 'compact', background: 'muted' } },
    })
    const b = compileBlockStyle({
      breakpoints: { mobile: { background: 'muted', spacing: 'compact' } },
      states: { hover: { background: 'brand' } },
    })
    expect(a).toEqual(b)
    expect(a.className).toBe('rg-o-m-bg rg-o-m-spacing rg-o-hover-bg rg-o-hover-bgink')
  })

  it('never emits an option outside the allowlist — unknown data degrades to nothing', () => {
    const compiled = compileBlockStyle({
      breakpoints: { mobile: { background: 'url(javascript:alert(1))' } },
    })
    expect(compiled).toEqual({})
  })

  it('emits only token references and stylesheet constants, never raw data values', () => {
    const compiled = compileBlockStyle({
      breakpoints: { desktop: { background: 'brand', spacing: 'relaxed', width: 'wide' } },
      states: { 'focus-visible': { emphasis: 'bold' } },
    })
    const values = Object.values(compiled.style ?? {})
    expect(values).toContain('var(--presentation-accent, var(--color-accent))')
    expect(values).toContain('var(--presentation-spacing-relaxed, 3rem)')
    for (const value of values) {
      expect(String(value)).not.toMatch(/url\(|;|{|}/)
    }
  })
})

describe('PX-02 — brand change propagates through the PERF-09 token contract', () => {
  it('maps an owner token change to the same presentation variables the compiler references', () => {
    expect(tokenStyle(validateTokens({ 'color.accent': '#005ea8' }))).toMatchObject({
      '--presentation-accent': '#005ea8',
    })
    // The compiled brand background consumes --presentation-accent, so the
    // token change above is the whole brand-change mechanism — no per-block
    // recompilation, no new CSS.
    const compiled = compileBlockStyle({ breakpoints: { desktop: { background: 'brand' } } })
    expect((compiled.style as Record<string, string>)['--rg-o-d-bg']).toBe(
      'var(--presentation-accent, var(--color-accent))',
    )
  })

  it('keeps the PERF-09 gates: muted held to 3:1 and the focus default is #0369a1', () => {
    expect(tokenDefaults['color.focus']).toBe('#0369a1')
    expect(() => validateTokens({ 'color.muted': '#d8d2c8' })).toThrow('Insufficient contrast')
    expect(validateTokens({ 'color.muted': '#857d74' })).toEqual({ 'color.muted': '#857d74' })
    expect(validateTokens({ 'spacing.compact': '0.5rem' })).toEqual({ 'spacing.compact': '0.5rem' })
  })
})

describe('PX-02 — rendering under v2, and the v1 zero-change guarantee', () => {
  const style: BlockStyleOverrides = {
    breakpoints: { mobile: { background: 'surface' } },
    states: { hover: { background: 'brand' }, 'focus-visible': { emphasis: 'bold' } },
  }
  const layout = layoutWith([styledHero(style)])

  it('wraps the styled block in a scope carrying classes, vars and the block id under v2', () => {
    const html = renderToStaticMarkup(
      renderLayout(layout, 'all', { responsivePolicy: 'core-responsive-v2' }),
    )
    expect(html).toContain(
      'class="rg-styled rg-o-m-bg rg-o-hover-bg rg-o-hover-bgink rg-o-focus-emphasis"',
    )
    expect(html).toContain('--rg-o-m-bg:var(--presentation-surface, var(--color-bg-surface))')
    expect(html).toContain('--rg-o-hover-bg:var(--presentation-accent, var(--color-accent))')
    expect(html).toContain('data-block-id="hero"')
    expect(html).toContain('Styled hero')
  })

  it('emits accessible-state classes for every declared state group', () => {
    const all = compileBlockStyle({
      states: {
        hover: { background: 'brand' },
        'focus-visible': { background: 'brand' },
        active: { background: 'brand' },
        disabled: { background: 'muted' },
      },
    })
    expect(all.className).toContain('rg-o-hover-bg')
    expect(all.className).toContain('rg-o-focus-bg')
    expect(all.className).toContain('rg-o-active-bg')
    expect(all.className).toContain('rg-o-disabled-bg')
  })

  it('is byte-identical to the pre-PX-02 output under v1, under no policy, and without overrides', () => {
    const baseline = renderToStaticMarkup(renderLayout(layout, 'all'))
    expect(renderToStaticMarkup(renderLayout(layout, 'all', {}))).toBe(baseline)
    expect(
      renderToStaticMarkup(renderLayout(layout, 'all', { responsivePolicy: 'core-responsive-v1' })),
    ).toBe(baseline)
    expect(baseline).not.toContain('rg-styled')
    const unstyled = renderToStaticMarkup(
      renderLayout(layoutWith([styledHero()]), 'all', { responsivePolicy: 'core-responsive-v2' }),
    )
    expect(unstyled).not.toContain('rg-styled')
    expect(unstyled).toContain('Styled hero')
  })

  it('keeps two differently styled blocks in disjoint scopes (no leakage)', () => {
    const two = layoutWith([
      styledHero({ breakpoints: { mobile: { background: 'surface' } } }),
      { ...styledHero({ states: { hover: { background: 'brand' } } }), id: 'second' },
    ])
    const html = renderToStaticMarkup(
      renderLayout(two, 'all', { responsivePolicy: 'core-responsive-v2' }),
    )
    expect(html).toContain('data-block-id="hero"')
    expect(html).toContain('data-block-id="second"')
    const firstScope = html.indexOf('<div class="rg-styled')
    const secondScope = html.indexOf('<div class="rg-styled', firstScope + 1)
    const heroScope = html.slice(firstScope, secondScope)
    expect(heroScope).toContain('data-block-id="hero"')
    expect(heroScope).toContain('--rg-o-m-bg')
    expect(heroScope).not.toContain('--rg-o-hover-bg')
  })

  it('does not mutate the layout it renders', () => {
    const before = JSON.stringify(layout)
    renderToStaticMarkup(renderLayout(layout, 'all', { responsivePolicy: 'core-responsive-v2' }))
    expect(JSON.stringify(layout)).toBe(before)
  })
})

describe('PX-02 — preview/publish equivalence', () => {
  it('renderLayout (preview + layout public path) and renderPresentation (snapshot path) agree', () => {
    const style: BlockStyleOverrides = { breakpoints: { tablet: { spacing: 'relaxed' } } }
    const blocks = [styledHero(style)]
    const viaLayout = renderToStaticMarkup(
      renderLayout(layoutWith(blocks), 'all', { responsivePolicy: 'core-responsive-v2' }),
    )
    const viaDocument = renderToStaticMarkup(
      renderPresentation(documentWith(blocks), theme, { responsivePolicy: 'core-responsive-v2' }),
    )
    expect(viaLayout).toBe(viaDocument)
    expect(viaLayout).toContain('rg-o-t-spacing')
  })

  it('the editor-canvas composition produces the same styled block markup', () => {
    const style: BlockStyleOverrides = { breakpoints: { mobile: { background: 'surface' } } }
    const block = styledHero(style)
    const canvas = renderToStaticMarkup(
      <BlockStyleScope block={block} policy="core-responsive-v2">
        {hero.render(block.props)}
      </BlockStyleScope>,
    )
    const published = renderToStaticMarkup(
      renderLayout(layoutWith([block]), 'all', { responsivePolicy: 'core-responsive-v2' }),
    )
    expect(published).toContain(canvas)
  })
})

describe('PX-02 — starter.css consumption rules', () => {
  it('consumes every property for every breakpoint and state group, states over breakpoints', async () => {
    const css = await readFile(
      path.join(process.cwd(), 'src/modules/presentation/themes/starter.css'),
      'utf8',
    )
    expect(css).toContain('.rg-styled {\n  display: contents;')
    const groups: Array<[string, string]> = [
      ['m', '@media (max-width: 767px)'],
      ['t', '@media (min-width: 768px) and (max-width: 1279px)'],
      ['d', '@media (min-width: 1280px)'],
    ]
    for (const [group, media] of groups) {
      expect(css).toContain(media)
      for (const property of ['bg', 'bgink', 'spacing', 'align', 'width', 'emphasis']) {
        expect(css).toContain(`.rg-styled.rg-o-${group}-${property}[data-block-id]`)
      }
    }
    for (const state of ['hover', 'focus', 'active', 'disabled']) {
      for (const property of ['bg', 'bgink', 'spacing', 'align', 'width', 'emphasis']) {
        expect(css).toContain(`.rg-styled.rg-o-${state}-${property}[data-block-id]`)
      }
    }
    expect(css).toContain(':focus-visible')
    expect(css).toContain(':focus-within')
    expect(css).toContain(':has(:disabled)')
    // The override section is appended after the [data-block] attribute
    // rules it must override.
    expect(css.indexOf('.rg-styled')).toBeGreaterThan(css.indexOf("[data-bg='brand']"))
  })
})

describe('PX-02 — editor round-trip of the __style pseudo-prop', () => {
  it('round-trips style on top-level blocks and slot children without leaking it into props', () => {
    const doc = documentWith([
      styledHero({ breakpoints: { mobile: { background: 'surface' } } }),
      {
        id: 'cols',
        component: 'publisher.columns',
        componentVersion: 1,
        props: {
          title: 'Columns',
          column0: [
            {
              ...styledHero({ states: { hover: { background: 'brand' } } }, { title: 'Child' }),
              id: 'child-hero',
            },
          ],
          column1: [],
        },
      },
    ])
    const editor = puckVisualEditor.toEditor(doc)
    const heroItem = (editor.content as Array<{ props: Record<string, unknown> }>)[0]
    expect(heroItem.props.__style).toEqual({
      breakpoints: { mobile: { background: 'surface' } },
    })
    const restored = puckVisualEditor.fromEditor(doc, editor)
    expect(restored).toEqual(doc)
    const restoredHero = restored.slots.main![0]
    expect(restoredHero.style).toEqual({ breakpoints: { mobile: { background: 'surface' } } })
    expect(restoredHero.props).not.toHaveProperty('__style')
  })

  it('leaves styleless blocks without the pseudo-prop, and an explicit clear removes the map', () => {
    const doc = documentWith([styledHero()])
    const editor = puckVisualEditor.toEditor(doc)
    const item = (editor.content as Array<{ props: Record<string, unknown> }>)[0]
    expect(item.props).not.toHaveProperty('__style')
    expect(puckVisualEditor.fromEditor(doc, editor)).toEqual(doc)

    const styled = documentWith([
      styledHero({ breakpoints: { mobile: { background: 'surface' } } }),
    ])
    const cleared = puckVisualEditor.toEditor(styled)
    ;(cleared.content as Array<{ props: Record<string, unknown> }>)[0].props.__style = undefined
    const restored = puckVisualEditor.fromEditor(styled, cleared)
    expect(restored.slots.main![0].style).toBeUndefined()
  })
})

describe('PX-02 — StyleInspector surface', () => {
  it('offers exactly the styleable properties, per group, with Inherit and resets', () => {
    expect(styleableProperties(hero)).toEqual([
      'background',
      'spacing',
      'alignment',
      'width',
      'emphasis',
    ])
    const html = renderToStaticMarkup(
      <StyleInspector
        definition={hero}
        value={{ breakpoints: { mobile: { background: 'surface' } } }}
        onChange={() => {}}
      />,
    )
    for (const group of ['Mobile', 'Tablet', 'Desktop', 'Hover', 'Focus', 'Active', 'Disabled']) {
      expect(html).toContain(`Reset ${group} styles`)
    }
    expect(html).toContain('Reset all styles')
    expect(html).toContain('Inherit')
    expect(html).toContain('aria-label="Mobile Background"')
    expect(html).toContain('aria-label="Disabled Emphasis"')
  })

  it('explains block and viewport inheritance without promising an unverified variant value', () => {
    const definition = { ...hero, variantStyles: { contained: { background: 'surface' as const } } }
    const html = renderToStaticMarkup(
      <StyleInspector
        definition={definition}
        blockProps={{ variant: 'contained', spacing: 'relaxed' }}
        value={{ breakpoints: { mobile: { background: 'muted' } } }}
        onChange={() => {}}
      />,
    )
    expect(html).not.toContain('Inherit: surface (contained variant)')
    expect(html).toContain('Inherit: relaxed (block setting)')
    expect(html).toContain('Inherit component style')
    expect(html).toContain('Inherit current screen size style')
    expect(html).toContain('<option value="muted" selected="">muted</option>')
  })

  it('does not imply an unapplied legacy override will affect the page', () => {
    const html = renderToStaticMarkup(
      <StyleInspector definition={hero} overridesApply={false} onChange={() => {}} />,
    )
    expect(html).toContain('saved but not applied by this site’s responsive policy')
  })
})

describe('PX-02 — preflight derives the responsive policy from the installed package', () => {
  it('defaults to v1 and adopts a package-declared v2', async () => {
    const installed = await discoverThemes()
    const target = installed.find((item) => item.package && item.digest)
    expect(target?.package).toBeDefined()
    const configuration = {
      id: target!.package!.id,
      version: target!.package!.version,
      digest: target!.digest!,
      renderer: target!.package!.renderer,
      tokens: target!.package!.tokens,
    }
    expect(preflight(configuration, installed).responsivePolicy).toBe('core-responsive-v1')
    const v2Installed = installed.map((item) =>
      item === target
        ? { ...item, package: { ...item.package!, responsivePolicy: 'core-responsive-v2' } }
        : item,
    )
    expect(preflight(configuration, v2Installed).responsivePolicy).toBe('core-responsive-v2')
  })
})
