/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CARP-09 — graphics render leaves the web request (real PostgreSQL +
 * Sharp):
 *
 *   flag on  → request enqueues `graphic-render` (guarded admission)
 *              and renders nothing itself → the task handler produces
 *              the real PNG → a second request returns the existing
 *              output (already-rendered, no second encode).
 *   attach   → a browser-rendered PNG that arrived as a media asset is
 *              verified (format + recipe dimensions) and linked with
 *              client provenance; wrong dimensions and the source
 *              itself are refused; revoked rights refuse both paths.
 *   flag off → the legacy in-request render still works (rollback).
 *
 * Social: a real asset's real CARP-04 renditions feed
 * `previewSocialAdaptation`, which resolves to the existing ready
 * derivative and creates no new rendition records or encode jobs.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'
import sharp from 'sharp'

import config from '../../src/payload.config'
import { loadConfig, type AppConfig } from '../../src/modules/core/config'
import { seed } from '../../src/scripts/seed'
import { updateMediaMetadata, uploadMedia } from '../../src/modules/media/workflow'
import { mediaStorage } from '../../src/modules/media/storage'
import { processAssetVariants } from '../../src/modules/media/variants'
import { mediaTasks } from '../../src/modules/media/tasks'
import { createGraphicDerivative } from '../../src/modules/graphics/service'
import { requestGraphicRender } from '../../src/modules/graphics/render'
import { previewSocialAdaptation } from '../../src/modules/social/adaptation-preview'

let payload: Payload
let appConfig: AppConfig
let site: any
let publication: any
let user: any
let scope: { kind: 'site'; siteId: string }
let suffix: string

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

const pngBytes = async (r: number, g: number, b: number, w = 1200, h = 630) =>
  new Uint8Array(
    await sharp({ create: { width: w, height: h, channels: 3, background: { r, g, b } } })
      .png()
      .toBuffer(),
  )

const uploadApprovedSource = async (title: string) => {
  const asset: any = await uploadMedia(payload, appConfig, {
    user,
    scope,
    title,
    originalFilename: `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`,
    bytes: await pngBytes(80, 60, 140),
  })
  await updateMediaMetadata(payload, user, {
    scope,
    mediaId: String(asset.id),
    rightsStatus: 'approved',
  })
  return asset
}

const createDerivative = async (title: string) => {
  const source = await uploadApprovedSource(`${title} Source ${suffix}`)
  const { derivative }: any = await createGraphicDerivative(payload, {
    title: `${title} ${suffix}`,
    template: 'og',
    sourceMediaId: String(source.id),
    text: 'Queued headline',
    actorId: String(user.member),
    scope: { site: String(site.id), publication: String(publication.id) },
  })
  return { source, derivative }
}

const runGraphicRenderTask = async (input: Record<string, unknown>) => {
  const taskConfig = (mediaTasks as any[]).find((entry) => entry.slug === 'graphic-render')
  expect(taskConfig, 'graphic-render task is registered').toBeTruthy()
  return taskConfig.handler({ input, req: { payload } })
}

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
  delete process.env.CARP_GRAPHICS_QUEUED_RENDER
  await payload?.db.destroy?.()
})

describe('CARP-09 queued server render', () => {
  it('enqueues without rendering, the worker renders, and a re-request reuses the output', async () => {
    process.env.CARP_GRAPHICS_QUEUED_RENDER = 'on'
    const { derivative } = await createDerivative('CARP09 Queued Graphic')

    const queued = await requestGraphicRender(payload, {
      derivativeId: String(derivative.id),
      actorId: String(user.member),
    })
    expect(queued.outcome).toBe('queued')
    if (queued.outcome !== 'queued') throw new Error('expected queued outcome')
    expect(queued.jobId).toBeTruthy()
    // The request itself rendered nothing.
    const stillPending = await findOne('media-derivatives', { id: { equals: derivative.id } })
    expect(stillPending.asset ?? null).toBeNull()
    const job = await findOne('payload-jobs', { id: { equals: queued.jobId } })
    expect(job.taskSlug).toBe('graphic-render')
    expect(String(job.input.derivativeId)).toBe(String(derivative.id))

    // The worker executes the same core the request used to run inline.
    const { output } = await runGraphicRenderTask({
      derivativeId: String(derivative.id),
      actorId: String(user.member),
      idempotencyKey: `graphic-render:${String(derivative.id)}`,
    })
    expect(output.completed).toBe(true)
    expect(output.alreadyRendered).toBe(false)
    const rendered = await findOne('media-derivatives', { id: { equals: derivative.id } })
    expect(String(rendered.asset)).toBe(output.assetId)
    const outAsset = (await payload.findByID({
      collection: 'media-assets',
      id: output.assetId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    const outBytes = await mediaStorage(appConfig).get(String(outAsset.storageLocation))
    const meta = await sharp(Buffer.from(outBytes!)).metadata()
    expect(meta.format).toBe('png')
    expect(meta.width).toBe(1200)
    expect(meta.height).toBe(630)

    // Re-request: existing output, no second job, no second encode.
    const again = await requestGraphicRender(payload, {
      derivativeId: String(derivative.id),
      actorId: String(user.member),
    })
    expect(again.alreadyRendered).toBe(true)
    const jobs = await payload.find({
      collection: 'payload-jobs',
      where: { taskSlug: { equals: 'graphic-render' } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
    const ownJobs = jobs.docs.filter(
      (row: any) => String(row.input?.derivativeId) === String(derivative.id),
    )
    expect(ownJobs).toHaveLength(1)
  })
})

describe('CARP-09 client render attach', () => {
  it('verifies and links a browser-rendered PNG with client provenance', async () => {
    process.env.CARP_GRAPHICS_QUEUED_RENDER = 'on'
    const { derivative } = await createDerivative('CARP09 Client Graphic')
    // The browser output arrives as its own media asset (the CARP-04
    // intake's end state), rendered at the exact recipe canvas.
    const clientAsset: any = await uploadMedia(payload, appConfig, {
      user,
      scope,
      title: `CARP09 Client Output ${suffix}`,
      originalFilename: 'client-graphic.png',
      bytes: await pngBytes(30, 90, 30),
    })
    const attached = await requestGraphicRender(payload, {
      derivativeId: String(derivative.id),
      actorId: String(user.member),
      clientAssetId: String(clientAsset.id),
    })
    expect(attached.outcome).toBe('attached')
    expect(attached.alreadyRendered).toBe(false)
    if (attached.outcome !== 'attached') throw new Error('expected attached outcome')
    expect(String(attached.asset.id)).toBe(String(clientAsset.id))
    expect(attached.asset.customMetadata).toMatchObject({
      graphicDerivative: String(derivative.id),
      graphicRenderProvenance: 'client',
      graphicRenderVerification: 'format-verified',
    })
    const linked = await findOne('media-derivatives', { id: { equals: derivative.id } })
    expect(String(linked.asset)).toBe(String(clientAsset.id))
  })

  it('refuses a client output at the wrong dimensions and links nothing', async () => {
    process.env.CARP_GRAPHICS_QUEUED_RENDER = 'on'
    const { derivative } = await createDerivative('CARP09 Wrong Size Graphic')
    const wrongSize: any = await uploadMedia(payload, appConfig, {
      user,
      scope,
      title: `CARP09 Wrong Size Output ${suffix}`,
      originalFilename: 'wrong-size.png',
      bytes: await pngBytes(10, 10, 10, 800, 800),
    })
    await expect(
      requestGraphicRender(payload, {
        derivativeId: String(derivative.id),
        actorId: String(user.member),
        clientAssetId: String(wrongSize.id),
      }),
    ).rejects.toThrow(/recipe canvas is 1200x630/)
    const unlinked = await findOne('media-derivatives', { id: { equals: derivative.id } })
    expect(unlinked.asset ?? null).toBeNull()
  })

  it('refuses the source asset as its own output, and refuses both paths when rights lapse', async () => {
    process.env.CARP_GRAPHICS_QUEUED_RENDER = 'on'
    const { source, derivative } = await createDerivative('CARP09 Rights Graphic')
    await expect(
      requestGraphicRender(payload, {
        derivativeId: String(derivative.id),
        actorId: String(user.member),
        clientAssetId: String(source.id),
      }),
    ).rejects.toThrow(/cannot be the source asset/)
    await updateMediaMetadata(payload, user, {
      scope,
      mediaId: String(source.id),
      rightsStatus: 'pending',
    })
    await expect(
      requestGraphicRender(payload, {
        derivativeId: String(derivative.id),
        actorId: String(user.member),
      }),
    ).rejects.toThrow(/render refused/i)
  })
})

describe('CARP-09 legacy path (flag off) remains the rollback', () => {
  it('renders in-request exactly as before, and refuses a client asset while disabled', async () => {
    delete process.env.CARP_GRAPHICS_QUEUED_RENDER
    const { derivative } = await createDerivative('CARP09 Legacy Graphic')
    const rendered = await requestGraphicRender(payload, {
      derivativeId: String(derivative.id),
      actorId: String(user.member),
    })
    expect(rendered.outcome).toBe('rendered')
    expect(rendered.alreadyRendered).toBe(false)
    await expect(
      requestGraphicRender(payload, {
        derivativeId: String(derivative.id),
        actorId: String(user.member),
        clientAssetId: 'anything',
      }),
    ).rejects.toThrow(/not enabled/)
  })
})

describe('CARP-09 social preview over real derivatives', () => {
  it('resolves to the existing ready og rendition and creates no new renditions or jobs', async () => {
    const asset: any = await uploadMedia(payload, appConfig, {
      user,
      scope,
      title: `CARP09 Social Source ${suffix}`,
      originalFilename: 'social-source.png',
      bytes: await pngBytes(60, 40, 120, 1080, 1080),
    })
    await processAssetVariants(payload, appConfig, String(asset.id), { recipeKeys: ['og'] })
    const records = async () =>
      (
        await payload.find({
          collection: 'media-variants',
          where: { asset: { equals: String(asset.id) } },
          limit: 100,
          depth: 0,
          overrideAccess: true,
        } as never)
      ).docs as any[]
    const before = await records()
    expect(before.some((row) => row.recipeKey === 'og' && row.processingState === 'ready')).toBe(
      true,
    )
    const jobsBefore = await payload.find({
      collection: 'payload-jobs',
      where: { taskSlug: { equals: 'media-variant-generate' } },
      limit: 1000,
      depth: 0,
      overrideAccess: true,
    } as never)

    const preview = previewSocialAdaptation(
      {
        id: String(asset.id),
        fileName: 'social-source.png',
        mimeType: 'image/png',
        fileSizeBytes: Number(asset.sizeBytes),
        width: 1080,
        height: 1080,
        aspectRatio: 1,
      },
      'instagram',
      before,
    )
    expect(preview.rendition).toMatchObject({
      source: 'existing-derivative',
      recipeKey: 'og',
      format: 'jpeg',
    })

    // The preview is a read: no new rendition rows, no new encode jobs.
    expect(await records()).toHaveLength(before.length)
    const jobsAfter = await payload.find({
      collection: 'payload-jobs',
      where: { taskSlug: { equals: 'media-variant-generate' } },
      limit: 1000,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(jobsAfter.docs).toHaveLength(jobsBefore.docs.length)
  })
})
