import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { themes, validateManifest } from '../../src/modules/presentation/registry'
import {
  discoverThemes,
  migrateTokens,
  validatePackage,
  type LocalTheme,
} from '../../src/modules/presentation/packages'
import { validateTokens } from '../../src/modules/presentation/tokens'
import { paletteFor } from '../../src/modules/presentation/puck-adapter'
import type { PresentationDocument } from '../../src/modules/presentation/contracts'
import {
  publishLayout,
  renderLayout,
  validateLayout,
  type PageLayout,
} from '../../src/modules/public/page-builder'

/**
 * CAT-01 conformance fixtures: these tests pin the shared theme & component
 * contract exactly as frozen at c6a90d3 (see
 * docs/v1/site/evidence/SITE-01-PHASE-0/CAT-01/CONTRACT-FREEZE.md). They are
 * deliberately written against the shipped packages and the public validation
 * seams only — a failure here means the frozen contract moved, not that a
 * fixture needs updating.
 */

const packageFiles = [
  'neutral-starter-1.0.0',
  'neutral-starter-1.1.0',
  'renegade-party-1.0.0',
] as const

async function shippedPackage(directory: string): Promise<LocalTheme> {
  const raw = await readFile(
    path.join(process.cwd(), 'theme-packages', directory, 'theme.json'),
    'utf8',
  )
  return validatePackage(JSON.parse(raw))
}

const layoutWithUnknown = (): PageLayout => ({
  version: 1,
  id: 'cat01-layout',
  siteId: 'site-a',
  path: '/cat01',
  status: 'draft',
  themeId: 'neutral-starter',
  surface: 'page',
  slot: 'main',
  revision: 1,
  blocks: [
    {
      id: 'hero',
      component: 'publisher.hero',
      componentVersion: 1,
      props: { title: 'Frozen contract', alignment: 'left', spacing: 'normal', variant: 'default' },
    },
    {
      id: 'retired',
      component: 'acme.retired-widget',
      componentVersion: 3,
      props: { original: 'retained verbatim' },
    },
  ],
})

describe('CAT-01 frozen contract — shipped theme packages', () => {
  it('validates every shipped theme package manifest as found on disk', async () => {
    const packages = await Promise.all(packageFiles.map(shippedPackage))
    expect(packages.map((p) => `${p.id}@${p.version}`)).toEqual([
      'neutral-starter@1.0.0',
      'neutral-starter@1.1.0',
      'renegade-party@1.0.0',
    ])
    const installed = await discoverThemes()
    expect(installed).toHaveLength(3)
    expect(installed.every((entry) => entry.compatible && !entry.error && entry.digest)).toBe(true)
  })

  it('rejects a package manifest with any required field missing', async () => {
    const raw = JSON.parse(
      await readFile(
        path.join(process.cwd(), 'theme-packages', 'neutral-starter-1.0.0', 'theme.json'),
        'utf8',
      ),
    ) as Record<string, unknown>
    for (const field of [
      'id',
      'version',
      'label',
      'renegade',
      'renderer',
      'tokens',
      'assets',
      'migrations',
    ]) {
      const incomplete = { ...raw }
      delete incomplete[field]
      expect(() => validatePackage(incomplete), `missing ${field}`).toThrow()
    }
    // Unknown keys are equally forbidden: executable configuration is not data.
    expect(() => validatePackage({ ...raw, javascript: 'alert(1)' })).toThrow()
  })

  it('validates both registered theme manifests and rejects a manifest missing identity', () => {
    for (const theme of Object.values(themes)) expect(() => validateManifest(theme)).not.toThrow()
    const theme = themes['neutral-starter']
    expect(() => validateManifest({ ...theme, label: '' })).toThrow('identity')
    expect(() => validateManifest({ ...theme, description: '' })).toThrow('identity')
    expect(() =>
      validateManifest({ ...theme, integrity: { source: 'bundled', release: '' } }),
    ).toThrow('integrity')
  })
})

describe('CAT-01 frozen contract — token schema', () => {
  it('accepts the tokens of every shipped package, including migration tokens', async () => {
    for (const directory of packageFiles) {
      const pkg = await shippedPackage(directory)
      expect(() => validateTokens(pkg.tokens)).not.toThrow()
      for (const migration of pkg.migrations)
        expect(() => validateTokens(migration.tokens)).not.toThrow()
    }
  })

  it('rejects invalid token sets', () => {
    expect(() => validateTokens({ 'color.unknown': '#123456' })).toThrow('Unknown design token')
    expect(() => validateTokens({ 'color.accent': 'red' })).toThrow('Invalid token')
    expect(() => validateTokens({ 'spacing.normal': '12vw' })).toThrow('Invalid token')
    // Contrast gate: ink identical to canvas can never activate.
    expect(() => validateTokens({ 'color.ink': '#f8f6f0' })).toThrow('contrast')
    expect(() => validateTokens('not-an-object')).toThrow('object')
  })

  it('migrates tokens 1.0.0 → 1.1.0 through the shipped package step, idempotently', async () => {
    const upgraded = await shippedPackage('neutral-starter-1.1.0')
    const once = migrateTokens(upgraded, '1.0.0', {})
    expect(once).toEqual({ 'radii.normal': '0.75rem' })
    expect(migrateTokens(upgraded, '1.1.0', once)).toEqual(once)
    expect(() => migrateTokens(upgraded, '0.9.0', {})).toThrow('migration')
  })
})

describe('CAT-01 frozen contract — unknown component failure semantics', () => {
  it('preserves an unknown component verbatim in unknownBlocks with a non-fatal error', () => {
    const layout = layoutWithUnknown()
    const { layout: checked, errors } = validateLayout(layout)
    expect(errors).toEqual(['Unavailable component preserved: acme.retired-widget@3'])
    expect(checked.blocks.map((block) => block.id)).toEqual(['hero'])
    expect(checked.unknownBlocks).toEqual([layout.blocks[1]])
    // The preserved class is non-fatal at publish; the block is not dropped.
    const published = publishLayout(layout, ['layout:publish'])
    expect(published.status).toBe('published')
    expect(published.unknownBlocks).toEqual([layout.blocks[1]])
  })

  it('renders a visible unavailable section for the unknown component, never a silent hole', () => {
    const { layout: checked } = validateLayout(layoutWithUnknown())
    const html = renderToStaticMarkup(renderLayout(checked))
    expect(html).toContain('Frozen contract')
    expect(html).toContain('data-unavailable-component="acme.retired-widget"')
    expect(html).toContain('This section is unavailable.')
  })

  it('treats a version-mismatched known component exactly like an unknown one', () => {
    const layout = layoutWithUnknown()
    layout.blocks = [{ id: 'future', component: 'publisher.hero', componentVersion: 99, props: {} }]
    const { layout: checked, errors } = validateLayout(layout)
    expect(errors).toEqual(['Unavailable component preserved: publisher.hero@99'])
    expect(checked.blocks).toEqual([])
    expect(checked.unknownBlocks?.map((block) => block.id)).toEqual(['future'])
  })
})

describe('CAT-01 frozen contract — typed allowlist', () => {
  it('derives the Puck palette from theme + template + slot; it cannot be expanded', () => {
    const document: PresentationDocument = {
      version: 1,
      siteId: 'site-a',
      theme: { id: 'neutral-starter', version: '1.0.0' },
      template: { id: 'layout', version: '1.0.0' },
      surface: 'layout',
      slots: { header: [] },
    }
    const palette = paletteFor(document)
      .flatMap((category) => category.components)
      .sort()
    // The layout template's header slot allowlist, exactly — publisher.hero is
    // registered in the theme but not allowed here, and never appears.
    // SITE-02 PX-07 extended the header slot with the navigation blocks.
    expect(palette).toEqual([
      'publisher.cta',
      'publisher.header-nav',
      'publisher.mega-menu',
      'publisher.navigation',
      'publisher.pattern',
      'publisher.rich-content',
      'publisher.sticky-bar',
    ])
  })
})
