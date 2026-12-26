import { describe, expect, it } from 'vitest'
import fixture from '../fixtures/framer-data/snapshot.json'
import { parseFramerDataSnapshot } from '@/modules/portability/legacy-migration/framer-data'
import { inspectLegacySite } from '@/modules/portability/legacy-migration/pipeline'
const source = JSON.stringify(fixture)
const change = (fn: (x: any) => void) => {
  const d = JSON.parse(source)
  fn(d)
  return JSON.stringify(d)
}
describe('Framer CMS local snapshots', () => {
  it('imports only reviewed public primary locale values and user-managed content', () => {
    const r = parseFramerDataSnapshot(source)
    expect(r.items.map((i) => [i.slug, i.postType])).toEqual([
      ['framer-article', 'post'],
      ['framer-page', 'page'],
    ])
    expect(r.items[0].id).toBe('News:article')
    expect(r.items[0].tags).toEqual([r.tags[0].slug])
    expect(r.tags[0].id).toBe('Topics:tag')
    expect(r.media[0].altText).toBe('Framer fixture image')
    expect(JSON.stringify(r)).not.toMatch(/PRIVATE|PROTECTED|private-secret/)
    expect(inspectLegacySite({ wxr: source })).toMatchObject({
      valid: true,
      summary: { posts: 1, pages: 1, media: 1 },
    })
  })
  it('refuses wrong project, methods, managed collections, incomplete capture, wrong types and private references', () => {
    for (const v of [
      change((d) => (d.authorizedContentExport = false)),
      change((d) => (d.projectInfo.response.id = 'other')),
      change((d) => (d.captures.News.items.projectId = 'other')),
      change((d) => (d.captures.News.fields.method = 'setFields')),
      change((d) => (d.collections.response[0].managedBy = 'anotherPlugin')),
      change((d) => d.captures.News.items.response.pop()),
      change((d) => (d.captures.News.fields.response[1].type = 'string')),
      change((d) => (d.captures.News.items.response[0].fieldData.body.type = 'string')),
      change(
        (d) =>
          (d.captures.News.anonymousItems.article.route =
            'https://other.example.test/news/framer-article'),
      ),
      change((d) => (d.captures.Topics.items.response[0].draft = true)),
      change((d) => (d.captures.Topics.anonymousItems = {})),
      change((d) => (d.captures.News.items.response[0].fieldData.tags.value = ['private'])),
      change((d) => (d.mediaInventory['asset-one'].rightsConfirmed = false)),
      change(
        (d) => (d.mediaInventory['asset-one'].sourceUrl = 'https://assets.example.test/other.png'),
      ),
      ' '.repeat(1048577),
    ])
      expect(() => parseFramerDataSnapshot(v)).toThrow()
  })
  it('excludes unknown or unreviewed fields even with draft false', () => {
    const r = parseFramerDataSnapshot(
      change((d) => (d.captures.News.anonymousItems.article.publicFields = ['title'])),
    )
    expect(r.items.map((i) => i.slug)).toEqual(['framer-page'])
    expect(r.tags).toEqual([])
    expect(r.media).toEqual([])
  })
})
