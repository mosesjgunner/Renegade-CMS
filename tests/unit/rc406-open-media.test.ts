import { describe, expect, it, vi } from 'vitest'

import {
  fetchOpenMediaBytes,
  importOpenMedia,
  mapLicenseToType,
  normalizeOpenverseResult,
  normalizeWikimediaPage,
  OPEN_MEDIA_MAX_BYTES,
  searchOpenMedia,
  stripHtml,
  type OpenMediaFetch,
  type OpenMediaResult,
} from '../../src/modules/media/open-media'

/** Minimal fetch stub matching the service's narrow Response surface. */
const stubFetch = (
  handler: (url: string) => { status?: number; body?: unknown; headers?: Record<string, string> },
): OpenMediaFetch =>
  vi.fn(async (url: string) => {
    const { status = 200, body, headers = {} } = handler(url)
    const text = typeof body === 'string' ? body : JSON.stringify(body ?? {})
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({ 'content-type': 'application/json', ...headers }),
      json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
      body: null,
      arrayBuffer: async () => new TextEncoder().encode(text).buffer as ArrayBuffer,
    }
  }) as unknown as OpenMediaFetch

const openverseBody = {
  results: [
    {
      id: 'ov-1',
      title: 'Sunset over fields',
      creator: 'Jane Photographer',
      url: 'https://images.example.test/sunset.jpg',
      foreign_landing_url: 'https://www.flickr.example.test/photos/jane/1',
      license: 'by-sa',
      license_version: '4.0',
      license_url: 'https://creativecommons.org/licenses/by-sa/4.0/',
      thumbnail: 'https://images.example.test/sunset-thumb.jpg',
      width: 1600,
      height: 900,
      filetype: 'jpg',
    },
    {
      id: 'ov-2',
      title: 'Public domain cat',
      creator: 'Archive',
      url: 'https://images.example.test/cat.png',
      foreign_landing_url: 'https://commons.example.test/cat',
      license: 'cc0',
      license_version: '1.0',
      license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
      thumbnail: 'https://images.example.test/cat-thumb.png',
      width: 800,
      height: 600,
      filetype: 'png',
    },
  ],
}

const commonsBody = {
  query: {
    pages: [
      {
        pageid: 4242,
        title: 'File:Mountain lake.jpg',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/mountain-lake.jpg',
            thumburl: 'https://upload.wikimedia.org/thumb/mountain-lake.jpg',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Mountain_lake.jpg',
            width: 2000,
            height: 1000,
            mime: 'image/jpeg',
            extmetadata: {
              LicenseShortName: { value: 'CC BY-SA 4.0' },
              LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' },
              Artist: {
                value:
                  '<a rel="nofollow" class="external text" href="https://example.test">Hill Walker</a>',
              },
              ImageDescription: { value: 'A <b>lake</b> in the hills' },
            },
          },
        ],
      },
      {
        pageid: 5151,
        title: 'File:Dancing.gif',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/dancing.gif',
            thumburl: 'https://upload.wikimedia.org/thumb/dancing.gif',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Dancing.gif',
            width: 320,
            height: 240,
            mime: 'image/gif',
            extmetadata: {
              LicenseShortName: { value: 'Public domain' },
              LicenseUrl: { value: '' },
              Artist: { value: 'Anonymous' },
            },
          },
        ],
      },
      {
        pageid: 6161,
        title: 'File:Song.ogg',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/song.ogg',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Song.ogg',
            mime: 'audio/ogg',
            extmetadata: { LicenseShortName: { value: 'CC BY 4.0' } },
          },
        ],
      },
    ],
  },
}

describe('RC4-06 WS-7 open-media license mapping', () => {
  it('maps CC0 / public-domain signals to public-domain', () => {
    expect(mapLicenseToType('cc0')).toBe('public-domain')
    expect(mapLicenseToType('CC0 1.0')).toBe('public-domain')
    expect(mapLicenseToType('Public domain')).toBe('public-domain')
    expect(mapLicenseToType('pdm')).toBe('public-domain')
  })

  it('maps CC BY family signals to creative-commons', () => {
    expect(mapLicenseToType('by')).toBe('creative-commons')
    expect(mapLicenseToType('by-sa 4.0')).toBe('creative-commons')
    expect(mapLicenseToType('CC BY 4.0')).toBe('creative-commons')
    expect(mapLicenseToType('CC BY-SA 3.0')).toBe('creative-commons')
    expect(mapLicenseToType('CC BY-NC-ND 4.0')).toBe('creative-commons')
    expect(mapLicenseToType('Creative Commons Attribution 4.0')).toBe('creative-commons')
  })

  it('refuses non-free / unknown licenses', () => {
    expect(mapLicenseToType('GFDL')).toBeNull()
    expect(mapLicenseToType('All rights reserved')).toBeNull()
    expect(mapLicenseToType('')).toBeNull()
    expect(mapLicenseToType(undefined)).toBeNull()
    expect(mapLicenseToType('sampling+')).toBeNull()
  })
})

describe('RC4-06 WS-7 open-media normalization', () => {
  it('strips HTML from Commons credit text', () => {
    expect(stripHtml('<a href="https://x.test">Hill &amp; Walker</a>')).toBe('Hill & Walker')
    expect(stripHtml(undefined)).toBe('')
  })

  it('normalizes an Openverse result', () => {
    const result = normalizeOpenverseResult(openverseBody.results[0])
    expect(result).toMatchObject({
      provider: 'openverse',
      providerId: 'ov-1',
      title: 'Sunset over fields',
      creator: 'Jane Photographer',
      license: 'by-sa 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      sourcePageUrl: 'https://www.flickr.example.test/photos/jane/1',
      directUrl: 'https://images.example.test/sunset.jpg',
      mimeType: 'image/jpeg',
      width: 1600,
      height: 900,
    })
  })

  it('normalizes a Commons page from extmetadata with HTML-stripped credit', () => {
    const result = normalizeWikimediaPage(commonsBody.query.pages[0])
    expect(result).toMatchObject({
      provider: 'wikimedia',
      providerId: '4242',
      title: 'Mountain lake.jpg',
      creator: 'Hill Walker',
      license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
      sourcePageUrl: 'https://commons.wikimedia.org/wiki/File:Mountain_lake.jpg',
      directUrl: 'https://upload.wikimedia.org/mountain-lake.jpg',
      mimeType: 'image/jpeg',
    })
  })
})

const searchResolve = async () => [{ address: '93.184.216.34' }]

const stubSearchFetch = (
  handler: (url: string) => { status?: number; body?: unknown },
): OpenMediaFetch =>
  vi.fn(async (url: string) => {
    const { status = 200, body } = handler(url)
    return new Response(JSON.stringify(body ?? {}), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  })

describe('RC4-06 WS-7 open-media search (fetch stubbed, no live network)', () => {
  it('searches Openverse and normalizes results', async () => {
    const fetchImpl = stubSearchFetch((url) => {
      expect(url).toContain('https://api.openverse.org/v1/images/')
      expect(url).toContain('q=sunset')
      return { body: openverseBody }
    })
    const { results } = await searchOpenMedia(
      { provider: 'openverse', query: 'sunset' },
      { fetchImpl, resolve: searchResolve },
    )
    expect(results).toHaveLength(2)
    expect(results[1].license).toBe('cc0 1.0')
  })

  it('searches Wikimedia Commons, keeps image results (incl. GIFs), drops audio', async () => {
    const fetchImpl = stubSearchFetch((url) => {
      expect(url).toContain('https://commons.wikimedia.org/w/api.php')
      expect(url).toContain('generator=search')
      expect(url).toContain('extmetadata')
      return { body: commonsBody }
    })
    const { results } = await searchOpenMedia(
      { provider: 'wikimedia', query: 'lake' },
      { fetchImpl, resolve: searchResolve },
    )
    expect(results.map((item) => item.providerId)).toEqual(['4242', '5151'])
    expect(results[1].mimeType).toBe('image/gif')
  })

  it('degrades precisely: one provider failing does not break the other', async () => {
    const failing = stubSearchFetch(() => ({ status: 503, body: {} }))
    await expect(
      searchOpenMedia(
        { provider: 'openverse', query: 'x' },
        { fetchImpl: failing, resolve: searchResolve },
      ),
    ).rejects.toThrow(/Openverse search failed with HTTP 503/)
    const working = stubSearchFetch(() => ({ body: commonsBody }))
    const { results } = await searchOpenMedia(
      { provider: 'wikimedia', query: 'lake' },
      { fetchImpl: working, resolve: searchResolve },
    )
    expect(results.length).toBeGreaterThan(0)
  })

  it('stops oversized streamed search responses even with no content length', async () => {
    const fetchImpl = stubSearchFetch(() => ({ body: { description: 'a'.repeat(1024 * 1024) } }))
    await expect(
      searchOpenMedia(
        { provider: 'openverse', query: 'sunset' },
        { fetchImpl, resolve: searchResolve },
      ),
    ).rejects.toThrow(/returned an unreadable response/)
  })

  it('rejects an empty query before any network call', async () => {
    const fetchImpl = stubSearchFetch(() => ({ body: openverseBody }))
    await expect(
      searchOpenMedia({ provider: 'openverse', query: '  ' }, { fetchImpl }),
    ).rejects.toThrow(/query is required/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('RC4-06 WS-7 open-media download guards', () => {
  // HARD-05 / F-2: downloads now go through safeFetch, which resolves
  // DNS before fetching; the stubbed network supplies a public
  // resolution for the fixture hosts.
  const publicResolve = async () => [{ address: '93.184.216.34' }]

  const imageResult = (overrides: Partial<OpenMediaResult> = {}): OpenMediaResult => ({
    provider: 'openverse',
    providerId: 'ov-1',
    title: 'Sunset',
    creator: 'Jane',
    license: 'by 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourcePageUrl: 'https://example.test/page',
    directUrl: 'https://images.example.test/sunset.jpg',
    thumbnailUrl: '',
    ...overrides,
  })

  it('refuses a non-free license before fetching bytes or touching the DAM', async () => {
    const fetchImpl = stubFetch(() => ({ body: {} }))
    const payload = { update: vi.fn() } as never
    await expect(
      importOpenMedia(
        payload,
        {} as never,
        {
          result: imageResult({ license: 'GFDL' }),
          user: { role: 'owner' },
          scope: { kind: 'site', siteId: 'site-1' },
        },
        { fetchImpl },
      ),
    ).rejects.toThrow(/not a Creative Commons or public-domain license/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it.each([
    ['CC BY-NC 4.0', 'noncommercial use only'],
    ['CC BY-ND 4.0', 'no sharing adaptations'],
    ['CC BY-SA 4.0', 'share-alike obligations'],
    ['Creative Commons Attribution-NonCommercial-NoDerivs 4.0', 'noncommercial use only'],
  ])('refuses %s before downloading and explains the limitation', async (license, reason) => {
    const fetchImpl = stubFetch(() => ({ body: {} }))
    const create = vi.fn()
    await expect(
      importOpenMedia(
        { create } as never,
        {} as never,
        {
          result: imageResult({ license }),
          user: { role: 'owner' },
          scope: { kind: 'site', siteId: 'site-1' },
        },
        { fetchImpl, resolve: publicResolve },
      ),
    ).rejects.toThrow(reason)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('aborts a download whose Content-Length exceeds the 25 MB cap', async () => {
    const fetchImpl = stubFetch(() => ({
      body: 'x',
      headers: {
        'content-type': 'image/png',
        'content-length': String(OPEN_MEDIA_MAX_BYTES + 1),
      },
    }))
    await expect(
      fetchOpenMediaBytes('https://images.example.test/huge.png', {
        fetchImpl,
        resolve: publicResolve,
      }),
    ).rejects.toThrow(/25 MB import limit/)
  })

  it('aborts a streamed download that grows past the 25 MB cap', async () => {
    const chunk = new Uint8Array(1024 * 1024)
    let sent = 0
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/png' }),
      json: async () => ({}),
      body: {
        getReader: () => ({
          read: async () => {
            sent += chunk.byteLength
            return sent > OPEN_MEDIA_MAX_BYTES + chunk.byteLength
              ? { done: true, value: undefined }
              : { done: false, value: chunk }
          },
          cancel: async () => undefined,
        }),
      },
      arrayBuffer: async () => new ArrayBuffer(0),
    })) as unknown as OpenMediaFetch
    await expect(
      fetchOpenMediaBytes('https://images.example.test/stream.png', {
        fetchImpl,
        resolve: publicResolve,
      }),
    ).rejects.toThrow(/25 MB import limit/)
  })

  it('rejects a non-image Content-Type', async () => {
    const fetchImpl = stubFetch(() => ({
      body: '<html>nope</html>',
      headers: { 'content-type': 'text/html' },
    }))
    await expect(
      fetchOpenMediaBytes('https://images.example.test/fake.jpg', {
        fetchImpl,
        resolve: publicResolve,
      }),
    ).rejects.toThrow(/not an image/)
  })

  it('follows a bounded number of redirects and returns bytes', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    const fetchImpl = (async (url: string) => {
      if (url.includes('redirect-me')) {
        return {
          ok: false,
          status: 302,
          headers: new Headers({ location: 'https://images.example.test/final.png' }),
          json: async () => ({}),
          body: null,
          arrayBuffer: async () => new ArrayBuffer(0),
        }
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        json: async () => ({}),
        body: null,
        arrayBuffer: async () => png.buffer as ArrayBuffer,
      }
    }) as unknown as OpenMediaFetch
    const { bytes, contentType } = await fetchOpenMediaBytes(
      'https://images.example.test/redirect-me',
      { fetchImpl, resolve: publicResolve },
    )
    expect(contentType).toBe('image/png')
    expect(bytes).toEqual(png)
  })
})
