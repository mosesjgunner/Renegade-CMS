import { describe, expect, it, vi } from 'vitest'

import {
  assertRecordSemanticPath,
  assertSemanticPathAvailable,
} from '../../src/modules/public/semantic-url-service'

/**
 * V1-PERF-02 characterization tests for the semantic-path assertion pair,
 * written before the R4 leaf extraction so the pure move is pinned by
 * behavior, not by inspection. The fake Payload answers `find` per
 * collection slug; no database is involved.
 */

type FakeDoc = { id?: unknown }

const fakePayload = (docsByCollection: Record<string, FakeDoc[]>) =>
  ({
    find: vi.fn(async ({ collection }: { collection: string }) => ({
      docs: docsByCollection[collection] ?? [],
    })),
  }) as never

const baseInput = {
  collection: 'content',
  id: 'doc-1',
  siteId: 'site-1',
  path: '/articles/hello',
}

describe('assertSemanticPathAvailable (characterization)', () => {
  it('passes when no collection, layout, redirect or form owns the path', async () => {
    await expect(
      assertSemanticPathAvailable({ payload: fakePayload({}), ...baseInput }),
    ).resolves.toBeUndefined()
  })

  it('rejects when another record in a checked collection owns the path', async () => {
    const payload = fakePayload({ events: [{ id: 'other-9' }] })
    await expect(assertSemanticPathAvailable({ payload, ...baseInput })).rejects.toThrow(
      'The path /articles/hello is already used by events.',
    )
  })

  it('ignores a collision with the record itself', async () => {
    const payload = fakePayload({ content: [{ id: 'doc-1' }] })
    await expect(assertSemanticPathAvailable({ payload, ...baseInput })).resolves.toBeUndefined()
  })

  it('rejects when a page layout owns the path', async () => {
    const payload = fakePayload({ 'page-layouts': [{ id: 'layout-1' }] })
    await expect(assertSemanticPathAvailable({ payload, ...baseInput })).rejects.toThrow(
      'The path /articles/hello is already used by a page layout.',
    )
  })

  it('requires a site', async () => {
    await expect(
      assertSemanticPathAvailable({ payload: fakePayload({}), ...baseInput, siteId: '' }),
    ).rejects.toThrow('A site is required before assigning a public path.')
  })
})

describe('assertRecordSemanticPath (characterization)', () => {
  it('is a no-op when the record has no site or no canonical path', async () => {
    const payload = fakePayload({ events: [{ id: 'other-9' }] })
    await expect(
      assertRecordSemanticPath({ payload, collection: 'content', data: {}, originalDoc: null }),
    ).resolves.toBeUndefined()
    await expect(
      assertRecordSemanticPath({
        payload,
        collection: 'content',
        data: { site: 'site-1' },
        originalDoc: null,
      }),
    ).resolves.toBeUndefined()
  })

  it('delegates to the availability assertion with the record site and path', async () => {
    const payload = fakePayload({ events: [{ id: 'other-9' }] })
    await expect(
      assertRecordSemanticPath({
        payload,
        collection: 'content',
        data: { site: { id: 'site-1' }, canonicalPath: '/articles/hello' },
        originalDoc: { id: 'doc-1' },
      }),
    ).rejects.toThrow('The path /articles/hello is already used by events.')
  })
})
