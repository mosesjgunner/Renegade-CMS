import { describe, it, expect } from 'vitest'
import { AppSpecSchema } from '@/modules/app-builder/contracts'
import fixture from '../fixtures/app-pro-v1/reader-a.json'
import {
  safeReaderPath,
  projectSafeReaderBlocks,
  ReaderArticleSchema,
  ReaderCache,
} from '@/modules/app-builder/reader-contract'

const app = AppSpecSchema.parse(fixture)
const scope = { siteId: app.siteId, appId: app.appId, origin: app.origin, revision: app.revision }
const article = ReaderArticleSchema.parse({
  ...scope,
  kind: 'published-article',
  visibility: 'public',
  resourceId: 'article-1',
  path: '/articles/one',
  title: 'One',
  summary: 'Published only',
  publishedRevision: 'revision-1',
  blocks: [{ kind: 'paragraph', text: 'Published body' }],
  truncated: false,
})
describe('APP-04 portable reader contract', () => {
  it('accepts only exact site-relative links or canonical HTTPS origin, rejects params and encoded traversal', () => {
    expect(safeReaderPath(app.origin, '/articles/one')).toBe('/articles/one')
    expect(safeReaderPath(app.origin, app.origin + '/articles/one')).toBe('/articles/one')
    for (const url of [
      '//evil.test/a',
      'https://evil.test/articles/one',
      '/articles/%2e%2e/admin',
      '/articles/one?preview=true',
      '/articles/one#hash',
      '/articles/a%2fb',
      '/articles/../admin',
      '/admin',
      'http://reader.example.test/articles/one',
      'javascript:alert(1)',
      '/articles/a\\b',
    ])
      expect(safeReaderPath(app.origin, url)).toBeNull()
  })
  it('renders typed text only, never scripts or unknown block descendants', () => {
    const blocks = projectSafeReaderBlocks({
      root: {
        type: 'root',
        children: [
          { type: 'heading', tag: 'h2', children: [{ type: 'text', text: 'Safe heading' }] },
          {
            type: 'paragraph',
            children: [
              { type: 'text', text: 'Literal <script>alert(1)</script>' },
              {
                type: 'link',
                url: 'javascript:alert(1)',
                children: [{ type: 'text', text: ' labelled text' }],
              },
            ],
          },
          {
            type: 'embed',
            html: '<iframe>',
            children: [{ type: 'text', text: 'do not leak hidden text' }],
          },
        ],
      },
    })
    expect(blocks.blocks).toEqual([
      { kind: 'heading', text: 'Safe heading' },
      { kind: 'paragraph', text: 'Literal <script>alert(1)</script> labelled text' },
      { kind: 'fallback', text: 'Open this item on the website to view unsupported content.' },
    ])
    expect(JSON.stringify(blocks)).not.toContain('javascript:')
    expect(JSON.stringify(blocks)).not.toContain('hidden text')
  })
  it('stores opt-in public saved items only, isolates site/app and deletes after reconnect tombstone', () => {
    const cache = new ReaderCache(scope, 2, 4096)
    expect(cache.read('article-1', false)).toBeNull()
    expect(cache.save(article, 'etag1', false, 100)).toBe(false)
    expect(cache.save(article, 'etag1', true, 100)).toBe(true)
    expect(cache.read('article-1', false)).toMatchObject({
      stale: true,
      savedAt: 100,
      etag: 'etag1',
    })
    expect(cache.save({ ...article, siteId: 'foreign' }, 'x', true, 100)).toBe(false)
    expect(cache.save({ ...article, visibility: 'private' }, 'x', true, 100)).toBe(false)
    expect(cache.reconcile('article-1', { status: 304, etag: 'etag1' }, 200)).toBe(true)
    expect(cache.read('article-1', true)).toMatchObject({ stale: false, checkedAt: 200 })
    expect(cache.reconcile('article-1', { status: 404 }, 300)).toBe(false)
    expect(cache.read('article-1', false)).toBeNull()
  })
})
