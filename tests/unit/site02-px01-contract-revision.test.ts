import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { RENEGADE_PRESENTATION_VERSION } from '../../src/modules/presentation/contracts'
import {
  discoverThemes,
  validatePackage,
  type LocalTheme,
} from '../../src/modules/presentation/packages'
import { themes, validateManifest } from '../../src/modules/presentation/registry'
import {
  componentRegistry,
  migrateLayout,
  previewRecipe,
  publishLayout,
  validateLayout,
  PAGE_LAYOUT_VERSION,
  type LayoutBlock,
  type PageLayout,
} from '../../src/modules/public/page-builder'
import { readPublishedPresentation, snapshotLayout } from '../../src/modules/presentation/snapshots'

/**
 * SITE-02 PX-01 — contract revision R1 fixtures. R1 is additive: optional
 * component declarations (`requiresModules`, `variants`), the optional
 * block vocabulary (`style`, `binding`, `interactions`), and responsive
 * policy `core-responsive-v2`, under presentation contract 1.1.0. These
 * fixtures pin both directions of the revision's promise: everything
 * that validated before R1 validates identically after it, and the new
 * vocabulary validates, round-trips through publish snapshots, and
 * rejects out-of-vocabulary values. See
 * docs/v1/site/evidence/SITE-02-PX-01/REVISION.md.
 */

const packageFiles = [
  'neutral-starter-1.0.0',
  'neutral-starter-1.1.0',
  'renegade-party-1.0.0',
] as const

async function shippedPackageRaw(directory: string): Promise<Record<string, unknown>> {
  const raw = await readFile(
    path.join(process.cwd(), 'theme-packages', directory, 'theme.json'),
    'utf8',
  )
  return JSON.parse(raw) as Record<string, unknown>
}

const block = (partial: Record<string, unknown>): LayoutBlock => partial as LayoutBlock

const layoutWith = (blocks: LayoutBlock[]): PageLayout => ({
  version: 1,
  id: 'px01-layout',
  siteId: 'site-a',
  path: '/px01',
  status: 'draft',
  themeId: 'neutral-starter',
  surface: 'page',
  slot: 'main',
  revision: 1,
  blocks,
})

const heroProps = {
  title: 'Revision R1',
  alignment: 'left',
  spacing: 'normal',
  variant: 'default',
}

describe('PX-01 R1 — contract version and manifest declarations', () => {
  it('bumps the presentation contract to 1.1.0 while the layout IR stays at version 1', () => {
    expect(RENEGADE_PRESENTATION_VERSION).toBe('1.1.0')
    expect(PAGE_LAYOUT_VERSION).toBe(1)
  })

  it('keeps every shipped package compatible and both manifests valid', async () => {
    for (const theme of Object.values(themes)) expect(() => validateManifest(theme)).not.toThrow()
    const installed = await discoverThemes()
    expect(installed).toHaveLength(3)
    expect(installed.every((entry) => entry.compatible && !entry.error && entry.digest)).toBe(true)
    expect(installed.map((entry) => entry.package?.id).sort()).toEqual([
      'neutral-starter',
      'neutral-starter',
      'renegade-party',
    ])
    for (const directory of packageFiles) {
      const pkg: LocalTheme = validatePackage(await shippedPackageRaw(directory))
      expect(pkg.id).toBeTruthy()
    }
  })

  it('records requiresModules only where a component cannot function without the module', () => {
    for (const id of [
      'commerce.product-card',
      'commerce.product-grid',
      'commerce.featured-product',
      'commerce.collection-grid',
      'commerce.buy-button',
      'commerce.cart-indicator',
      'commerce.membership-card',
      'commerce.donation-card',
      'publisher.product-showcase',
    ])
      expect(componentRegistry[id].requiresModules, id).toEqual(['commerce'])
    expect(componentRegistry['publisher.form'].requiresModules).toEqual(['forms'])
    // Deliberate non-annotations: the static donation widget renders in
    // full without the commerce module, and generic blocks carry no
    // component-level requirement at all.
    expect(componentRegistry['publisher.donation'].requiresModules).toBeUndefined()
    expect(componentRegistry['publisher.hero'].requiresModules).toBeUndefined()
    expect(componentRegistry['publisher.album-and-gallery'].requiresModules).toBeUndefined()
  })

  it('rejects a manifest whose component declares an unknown module or malformed variant', () => {
    const theme = themes['neutral-starter']
    const hero = theme.componentRegistry['publisher.hero']
    const withComponent = (patch: Record<string, unknown>) => ({
      ...theme,
      componentRegistry: {
        ...theme.componentRegistry,
        'publisher.hero': { ...hero, ...patch },
      },
    })
    expect(() => validateManifest(withComponent({ requiresModules: ['bogus-module'] }))).toThrow(
      'Invalid module requirement',
    )
    expect(() => validateManifest(withComponent({ requiresModules: [] }))).toThrow(
      'Invalid module requirement',
    )
    expect(() => validateManifest(withComponent({ requiresModules: ['commerce'] }))).not.toThrow()
    expect(() => validateManifest(withComponent({ variants: ['Bad Name'] }))).toThrow(
      'Invalid variant declaration',
    )
    expect(() => validateManifest(withComponent({ variants: ['wide-hero'] }))).not.toThrow()
  })
})

describe('PX-01 R1 — named variants and responsive policy v2', () => {
  it('declares the shared layout variants on every component carrying the variant field', () => {
    for (const id of [
      'publisher.hero',
      'publisher.rich-content',
      'publisher.cta',
      'publisher.custom-embed',
      'publisher.newsletter-cta',
      'publisher.donation',
      'publisher.product-showcase',
    ])
      expect(componentRegistry[id].variants, id).toEqual(['default', 'split', 'contained'])
    expect(componentRegistry['commerce.product-card'].variants).toBeUndefined()
    expect(componentRegistry['publisher.album-and-gallery'].variants).toBeUndefined()
  })

  it('lets a package approve declared variant names and refuses undeclared ones', async () => {
    const raw = await shippedPackageRaw('neutral-starter-1.0.0')
    const approved = validatePackage({
      ...raw,
      componentVariants: { 'publisher.hero': ['default', 'split'] },
    })
    expect(approved.componentVariants?.['publisher.hero']).toEqual(['default', 'split'])
    expect(() =>
      validatePackage({ ...raw, componentVariants: { 'publisher.hero': ['holographic'] } }),
    ).toThrow('not declared')
    expect(() =>
      validatePackage({ ...raw, componentVariants: { 'commerce.product-card': ['default'] } }),
    ).toThrow('not declared')
  })

  it('registers core-responsive-v2 alongside v1 and keeps both valid for packages', async () => {
    const raw = await shippedPackageRaw('neutral-starter-1.0.0')
    expect(
      validatePackage({ ...raw, responsivePolicy: 'core-responsive-v2' }).responsivePolicy,
    ).toBe('core-responsive-v2')
    expect(
      validatePackage({ ...raw, responsivePolicy: 'core-responsive-v1' }).responsivePolicy,
    ).toBe('core-responsive-v1')
    expect(() => validatePackage({ ...raw, responsivePolicy: 'core-responsive-v3' })).toThrow(
      'not registered',
    )
  })
})

describe('PX-01 R1 — pre-revision documents round-trip unchanged', () => {
  it('validates a shipped starter layout identically, including through JSON and migration', () => {
    const layout = previewRecipe('writer-blogger', 'site-a')
    const first = validateLayout(layout)
    expect(first.errors).toEqual([])
    const revived = JSON.parse(JSON.stringify(layout)) as PageLayout
    const second = validateLayout(revived)
    expect(second.errors).toEqual([])
    expect(second.layout.blocks).toEqual(first.layout.blocks)
    expect(migrateLayout(revived).blocks).toEqual(first.layout.blocks)
  })

  it('keeps the frozen unknown-component semantics: preserved verbatim, non-fatal at publish', () => {
    const layout = layoutWith([
      block({
        id: 'hero',
        component: 'publisher.hero',
        componentVersion: 1,
        props: heroProps,
      }),
      block({
        id: 'retired',
        component: 'acme.retired-widget',
        componentVersion: 3,
        props: { original: 'retained verbatim' },
        style: { breakpoints: { mobile: { spacing: 'compact' } } },
      }),
    ])
    const { layout: checked, errors } = validateLayout(layout)
    expect(errors).toEqual(['Unavailable component preserved: acme.retired-widget@3'])
    // The preserved block keeps its revision-R1 vocabulary untouched —
    // preservation is verbatim for known and unknown keys alike.
    expect(checked.unknownBlocks).toEqual([layout.blocks[1]])
    const published = publishLayout(layout, ['layout:publish'])
    expect(published.status).toBe('published')
    expect(published.unknownBlocks).toEqual([layout.blocks[1]])
  })
})

describe('PX-01 R1 — block vocabulary acceptance and snapshot round-trip', () => {
  const vocabularyHero = (withCtaTarget = true) =>
    block({
      id: 'hero',
      component: 'publisher.hero',
      componentVersion: 1,
      props: heroProps,
      style: {
        breakpoints: { mobile: { spacing: 'compact', width: 'full' } },
        states: { hover: { emphasis: 'bold' } },
      },
      binding: { kind: 'query', query: { collection: 'content', limit: 6, sort: 'newest' } },
      interactions: [
        {
          trigger: 'viewport-enter',
          action: 'animate',
          target: 'self',
          recipe: 'reveal',
          duration: '150ms',
        },
        ...(withCtaTarget ? [{ trigger: 'click', action: 'scroll-to-anchor', target: 'cta' }] : []),
      ],
    })

  it('accepts style, binding and interaction vocabulary on a known component', () => {
    const layout = layoutWith([
      vocabularyHero(),
      block({
        id: 'cta',
        component: 'publisher.cta',
        componentVersion: 1,
        props: { title: 'Go', variant: 'contained' },
        binding: {
          kind: 'reference',
          reference: { id: 'page-1', siteId: 'site-a', label: 'About' },
        },
      }),
    ])
    const { layout: checked, errors } = validateLayout(layout)
    expect(errors).toEqual([])
    expect(checked.blocks[0].style).toEqual(vocabularyHero().style)
    expect(checked.blocks[0].interactions).toHaveLength(2)
    expect(() => publishLayout(layout, ['layout:publish'])).not.toThrow()
  })

  it('round-trips the vocabulary through a published snapshot byte-for-value', () => {
    const layout = layoutWith([vocabularyHero(false)])
    const { layout: checked, errors } = validateLayout(layout)
    expect(errors).toEqual([])
    const snapshot = snapshotLayout({
      layoutVersion: 1,
      themeId: 'neutral-starter',
      path: '/px01',
      visibility: 'public',
      revision: 3,
      site: 'site-a',
      slot: 'main',
      blocks: checked.blocks,
      unknownBlocks: [],
    })
    const revived = readPublishedPresentation(JSON.parse(JSON.stringify(snapshot)))
    expect(revived).not.toBeNull()
    expect(revived?.document.slots.main).toEqual(checked.blocks)
  })

  it('applies the vocabulary inside container children too', () => {
    const layout = layoutWith([
      block({
        id: 'cols',
        component: 'publisher.columns',
        componentVersion: 1,
        props: {
          column0: [
            {
              id: 'child-hero',
              component: 'publisher.hero',
              componentVersion: 1,
              props: { title: 'Child' },
              style: { breakpoints: { mobile: { spacing: 'huge' } } },
            },
          ],
          column1: [],
        },
      }),
    ])
    const { errors } = validateLayout(layout)
    expect(errors).toEqual(['child-hero: style spacing value is not theme-approved'])
  })
})

describe('PX-01 R1 — block vocabulary rejection', () => {
  const withHero = (patch: Record<string, unknown>) =>
    layoutWith([
      block({
        id: 'hero',
        component: 'publisher.hero',
        componentVersion: 1,
        props: heroProps,
        ...patch,
      }),
    ])

  it('rejects unknown style properties, unapproved values, and unexposed properties', () => {
    expect(
      validateLayout(withHero({ style: { breakpoints: { mobile: { color: 'red' } } } })).errors,
    ).toEqual(['hero: unknown style property color'])
    expect(
      validateLayout(withHero({ style: { breakpoints: { mobile: { spacing: 'huge' } } } })).errors,
    ).toEqual(['hero: style spacing value is not theme-approved'])
    const card = layoutWith([
      block({
        id: 'card',
        component: 'commerce.product-card',
        componentVersion: 1,
        props: { productId: 'product-1' },
        style: { states: { hover: { background: 'accent' } } },
      }),
    ])
    expect(validateLayout(card).errors).toEqual([
      'card: commerce.product-card does not expose a background override',
    ])
  })

  it('rejects out-of-vocabulary bindings', () => {
    expect(
      validateLayout(
        withHero({
          binding: { kind: 'query', query: { collection: 'users', limit: 6, sort: 'newest' } },
        }),
      ).errors,
    ).toEqual(['hero: binding must be a bounded content query'])
    expect(
      validateLayout(
        withHero({
          binding: {
            kind: 'reference',
            reference: { id: 'page-9', siteId: 'another-site', label: 'Foreign' },
          },
        }),
      ).errors,
    ).toEqual(['hero: binding reference must be selected from this site'])
    expect(validateLayout(withHero({ binding: { kind: 'telepathy' } })).errors).toEqual([
      'hero: unknown binding kind',
    ])
  })

  it('rejects malformed interactions and dangling targets', () => {
    expect(
      validateLayout(
        withHero({ interactions: [{ trigger: 'teleport', action: 'show', target: 'self' }] }),
      ).errors,
    ).toEqual(['hero: unknown interaction trigger'])
    expect(
      validateLayout(
        withHero({
          interactions: [{ trigger: 'click', action: 'show', target: 'self', duration: '3s' }],
        }),
      ).errors,
    ).toEqual(['hero: interaction duration is not on the motion token scale'])
    expect(
      validateLayout(
        withHero({ interactions: [{ trigger: 'click', action: 'hide', target: 'missing' }] }),
      ).errors,
    ).toEqual(['hero: interaction target missing is not in this layout'])
    const five = Array.from({ length: 5 }, () => ({
      trigger: 'click',
      action: 'toggle',
      target: 'self',
    }))
    expect(validateLayout(withHero({ interactions: five })).errors).toEqual([
      'hero: at most 4 interactions per component',
    ])
  })
})

describe('PX-01 R1 — nesting ruling held (CAT-01 limits preserved)', () => {
  it('rejects a container inside a container', () => {
    const layout = layoutWith([
      block({
        id: 'outer',
        component: 'publisher.columns',
        componentVersion: 1,
        props: {
          column0: [
            { id: 'inner', component: 'publisher.columns', componentVersion: 1, props: {} },
          ],
          column1: [],
        },
      }),
    ])
    expect(validateLayout(layout).errors).toContain(
      'outer: inner publisher.columns is not allowed in a container',
    )
  })

  it('rejects more than 20 children in one slot', () => {
    const children = Array.from({ length: 21 }, (_, index) => ({
      id: `child-${index + 1}`,
      component: 'publisher.hero',
      componentVersion: 1,
      props: { title: `Child ${index + 1}` },
    }))
    const layout = layoutWith([
      block({
        id: 'cols',
        component: 'publisher.columns',
        componentVersion: 1,
        props: { column0: children, column1: [] },
      }),
    ])
    expect(validateLayout(layout).errors).toContain(
      'cols: column0 may contain at most 20 components',
    )
  })

  it('rejects a layout over the 150-block total budget', () => {
    const columns = Array.from({ length: 8 }, (_, column) =>
      block({
        id: `cols-${column + 1}`,
        component: 'publisher.columns',
        componentVersion: 1,
        props: {
          column0: Array.from({ length: 20 }, (_, index) => ({
            id: `c${column + 1}-${index + 1}`,
            component: 'publisher.hero',
            componentVersion: 1,
            props: { title: 'Child' },
          })),
          column1: [],
        },
      }),
    )
    expect(validateLayout(layoutWith(columns)).errors).toContain(
      'Layout may contain at most 150 components in total.',
    )
  })
})
