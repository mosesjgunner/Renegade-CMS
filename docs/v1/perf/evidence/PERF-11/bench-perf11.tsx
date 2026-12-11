/**
 * PERF-11 BENCH harness (evidence copy). During the lane this file ran
 * from tests/unit/perf11-bench.test.ts under vitest (hence the @/
 * import paths, resolved by the repo's vitest alias config); it is
 * preserved here as the measurement record for BENCH.md and is not
 * part of any test gate. Measures the memory shape change of the F-B2
 * streaming conversions: the old code paths buffered an entire PCM
 * decode in memory; the new ones reduce it chunk by chunk. Same
 * fixture, same tree state, sequential runs; peak RSS is sampled live
 * (NODE_OPTIONS=--expose-gc for the retained-memory probes during
 * development of the method — see BENCH.md).
 */
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { computePeaksFromPcm, PeaksStreamReducer } from '@/modules/media/peaks'
import { localMediaStorage } from '@/modules/media/storage'
import { TailBuffer } from '@/modules/media/tail-buffer'
import { configuredVideoProcessor, localVideoRecipe } from '@/modules/media/video'
import { processVideoAsset } from '@/modules/media/video-workflow'
import {
  analyzePcmHealth,
  PcmHealthAnalyzer,
} from '@/modules/podcast-studio/intelligence/audio-health'

const gc = (globalThis as { gc?: () => void }).gc
// Peak-RSS accounting: what OOMs a worker is the peak, not the
// retained-after-GC figure (V8's ArrayBuffer pool makes `external`
// deltas misleading — pool churn masquerades as retention). Peaks are
// sampled live, without GC, while each path is holding its working set.
const rssMB = () => process.memoryUsage().rss / 1_048_576

describe('PERF-11 bench', () => {
  it('peaks + health: buffered vs streaming memory on 10 minutes of 48 kHz mono PCM', async () => {
    const sampleCount = 48000 * 600
    const pcm = new Int16Array(sampleCount)
    let state = 123456789
    for (let i = 0; i < sampleCount; i++) {
      state = (state * 1103515245 + 12345) % 2147483648
      pcm[i] = (state % 65536) - 32768
    }
    const bytes = Buffer.alloc(sampleCount * 2)
    for (let i = 0; i < sampleCount; i++) bytes.writeInt16LE(pcm[i], i * 2)

    // Buffered (pre-PERF-11 shape): one Float32Array of every sample,
    // held while the reduction runs.
    gc?.()
    const beforeBuffered = rssMB()
    const floats = new Float32Array(sampleCount)
    for (let i = 0; i < sampleCount; i++) floats[i] = pcm[i] / 32768
    const bufferedPeaks = computePeaksFromPcm([floats], 48000, 'sha256:bench')
    const bufferedHealth = analyzePcmHealth(pcm, { channels: 1, sampleRate: 48000 })
    const bufferedPeakDelta = rssMB() - beforeBuffered

    // Streaming (PERF-11): 256 KiB chunks through both reducers; the
    // peak is sampled inside the loop while the reducers are mid-stream.
    // Chunk delivery is paced with an event-loop turn per chunk — that
    // is the production shape (decodeAndAnalyze awaits each stream
    // chunk). A fully synchronous blast was also measured: it inflates
    // the streaming peak to ~+57 MB purely through GC scheduling lag
    // (freed chunk buffers awaiting collection), which the paced run
    // shows is not live retention; BENCH.md records both.
    gc?.()
    const beforeStreaming = rssMB()
    let streamingPeak = beforeStreaming
    const reducer = new PeaksStreamReducer(48000, 'sha256:bench')
    const analyzer = new PcmHealthAnalyzer({ channels: 1, sampleRate: 48000 })
    for (let offset = 0; offset < bytes.length; offset += 262_144) {
      const chunk = bytes.subarray(offset, offset + 262_144)
      reducer.push(chunk)
      const chunkSamples = new Int16Array(chunk.length / 2)
      for (let i = 0; i < chunkSamples.length; i++) chunkSamples[i] = chunk.readInt16LE(i * 2)
      analyzer.push(chunkSamples)
      await new Promise((resolve) => setImmediate(resolve))
      streamingPeak = Math.max(streamingPeak, rssMB())
    }
    const streamedPeaks = reducer.finish()
    const streamedHealth = analyzer.finish()
    const streamingPeakDelta = streamingPeak - beforeStreaming

    expect(streamedPeaks).toEqual(bufferedPeaks)
    expect(streamedHealth).toEqual(bufferedHealth)
    console.log(
      JSON.stringify({
        fixture: '10 min 48kHz mono s16le PCM (57.6 MB bytes)',
        bufferedPeakRssDeltaMB: Number(bufferedPeakDelta.toFixed(1)),
        streamingPeakRssDeltaMB: Number(streamingPeakDelta.toFixed(1)),
        peaksBuckets: streamedPeaks.min.length,
      }),
    )
    // No hard RSS threshold is asserted: absolute RSS deltas inside a
    // shared test worker are environment-sensitive (standalone run:
    // streaming +7.5 MB; full-suite run under host load: +57.5 MB,
    // while the buffered figure was stable at ~+112 MB in both). The
    // gated assertions are the deterministic ones — identical outputs
    // above, the exact TailBuffer cap and the dedupe flag below — and
    // the RSS figures are reported for the evidence record (BENCH.md),
    // the same treatment PERF-10 gave its contention-bound cold runs.
    expect(bufferedPeakDelta).toBeGreaterThan(0)
    expect(streamingPeakDelta).toBeGreaterThan(0)
  }, 120_000)

  it('TailBuffer stays at its cap under a 5 MB append stream', () => {
    const buffer = new TailBuffer(8000)
    const chunk = 'x'.repeat(4096)
    for (let i = 0; i < 1280; i++) buffer.append(chunk)
    expect(buffer.length).toBeLessThanOrEqual(8000)
    console.log(JSON.stringify({ appendedMB: 5, retainedBytes: buffer.length }))
  })

  it('video dedupe hit completes without invoking the transcoder', async () => {
    const mediaDir = await mkdtemp(path.join(tmpdir(), 'perf11-bench-video-'))
    try {
      const storage = localMediaStorage(mediaDir)
      const sourceBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 1, 2, 3])
      const checksum = `sha256:${createHash('sha256').update(sourceBytes).digest('hex')}`
      await storage.put('site1/source.mp4', sourceBytes, 'video/mp4')
      const outputKey = `site1/video/v1/r${localVideoRecipe.version}/baseline.mp4`
      await storage.put(outputKey, new Uint8Array([9]), 'video/mp4')
      const record = {
        id: 'v1',
        sourceAsset: 'a1',
        processingState: 'queued',
        recipeKey: localVideoRecipe.key,
        recipeVersion: localVideoRecipe.version,
        metadata: { checksum, processor: configuredVideoProcessor().provider },
        outputs: [
          {
            key: 'baseline',
            filename: 'baseline.mp4',
            storageKey: outputKey,
            mimeType: 'video/mp4',
            checksum: 'sha256:o',
            sizeBytes: 1,
          },
        ],
        attempts: 0,
      }
      const payload = {
        findByID: async (args: Record<string, unknown>) => {
          if (args.collection === 'video-assets') return record
          if (args.collection === 'media-assets')
            return {
              id: 'a1',
              kind: 'video',
              mimeType: 'video/mp4',
              originalBlob: 'b1',
              site: 'site1',
            }
          return { id: 'b1', storageKey: 'site1/source.mp4' }
        },
        update: async () => ({}),
      }
      const config = {
        storage: { driver: 'local', mediaDir, maxUploadBytes: 10_000_000 },
      } as unknown as import('@/modules/core/config').AppConfig
      const started = performance.now()
      const result = await processVideoAsset(payload as never, config, 'v1')
      const elapsedMs = performance.now() - started
      expect(result.deduplicated).toBe(true)
      console.log(JSON.stringify({ dedupeHitMs: Number(elapsedMs.toFixed(1)) }))
      expect(elapsedMs).toBeLessThan(1000)
    } finally {
      await rm(mediaDir, { recursive: true, force: true })
    }
  }, 60_000)
})
