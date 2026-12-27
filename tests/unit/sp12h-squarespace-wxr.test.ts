import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseSquarespaceWxrSnapshot } from '@/modules/portability/legacy-migration/squarespace-wxr'

const fixture = () =>
  JSON.parse(readFileSync('tests/fixtures/squarespace-wxr/snapshot.json', 'utf8'))
const parse = (data = fixture()) => parseSquarespaceWxrSnapshot(JSON.stringify(data))
describe('reviewed Squarespace WXR snapshots', () => {
  it('loads and parses under native Node ESM with the release browser runner loader', () => {
    const result = execFileSync(
      process.execPath,
      [
        '--import=tsx',
        '--input-type=module',
        '-e',
        "import { readFileSync } from 'node:fs'; import { parseSquarespaceWxrSnapshot } from './src/modules/portability/legacy-migration/squarespace-wxr.ts'; process.stdout.write(JSON.stringify(parseSquarespaceWxrSnapshot(readFileSync('tests/fixtures/squarespace-wxr/snapshot.json', 'utf8')).items.map(item => item.id)))",
      ],
      { encoding: 'utf8', timeout: 15000 },
    )
    expect(JSON.parse(result)).toEqual(['1', '2'])
  })

  it('projects only public posts/pages and referenced terms/media, never identity or comment data', () => {
    const result = parse()
    expect(result.sourceFormat).toBe('squarespace-wxr-snapshot')
    expect(result.items.map((i) => i.id)).toEqual(['1', '2'])
    expect(result.items[0]).toMatchObject({
      slug: 'squarespace-article',
      authorLogin: '',
      featuredMediaId: '5',
      tags: ['news'],
    })
    expect(result.media).toHaveLength(1)
    expect(result.authors).toEqual([])
    expect(result.menus).toEqual([])
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|PROTECTED|private-secret/)
  })
  it('requires affirmative export authority, stable IDs and explicit publication dates', () => {
    const denied = fixture()
    denied.authorizedContentExport = false
    expect(() => parse(denied)).toThrow(/unauthorized/)
    const noId = fixture()
    noId.wxr = noId.wxr.replace('<wp:post_id>1</wp:post_id>', '')
    expect(() => parse(noId)).toThrow(/ambiguous/)
    const noDate = fixture()
    noDate.wxr = noDate.wxr.replace('<wp:post_date_gmt>2026-01-02 12:00:00</wp:post_date_gmt>', '')
    expect(() => parse(noDate)).toThrow(/ambiguous/)
  })
  it('excludes uncertain field receipts even when status appears published', () => {
    const input = fixture()
    input.anonymousItems['1'].publicFields = ['title']
    expect(parse(input).items.map((i) => i.id)).toEqual(['2'])
  })
  it('rejects duplicate or spoofed status and non-namespace fields', () => {
    const input = fixture()
    input.wxr = input.wxr.replace(
      '<wp:status>publish</wp:status>',
      '<wp:status>draft</wp:status><wp:status>publish</wp:status>',
    )
    expect(() => parse(input)).toThrow(/ambiguous/)
    const other = fixture()
    other.wxr = other.wxr.replace('<wp:status>publish</wp:status>', '<status>publish</status>')
    expect(() => parse(other)).toThrow(/ambiguous/)
  })
  it('excludes whitespace passwords and namespace-spoofed protection fields', () => {
    for (const field of [
      '<wp:post_password> </wp:post_password>',
      '<post_password>secret</post_password>',
    ]) {
      const input = fixture()
      input.wxr = input.wxr.replace('<wp:post_password></wp:post_password>', field)
      expect(parse(input).items.map((i) => i.id)).toEqual(['2'])
    }
  })
  it('does not interpret CDATA content as an item or status field', () => {
    const data = fixture()
    data.wxr = data.wxr.replace(
      '<p>PRIVATE_BODY_SECRET</p>',
      '<item><wp:post_id>9</wp:post_id><wp:status>publish</wp:status></item>',
    )
    expect(parse(data).items.map((i) => i.id)).toEqual(['1', '2'])
  })
  it('rejects malformed XML, DTDs, duplicate source identity and foreign origin', () => {
    for (const mutate of [
      (s: string) => '<!DOCTYPE rss [<!ENTITY bad SYSTEM "file:///etc/passwd">]>' + s,
      (s: string) => s.replace('</rss>', ''),
      (s: string) => s.replace('<wp:post_id>2</wp:post_id>', '<wp:post_id>1</wp:post_id>'),
      (s: string) =>
        s.replace(
          'https://squarespace.example.test</wp:base_site_url>',
          'https://other.example.test</wp:base_site_url>',
        ),
    ]) {
      const input = fixture()
      input.wxr = mutate(input.wxr)
      expect(() => parse(input)).toThrow()
    }
  })
  it('requires matching image rights and public route evidence', () => {
    const data = fixture()
    data.media['5'].rightsConfirmed = false
    expect(() => parse(data)).toThrow(/rights receipt/)
    const other = fixture()
    other.anonymousItems['1'].route = 'https://other.example.test/old/squarespace-article'
    expect(() => parse(other)).toThrow(/route/)
  })
})
