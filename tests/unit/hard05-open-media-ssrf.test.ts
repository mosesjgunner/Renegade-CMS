import { describe, expect, it, vi } from 'vitest'

import { fetchOpenMediaBytes, type OpenMediaFetch } from '../../src/modules/media/open-media'

/**
 * HARD-05 / F-2 (P3): fetchOpenMediaBytes used to download the
 * provider-supplied result URL with a raw fetch and manual redirect
 * following — no destination validation at any hop, so a poisoned
 * provider result (or a redirect from a benign host) could make the
 * server issue GETs to loopback / link-local / cloud-metadata
 * addresses. The download now goes through safeFetch
 * (core/external-boundary): DNS is resolved and every resolved
 * address checked before the request, and each redirect hop is
 * re-validated.
 *
 * Against the old implementation every test below succeeds in
 * downloading (the stub serves image bytes for any URL), so each one
 * fails pre-fix.
 */

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
const imageResponse = () =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'image/png' }),
    json: async () => ({}),
    body: null,
    arrayBuffer: async () => png.buffer as ArrayBuffer,
  }) as unknown as Response

const publicResolve = async () => [{ address: '93.184.216.34' }]

describe('HARD-05 F-2 open-media download SSRF boundary', () => {
  it('refuses a result URL pointing at the cloud metadata address before any fetch', async () => {
    const fetchImpl = vi.fn(async () => imageResponse()) as unknown as OpenMediaFetch
    await expect(
      fetchOpenMediaBytes('https://169.254.169.254/latest/meta-data', {
        fetchImpl,
        resolve: publicResolve,
      }),
    ).rejects.toThrow(/private destination/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses a loopback result URL before any fetch', async () => {
    const fetchImpl = vi.fn(async () => imageResponse()) as unknown as OpenMediaFetch
    await expect(
      fetchOpenMediaBytes('http://127.0.0.1:8080/admin', {
        fetchImpl,
        resolve: publicResolve,
      }),
    ).rejects.toThrow(/private destination/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses a public hostname that resolves to a private address (DNS rebinding)', async () => {
    const fetchImpl = vi.fn(async () => imageResponse()) as unknown as OpenMediaFetch
    await expect(
      fetchOpenMediaBytes('https://images.example.test/pic.png', {
        fetchImpl,
        resolve: async () => [{ address: '10.0.0.5' }],
      }),
    ).rejects.toThrow(/private destination/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses a redirect hop to a private destination and never fetches it', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('redirect-me')) {
        return {
          ok: false,
          status: 302,
          headers: new Headers({ location: 'https://169.254.169.254/latest/meta-data' }),
          json: async () => ({}),
          body: null,
          arrayBuffer: async () => new ArrayBuffer(0),
        } as unknown as Response
      }
      return imageResponse()
    }) as unknown as OpenMediaFetch
    await expect(
      fetchOpenMediaBytes('https://images.example.test/redirect-me', {
        fetchImpl,
        resolve: publicResolve,
      }),
    ).rejects.toThrow(/private destination/)
    // Only the initial (public) URL was fetched; the private redirect
    // target was refused during re-validation, before any request.
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})
