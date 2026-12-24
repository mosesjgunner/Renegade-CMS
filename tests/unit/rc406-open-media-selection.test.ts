import { describe, expect, it, vi } from 'vitest'

import { type OpenMediaResult } from '@/modules/media/open-media'
import {
  issueOpenMediaSelection,
  resolveOpenMediaSelection,
} from '@/modules/media/open-media-selection'

const context = { actorId: 'editor-1', siteId: 'site-1', secret: 'fixture-only-secret' }
const time = 1_800_000_000_000
const item: OpenMediaResult = {
  provider: 'openverse',
  providerId: 'item-1',
  title: 'Illustration',
  creator: 'Test artist',
  license: 'by 4.0',
  licenseUrl: 'https://example.test/license',
  sourcePageUrl: 'https://example.test/source',
  directUrl: 'https://example.test/image.png',
  thumbnailUrl: 'https://example.test/thumbnail.png',
}

describe('open media selections', () => {
  it.each(['openverse', 'wikimedia'] as const)(
    'refreshes the reviewed %s result',
    async (provider) => {
      const result = { ...item, provider }
      const query = { provider, query: 'illustration', page: 2 }
      const token = issueOpenMediaSelection(result, query, context, time)
      const search = vi.fn().mockResolvedValue({ provider, page: 2, results: [result] })
      await expect(resolveOpenMediaSelection(token, context, search, time)).resolves.toEqual(result)
      expect(search).toHaveBeenCalledExactlyOnceWith(query)
    },
  )

  it('requires a current selection for this actor and site before refreshing', async () => {
    const token = issueOpenMediaSelection(
      item,
      { provider: item.provider, query: 'art' },
      context,
      time,
    )
    const search = vi.fn()
    await expect(resolveOpenMediaSelection(undefined, context, search, time)).rejects.toMatchObject(
      { status: 409 },
    )
    await expect(
      resolveOpenMediaSelection(token, { ...context, siteId: 'site-2' }, search, time),
    ).rejects.toMatchObject({ status: 409 })
    await expect(
      resolveOpenMediaSelection(token, { ...context, actorId: 'editor-2' }, search, time),
    ).rejects.toMatchObject({ status: 409 })
    await expect(
      resolveOpenMediaSelection(token, context, search, time + 300_000),
    ).rejects.toMatchObject({ status: 409 })
    expect(search).not.toHaveBeenCalled()
  })

  it('asks for review when current rights differ from the search result', async () => {
    const token = issueOpenMediaSelection(
      item,
      { provider: item.provider, query: 'art' },
      context,
      time,
    )
    const search = vi.fn().mockResolvedValue({
      provider: item.provider,
      page: 1,
      results: [{ ...item, license: 'by-nc 4.0' }],
    })
    await expect(resolveOpenMediaSelection(token, context, search, time)).rejects.toThrow(
      'The source changed.',
    )
  })
})

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  permission: vi.fn(),
  search: vi.fn(),
  importItem: vi.fn(),
}))

vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('payload', () => ({
  getPayload: async () => ({ auth: mocks.auth }),
}))
vi.mock('@/modules/core/config', () => ({
  loadConfig: () => ({ payloadSecret: 'route-test-secret' }),
}))
vi.mock('@/modules/public/registered-collections', () => ({
  isRegisteredCollection: () => true,
}))
vi.mock('@/modules/media/workflow', () => ({
  assertMediaPermission: mocks.permission,
  getScopedMediaAssetDetail: async () => ({ id: 12, title: 'Illustration' }),
  MediaWorkflowError: class extends Error {
    constructor(
      message: string,
      readonly status: number,
    ) {
      super(message)
    }
  },
}))
vi.mock('@/modules/media/open-media', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/modules/media/open-media')>()),
  searchOpenMedia: mocks.search,
  importOpenMedia: mocks.importItem,
}))

describe('open library route', () => {
  it.each(['pexels', 'pixabay', 'unsplash', '', 'unrecognized'])(
    'refuses an unavailable or invalid provider (%s) without searching another source',
    async (provider) => {
      const { GET } = await import('@/app/(frontend)/api/media/open-library/route')
      mocks.auth.mockResolvedValue({ user: { id: 'editor-1' } })
      mocks.permission.mockResolvedValue(undefined)
      mocks.search.mockClear()
      mocks.search.mockResolvedValue({ provider: 'openverse', page: 1, results: [item] })
      const params = new URLSearchParams({ siteId: 'site-1', q: 'art', provider })
      const response = await GET(
        new Request(`https://example.test/api/media/open-library?${params}`),
      )
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: 'Unknown open-media provider.' })
      expect(mocks.search).not.toHaveBeenCalled()
    },
  )

  it('uses the server copy and checks edit permission before the refresh', async () => {
    const { GET, POST } = await import('@/app/(frontend)/api/media/open-library/route')
    mocks.auth.mockResolvedValue({ user: { id: 'editor-1' } })
    mocks.permission.mockResolvedValue(undefined)
    mocks.search.mockResolvedValue({
      provider: 'openverse',
      page: 1,
      results: [item, { ...item, providerId: 'item-2', license: 'by-nc 4.0' }],
    })
    mocks.importItem.mockResolvedValue({ id: 12 })
    const url = 'https://example.test/api/media/open-library'
    const searchReply = await GET(new Request(url + '?siteId=site-1&q=art'))
    expect(searchReply.status).toBe(200)
    expect(searchReply.headers.get('Cache-Control')).toBe('private, no-store')
    const { results } = await searchReply.json()
    expect(results[0]).not.toHaveProperty('directUrl')
    expect(results[1]).toMatchObject({
      selection: null,
      importUnavailable: expect.stringContaining('noncommercial use only'),
    })
    const post = () =>
      POST(
        new Request(url, {
          method: 'POST',
          body: JSON.stringify({ siteId: 'site-1', selection: results[0].selection }),
        }),
      )
    mocks.search.mockClear()
    const { MediaWorkflowError } = await import('@/modules/media/workflow')
    mocks.permission.mockRejectedValueOnce(new MediaWorkflowError('Denied', 403))
    expect((await post()).status).toBe(403)
    expect(mocks.search).not.toHaveBeenCalled()
    expect(mocks.importItem).not.toHaveBeenCalled()
    expect((await post()).status).toBe(201)
    expect(mocks.importItem).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ result: item, scope: { kind: 'site', siteId: 'site-1' } }),
    )
  })
})
