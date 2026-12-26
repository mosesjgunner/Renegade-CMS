import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { inspectThemeReferences } from '@/modules/packages/theme-references'

const fixture = readFileSync(
  'tests/fixtures/theme-references/wordpress-directory-synthetic.json',
  'utf8',
)
describe('local theme directory references', () => {
  it('normalizes the metadata without trusting download, preview, license or entitlement claims', () => {
    const result = inspectThemeReferences(fixture, 'editorial')
    expect(result).toMatchObject({
      matched: 1,
      inspected: 4,
      omitted: 2,
      liveDiscovery: 'disabled',
    })
    expect(result.references).toEqual([
      {
        provider: 'wordpress.org',
        provenance: 'unverified-local-directory-json',
        slug: 'synthetic-editorial',
        title: 'Synthetic editorial theme',
        versionClaim: '2.0',
        authorClaim: 'Synthetic author',
        licenseClaim: 'GPL-2.0-or-later',
        pageUrl: 'https://wordpress.org/themes/synthetic-editorial/',
        preview: 'local-placeholder',
        compatibility: 'unknown',
        rights: 'not-verified',
        entitlement: 'not-verified',
        acquisition: 'reference-only',
      },
    ])
    expect(JSON.stringify(result)).not.toMatch(/untrusted|must-not-leak|127\.0\.0\.1|download_link/)
  })
  it('rejects malformed and oversized input and hostile query', () => {
    expect(() => inspectThemeReferences('{}', '')).toThrow()
    expect(() => inspectThemeReferences('{', '')).toThrow()
    expect(() => inspectThemeReferences(' '.repeat(1_048_577), '')).toThrow()
    expect(() =>
      inspectThemeReferences(JSON.stringify({ themes: Array(101).fill(null) }), ''),
    ).toThrow()
    expect(() => inspectThemeReferences(fixture, 'x'.repeat(101))).toThrow()
    expect(() => inspectThemeReferences(fixture, 'bad\nquery')).toThrow()
  })
  it('filters and limits without guessing compatibility or licensing', () => {
    expect(inspectThemeReferences(fixture, 'missing').references).toEqual([])
    const all = inspectThemeReferences(fixture, '')
    expect(all.references[1]).toMatchObject({ licenseClaim: null, rights: 'not-verified' })
    const source = JSON.stringify({
      themes: Array.from({ length: 100 }, (_, index) => ({
        slug: 'sample-' + index,
        name: 'Sample',
      })),
    })
    expect(inspectThemeReferences(source, '').matched).toBe(100)
    expect(inspectThemeReferences(source, '').references).toHaveLength(30)
  })
})
