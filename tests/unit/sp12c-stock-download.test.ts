import { describe, expect, it, vi } from 'vitest'
import {
  fetchStockMediaBytes,
  prepareStockAcquisition,
} from '../../src/modules/media/stock-media-download'
import { normalizeStockCandidate } from '../../src/modules/media/stock-media-contract'
import type { StockMediaTransport } from '../../src/modules/media/stock-media-transport'

const candidate = normalizeStockCandidate('pexels', 'image', {
  id: 123,
  url: 'https://www.pexels.com/photo/fixture-123/',
  photographer: 'Fixture artist',
  src: {
    large: 'https://images.pexels.com/photos/fixture.jpg',
    medium: 'https://images.pexels.com/photos/preview.jpg',
  },
})!
const video = normalizeStockCandidate('pexels', 'video', {
  id: 124,
  url: 'https://www.pexels.com/video/fixture-124/',
  user: { name: 'Fixture artist' },
  video_files: [{ file_type: 'video/mp4', link: 'https://videos.pexels.com/fixture.mp4' }],
  image: 'https://images.pexels.com/photos/preview.jpg',
})!
const png = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1,
  0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 10, 0x49, 0x44, 0x41, 0x54, 0x78,
  0x9c, 0x63, 0, 1, 0, 0, 5, 0, 1, 0x0d, 0x0a, 0x2d, 0xb4, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
])
const transport = (
  fetcher: typeof fetch,
): Extract<StockMediaTransport, { fetcher: typeof fetch }> => ({
  keySecret: 'fixture-signing-key-at-least-thirty-two-bytes',
  fetcher,
  resolve: async () => [{ address: '93.184.216.34' }],
})
const response = (
  bytes: Uint8Array = png,
  contentType = 'image/png',
  headers: Record<string, string> = {},
) => new Response(new Uint8Array(bytes), { headers: { 'content-type': contentType, ...headers } })
describe('selected stock download (synthetic transport only)', () => {
  it('uses exact selected CDN URL, never authenticates to CDN, and returns sniffed bytes', async () => {
    const fetcher = vi.fn(async (url: URL | string, init?: RequestInit) => {
      expect(String(url)).toBe(candidate.directUrl)
      expect(new Headers(init?.headers).has('Authorization')).toBe(false)
      expect(init?.redirect).toBe('manual')
      return response()
    })
    const result = await fetchStockMediaBytes(candidate, 1024, transport(fetcher as typeof fetch))
    expect(result.bytes).toEqual(Buffer.from(png))
    expect(result).toMatchObject({
      mimeType: 'image/png',
      extension: 'png',
      checksum: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('rejects foreign CDN, private DNS and redirects before following them', async () => {
    const fetcher = vi.fn(async () => response())
    await expect(
      fetchStockMediaBytes(
        { ...candidate, directUrl: 'https://not-allowed.example.test/file.png' },
        1024,
        transport(fetcher as typeof fetch),
      ),
    ).rejects.toMatchObject({ status: 409 })
    await expect(
      fetchStockMediaBytes(candidate, 1024, {
        ...transport(fetcher as typeof fetch),
        resolve: async () => [{ address: '127.0.0.1' }],
      }),
    ).rejects.toMatchObject({ status: 502 })
    expect(fetcher).not.toHaveBeenCalled()
    const redirect = vi.fn(
      async () => new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/a' } }),
    )
    await expect(
      fetchStockMediaBytes(candidate, 1024, transport(redirect as typeof fetch)),
    ).rejects.toMatchObject({ status: 502 })
    expect(redirect).toHaveBeenCalledTimes(1)
  })
  it('checks actual streamed size, declared cap, allowed MIME and sniffed kind', async () => {
    await expect(
      fetchStockMediaBytes(
        candidate,
        32,
        transport(async () => response(png, 'image/png', { 'content-length': '100' })),
      ),
    ).rejects.toMatchObject({ status: 413 })
    await expect(
      fetchStockMediaBytes(
        candidate,
        32,
        transport(async () => response()),
      ),
    ).rejects.toMatchObject({ status: 413 })
    await expect(
      fetchStockMediaBytes(
        candidate,
        1024,
        transport(async () => response(png, 'text/html')),
      ),
    ).rejects.toMatchObject({ status: 415 })
    await expect(
      fetchStockMediaBytes(
        candidate,
        1024,
        transport(async () => response(png, 'image/jpeg')),
      ),
    ).rejects.toMatchObject({ status: 415 })
    await expect(
      fetchStockMediaBytes(
        video,
        1024,
        transport(async () => response(png, 'video/mp4')),
      ),
    ).rejects.toMatchObject({ status: 415 })
    const mp4 = Uint8Array.from([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0])
    expect(
      (
        await fetchStockMediaBytes(
          video,
          1024,
          transport(async () => response(mp4, 'video/mp4')),
        )
      ).mimeType,
    ).toBe('video/mp4')
  })
  it('resolves before and after bytes, never returns a receipt when authority changed', async () => {
    const resolved = {
      candidate,
      siteId: 'site-fixture',
      connectionId: 'conn-fixture',
      revision: 'reviewed',
    }
    const fetcher = vi.fn(async () => response())
    const authorize = vi.fn(async () => resolved)
    const prepared = await prepareStockAcquisition(
      authorize,
      1024,
      transport(fetcher as typeof fetch),
    )
    expect(authorize).toHaveBeenCalledTimes(2)
    expect(prepared.receipt).toMatchObject({
      siteId: resolved.siteId,
      connectionId: resolved.connectionId,
      providerId: candidate.providerId,
      retention: 'selected-local-use',
      redistribution: 'not-authorized',
    })
    expect(JSON.stringify(prepared.receipt)).not.toContain(candidate.directUrl)
    authorize
      .mockReset()
      .mockResolvedValueOnce(resolved)
      .mockRejectedValueOnce(Error('permission ended'))
    await expect(
      prepareStockAcquisition(authorize, 1024, transport(fetcher as typeof fetch)),
    ).rejects.toThrow('permission ended')
    authorize
      .mockReset()
      .mockResolvedValueOnce(resolved)
      .mockResolvedValueOnce({ ...resolved, revision: 'rotated' })
    await expect(
      prepareStockAcquisition(authorize, 1024, transport(fetcher as typeof fetch)),
    ).rejects.toMatchObject({ status: 409 })
    authorize.mockReset().mockRejectedValueOnce(Error('denied'))
    const priorCount = fetcher.mock.calls.length
    await expect(
      prepareStockAcquisition(authorize, 1024, transport(fetcher as typeof fetch)),
    ).rejects.toThrow('denied')
    expect(fetcher).toHaveBeenCalledTimes(priorCount)
  })
})
