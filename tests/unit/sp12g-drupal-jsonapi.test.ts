import { describe, expect, it } from 'vitest'
import fixture from '../fixtures/drupal-jsonapi/snapshot.json'
import { parseDrupalJsonApiSnapshot } from '@/modules/portability/legacy-migration/drupal-jsonapi'
import { inspectLegacySite } from '@/modules/portability/legacy-migration/pipeline'
const source = JSON.stringify(fixture)
const changed = (mutate: (input: typeof fixture) => void) => {
  const input = structuredClone(fixture)
  mutate(input)
  return JSON.stringify(input)
}
describe('Drupal local JSON:API snapshots', () => {
  it('retains UUIDs, public article/page, alias, tag and file; incomplete short page may have a next link', () => {
    const result = parseDrupalJsonApiSnapshot(source)
    expect(result.sourceFormat).toBe('drupal-jsonapi-snapshot')
    expect(result.items.map((n) => [n.id, n.postType])).toEqual([
      ['00000000-0000-4000-8000-000000000001', 'post'],
      ['00000000-0000-4000-8000-000000000002', 'page'],
    ])
    expect(result.items[0]).toMatchObject({
      originalUrl: 'https://drupal.example.test/news/drupal-article',
      tags: ['tag-00000000-0000-4000-8000-000000000005'],
      featuredMediaId: '00000000-0000-4000-8000-000000000006',
    })
    expect(result.media[0].altText).toBe('Drupal fixture image')
    expect((result.sourceWarnings ?? []).join(' ')).toContain('recipe: 10')
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|PROTECTED|private-secret/)
    expect(inspectLegacySite({ wxr: source })).toMatchObject({
      valid: true,
      summary: { posts: 1, pages: 1, media: 1 },
    })
  })
  it('resolves the typed media image relationship through its public file', () => {
    const input = JSON.parse(source)
    const node = input.collections.article[0].data[0]
    const file = node.relationships.field_image.data
    const imageId = '00000000-0000-4000-8000-000000000007'
    delete node.relationships.field_image
    node.relationships.field_media_image = { data: { type: 'media--image', id: imageId } }
    input.collections.article[0].included.push({
      type: 'media--image',
      id: imageId,
      attributes: { status: true },
      relationships: { field_media_image: { data: file } },
    })
    expect(parseDrupalJsonApiSnapshot(JSON.stringify(input)).media[0].altText).toBe(
      'Drupal fixture image',
    )
    input.collections.article[0].included[2].attributes.status = false
    expect(() => parseDrupalJsonApiSnapshot(JSON.stringify(input))).toThrow(
      'Unavailable Drupal image media',
    )
  })
  it('rejects incomplete pages, foreign URLs, unresolved links, nonpublic files and unsupported input', () => {
    for (const input of [
      changed((d) => d.collections.article.pop()),
      changed(
        (d) =>
          (d.collections.article[0].links.next!.href =
            'https://other.example.test/jsonapi/node/article?page%5Boffset%5D=2&page%5Blimit%5D=2'),
      ),
      changed((d) => d.collections.article[0].included.pop()),
      changed(
        (d) =>
          (d.collections.article[0].included[1].attributes.uri!.value =
            'private://drupal-image.png'),
      ),
      changed(
        (d) => (d.mediaInventory['00000000-0000-4000-8000-000000000006'].anonymousRead = false),
      ),
      changed(
        (d) =>
          (d.anonymousNodeRoutes['00000000-0000-4000-8000-000000000001'] =
            'https://other.example.test/news/drupal-article'),
      ),
      changed((d) => (d.sourceVersion = '7.0.0')),
      ' '.repeat(1_048_577),
    ])
      expect(() => parseDrupalJsonApiSnapshot(input)).toThrow()
  })
  it('excludes published nodes missing public evidence and their included resources', () => {
    const result = parseDrupalJsonApiSnapshot(
      changed((d) =>
        Reflect.deleteProperty(d.anonymousNodeRoutes, '00000000-0000-4000-8000-000000000001'),
      ),
    )
    expect(result.items).toHaveLength(1)
    expect(result.tags).toEqual([])
    expect(result.media).toEqual([])
  })
})
