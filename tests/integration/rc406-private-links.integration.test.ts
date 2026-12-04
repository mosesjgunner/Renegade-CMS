/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-06 WS-2 + WS-6 — signed private-delivery links and entitled VOD:
 *
 * Private links: an authorized staff user mints a link for a PRIVATE
 * asset; an anonymous GET through the real /media/[id] route returns
 * the exact bytes; no token → 404; expired token → 404; tampered
 * token → 404; a token minted while rights were valid stops working
 * once rights expire; unauthorized minters are refused; tombstoned
 * assets cannot be minted for.
 *
 * VOD: a published-but-private video 404s anonymously through the real
 * /video-media/[id]/[filename] route; a private-link token minted for
 * the video's SOURCE media asset authorizes a 206 range response; an
 * expired token 404s.
 */
import { createHmac, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'
import sharp from 'sharp'

import config from '../../src/payload.config'
import { loadConfig, type AppConfig } from '../../src/modules/core/config'
import { seed } from '../../src/scripts/seed'
import { mediaStorage } from '../../src/modules/media/storage'
import { mintPrivateMediaLink, verifyPrivateMediaLink } from '../../src/modules/media/private-links'
import { uploadMedia } from '../../src/modules/media/workflow'
import { GET as mediaRouteGET } from '../../src/app/(frontend)/media/[id]/route'
import { GET as videoRouteGET } from '../../src/app/(frontend)/video-media/[id]/[filename]/route'

let payload: Payload
let appConfig: AppConfig
let site: any
let publication: any
let user: any
let scope: { kind: 'site'; siteId: string }
let suffix: string
let priorOrigins: Record<string, string> | undefined
const vodHost = () => `vod-${suffix}.example.test`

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

const pngBytes = async () =>
  new Uint8Array(
    await sharp({
      create: { width: 16, height: 16, channels: 3, background: { r: 7, g: 8, b: 9 } },
    })
      .png()
      .toBuffer(),
  )

const uploadPrivateAsset = async (title: string) => {
  const asset: any = await uploadMedia(payload, appConfig, {
    user,
    scope,
    title,
    originalFilename: `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`,
    bytes: await pngBytes(),
  })
  await payload.update({
    collection: 'media-assets',
    id: asset.id,
    data: { publicPolicy: 'private' },
    overrideAccess: true,
  } as never)
  return asset
}

/** Hand-craft a correctly signed token with a chosen expiry (for the expired case). */
const craftToken = (assetId: string, siteId: string, exp: number) => {
  const payloadPart = Buffer.from(JSON.stringify({ a: assetId, s: siteId, exp })).toString(
    'base64url',
  )
  const signature = createHmac('sha256', loadConfig().payloadSecret)
    .update(payloadPart)
    .digest('base64url')
  return `v1.${payloadPart}.${signature}`
}

const mediaRequest = (assetId: string, token?: string) =>
  new Request(
    `http://localhost:3000/media/${assetId}${token ? `?ml=${encodeURIComponent(token)}` : ''}`,
  )
const mediaParams = (assetId: string) => ({ params: Promise.resolve({ id: assetId }) })

beforeAll(async () => {
  payload = await getPayload({ config })
  await seed(payload)
  appConfig = loadConfig()
  suffix = randomUUID().slice(0, 8)
  site = await findOne('sites', { slug: { equals: 'demo-publication' } })
  expect(site).toBeTruthy()
  publication = await findOne('publications', {
    and: [{ slug: { equals: 'main' } }, { site: { equals: site.id } }],
  })
  const member = await findOne('members', { email: { equals: 'river@example.test' } })
  expect(member).toBeTruthy()
  user = { role: 'owner', member: member.id, site: { id: site.id } }
  scope = { kind: 'site', siteId: String(site.id) }
})

afterAll(async () => {
  if (priorOrigins)
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: priorOrigins },
      overrideAccess: true,
    })
  await payload?.db.destroy?.()
})

describe('RC4-06 signed private-delivery links', () => {
  it('mint → anonymous GET serves exact bytes; expired/tampered/rights-expired denied; unauthorized mint refused', async () => {
    const asset = await uploadPrivateAsset(`RC406 Private ${suffix}`)
    const assetId = String(asset.id)
    const stored = await payload.findByID({
      collection: 'media-assets',
      id: assetId,
      depth: 0,
      overrideAccess: true,
    } as never)
    const blob: any = await payload.findByID({
      collection: 'media-blobs',
      id: String((stored as any).originalBlob?.id ?? (stored as any).originalBlob),
      depth: 0,
      overrideAccess: true,
    } as never)
    const expectedBytes = await mediaStorage(appConfig).get(String(blob.storageKey))
    expect(expectedBytes).toBeTruthy()

    // Anonymous without a token: the private asset stays denied.
    const denied = await mediaRouteGET(mediaRequest(assetId), mediaParams(assetId))
    expect(denied.status).toBe(404)

    // Mint by authorized staff and verify at the service layer.
    const minted = await mintPrivateMediaLink(payload, user, { assetId })
    expect(minted.url).toBe(`/media/${assetId}?ml=${minted.token}`)
    expect(new Date(minted.expiresAt).getTime()).toBeGreaterThan(Date.now())
    await expect(verifyPrivateMediaLink(payload, minted.token, assetId)).resolves.toBe(true)

    // Anonymous GET with the token serves the exact bytes, never cached.
    const served = await mediaRouteGET(mediaRequest(assetId, minted.token), mediaParams(assetId))
    expect(served.status).toBe(200)
    expect(served.headers.get('cache-control')).toContain('private')
    expect(Buffer.from(await served.arrayBuffer())).toEqual(Buffer.from(expectedBytes!))

    // Expired token (correctly signed, past exp) is denied.
    const expired = craftToken(assetId, String(site.id), Math.floor(Date.now() / 1000) - 60)
    await expect(verifyPrivateMediaLink(payload, expired, assetId)).resolves.toBe(false)
    expect((await mediaRouteGET(mediaRequest(assetId, expired), mediaParams(assetId))).status).toBe(
      404,
    )

    // Tampered token is denied.
    const tampered = `${minted.token.slice(0, -2)}${minted.token.endsWith('aa') ? 'bb' : 'aa'}`
    await expect(verifyPrivateMediaLink(payload, tampered, assetId)).resolves.toBe(false)
    expect(
      (await mediaRouteGET(mediaRequest(assetId, tampered), mediaParams(assetId))).status,
    ).toBe(404)

    // Token minted for another asset does not authorize this one.
    await expect(verifyPrivateMediaLink(payload, minted.token, randomUUID())).resolves.toBe(false)

    // Unauthorized minters are refused.
    await expect(mintPrivateMediaLink(payload, null, { assetId })).rejects.toThrow(/Staff|403/)
    await expect(
      mintPrivateMediaLink(payload, { role: 'member', member: randomUUID() }, { assetId }),
    ).rejects.toThrow(/Staff|403/)

    // Rights expiry defeats a still-unexpired token (live re-check).
    const rightsAsset = await uploadPrivateAsset(`RC406 Rights ${suffix}`)
    const rightsMint = await mintPrivateMediaLink(payload, user, {
      assetId: String(rightsAsset.id),
    })
    await payload.update({
      collection: 'media-assets',
      id: rightsAsset.id,
      data: { rightsExpiresAt: new Date(Date.now() - 60_000).toISOString() },
      overrideAccess: true,
    } as never)
    await expect(
      verifyPrivateMediaLink(payload, rightsMint.token, String(rightsAsset.id)),
    ).resolves.toBe(false)
    expect(
      (
        await mediaRouteGET(
          mediaRequest(String(rightsAsset.id), rightsMint.token),
          mediaParams(String(rightsAsset.id)),
        )
      ).status,
    ).toBe(404)

    // Tombstoned assets cannot be minted for.
    const tombstoned = await uploadPrivateAsset(`RC406 Tombstone ${suffix}`)
    await payload.update({
      collection: 'media-assets',
      id: tombstoned.id,
      data: { retentionMode: 'tombstone' },
      overrideAccess: true,
    } as never)
    await expect(
      mintPrivateMediaLink(payload, user, { assetId: String(tombstoned.id) }),
    ).rejects.toThrow()
  })
})

describe('RC4-06 entitled VOD playback', () => {
  it('private video: anonymous 404, source-asset token 206 range, expired token 404', async () => {
    const settings = await payload.findGlobal({ slug: 'site-settings', overrideAccess: true })
    priorOrigins = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: { ...priorOrigins, [site.id]: `https://${vodHost()}` } },
      overrideAccess: true,
    })

    // Source media asset (private policy) created directly with a blob.
    // Suffix-seeded so the (site, checksum) blob identity is unique per run.
    const sourceBytes = new TextEncoder().encode(`rc406-vod-source-${suffix}`)
    const { createHash } = await import('node:crypto')
    const checksum = `sha256:${createHash('sha256').update(sourceBytes).digest('hex')}`
    const blob: any = await payload.create({
      collection: 'media-blobs',
      data: {
        site: site.id,
        publication: null,
        space: null,
        checksum,
        storageKey: `${site.id}/rc406-vod-${suffix}/source.bin`,
        storageProvider: 'local',
        mimeType: 'video/mp4',
        sizeBytes: sourceBytes.byteLength,
        state: 'ready',
      },
      overrideAccess: true,
    } as never)
    const source: any = await payload.create({
      collection: 'media-assets',
      data: {
        site: site.id,
        title: `RC406 VOD Source ${suffix}`,
        kind: 'video',
        storageProvider: 'local',
        storageLocation: String(blob.storageKey),
        originalBlob: blob.id,
        originalFilename: `vod-source-${suffix}.mp4`,
        mimeType: 'video/mp4',
        sizeBytes: sourceBytes.byteLength,
        checksum,
        processingState: 'ready',
        publicPolicy: 'private',
      },
      overrideAccess: true,
    } as never)

    // Rendition bytes in real storage.
    const rendition = Buffer.alloc(256, 0x61)
    const storageKey = `${site.id}/video/rc406-${suffix}/baseline.mp4`
    await mediaStorage(appConfig).put(storageKey, rendition, 'video/mp4')
    const videoAsset: any = await payload.create({
      collection: 'video-assets',
      data: {
        site: site.id,
        publication: publication.id,
        title: `RC406 VOD ${suffix}`,
        sourceAsset: source.id,
        processingState: 'ready',
        progress: 100,
        outputs: [
          {
            key: 'baseline',
            filename: 'baseline.mp4',
            storageKey,
            mimeType: 'video/mp4',
            checksum: `sha256:${'e'.repeat(64)}`,
            sizeBytes: rendition.byteLength,
          },
        ],
      },
      overrideAccess: true,
    } as never)
    const video: any = await payload.create({
      collection: 'videos',
      data: {
        site: site.id,
        publication: publication.id,
        title: `RC406 Private Video ${suffix}`,
        slug: `rc406-private-video-${suffix}`,
        provider: 'native',
        sourceAsset: source.id,
        videoAsset: videoAsset.id,
        status: 'published',
        visibility: 'private',
      },
      overrideAccess: true,
    } as never)
    expect(video).toBeTruthy()

    const params = {
      params: Promise.resolve({ id: String(videoAsset.id), filename: 'baseline.mp4' }),
    }
    const request = (token?: string) =>
      new Request(
        `https://${vodHost()}/video-media/${videoAsset.id}/baseline.mp4${token ? `?ml=${encodeURIComponent(token)}` : ''}`,
        { headers: { host: vodHost(), range: 'bytes=0-63' } },
      )

    // Anonymous: unchanged denial.
    expect((await videoRouteGET(request(), params)).status).toBe(404)

    // Token minted for the SOURCE media asset authorizes range streaming.
    const minted = await mintPrivateMediaLink(payload, user, { assetId: String(source.id) })
    const entitledResponse = await videoRouteGET(request(minted.token), params)
    expect(entitledResponse.status).toBe(206)
    expect(entitledResponse.headers.get('content-range')).toBe(`bytes 0-63/${rendition.byteLength}`)
    expect(entitledResponse.headers.get('cache-control')).toContain('private')
    expect(Buffer.from(await entitledResponse.arrayBuffer())).toEqual(rendition.subarray(0, 64))

    // Expired token: denial again.
    const expired = craftToken(
      String(source.id),
      String(site.id),
      Math.floor(Date.now() / 1000) - 60,
    )
    expect((await videoRouteGET(request(expired), params)).status).toBe(404)
  })
})
