/**
 * RC4-04 S4: WordPress block-theme conversion over the REAL Twenty
 * Twenty-Five 1.5 fixtures (vendored byte-for-byte, see SOURCE.md in
 * the fixture directory). Asserts the token mapping against the actual
 * theme.json palette, the structural conversions in single.html, the
 * header template-part resolution, a non-empty unsupported list naming
 * blocks that really occur in the fixtures, and total accounting.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  convertWordpressTheme,
  type WordpressThemeConversion,
} from '@/modules/portability/legacy-migration/wordpress-theme'
import { validateTokens } from '@/modules/presentation/tokens'
import { validateLayout } from '@/modules/public/page-builder'

const FIXTURE_ROOT = join(process.cwd(), 'tests/fixtures/twentytwentyfive-1.5')

function loadFixtures(): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      const key = prefix ? `${prefix}/${entry}` : entry
      if (statSync(full).isDirectory()) walk(full, key)
      else if (/\.(html|json)$/.test(entry)) files[key] = readFileSync(full, 'utf8')
    }
  }
  walk(FIXTURE_ROOT, '')
  return files
}

const files = loadFixtures()
const themeJson = JSON.parse(files['theme.json']) as {
  settings: { color: { palette: Array<{ slug: string; color: string }> } }
}
const palette = new Map(themeJson.settings.color.palette.map((entry) => [entry.slug, entry.color]))
const conversion: WordpressThemeConversion = convertWordpressTheme(files)

const layoutByFile = (file: string) => conversion.layouts.find((layout) => layout.file === file)!

describe('RC4-04 WordPress theme conversion (Twenty Twenty-Five 1.5)', () => {
  it('loads the real fixture set', () => {
    expect(Object.keys(files)).toContain('theme.json')
    expect(Object.keys(files).filter((file) => file.startsWith('templates/'))).toHaveLength(8)
    expect(Object.keys(files).filter((file) => file.startsWith('parts/'))).toHaveLength(7)
    expect(Object.keys(files).filter((file) => file.startsWith('styles/')).length).toBeGreaterThan(
      20,
    )
    expect(conversion.layouts).toHaveLength(15)
  })

  it('maps theme.json palette values into validated native tokens', () => {
    expect(conversion.tokens['color.canvas']).toBe(palette.get('base')!.toLowerCase())
    expect(conversion.tokens['color.ink']).toBe(palette.get('contrast')!.toLowerCase())
    expect(conversion.tokens['color.surface']).toBe(palette.get('accent-5')!.toLowerCase())
    /* Accent 1 (#FFEE58 in TT5) measures ~1.19:1 against the base
       canvas and cannot pass the native contrast gate; the converter
       must report it and carry the accent with accent-3 instead. */
    expect(conversion.tokens['color.accent']).toBe(palette.get('accent-3')!.toLowerCase())
    expect(conversion.tokens['color.accent']).not.toBe(palette.get('accent-1')!.toLowerCase())
    const accent1Note = conversion.tokenNotes.find(
      (note) => note.source === 'settings.color.palette[accent-1]',
    )
    expect(accent1Note?.outcome).toBe('not-mapped')
    expect(accent1Note?.reason).toMatch(/contrast/i)
    expect(conversion.tokens['spacing.normal']).toBe('1.2rem')
    expect(conversion.tokens['typography.body']).toBe('system-ui, sans-serif')
    expect(() => validateTokens(conversion.tokens)).not.toThrow()
  })

  it('converts single.html with the post-content editorial slot present', () => {
    const single = layoutByFile('templates/single.html')
    const slot = single.blocks.find((block) => block.component === 'publisher.editorial')
    expect(slot).toBeTruthy()
    const entry = single.report.find((region) => region.blockName === 'core/post-content')
    expect(entry?.outcome).toBe('approximated')
    expect(entry?.targetIds).toEqual([slot!.id])
    expect(entry?.reason).toMatch(/canonical editorial/i)
  })

  it('resolves the header template part by its declared theme.json area', () => {
    const single = layoutByFile('templates/single.html')
    const reference = single.blocks.find(
      (block) =>
        block.component === 'publisher.pattern' && block.props.patternId === 'global:header/header',
    )
    expect(reference).toBeTruthy()
    const entry = single.report.find((region) => region.blockName === 'core/template-part')
    expect(entry?.outcome).toBe('approximated')
    expect(entry?.reason).toMatch(/header global region/)

    const header = layoutByFile('parts/header.html')
    expect(header.area).toBe('header')
    expect(header.surface).toBe('global')
    expect(header.slot).toBe('header')
    const footer = layoutByFile('parts/footer.html')
    expect(footer.surface).toBe('global')
    expect(footer.slot).toBe('footer')
    const sidebar = layoutByFile('parts/sidebar.html')
    expect(sidebar.area).toBe('uncategorized')
    expect(sidebar.slot).toBe('main')
  })

  it('reports unsupported blocks that actually occur in the fixtures, with reasons', () => {
    expect(conversion.unsupported.length).toBeGreaterThan(0)
    const names = new Set(conversion.unsupported.map((entry) => entry.blockName))
    for (const expected of [
      'core/post-title',
      'core/post-featured-image',
      'core/query-title',
      'core/term-description',
      'core/post-terms',
    ]) {
      expect(names.has(expected), `expected ${expected} in unsupported list`).toBe(true)
    }
    for (const entry of conversion.unsupported) {
      expect(entry.count).toBeGreaterThan(0)
      expect(entry.reason.length).toBeGreaterThan(20)
      /* The named block really occurs in the named fixture file. */
      const source = files[entry.file]
      const needle = `wp:${entry.blockName.replace(/^core\//, '')} `
      const selfClosing = `wp:${entry.blockName.replace(/^core\//, '')} `
      expect(source.includes(needle) || source.includes(selfClosing)).toBe(true)
    }
  })

  it('accounts for every parsed region: zero unaccounted across all files', () => {
    expect(conversion.coverage.unaccounted).toBe(0)
    expect(conversion.coverage.regions).toBe(conversion.report.length)
    const outcomes =
      conversion.coverage.converted +
      conversion.coverage.approximated +
      conversion.coverage.omitted +
      conversion.coverage.quarantined +
      conversion.coverage.droppedEmpty +
      conversion.coverage.unsupported
    expect(outcomes).toBe(conversion.coverage.regions)
    for (const layout of conversion.layouts) {
      /* Locations are unique within a file: exactly one entry per region. */
      const locations = layout.report.map((entry) => entry.location)
      expect(new Set(locations).size).toBe(locations.length)
      /* Every emitted block is claimed by exactly one report entry. */
      const claimed = layout.report.flatMap((entry) => entry.targetIds)
      expect(new Set(claimed).size).toBe(claimed.length)
      expect(new Set(layout.blocks.map((block) => block.id))).toEqual(new Set(claimed))
    }
  })

  it('produces layouts that pass the real layout validator', () => {
    for (const layout of conversion.layouts) {
      const checked = validateLayout({
        version: 1,
        id: `tt5-${layout.name}`,
        siteId: 'tt5-unit-site',
        path: layout.path,
        status: 'draft',
        themeId: 'neutral-starter',
        surface: layout.surface,
        slot: layout.slot,
        blocks: layout.blocks,
        revision: 1,
      })
      const fatal = checked.errors.filter(
        (error) => !error.startsWith('Unavailable component preserved:'),
      )
      expect(fatal, `${layout.file}: ${fatal.join(' ')}`).toEqual([])
      expect(checked.layout.blocks).toHaveLength(layout.blocks.length)
    }
  })

  it('lists style variations and pattern files as not converted, never silently', () => {
    const styleFiles = Object.keys(files).filter((file) => file.startsWith('styles/'))
    const listed = conversion.notConverted.filter((entry) => entry.kind === 'style-variation')
    expect(listed.map((entry) => entry.file).sort()).toEqual(styleFiles.sort())
    for (const entry of listed) expect(entry.reason).toMatch(/variation/i)

    const withPattern = convertWordpressTheme({
      ...files,
      'patterns/header.php': '<?php /* pattern registration */ ?>',
    })
    const patternEntry = withPattern.notConverted.find(
      (entry) => entry.file === 'patterns/header.php',
    )
    expect(patternEntry?.kind).toBe('pattern')
    expect(patternEntry?.reason).toMatch(/PHP/)
  })

  it('preserves pattern references as linked pattern blocks', () => {
    const home = layoutByFile('templates/home.html')
    const patternIds = home.blocks
      .filter((block) => block.component === 'publisher.pattern')
      .map((block) => String(block.props.patternId))
    expect(patternIds).toContain('twentytwentyfive/hidden-blog-heading')
    expect(patternIds).toContain('twentytwentyfive/template-query-loop')
  })
})
