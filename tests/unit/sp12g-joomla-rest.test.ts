import { describe, expect, it } from 'vitest'
import fixture from '../fixtures/joomla-rest/snapshot.json'
import { parseJoomlaRestSnapshot } from '@/modules/portability/legacy-migration/joomla-rest'
import { inspectLegacySite } from '@/modules/portability/legacy-migration/pipeline'

const source = JSON.stringify(fixture)
const changed = (mutate: (input: typeof fixture) => void) => {
  const input = structuredClone(fixture)
  mutate(input)
  return JSON.stringify(input)
}
describe('Joomla local JSON:API snapshot', () => {
  it('preserves public articles and category/tag/media references, excludes restricted, draft and future content', () => {
    const result = parseJoomlaRestSnapshot(source)
    expect(result.sourceFormat).toBe('joomla-rest-snapshot')
    expect(result.items.map((i) => i.id)).toEqual(['10', '11'])
    expect(result.items[0]).toMatchObject({
      categories: ['local'],
      tags: ['joomla-tag'],
      featuredMediaId: '101',
    })
    expect(result.categories.find((c) => c.id === '3')?.parentSlug).toBe('news')
    expect(result.media.map((m) => m.id)).toEqual(['101'])
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|private-secret|private-image/)
    expect(result.items[1].unsupported[0].kind).toBe('script')
    expect(inspectLegacySite({ wxr: source })).toMatchObject({
      valid: true,
      summary: { posts: 2, pages: 0, media: 1 },
    })
  })
  it('refuses incomplete pagination, duplicate IDs, foreign routes and category cycles', () => {
    for (const value of [
      changed((d) => {
        d.collections.articles.pop()
      }),
      changed((d) => {
        d.collections.articles[0].next = 'https://off-origin.example.test/'
      }),
      changed((d) => {
        d.collections.articles[1].data[0].id = '10'
      }),
      changed((d) => {
        d.anonymousArticleRoutes['10'] = 'https://off-origin.example.test/'
      }),
      changed((d) => {
        d.collections.categories[0].data[0].attributes.parent_id = 3
      }),
      changed((d) => {
        d.collections.articles[0].data[0].relationships.tags.data = [{ type: 'tags', id: '999' }]
      }),
      changed((d) => {
        d.mediaInventory[0].sourceUrl = 'https://off-origin.example.test/image.png'
      }),
      changed((d) => {
        d.sourceVersion = '3.9.0'
      }),
      ' '.repeat(1_048_577),
    ])
      expect(() => parseJoomlaRestSnapshot(value)).toThrow()
  })
  it('requires explicit anonymous route and viewing-level evidence', () => {
    const result = parseJoomlaRestSnapshot(
      changed((d) => {
        delete (d.anonymousArticleRoutes as Partial<typeof d.anonymousArticleRoutes>)['10']
      }),
    )
    expect(result.items.map((i) => i.id)).toEqual(['11'])
    expect(result.media).toEqual([])
    expect(() =>
      parseJoomlaRestSnapshot(
        changed((d) => {
          d.anonymousViewLevelIds = []
        }),
      ),
    ).toThrow()
  })
})
