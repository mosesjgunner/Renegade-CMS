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
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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
  license: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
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
    const asset: any = await importOpenMedia(
      payload,
      appConfig,
      { result: commonsResult(), user, scope },
      { fetchImpl: fetchServing(png), resolve: publicResolve },
    )
    expect(asset.id).toBeTruthy()
    expect(asset.title).toContain('RC406 Open Media Lake')
    expect(asset.source).toBe('Wikimedia Commons')
    expect(asset.rightsSourceUrl).toBe('https://commons.wikimedia.org/wiki/File:Mountain_lake.jpg')
    expect(asset.licenseType).toBe('creative-commons')
    expect(asset.license).toBe('CC BY-SA 4.0')
    expect(asset.licenseUrl).toBe('https://creativecommons.org/licenses/by-sa/4.0')
    expect(asset.creatorCredit).toBe('Hill Walker')
    expect(asset.copyrightOwner).toBe('Hill Walker')
    expect(asset.mimeType).toBe('image/png')

    const stored = await mediaStorage(appConfig).get(String(asset.storageLocation))
    expect(stored).toBeTruthy()
    expect(Buffer.from(stored!).equals(Buffer.from(png))).toBe(true)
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
