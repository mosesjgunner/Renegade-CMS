import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { createPcmLoudnessAccumulator, measurePcmLoudness } from '@/modules/media/audio'
import { computePeaksFromPcm, PeaksStreamReducer } from '@/modules/media/peaks'
import { localMediaStorage } from '@/modules/media/storage'
import { TailBuffer } from '@/modules/media/tail-buffer'
import { configuredVideoProcessor, localVideoRecipe } from '@/modules/media/video'
import { processVideoAsset } from '@/modules/media/video-workflow'
import { sweepStrandedTempDirs } from '@/modules/operations/tmp-sweep'
import {
  analyzePcmHealth,
  PcmHealthAnalyzer,
} from '@/modules/podcast-studio/intelligence/audio-health'

/** Deterministic pseudo-random samples so equivalence tests are stable. */
const samples = (count: number, seed = 7): Int16Array => {
  const out = new Int16Array(count)
  let state = seed
  for (let i = 0; i < count; i++) {
    state = (state * 1103515245 + 12345) % 2147483648
    out[i] = (state % 65536) - 32768
  }
  return out
}

describe('PERF-11 TailBuffer (F-B2)', () => {
  it('keeps only the capped tail no matter how much is appended', () => {
    const buffer = new TailBuffer(100)
    for (let i = 0; i < 500; i++) buffer.append(`chunk-${i}-xxxxxxxxxx`)
    expect(buffer.text().length).toBeLessThanOrEqual(100)
    expect(buffer.length).toBeLessThanOrEqual(100)
    expect(buffer.text()).toContain('chunk-499')
    expect(buffer.tail(9)).toBe('xxxxxxxxx')
  })

  it('matches a plain string tail for ordinary volumes', () => {
    const buffer = new TailBuffer(8000)
    buffer.append('ffmpeg version 6.1\n')
    buffer.append(Buffer.from('frame=  100 fps= 25\n'))
    expect(buffer.text()).toBe('ffmpeg version 6.1\nframe=  100 fps= 25\n')
    expect(buffer.tail(4)).toBe(' 25\n')
  })
})

describe('PERF-11 PeaksStreamReducer (F-B2)', () => {
  it('produces byte-identical peaks to the buffered reduction, across odd chunk splits', () => {
    const pcm = samples(48_000 * 3 + 1234)
    const bytes = Buffer.alloc(pcm.length * 2)
    for (let i = 0; i < pcm.length; i++) bytes.writeInt16LE(pcm[i], i * 2)
    // The old decode built one Float32Array of every sample; the expected
    // peaks come from that exact buffered reduction.
    const floats = new Float32Array(pcm.length)
    for (let i = 0; i < pcm.length; i++) floats[i] = pcm[i] / 32768
    const expectedExact = computePeaksFromPcm([floats], 48000, 'sha256:x')
    const reducer = new PeaksStreamReducer(48000, 'sha256:x')
    // Split at awkward byte boundaries, including mid-sample.
    let offset = 0
    for (const size of [1, 3, 65_537, 2, 999, 131_072, 5]) {
      reducer.push(bytes.subarray(offset, offset + size))
      offset += size
    }
    reducer.push(bytes.subarray(offset))
    expect(reducer.finish()).toEqual(expectedExact)
  })

  it('reports zero duration for an empty stream', () => {
    const reducer = new PeaksStreamReducer(48000, 'sha256:empty')
    const peaks = reducer.finish()
    expect(peaks.durationSec).toBe(0)
    expect(peaks.min).toEqual([])
    expect(peaks.max).toEqual([])
  })
})

describe('PERF-11 PcmHealthAnalyzer (F-B2)', () => {
  it('matches analyzePcmHealth when fed in mid-frame-split chunks', () => {
    const pcm = samples(48_000 * 2 + 999)
    // Sprinkle rail samples so clipping ranges are exercised.
    for (let i = 1000; i < 1100; i++) pcm[i] = 32767
    const expected = analyzePcmHealth(pcm, { channels: 2, sampleRate: 48000 })
    const analyzer = new PcmHealthAnalyzer({ channels: 2, sampleRate: 48000 })
    let offset = 0
    for (const size of [1, 5, 33_333, 7, 50_000]) {
      analyzer.push(pcm.subarray(offset, offset + size))
      offset += size
    }
    analyzer.push(pcm.subarray(offset))
    expect(analyzer.finish()).toEqual(expected)
  })
})

describe('PERF-11 loudness accumulator (F-B1)', () => {
  it('matches measurePcmLoudness on chunked input', () => {
    const pcm = samples(44_100 * 2)
    const expected = measurePcmLoudness(pcm)
    const accumulator = createPcmLoudnessAccumulator()
    accumulator.push(pcm.subarray(0, 10_000))
    accumulator.push(pcm.subarray(10_000, 10_001))
    accumulator.push(pcm.subarray(10_001))
    const result = accumulator.result()
    expect(result.integratedLufs).toBe(expected.integratedLufs)
    expect(result.truePeakDbfs).toBe(expected.truePeakDbfs)
    expect(result.loudnessRangeLu).toBeUndefined()
  })

  it('reports the silence floor for no samples', () => {
    const result = createPcmLoudnessAccumulator().result()
    expect(result.integratedLufs).toBe(-70)
    expect(result.truePeakDbfs).toBe(-70)
  })
})

describe('PERF-11 tmp sweep (F-B8)', () => {
  it('removes only stale pipeline directories', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'perf11-sweep-test-'))
    try {
      const now = Date.now()
      const old = new Date(now - 3 * 60 * 60_000)
      const mk = async (name: string, when: Date) => {
        const target = path.join(dir, name)
        await mkdir(target)
        await writeFile(path.join(target, 'scratch.bin'), 'x')
        await utimes(target, when, when)
      }
      await mk('renegade-video-stale1', old)
      await mk('renegade-peaks-stale2', old)
      await mk('renegade-video-fresh', new Date(now))
      await mk('unrelated-dir', old)
      await writeFile(path.join(dir, 'renegade-video-a-file'), 'x')
      const report = await sweepStrandedTempDirs({ tmpDir: dir, now })
      expect(report.removed.sort()).toEqual(['renegade-peaks-stale2', 'renegade-video-stale1'])
      expect(report.skippedRecent).toBe(1)
      expect(report.failures).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('PERF-11 video work-level dedupe (F-B10)', () => {
  const setup = async () => {
    const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'perf11-video-dedupe-'))
    const storage = localMediaStorage(mediaDir)
    const sourceBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 1, 2, 3, 4, 5, 6, 7, 8])
    const checksum = `sha256:${createHash('sha256').update(sourceBytes).digest('hex')}`
    await storage.put('site1/source.mp4', sourceBytes, 'video/mp4')
    const outputKey = `site1/video/v1/r${localVideoRecipe.version}/baseline.mp4`
    await storage.put(outputKey, new Uint8Array([9, 9, 9]), 'video/mp4')
    const record: Record<string, unknown> = {
      id: 'v1',
      sourceAsset: 'a1',
      processingState: 'queued',
      recipeKey: localVideoRecipe.key,
      recipeVersion: localVideoRecipe.version,
      metadata: {
        checksum,
        processor: configuredVideoProcessor().provider,
        durationSeconds: 2,
        width: 320,
        height: 240,
      },
      outputs: [
        {
          key: 'baseline',
          filename: 'baseline.mp4',
          storageKey: outputKey,
          mimeType: 'video/mp4',
          checksum: 'sha256:out',
          sizeBytes: 3,
        },
      ],
      attempts: 1,
    }
    const updates: Array<Record<string, unknown>> = []
    const payload = {
      findByID: vi.fn(async (args: Record<string, unknown>) => {
        if (args.collection === 'video-assets') return record
        if (args.collection === 'media-assets')
          return {
            id: 'a1',
            kind: 'video',
            mimeType: 'video/mp4',
            originalBlob: 'b1',
            site: 'site1',
          }
        if (args.collection === 'media-blobs') return { id: 'b1', storageKey: 'site1/source.mp4' }
        throw new Error(`unexpected collection ${String(args.collection)}`)
      }),
      update: vi.fn(async (args: Record<string, unknown>) => {
        updates.push(args)
        return {}
      }),
    }
    const config = {
      storage: { driver: 'local', mediaDir, maxUploadBytes: 10_000_000 },
    } as unknown as import('@/modules/core/config').AppConfig
    return { mediaDir, storage, record, updates, payload, config, outputKey }
  }

  it('reuses prior outputs when every input provably matches', async () => {
    const { mediaDir, payload, config, updates } = await setup()
    try {
      const result = await processVideoAsset(payload as never, config, 'v1')
      expect(result).toEqual({ completed: true, count: 1, deduplicated: true })
      const stateUpdate = updates.find(
        (u) => (u.data as Record<string, unknown>)?.processingState === 'ready',
      )
      expect(stateUpdate).toBeTruthy()
    } finally {
      await rm(mediaDir, { recursive: true, force: true })
    }
  })

  it('regenerates when an output object is missing (self-heal)', async () => {
    const { mediaDir, storage, outputKey, payload, config } = await setup()
    try {
      await storage.remove(outputKey)
      // Falls through to the real processor, which rejects the fake MP4 —
      // the rejection itself proves the dedupe path was not taken.
      await expect(processVideoAsset(payload as never, config, 'v1')).rejects.toThrow()
    } finally {
      await rm(mediaDir, { recursive: true, force: true })
    }
  })

  it('force bypasses the dedupe', async () => {
    const { mediaDir, payload, config } = await setup()
    try {
      await expect(
        processVideoAsset(payload as never, config, 'v1', { force: true }),
      ).rejects.toThrow()
    } finally {
      await rm(mediaDir, { recursive: true, force: true })
    }
  })
})
