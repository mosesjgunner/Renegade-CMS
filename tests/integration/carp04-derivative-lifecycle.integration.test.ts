/* eslint-disable @typescript-eslint/no-explicit-any */
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'
import sharp from 'sharp'

import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import {
  createUploadSession,
  finalizeUploadSession,
  writeUploadChunk,
} from '../../src/modules/media/upload-sessions'
import {
  processAssetVariants,
  queueAssetVariantGeneration,
  summarizeDerivativeStatus,
} from '../../src/modules/media/variants'
import { attachMediaToContent, uploadMedia } from '../../src/modules/media/workflow'
import { GET as mediaGet } from '../../src/app/(frontend)/media/[id]/route'
import { seed } from '../../src/scripts/seed'

let payload: Payload
let testMediaDir: string
let site: any
let user: any
let appConfig: ReturnType<typeof loadConfig>

const pngBytes = async (width: number, height: number, r: number, g: number, b: number) =>
  new Uint8Array(
    await sharp({
      create: { width, height, channels: 4, background: { r, g, b, alpha: 1 } },
    })
      .png()
      .toBuffer(),
  )

async function uploadViaSession(filename: string, bytes: Uint8Array): Promise<any> {
  const session = await createUploadSession(payload, appConfig, {
    user,
    scope: { kind: 'site', siteId: site.id },
    filename,
    title: filename,
    size: bytes.length,
  })
  await writeUploadChunk(payload, appConfig, user, session.id, 0, 0, bytes.length, bytes)
  return finalizeUploadSession(payload, appConfig, user, session.id)
}

async function jobsFor(assetId: string): Promise<any[]> {
  const result = await payload.find({
    collection: 'payload-jobs' as never,
    where: {
      and: [
        { taskSlug: { equals: 'media-variant-generate' } },
        { 'input.mediaAssetId': { equals: assetId } },
      ],
    },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  } as never)
  return result.docs as unknown as any[]
}

async function variantsFor(assetId: string): Promise<any[]> {
  const result = await payload.find({
    collection: 'media-variants',
    where: { asset: { equals: assetId } },
    limit: 100,
    depth: 1,
    overrideAccess: true,
  } as never)
  return result.docs as unknown as any[]
}

const recipeKeySet = (job: any) => [...(job.input?.recipeKeys ?? [])].sort()

beforeAll(async () => {
  process.env.CARP_MEDIA_DEMAND_DRIVEN = 'on'
  payload = await getPayload({ config })
  await seed(payload)
  testMediaDir = await mkdtemp(path.join(os.tmpdir(), 'renegade-carp04-int-'))
  process.env.MEDIA_DIR = testMediaDir
  appConfig = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL:
      process.env.DATABASE_URL || 'postgresql://renegade:renegade@localhost:5432/renegade',
    PAYLOAD_SECRET: process.env.PAYLOAD_SECRET || 'test-secret',
    APP_URL: 'http://localhost:3000',
    MEDIA_DIR: testMediaDir,
  })

  const siteResult = await payload.find({
    collection: 'sites',
    where: { slug: { equals: 'demo-publication' } },
    limit: 1,
    overrideAccess: true,
  })
  site = siteResult.docs[0]
  expect(site).toBeTruthy()

  const membersResult = await payload.find({
    collection: 'members',
    where: { email: { equals: 'river@example.test' } },
    limit: 1,
    overrideAccess: true,
  })
  const member = membersResult.docs[0] as any
  expect(member).toBeTruthy()
  user = { role: 'owner', member: member.id, site: { id: site.id } }
})

afterAll(async () => {
  delete process.env.CARP_MEDIA_DEMAND_DRIVEN
  if (testMediaDir) {
    await rm(testMediaDir, { recursive: true, force: true }).catch(() => undefined)
  }
  await payload?.db.destroy?.()
})

describe('CARP-04 demand-driven derivative lifecycle', () => {
  it('queues only publication recipes at intake, holds the asset in processing, and readies it when they complete', async () => {
    const bytes = await pngBytes(1600, 1200, 37, 99, 235)
    const asset = await uploadViaSession('carp04-intake.png', bytes)
    const assetId = String(asset.id)

    // The asset is NOT advertised ready before its publication
    // derivatives exist.
    const fresh = (await payload.findByID({
      collection: 'media-assets',
      id: assetId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(fresh.processingState).toBe('processing')

    // Exactly one intake job, carrying exactly the publication set.
    const jobs = await jobsFor(assetId)
    expect(jobs).toHaveLength(1)
    expect(recipeKeySet(jobs[0])).toEqual(['hero', 'og'])

    // Status surface: publication outstanding, everything else deferred.
    const before = summarizeDerivativeStatus(await variantsFor(assetId))
    expect(before.publicationReady).toBe(false)
    expect(before.missingPublication).toEqual(['hero', 'og'])
    expect(before.deferred).toContain('thumbnail')
    expect(before.deferred).toContain('square')

    // Simulate the worker running the queued job.
    const results = await processAssetVariants(payload, appConfig, assetId, {
      recipeKeys: recipeKeySet(jobs[0]),
    })
    expect(results.map((r) => r.recipeKey).sort()).toEqual(['hero', 'hero', 'hero', 'og', 'og'])

    const variants = await variantsFor(assetId)
    expect(new Set(variants.map((v) => v.recipeKey))).toEqual(new Set(['hero', 'og']))
    expect(variants.every((v) => v.processingState === 'ready')).toBe(true)

    const after = (await payload.findByID({
      collection: 'media-assets',
      id: assetId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(after.processingState).toBe('ready')
    expect(summarizeDerivativeStatus(variants).publicationReady).toBe(true)
  })

  it('demands editorial recipes at attach without re-encoding ready renditions, and keeps optional recipes unbuilt', async () => {
    const bytes = await pngBytes(1600, 1200, 16, 185, 129)
    const asset = await uploadViaSession('carp04-attach.png', bytes)
    const assetId = String(asset.id)
    await processAssetVariants(payload, appConfig, assetId, { recipeKeys: ['hero', 'og'] })
    const heroBlobBefore = (await variantsFor(assetId))
      .filter((v) => v.recipeKey === 'hero')
      .map((v) => String(v.blob?.id ?? v.blob))
      .sort()

    const articles = await payload.find({
      collection: 'content',
      where: { and: [{ site: { equals: site.id } }, { status: { equals: 'published' } }] },
      limit: 1,
      overrideAccess: true,
    })
    const article = articles.docs[0] as any
    expect(article).toBeTruthy()

    await attachMediaToContent(payload, user, {
      scope: { kind: 'site', siteId: site.id },
      mediaId: assetId,
      contentId: article.id,
    })

    // Attach queued exactly the content set (publication + editorial).
    const jobs = await jobsFor(assetId)
    const contentJob = jobs.find(
      (job) => recipeKeySet(job).join(',') === 'hero,inline,og,thumbnail',
    )
    expect(contentJob).toBeTruthy()

    await processAssetVariants(payload, appConfig, assetId, {
      recipeKeys: recipeKeySet(contentJob),
    })

    const variants = await variantsFor(assetId)
    const keys = new Set(variants.map((v) => v.recipeKey))
    expect(keys).toEqual(new Set(['hero', 'og', 'thumbnail', 'inline']))
    // No optional rendition was implied by content use.
    expect(keys.has('square')).toBe(false)
    expect(keys.has('portrait')).toBe(false)
    expect(keys.has('wide')).toBe(false)
    // The already-ready hero renditions were reused, not re-encoded:
    // their blob identities are unchanged.
    const heroBlobAfter = variants
      .filter((v) => v.recipeKey === 'hero')
      .map((v) => String(v.blob?.id ?? v.blob))
      .sort()
    expect(heroBlobAfter).toEqual(heroBlobBefore)
  })

  it('collapses concurrent identical queue requests onto one job (no stampede)', async () => {
    const bytes = await pngBytes(1200, 900, 245, 158, 11)
    const asset = (await uploadMedia(payload, appConfig, {
      user,
      scope: { kind: 'site', siteId: site.id },
      title: 'CARP-04 stampede fixture',
      originalFilename: 'carp04-stampede.png',
      bytes,
    })) as any
    const assetId = String(asset.id)

    const queued = await Promise.all([
      queueAssetVariantGeneration(payload, { assetId, recipeKeys: ['hero', 'og'] }),
      queueAssetVariantGeneration(payload, { assetId, recipeKeys: ['hero', 'og'] }),
      queueAssetVariantGeneration(payload, { assetId, recipeKeys: ['hero', 'og'] }),
      queueAssetVariantGeneration(payload, { assetId, recipeKeys: ['hero', 'og'] }),
    ])
    expect(new Set(queued.map((q) => q.id)).size).toBe(1)

    const matching = (await jobsFor(assetId)).filter(
      (job) => job.input?.idempotencyKey === queued[0]!.idempotencyKey,
    )
    expect(matching).toHaveLength(1)
  })

  it('stores duplicate bytes once per site and reuses rendition blobs across assets (no second encode)', async () => {
    const bytes = await pngBytes(1600, 1200, 124, 58, 237)
    const first = (await uploadMedia(payload, appConfig, {
      user,
      scope: { kind: 'site', siteId: site.id },
      title: 'CARP-04 duplicate A',
      originalFilename: 'carp04-dup-a.png',
      bytes,
    })) as any
    const second = (await uploadMedia(payload, appConfig, {
      user,
      scope: { kind: 'site', siteId: site.id },
      title: 'CARP-04 duplicate B',
      originalFilename: 'carp04-dup-b.png',
      bytes,
    })) as any
    // Same master blob: the second upload materialized no new object.
    expect(String(second.originalBlob?.id ?? second.originalBlob)).toBe(
      String(first.originalBlob?.id ?? first.originalBlob),
    )

    await processAssetVariants(payload, appConfig, String(first.id), {
      recipeKeys: ['hero', 'og'],
    })
    await processAssetVariants(payload, appConfig, String(second.id), {
      recipeKeys: ['hero', 'og'],
    })
    const firstBlobs = new Set(
      (await variantsFor(String(first.id))).map((v) => String(v.blob?.id ?? v.blob)),
    )
    const secondBlobs = (await variantsFor(String(second.id))).map((v) =>
      String(v.blob?.id ?? v.blob),
    )
    expect(secondBlobs.length).toBeGreaterThan(0)
    // Every rendition of the duplicate resolves to the first upload's
    // blobs — content-addressed reuse, zero new encodes.
    expect(secondBlobs.every((blobId) => firstBlobs.has(blobId))).toBe(true)
  })

  it('never encodes from the public route: a missing optional rendition answers 503 until explicitly generated', async () => {
    const bytes = await pngBytes(1600, 1200, 8, 145, 178)
    const asset = await uploadViaSession('carp04-public.png', bytes)
    const assetId = String(asset.id)
    await processAssetVariants(payload, appConfig, assetId, { recipeKeys: ['hero', 'og'] })

    const articles = await payload.find({
      collection: 'content',
      where: { and: [{ site: { equals: site.id } }, { status: { equals: 'published' } }] },
      limit: 1,
      overrideAccess: true,
    })
    const article = articles.docs[0] as any
    await attachMediaToContent(payload, user, {
      scope: { kind: 'site', siteId: site.id },
      mediaId: assetId,
      contentId: article.id,
    })

    const missingReq = new Request(
      `http://localhost:3000/media/${assetId}?variant=square&format=webp`,
    )
    const missingRes = await mediaGet(missingReq, {
      params: Promise.resolve({ id: assetId }),
    })
    expect(missingRes.status).toBe(503)
    expect(missingRes.headers.get('Retry-After')).toBe('5')
    // The public request generated nothing.
    expect((await variantsFor(assetId)).some((v) => v.recipeKey === 'square')).toBe(false)

    // Explicit demand generates it; only then does the route serve it.
    await queueAssetVariantGeneration(payload, { assetId, recipeKeys: ['square'] })
    await processAssetVariants(payload, appConfig, assetId, { recipeKeys: ['square'] })
    const readyReq = new Request(
      `http://localhost:3000/media/${assetId}?variant=square&format=webp`,
    )
    const readyRes = await mediaGet(readyReq, { params: Promise.resolve({ id: assetId }) })
    expect(readyRes.status).toBe(200)
    expect(readyRes.headers.get('Content-Type')).toBe('image/webp')
  })

  it('keeps flag-off intake at the legacy all-recipes behavior (rollback path)', async () => {
    delete process.env.CARP_MEDIA_DEMAND_DRIVEN
    try {
      const bytes = await pngBytes(1200, 900, 190, 24, 93)
      const asset = (await uploadMedia(payload, appConfig, {
        user,
        scope: { kind: 'site', siteId: site.id },
        title: 'CARP-04 legacy fixture',
        originalFilename: 'carp04-legacy.png',
        bytes,
      })) as any
      const fresh = (await payload.findByID({
        collection: 'media-assets',
        id: String(asset.id),
        depth: 0,
        overrideAccess: true,
      } as never)) as any
      expect(fresh.processingState).toBe('ready')
      const jobs = await jobsFor(String(asset.id))
      expect(jobs).toHaveLength(1)
      // Legacy behavior: the intake job carries the full recipe catalog.
      expect(recipeKeySet(jobs[0])).toEqual([
        'hero',
        'inline',
        'og',
        'portrait',
        'square',
        'thumbnail',
        'wide',
      ])
    } finally {
      process.env.CARP_MEDIA_DEMAND_DRIVEN = 'on'
    }
  })
})
