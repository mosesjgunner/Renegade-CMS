import { describe, expect, it } from 'vitest'
import fixture from '../fixtures/webflow-data/snapshot.json'
import { parseWebflowDataSnapshot } from '@/modules/portability/legacy-migration/webflow-data'
import { inspectLegacySite } from '@/modules/portability/legacy-migration/pipeline'
const source = JSON.stringify(fixture)
const change = (fn: (obj: any) => void) => {
  const copy = JSON.parse(source)
  fn(copy)
  return JSON.stringify(copy)
}
const [posts, pages, tags] = Object.keys(fixture.captures)
describe('Webflow Data v2 offline snapshot', () => {
  it('normalizes reviewed live mapped items, stable ID, public route, primary locale, references and images', () => {
    const r = parseWebflowDataSnapshot(source)
    expect(r.items.map((i) => [i.slug, i.postType])).toEqual([
      ['webflow-article', 'post'],
      ['webflow-page', 'page'],
    ])
    expect(r.items[0].id).toBe(
      posts +
        '-' +
        fixture.captures[posts as keyof typeof fixture.captures].pages[0].response.items[0].id,
    )
    expect(r.items[0].tags).toEqual([r.tags[0].slug])
    expect(r.items[0].originalUrl).toBe('https://webflow.example.test/news/webflow-article')
    expect(r.site.language).toBe('en-US')
    expect(r.media[0].altText).toBe('Webflow fixture image')
    expect(JSON.stringify(r)).not.toMatch(/PRIVATE|PROTECTED|private-secret/)
    expect(inspectLegacySite({ wxr: source })).toMatchObject({
      valid: true,
      summary: { posts: 1, pages: 1, media: 1 },
    })
  })
  it('refuses foreign site, partial pages, staging endpoint, changed schema, private refs or unreviewed rights', () => {
    for (const input of [
      change((d) => (d.authorizedContentExport = false)),
      change((d) => (d.apiVersion = 'v1')),
      change((d) => (d.collectionInventory.requestUrl += '?site=other')),
      change((d) => d.captures[posts].pages.pop()),
      change(
        (d) =>
          (d.captures[posts].pages[0].requestUrl = d.captures[posts].pages[0].requestUrl.replace(
            '/items/live',
            '/items',
          )),
      ),
      change(
        (d) =>
          (d.captures[posts].pages[0].requestUrl = d.captures[posts].pages[0].requestUrl.replace(
            'api.webflow.com',
            'other.example.test',
          )),
      ),
      change((d) => (d.captures[posts].schema.fields[2].type = 'Email')),
      change((d) => (d.captures[posts].mapping.reviewedPublicContent = false)),
      change((d) => (d.captures[tags].anonymousRoutes = {})),
      change(
        (d) =>
          (d.captures[posts].pages[0].response.items[0].cmsLocaleId = '000000000000000000000099'),
      ),
      change((d) => (Object.values<any>(d.mediaInventory)[0].rightsConfirmed = false)),
      change(
        (d) =>
          (d.captures[pages].anonymousRoutes = {
            [d.captures[pages].pages[0].response.items[0].id]:
              'https://other.example.test/webflow-page',
          }),
      ),
      ' '.repeat(1048577),
    ])
      expect(() => parseWebflowDataSnapshot(input)).toThrow()
  })
  it('does not import private or unmapped fields even if included in the source snapshot', () => {
    const r = parseWebflowDataSnapshot(
      change((d) => {
        d.captures[posts].anonymousRoutes = {}
      }),
    )
    expect(r.items).toHaveLength(1)
    expect(r.tags).toEqual([])
    expect(r.media).toEqual([])
  })
})
