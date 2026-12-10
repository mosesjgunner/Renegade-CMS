import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { loadConfig } from '../../src/modules/core/config'
import { localMediaStorage } from '../../src/modules/media/storage'
import {
  MAX_IMAGE_PIXELS,
  generateVariantBytes,
  processAssetVariants,
} from '../../src/modules/media/variants'
import { standardRecipes } from '../../src/modules/media/variant-contracts'
import { LocalFfmpegVideoProcessor } from '../../src/modules/media/video'

const makeTestPng = async (width: number, height: number): Promise<Uint8Array> =>
  new Uint8Array(
    await sharp({
      create: { width, height, channels: 3, background: { r: 120, g: 60, b: 200 } },
    })
      .png()
      .toBuffer(),
  )

describe('PERF-10 media bounds', () => {
  it('refuses to decode an image beyond the 50 MP policy in variant generation', async () => {
    // 8000x8000 = 64 MP, beyond MAX_IMAGE_PIXELS (50 MP). The encode-side
    // create is not a decode; generation must refuse before decoding.
    expect(MAX_IMAGE_PIXELS).toBe(50_000_000)
    const huge = await makeTestPng(8000, 8000)
    await expect(
      generateVariantBytes({
        originalBytes: huge,
        recipe: standardRecipes['thumbnail']!,
        format: 'jpeg',
      }),
    ).rejects.toThrow(/limit|pixel/i)
  }, 60_000)

  it('reuses ready renditions on repeat runs; force, crop change and missing objects regenerate', async () => {
    const png = await makeTestPng(500, 500)
    const tempDir = await mkdtemp(path.join(tmpdir(), 'perf10-unit-'))
    const storage = localMediaStorage(tempDir)
    await storage.put('site-test/sample.png', png, 'image/png')

    const storedBlobs: any[] = []
    const storedVariants: any[] = []
    let variantUpdates = 0
    let variantCreates = 0
    let blobCreates = 0

    const mockPayload = {
      findByID: async ({ collection, id }: any) => {
        if (collection === 'media-assets') {
          return {
            id,
            site: 'site-test',
            title: 'Sample',
            kind: 'image',
            mimeType: 'image/png',
            originalBlob: 'blob-orig',
            focalPoint: { x: 0.5, y: 0.5 },
          }
        }
        if (collection === 'media-blobs') {
          if (id === 'blob-orig') {
            return {
              id: 'blob-orig',
              site: 'site-test',
              storageKey: 'site-test/sample.png',
              sizeBytes: png.byteLength,
              mimeType: 'image/png',
            }
          }
          return storedBlobs.find((b) => b.id === id) ?? null
        }
        return null
      },
      find: async ({ collection, where }: any) => {
        if (collection === 'media-blobs') {
          const cs = where?.and?.find((c: any) => c.checksum)?.checksum?.equals
          return { docs: cs ? storedBlobs.filter((b) => b.checksum === cs) : storedBlobs }
        }
        if (collection === 'media-variants') {
          const asset = where?.and?.find((c: any) => c.asset)?.asset?.equals
          const rk = where?.and?.find((c: any) => c.recipeKey)?.recipeKey?.equals
          const fmt = where?.and?.find((c: any) => c.format)?.format?.equals
          return {
            docs: storedVariants.filter(
              (v) =>
                (asset === undefined || v.asset === asset) &&
                (rk === undefined || v.recipeKey === rk) &&
                (fmt === undefined || v.format === fmt),
            ),
          }
        }
        return { docs: [] }
      },
      create: async ({ collection, data }: any) => {
        const doc = { id: `${collection}-${Math.random().toString(36).slice(2)}`, ...data }
        if (collection === 'media-blobs') {
          storedBlobs.push(doc)
          blobCreates++
        }
        if (collection === 'media-variants') {
          storedVariants.push(doc)
          variantCreates++
        }
        return doc
      },
      update: async ({ collection, id, data }: any) => {
        if (collection === 'media-variants') {
          variantUpdates++
          const idx = storedVariants.findIndex((v) => v.id === id)
          if (idx >= 0) storedVariants[idx] = { ...storedVariants[idx], ...data }
        }
        return { id, ...data }
      },
    }
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://u:p@localhost/db',
      PAYLOAD_SECRET: 'a'.repeat(48),
      APP_URL: 'http://localhost:3000',
      MEDIA_DIR: tempDir,
    })
    const run = (options?: Record<string, unknown>) =>
      processAssetVariants(mockPayload as never, config, 'asset-1', {
        recipeKeys: ['thumbnail'],
        ...options,
      })

    try {
      const first = await run()
      expect(first).toHaveLength(3)
      expect(first.every((r) => r.width === 400 && r.height === 300)).toBe(true)
      expect(variantCreates).toBe(3)

      // Repeat run with identical inputs: every rendition is reused —
      // no variant record is rewritten and no blob is recreated, which
      // is only possible if no encode happened.
      const counters = { variantUpdates, variantCreates, blobCreates }
      const second = await run()
      expect(second.map((r) => r.checksum)).toEqual(first.map((r) => r.checksum))
      expect(second.map((r) => r.storageKey)).toEqual(first.map((r) => r.storageKey))
      expect(variantUpdates).toBe(counters.variantUpdates)
      expect(variantCreates).toBe(counters.variantCreates)
      expect(blobCreates).toBe(counters.blobCreates)

      // force:true is the operator's explicit regeneration — it must
      // re-encode and rewrite the records.
      const forced = await run({ force: true })
      expect(forced.map((r) => r.checksum)).toEqual(first.map((r) => r.checksum))
      expect(variantUpdates).toBe(counters.variantUpdates + 3)

      // A different focal point is a different rendition contract.
      const beforeCrop = variantUpdates
      await run({ focalPoint: { x: 0.25, y: 0.25 } })
      expect(variantUpdates).toBe(beforeCrop + 3)

      // A variant whose object vanished from storage regenerates; the
      // other two are still reused.
      const victim = storedVariants.find((v) => v.format === 'webp')!
      const victimBlob = storedBlobs.find((b) => b.id === (victim.blob as string))!
      await storage.remove(String(victimBlob.storageKey))
      const beforeHeal = variantUpdates
      const healed = await run({ focalPoint: { x: 0.25, y: 0.25 } })
      expect(healed).toHaveLength(3)
      expect(variantUpdates).toBe(beforeHeal + 1)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  }, 120_000)

  it('bounds ffprobe: a hung probe is killed at the timeout', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'perf10-probe-'))
    const fakeProbe = path.join(dir, 'ffprobe')
    // `exec` so the shell is replaced by sleep itself: killing the child
    // then closes its stdio, exactly like killing a hung ffprobe.
    await writeFile(fakeProbe, '#!/bin/sh\nexec sleep 30\n')
    await chmod(fakeProbe, 0o755)
    const previous = process.env.VIDEO_PROBE_TIMEOUT_MS
    process.env.VIDEO_PROBE_TIMEOUT_MS = '250'
    try {
      const processor = new LocalFfmpegVideoProcessor('ffmpeg', fakeProbe)
      const started = performance.now()
      await expect(processor.probe(new Uint8Array([0, 1, 2, 3]))).rejects.toThrow(/timed out/)
      expect(performance.now() - started).toBeLessThan(10_000)
    } finally {
      if (previous === undefined) delete process.env.VIDEO_PROBE_TIMEOUT_MS
      else process.env.VIDEO_PROBE_TIMEOUT_MS = previous
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)
})
