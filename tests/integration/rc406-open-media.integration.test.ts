/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-06 WS-7 — Open-media import journey on real PostgreSQL + storage:
 *
 *   importOpenMedia (fetch stubbed at the service boundary, real PNG
 *   bytes) → asset persisted through the upload funnel → attribution /
 *   rights fields set (source, rightsSourceUrl, licenseType,
 *   creatorCredit, copyrightOwner, licenseUrl) → stored bytes read back
 *   from media storage byte-identical.
 *
 * Negatives: a non-free license is refused before any asset exists; a
 * spoofed file (HTML bytes behind an image Content-Type) is denied by
 * the funnel's magic-byte inspection.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getPayload, type Payload } from 'payload'
import sharp from 'sharp'

import config from '../../src/payload.config'
import { loadConfig, type AppConfig } from '../../src/modules/core/config'
import { seed } from '../../src/scripts/seed'
import { mediaStorage } from '../../src/modules/media/storage'
import {
  importOpenMedia,
  type OpenMediaFetch,
  type OpenMediaResult,
} from '../../src/modules/media/open-media'

let payload: Payload
let appConfig: AppConfig
let site: any
let user: any
let scope: { kind: 'site'; siteId: string }
let suffix: string
let png: Uint8Array

const findOne = async (collection: string, where: Record<string, unknown>) => {
  const result = (await payload.find({
    collection,
    where,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)) as { docs: any[] }
  return result.docs[0]
}

const fetchServing =
  (bytes: Uint8Array, contentType = 'image/png'): OpenMediaFetch =>
  async () => ({
    ok: true,
    status: 200,
    headers: new Headers({
      'content-type': contentType,
      'content-length': String(bytes.byteLength),
    }),
    json: async () => ({}),
    body: null,
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  })

// HARD-05 / F-2: downloads go through safeFetch, which resolves DNS
// before fetching; the stubbed network supplies a public resolution
// for the fixture hosts (upload.wikimedia.org, images.example.test).
const publicResolve = async () => [{ address: '93.184.216.34' }]

const commonsResult = (overrides: Partial<OpenMediaResult> = {}): OpenMediaResult => ({
  provider: 'wikimedia',
  providerId: '4242',
  title: `RC406 Open Media Lake ${suffix}`,
  creator: 'Hill Walker',
  license: 'CC BY 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0',
  sourcePageUrl: 'https://commons.wikimedia.org/wiki/File:Mountain_lake.jpg',
  directUrl: 'https://upload.wikimedia.org/mountain-lake.png',
  thumbnailUrl: 'https://upload.wikimedia.org/thumb/mountain-lake.png',
  mimeType: 'image/png',
  ...overrides,
})

beforeAll(async () => {
  payload = await getPayload({ config })
  await seed(payload)
  appConfig = loadConfig()
  suffix = randomUUID().slice(0, 8)
  site = await findOne('sites', { slug: { equals: 'demo-publication' } })
  expect(site).toBeTruthy()
  const member = await findOne('members', { email: { equals: 'river@example.test' } })
  expect(member).toBeTruthy()
  user = { role: 'owner', member: member.id, site: { id: site.id } }
  scope = { kind: 'site', siteId: String(site.id) }
  png = new Uint8Array(
    await sharp({
      create: { width: 64, height: 48, channels: 3, background: { r: 30, g: 90, b: 140 } },
    })
      .png()
      .toBuffer(),
  )
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

describe('RC4-06 WS-7 open-media import', () => {
  it('persists an imported Commons image with attribution/rights fields and stored bytes', async () => {
    const creates = vi.spyOn(payload, 'create')
    let asset: any
    try {
      asset = await importOpenMedia(
        payload,
        appConfig,
        { result: commonsResult(), user, scope },
        { fetchImpl: fetchServing(png), resolve: publicResolve },
      )
      const firstAssetWrite = creates.mock.calls.find(
        ([write]) => write.collection === 'media-assets',
      )
      expect(firstAssetWrite?.[0].data).toMatchObject({
        source: 'Wikimedia Commons',
        creatorCredit: 'Hill Walker',
        licenseType: 'creative-commons',
        rightsSourceUrl: 'https://commons.wikimedia.org/wiki/File:Mountain_lake.jpg',
      })
    } finally {
      creates.mockRestore()
    }
    expect(asset.id).toBeTruthy()
    expect(asset.title).toContain('RC406 Open Media Lake')
    expect(asset.source).toBe('Wikimedia Commons')
    expect(asset.rightsSourceUrl).toBe('https://commons.wikimedia.org/wiki/File:Mountain_lake.jpg')
    expect(asset.licenseType).toBe('creative-commons')
    expect(asset.license).toBe('CC BY 4.0')
    expect(asset.licenseUrl).toBe('https://creativecommons.org/licenses/by/4.0')
    expect(asset.creatorCredit).toBe('Hill Walker')
    expect(asset.copyrightOwner).toBe('Hill Walker')
    expect(asset.mimeType).toBe('image/png')

    const stored = await mediaStorage(appConfig).get(String(asset.storageLocation))
    expect(stored).toBeTruthy()
    expect(Buffer.from(stored!).equals(Buffer.from(png))).toBe(true)
  })

  it('returns the same editorial asset for a retry without downloading again', async () => {
    const result = commonsResult({
      providerId: 'commons-retry',
      title: `RC406 Open Media Retry ${suffix}`,
      sourcePageUrl: 'https://commons.wikimedia.org/wiki/File:Retry_fixture.png',
    })
    const fetchImpl = vi.fn(fetchServing(png))
    const input = { result, user, scope }
    const deps = { fetchImpl, resolve: publicResolve }
    const first = await importOpenMedia(payload, appConfig, input, deps)
    const retry = await importOpenMedia(payload, appConfig, input, deps)
    expect(retry.id).toBe(first.id)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const rows = await payload.find({
      collection: 'media-assets',
      where: {
        and: [{ site: { equals: site.id } }, { rightsSourceUrl: { equals: result.sourcePageUrl } }],
      },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(rows.totalDocs).toBe(1)
  })

  it('rejects a concurrent request while the same site import holds its lock', async () => {
    const input = {
      result: commonsResult({
        providerId: 'commons-concurrent',
        sourcePageUrl: 'https://commons.wikimedia.org/wiki/File:Concurrent_fixture.png',
      }),
      user,
      scope,
    }
    let enter!: () => void
    let finish!: () => void
    const entered = new Promise<void>((resolve) => {
      enter = resolve
    })
    const barrier = new Promise<void>((resolve) => {
      finish = resolve
    })
    const fetchImpl = vi.fn(async (...args: Parameters<OpenMediaFetch>) => {
      enter()
      await barrier
      return fetchServing(png)(...args)
    })
    const deps = { fetchImpl, resolve: publicResolve }
    const first = importOpenMedia(payload, appConfig, input, deps)
    try {
      await Promise.race([entered, first])
      await expect(importOpenMedia(payload, appConfig, input, deps)).rejects.toMatchObject({
        status: 409,
      })
    } finally {
      finish()
    }
    const saved = await first
    expect((await importOpenMedia(payload, appConfig, input, deps)).id).toBe(saved.id)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('maps a CC0 Openverse result to public-domain', async () => {
    const asset: any = await importOpenMedia(
      payload,
      appConfig,
      {
        result: commonsResult({
          provider: 'openverse',
          providerId: 'ov-cc0',
          title: `RC406 Open Media CC0 ${suffix}`,
          license: 'cc0 1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          sourcePageUrl: 'https://example.test/cc0-page',
          directUrl: 'https://images.example.test/cc0.png',
        }),
        user,
        scope,
      },
      { fetchImpl: fetchServing(png), resolve: publicResolve },
    )
    expect(asset.licenseType).toBe('public-domain')
    expect(asset.source).toBe('Openverse')
    expect(asset.rightsSourceUrl).toBe('https://example.test/cc0-page')
  })

  it('refuses a non-free license and creates no asset', async () => {
    const before = (await payload.find({
      collection: 'media-assets',
      where: { site: { equals: site.id } },
      limit: 0,
      overrideAccess: true,
    } as never)) as { totalDocs: number }
    await expect(
      importOpenMedia(
        payload,
        appConfig,
        {
          result: commonsResult({ license: 'GFDL', title: `RC406 GFDL ${suffix}` }),
          user,
          scope,
        },
        { fetchImpl: fetchServing(png), resolve: publicResolve },
      ),
    ).rejects.toThrow(/not a Creative Commons or public-domain license/)
    const after = (await payload.find({
      collection: 'media-assets',
      where: { site: { equals: site.id } },
      limit: 0,
      overrideAccess: true,
    } as never)) as { totalDocs: number }
    expect(after.totalDocs).toBe(before.totalDocs)
  })

  it('denies spoofed bytes (HTML behind an image Content-Type) via the funnel inspection', async () => {
    const html = new TextEncoder().encode('<html><body>not an image</body></html>')
    await expect(
      importOpenMedia(
        payload,
        appConfig,
        {
          result: commonsResult({ title: `RC406 Spoof ${suffix}` }),
          user,
          scope,
        },
        { fetchImpl: fetchServing(html), resolve: publicResolve },
      ),
    ).rejects.toThrow(/Unsupported or corrupt/)
  })
})
