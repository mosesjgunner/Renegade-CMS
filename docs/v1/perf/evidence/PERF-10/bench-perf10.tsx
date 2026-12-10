/**
 * PERF-10 BENCH harness (evidence copy). During the lane this file ran
 * from tests/unit/perf10-bench.test.ts under vitest (hence the
 * ../../src import paths); it is preserved here as the measurement
 * record for BENCH.md and is not part of any test gate.
 * Measures processAssetVariants cold vs repeat on a pinned fixture.
 */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { loadConfig } from '../../src/modules/core/config'
import { localMediaStorage } from '../../src/modules/media/storage'
import { generateVariantBytes, processAssetVariants } from '../../src/modules/media/variants'
import { standardRecipes } from '../../src/modules/media/variant-contracts'

const sha = (b: Uint8Array) => `sha256:${createHash('sha256').update(b).digest('hex')}`

describe('PERF-10 bench', () => {
  it('cold vs repeat full-recipe run', async () => {
    // Pinned fixture: 4000x3000 noise JPEG (photo-like entropy). The
    // noise comes from a seeded PRNG so the fixture bytes are identical
    // across processes and runs (sharp's built-in noise is unseeded).
    const raw = Buffer.alloc(4000 * 3000 * 3)
    let state = 0x2f6e2b1d
    const rand = () => {
      state |= 0
      state = (state + 0x6d2b79f5) | 0
      let t = Math.imul(state ^ (state >>> 15), 1 | state)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    for (let i = 0; i < raw.length; i++) raw[i] = Math.floor(rand() * 256)
    const fixture = await sharp(raw, {
      raw: { width: 4000, height: 3000, channels: 3 },
    })
      .jpeg({ quality: 92 })
      .toBuffer()
    console.log(`FIXTURE bytes=${fixture.byteLength} checksum=${sha(fixture)}`)

    const tempDir = await mkdtemp(path.join(tmpdir(), 'perf10-bench-'))
    const storage = localMediaStorage(tempDir)
    await storage.put('site-bench/photo.jpg', fixture, 'image/jpeg')

    const storedBlobs: any[] = []
    const storedVariants: any[] = []
    let variantUpdates = 0
    let blobCreates = 0
    const mockPayload = {
      findByID: async ({ collection, id }: any) => {
        if (collection === 'media-assets')
          return {
            id,
            site: 'site-bench',
            title: 'Bench',
            kind: 'image',
            mimeType: 'image/jpeg',
            originalBlob: 'blob-orig',
            focalPoint: { x: 0.5, y: 0.5 },
          }
        if (collection === 'media-blobs') {
          if (id === 'blob-orig')
            return {
              id: 'blob-orig',
              site: 'site-bench',
              storageKey: 'site-bench/photo.jpg',
              sizeBytes: fixture.byteLength,
              mimeType: 'image/jpeg',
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
        const doc = {
          id: `${collection}-${storedBlobs.length + storedVariants.length + 1}`,
          ...data,
        }
        if (collection === 'media-blobs') {
          storedBlobs.push(doc)
          blobCreates++
        }
        if (collection === 'media-variants') storedVariants.push(doc)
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

    try {
      const t0 = performance.now()
      const cold = await processAssetVariants(mockPayload as never, config, 'asset-bench', {})
      const coldMs = performance.now() - t0
      console.log(
        `COLD ms=${coldMs.toFixed(0)} results=${cold.length} outBytes=${cold.reduce((a, r) => a + r.sizeBytes, 0)}`,
      )
      expect(cold.length).toBe(20)

      const updatesAfterCold = variantUpdates
      const createsAfterCold = blobCreates
      const t1 = performance.now()
      const warm = await processAssetVariants(mockPayload as never, config, 'asset-bench', {})
      const warmMs = performance.now() - t1
      console.log(
        `WARM ms=${warmMs.toFixed(0)} results=${warm.length} variantUpdates=${variantUpdates - updatesAfterCold} blobCreates=${blobCreates - createsAfterCold}`,
      )
      expect(warm.map((r) => r.checksum)).toEqual(cold.map((r) => r.checksum))

      // Slowest single encode (timeout sizing evidence): hero AVIF on the fixture.
      const t2 = performance.now()
      await generateVariantBytes({
        originalBytes: fixture,
        recipe: standardRecipes['hero']!,
        format: 'avif',
      })
      console.log(`SINGLE hero/avif ms=${(performance.now() - t2).toFixed(0)}`)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  }, 600_000)

  it('video process: 3s 720p fixture', async () => {
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const run = promisify(execFile)
    const dir = await mkdtemp(path.join(tmpdir(), 'perf10-vbench-'))
    const file = path.join(dir, 'clip.mp4')
    await run('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=3:size=1280x720:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-c:a',
      'aac',
      '-shortest',
      file,
    ])
    const { readFile } = await import('node:fs/promises')
    const bytes = new Uint8Array(await readFile(file))
    console.log(`VIDEO FIXTURE bytes=${bytes.byteLength} checksum=${sha(bytes)}`)
    const { LocalFfmpegVideoProcessor, localVideoRecipe } = await import(
      '../../src/modules/media/video'
    )
    const processor = new LocalFfmpegVideoProcessor()
    const t0 = performance.now()
    const { metadata, outputs } = await processor.process({
      source: bytes,
      recipe: localVideoRecipe,
    })
    const ms = performance.now() - t0
    console.log(
      `VIDEO ms=${ms.toFixed(0)} duration=${metadata.durationSeconds} outputs=${outputs
        .map((o) => `${o.key}:${o.bytes.byteLength}:${o.checksum.slice(0, 15)}`)
        .join(' ')}`,
    )
    await writeFile(path.join(dir, 'done.txt'), 'ok')
    await rm(dir, { recursive: true, force: true })
  }, 300_000)
})
