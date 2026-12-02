import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { convertCassiopeiaTemplate } from '../../src/modules/portability/legacy-migration/joomla-cassiopeia'

/**
 * RC4-04 slice S5 — Joomla leg (separable). Runs the Cassiopeia converter
 * over the REAL template vendored from joomla/joomla-cms at tag 5.4.12
 * (see tests/fixtures/cassiopeia-5.4.12/SOURCE.md) and proves: manifest
 * metadata, the jdoc position enumeration, the position→slot mapping,
 * and a complete accounting reconciliation in which real Joomla
 * constructs (PHP blocks, jdoc module includes) are named unsupported
 * or approximated — never silently dropped.
 */

const FIXTURE_DIR = path.join(process.cwd(), 'tests/fixtures/cassiopeia-5.4.12')

function loadPackage(): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry)
      const rel = prefix ? `${prefix}/${entry}` : entry
      if (statSync(full).isDirectory()) walk(full, rel)
      else if (rel !== 'SOURCE.md') files[rel] = readFileSync(full, 'utf8')
    }
  }
  walk(FIXTURE_DIR, '')
  return files
}

const files = loadPackage()
const result = convertCassiopeiaTemplate(files)

describe('Cassiopeia fixture (real template, joomla-cms 5.4.12)', () => {
  it('vendors the real template files', () => {
    for (const name of [
      'index.php',
      'component.php',
      'error.php',
      'offline.php',
      'templateDetails.xml',
    ])
      expect(files[name], name).toBeTruthy()
    expect(files['index.php']).toContain("defined('_JEXEC') or die;")
    expect(files['templateDetails.xml']).toContain('<name>cassiopeia</name>')
  })
})

describe('convertCassiopeiaTemplate — metadata', () => {
  it('parses name, version and author from templateDetails.xml', () => {
    expect(result.metadata.name).toBe('cassiopeia')
    expect(result.metadata.version).toBe('1.0')
    expect(result.metadata.author).toBe('Joomla! Project')
  })

  it('parses the real declared positions from templateDetails.xml', () => {
    expect(result.metadata.positions).toEqual([
      'topbar',
      'below-top',
      'menu',
      'search',
      'banner',
      'top-a',
      'top-b',
      'main-top',
      'main-bottom',
      'breadcrumbs',
      'sidebar-left',
      'sidebar-right',
      'bottom-a',
      'bottom-b',
      'footer',
      'debug',
      'error-403',
      'error-404',
    ])
  })
})

describe('convertCassiopeiaTemplate — jdoc positions and slot mapping', () => {
  it('enumerates the module positions rendered by the real index.php', () => {
    const fromIndex = result.positionMap
      .filter((entry) => entry.renderedIn.includes('index.php'))
      .map((entry) => entry.position)
    expect([...fromIndex].sort()).toEqual(
      [
        'topbar',
        'below-top',
        'menu',
        'search',
        'banner',
        'top-a',
        'top-b',
        'main-top',
        'main-bottom',
        'breadcrumbs',
        'sidebar-left',
        'sidebar-right',
        'bottom-a',
        'bottom-b',
        'footer',
        'debug',
      ].sort(),
    )
  })

  it('maps positions to native slots only where an honest equivalent exists', () => {
    const byPosition = new Map(result.positionMap.map((entry) => [entry.position, entry]))
    expect(byPosition.get('menu')?.slot).toBe('header')
    expect(byPosition.get('topbar')?.slot).toBe('header')
    expect(byPosition.get('footer')?.slot).toBe('footer')
    expect(byPosition.get('sidebar-left')?.slot).toBe('sidebar')
    expect(byPosition.get('sidebar-right')?.slot).toBe('sidebar')
    expect(byPosition.get('main-top')?.slot).toBe('main')
    expect(byPosition.get('breadcrumbs')?.slot).toBe('main')
    expect(byPosition.get('banner')?.slot).toBe('announcement')
    expect(byPosition.get('debug')?.slot).toBeNull()
    expect(byPosition.get('error-404')?.slot).toBeNull()
    for (const entry of result.positionMap) expect(entry.reason).toBeTruthy()
  })

  it('marks manifest-only positions as declared but not rendered by index.php', () => {
    const error404 = result.positionMap.find((entry) => entry.position === 'error-404')
    expect(error404?.declaredInManifest).toBe(true)
    expect(error404?.renderedIn).not.toContain('index.php')
  })
})

describe('convertCassiopeiaTemplate — accounting', () => {
  it('reconciles: converted + approximated + unsupported = total constructs', () => {
    const { coverage, report } = result
    expect(coverage.total).toBe(report.length)
    expect(coverage.converted + coverage.approximated + coverage.unsupported).toBe(coverage.total)
    expect(coverage.unaccounted).toBe(0)
    expect(coverage.total).toBeGreaterThan(100)
    for (const entry of report) {
      expect(entry.sourceHash).toMatch(/^sha256:[a-f0-9]{64}$/)
      expect(entry.sourceBytes).toBeGreaterThan(0)
      if (entry.outcome !== 'converted') expect(entry.reason, entry.location).toBeTruthy()
    }
  })

  it('counts every real jdoc:include in the fixture exactly once', () => {
    const rawCount = ['index.php', 'component.php', 'error.php', 'offline.php']
      .map((name) => files[name].match(/<jdoc:include/g)?.length ?? 0)
      .reduce((sum, n) => sum + n, 0)
    const reported = result.report.filter((entry) => entry.kind.startsWith('jdoc')).length
    expect(reported).toBe(rawCount)
    expect(rawCount).toBe(40)
  })

  it('names real Joomla constructs in the unsupported list', () => {
    const unsupported = result.report.filter((entry) => entry.outcome === 'unsupported')
    // PHP blocks from the real files are unsupported, in bulk.
    expect(unsupported.filter((entry) => entry.kind === 'php').length).toBeGreaterThan(50)
    // jdoc head includes (metas/styles/scripts) are unsupported.
    const head = unsupported.filter((entry) => entry.kind === 'jdoc-head')
    expect(head.map((entry) => entry.detail)).toContain('metas')
    expect(head.map((entry) => entry.detail)).toContain('styles')
    expect(head.map((entry) => entry.detail)).toContain('scripts')
    // jdoc system messages are unsupported.
    expect(unsupported.some((entry) => entry.kind === 'jdoc-message')).toBe(true)
    // The debug module position has no native equivalent.
    expect(
      unsupported.some(
        (entry) => entry.kind === 'jdoc-modules' && entry.detail === 'modules:debug',
      ),
    ).toBe(true)
    // The error.php position whose name is computed by PHP is unsupported by name.
    expect(
      unsupported.some(
        (entry) => entry.kind === 'jdoc-modules' && entry.reason?.includes('computed by PHP'),
      ),
    ).toBe(true)
  })

  it('approximates mapped module positions and the component outlet, with reasons', () => {
    const approximated = result.report.filter((entry) => entry.outcome === 'approximated')
    const modulePositions = approximated
      .filter((entry) => entry.kind === 'jdoc-modules')
      .map((entry) => entry.detail)
    expect(modulePositions).toContain('modules:menu')
    expect(modulePositions).toContain('modules:footer')
    expect(modulePositions).toContain('modules:sidebar-left')
    expect(approximated.some((entry) => entry.kind === 'jdoc-component')).toBe(true)
    for (const entry of approximated) expect(entry.reason).toBeTruthy()
  })

  it('converts the manifest metadata as the one fully converted construct', () => {
    const converted = result.report.filter((entry) => entry.outcome === 'converted')
    expect(converted).toHaveLength(1)
    expect(converted[0].kind).toBe('template-metadata')
    expect(converted[0].file).toBe('templateDetails.xml')
  })
})

describe('convertCassiopeiaTemplate — blocks', () => {
  it('converts the real template to zero blocks: Cassiopeia has no literal static text', () => {
    // Every visible string in the real layouts comes from PHP (Text::_,
    // template params, the site name) or a jdoc module — the static HTML
    // is purely structural. Inventing blocks from attribute debris would
    // be fake conversion; the regions are accounted as approximated
    // structural markup instead.
    expect(result.blocks).toHaveLength(0)
    const structural = result.report.filter(
      (entry) => entry.kind === 'static-html' && entry.reason?.includes('Structural markup only'),
    )
    expect(structural.length).toBeGreaterThan(50)
  })

  it('converts genuine static text regions into rich-content blocks (synthetic package)', () => {
    const synthetic = convertCassiopeiaTemplate({
      'templateDetails.xml':
        '<extension type="template" client="site"><name>synthetic</name><version>1.0</version><positions><position>menu</position></positions></extension>',
      'index.php':
        '<html><body><header><jdoc:include type="modules" name="menu" style="none" /></header><main><h1>Welcome</h1><p>Hello static world</p><jdoc:include type="component" /></main></body></html>',
    })
    const bodies = synthetic.blocks.map((block) => block.props.body)
    expect(bodies).toContain('Welcome Hello static world')
    for (const block of synthetic.blocks) expect(block.component).toBe('publisher.rich-content')
    expect(
      synthetic.coverage.converted +
        synthetic.coverage.approximated +
        synthetic.coverage.unsupported,
    ).toBe(synthetic.coverage.total)
  })

  it('emits only well-formed native rich-content blocks, all accounted', () => {
    const targeted = new Set(result.report.flatMap((entry) => entry.targetIds))
    for (const block of result.blocks) {
      expect(block.component).toBe('publisher.rich-content')
      expect(block.componentVersion).toBe(1)
      expect(typeof block.props.body).toBe('string')
      expect((block.props.body as string).length).toBeGreaterThan(0)
      expect(targeted.has(block.id)).toBe(true)
    }
    expect(result.blocks.map((block) => block.id).sort()).toEqual([...targeted].sort())
  })

  it('is deterministic for the same package', () => {
    const again = convertCassiopeiaTemplate(files)
    expect(again.coverage).toEqual(result.coverage)
    expect(again.blocks).toEqual(result.blocks)
    expect(again.positionMap).toEqual(result.positionMap)
  })
})
