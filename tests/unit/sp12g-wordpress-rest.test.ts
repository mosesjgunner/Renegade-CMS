import { readFileSync } from 'node:fs'
import fixture from '../fixtures/wordpress-rest/snapshot.json'
import { describe, expect, it } from 'vitest'
import { parseWordpressRestSnapshot } from '@/modules/portability/legacy-migration/wordpress-rest'
import {
  dryRunPreflight,
  executeLegacyMigration,
  inspectLegacySite,
} from '@/modules/portability/legacy-migration/pipeline'
import { MemoryLegacyMigrationStore } from '@/modules/portability/legacy-migration/store'

const source = readFileSync('tests/fixtures/wordpress-rest/snapshot.json', 'utf8')
const pkg = { wxr: source }
const options = { targetSiteMode: 'new-isolated-site' as const, actorId: 'fixture' }
const changed = (mutate: (input: typeof fixture) => void) => {
  const input = JSON.parse(source)
  mutate(input)
  return JSON.stringify(input)
}
describe('SP-12G WordPress REST snapshot', () => {
  it('maps public records, terms, media references, and excludes nonpublic data', () => {
    const result = parseWordpressRestSnapshot(source)
    expect(result.items.map((i) => i.id)).toEqual(['1', '3'])
    expect(result.items[0]).toMatchObject({
      categories: ['rest-category'],
      tags: ['rest-tag'],
      featuredMediaId: '30',
    })
    expect(result.media.map((i) => i.id)).toEqual(['30'])
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|PROTECTED|private-secret/)
    expect(result.items[0].unsupported[0].kind).toBe('script')
    expect(inspectLegacySite(pkg)).toMatchObject({
      valid: true,
      summary: { posts: 1, pages: 1, media: 1 },
    })
  })
  it('rejects missing, repeated or foreign pagination and cyclic/missing relationships', () => {
    for (const input of [
      changed((d) => d.collections.posts.pop()),
      changed(
        (d) =>
          (d.collections.posts[0].next = 'https://other.example.test/wp-json/wp/v2/posts?page=2'),
      ),
      changed((d) => (d.collections.posts[1].records[0].id = 1)),
      changed((d) => (d.collections.categories[0].records[0].parent = 10)),
      changed((d) => (d.collections.pages[0].records[0].parent = 2)),
      changed((d) => Object.assign(d.collections.posts[0].records[0], { categories: [999] })),
      changed((d) => (d.collections.posts[0].records[0].link = 'https://other.example.test/path')),
      changed((d) => (d.collections.media[0].records[0].source_url = 'https://127.0.0.1/private')),
      changed((d) => (d.collections.pages[0].records[0].slug = 'rest-article')),
      ' '.repeat(1_048_577),
    ])
      expect(() => parseWordpressRestSnapshot(input)).toThrow()
  })
  it('normalizes 1,000 synthetic public records and 250 public media references across ten independent snapshots', () => {
    let posts = 0
    let media = 0
    for (let site = 1; site <= 10; site++) {
      const data = structuredClone(fixture)
      const origin = 'https://source-' + site + '.example.test'
      data.sourceOrigin = origin
      const prototype = fixture.collections.posts[0].records[0]
      data.collections.posts = [
        {
          page: 1,
          totalPages: 1,
          records: Array.from({ length: 100 }, (_, i) => ({
            ...prototype,
            id: i + 100,
            slug: 'post-' + i,
            link: origin + '/post-' + i,
            featured_media: i < 25 ? 1000 + i : 0,
          })),
        },
      ]
      data.collections.pages = [{ page: 1, totalPages: 1, records: [] }]
      data.collections.media = [
        {
          page: 1,
          totalPages: 1,
          records: Array.from({ length: 25 }, (_, i) => ({
            id: 1000 + i,
            status: 'inherit',
            post: 100 + i,
            source_url: origin + '/uploads/image-' + i + '.png',
            alt_text: 'Synthetic image',
          })),
        },
      ]
      const parsed = parseWordpressRestSnapshot(JSON.stringify(data))
      posts += parsed.items.length
      media += parsed.media.length
      expect(parsed.items[0].originalUrl).toBe(origin + '/post-0')
    }
    expect([posts, media]).toEqual([1000, 250])
  })
  it('preflights without writes, refuses unsafe modes, and returns identical completed replay', async () => {
    const store = new MemoryLegacyMigrationStore()
    const preflight = await dryRunPreflight(pkg, store, options)
    expect(preflight.sideBySide.every((i) => i.renegadeStatus === 'draft')).toBe(true)
    expect(store.content.size).toBe(0)
    expect(store.sites.size).toBe(0)
    await expect(
      executeLegacyMigration(pkg, store, { ...options, remoteMediaDownloadAllowed: true }),
    ).rejects.toThrow('local media')
    await expect(
      executeLegacyMigration(pkg, store, { ...options, targetSiteMode: 'existing-site' }),
    ).rejects.toThrow('new isolated site')
    const result = await executeLegacyMigration(pkg, store, options, preflight.runId)
    expect(result.stage).toBe('imported')
    expect([...store.content.values()].every((i) => i.status === 'draft')).toBe(true)
    expect(await executeLegacyMigration(pkg, store, options, preflight.runId)).toEqual(result)
    expect(store.content.size).toBe(2)
    await expect(
      executeLegacyMigration(pkg, store, { ...options, actorId: 'other' }, preflight.runId),
    ).rejects.toThrow('different operator')
  })
})
