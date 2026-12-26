import { describe, expect, it } from 'vitest'
import fixture from '../fixtures/wix-data/snapshot.json'
import { parseWixDataSnapshot } from '@/modules/portability/legacy-migration/wix-data'
import { inspectLegacySite } from '@/modules/portability/legacy-migration/pipeline'
const source = JSON.stringify(fixture)
const change = (fn: (x: any) => void) => {
  const d = JSON.parse(source)
  fn(d)
  return JSON.stringify(d)
}
const post = fixture.captures.News.pages[0].response.dataItems[0].id
const tag = fixture.captures.Topics.pages[0].response.dataItems[0].id
describe('Wix CMS local Data v2 snapshots', () => {
  it('maps only public native content, primary source locale, exact reference receipts and reviewed local image', () => {
    const r = parseWixDataSnapshot(source)
    expect(r.items.map((i) => [i.slug, i.postType])).toEqual([
      ['wix-article', 'post'],
      ['wix-page', 'page'],
    ])
    expect(r.items[0].id).toBe('News:' + post)
    expect(r.items[0].tags).toEqual([r.tags[0].slug])
    expect(r.tags[0].id).toBe('Topics:' + tag)
    expect(r.media[0].altText).toBe('Wix fixture image')
    expect(r.site.language).toBe('en-US')
    expect(JSON.stringify(r)).not.toMatch(/PRIVATE|PROTECTED|private-secret/)
    expect(inspectLegacySite({ wxr: source })).toMatchObject({
      valid: true,
      summary: { posts: 1, pages: 1, media: 1 },
    })
  })
  it('refuses changed collection/site/schema, private fields, partial queries and unresolved references', () => {
    for (const v of [
      change((d) => (d.authorizedContentExport = false)),
      change((d) => (d.captures.News.schema.siteId = 'other')),
      change((d) => (d.captures.News.schema.response.collection.collectionType = 'WIX_APP')),
      change((d) => (d.captures.News.schema.response.collection.permissions.read = 'SITE_MEMBER')),
      change((d) => d.captures.News.schema.response.collection.plugins.push({ type: 'CATALOG' })),
      change(
        (d) =>
          (d.captures.News.schema.response.collection.fields[2].condition = {
            permission: 'RESTRICTED',
          }),
      ),
      change((d) => (d.captures.News.schema.response.collection.fields[2].type = 'TEXT')),
      change((d) => d.captures.News.pages.pop()),
      change((d) => (d.captures.News.pages[0].requestUrl = 'https://other.example.test/query')),
      change(
        (d) => (d.captures.News.pages[0].request.publishPluginOptions.includeDraftItems = true),
      ),
      change((d) => (d.captures.News.pages[0].response.pagingMetadata.tooManyToCount = true)),
      change((d) => (d.captures.News.pages[0].request.query.filter = {})),
      change((d) => d.captures.News.pages[0].request.query.fields.push('_owner')),
      change((d) => (d.captures.News.references[post][0].response.pagingMetadata.total = 2)),
      change(
        (d) =>
          (d.captures.News.references[post][0].response.results[0].unresolvedReference = {
            referencedItemId: tag,
            unauthorized: true,
          }),
      ),
      change((d) => (d.captures.News.references[post][0].request.referringItemId = 'other')),
      change((d) => (d.captures.Topics.anonymousItems = {})),
      change((d) => (Object.values<any>(d.mediaInventory)[0].rightsConfirmed = false)),
      ' '.repeat(1048577),
    ])
      expect(() => parseWixDataSnapshot(v)).toThrow()
  })
  it('excludes records whose mapped fields lack anonymous evidence, including their images and references', () => {
    const r = parseWixDataSnapshot(
      change((d) => (d.captures.News.anonymousItems[post].publicFields = ['title', 'slug'])),
    )
    expect(r.items.map((i) => i.slug)).toEqual(['wix-page'])
    expect(r.tags).toEqual([])
    expect(r.media).toEqual([])
  })
})
