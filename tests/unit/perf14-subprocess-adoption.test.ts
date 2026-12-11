/**
 * PERF-14 / F-B12 adoption proofs: the remaining spawn sites the
 * PERF-12 filing named (podcast render probe, media peaks decode,
 * podcast audio-health, creator-studio tracked execFile, live relay)
 * now push real sampler metrics into their sinks. Real binaries,
 * guarded like the other ffmpeg suites: runners without ffmpeg skip
 * instead of failing on ENOENT.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { SubprocessMetrics } from '../../src/modules/core/subprocess-metrics'
import { execFileTracked } from '../../src/modules/core/tracked-exec'
import { generatePeaksForBytes } from '../../src/modules/media/peaks'
import { measureFileHealth } from '../../src/modules/podcast-studio/intelligence/audio-health'
import { createFfmpegRelaySpawner } from '../../src/modules/podcast-studio/live/relay-process'
import { probeAudioFile } from '../../src/modules/podcast-studio/render/render'
import { hasFfmpegBinaries } from '../helpers/ffmpeg-availability'

/** One second of 48 kHz mono sine as a minimal PCM WAV. */
const sineWavBytes = (): Buffer => {
  const frames = 48_000
  const buf = Buffer.alloc(44 + frames * 2)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + frames * 2, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(48_000, 24)
  buf.writeUInt32LE(48_000 * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(frames * 2, 40)
  for (let i = 0; i < frames; i++) {
    buf.writeInt16LE(Math.round(16_000 * Math.sin(2 * Math.PI * 440 * (i / 48_000))), 44 + i * 2)
  }
  return buf
}

const expectRealMetrics = (metrics: SubprocessMetrics[], count: number) => {
  expect(metrics).toHaveLength(count)
  for (const entry of metrics) {
    expect(entry.accountingSource).toBe('proc')
    expect(entry.peakRssBytes).toBeGreaterThan(0)
    expect(entry.wallMs).toBeGreaterThan(0)
  }
}

describe.skipIf(!hasFfmpegBinaries)('PERF-14 F-B12 adoption at the remaining spawn sites', () => {
  let directory: string
  let wavPath: string

  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'perf14-adoption-'))
    wavPath = path.join(directory, 'tone.wav')
    await writeFile(wavPath, sineWavBytes())
  })

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('podcast render probe (probeAudioFile) reports its ffprobe', async () => {
    const metrics: SubprocessMetrics[] = []
    const probe = await probeAudioFile(wavPath, undefined, metrics)
    expect(probe.durationSec).toBeGreaterThan(0.9)
    expectRealMetrics(metrics, 1)
  })

  it('media peaks decode reports its ffmpeg', async () => {
    const metrics: SubprocessMetrics[] = []
    const peaks = await generatePeaksForBytes(sineWavBytes(), { metrics })
    expect(peaks.min.length).toBeGreaterThan(0)
    expectRealMetrics(metrics, 1)
  })

  it('podcast audio-health reports both its probe and its decode', async () => {
    const metrics: SubprocessMetrics[] = []
    const health = await measureFileHealth(wavPath, { metrics })
    expect(health.durationSec).toBeGreaterThan(0.9)
    expectRealMetrics(metrics, 2)
  })

  it('live relay spawner tracks the ffmpeg process until exit', async () => {
    const spawner = createFfmpegRelaySpawner()
    const handle = spawner(['-version'], { kind: 'file', path: wavPath })
    const exited = await new Promise<{ code: number | null }>((resolve) => {
      handle.onExit((code) => resolve({ code }))
    })
    expect(exited.code).toBe(0)
    const metrics = handle.subprocessMetrics?.()
    expect(metrics).toBeDefined()
    expect(metrics!.accountingSource).toBe('proc')
    expect(metrics!.wallMs).toBeGreaterThan(0)
  })
})

describe('PERF-14 tracked execFile (creator-studio command adapters)', () => {
  it('resolves with stdout and reports the command metrics', async () => {
    const metrics: SubprocessMetrics[] = []
    const { stdout } = await execFileTracked(
      process.execPath,
      ['-e', 'process.stdout.write("tracked-ok")'],
      { timeout: 30_000, maxBuffer: 64 * 1024 },
      metrics,
    )
    expect(stdout).toBe('tracked-ok')
    expect(metrics).toHaveLength(1)
    expect(metrics[0].wallMs).toBeGreaterThan(0)
  })

  it('rejects with the execFile error and still reports metrics', async () => {
    const metrics: SubprocessMetrics[] = []
    await expect(
      execFileTracked(
        process.execPath,
        ['-e', 'process.exit(3)'],
        { timeout: 30_000, maxBuffer: 64 * 1024 },
        metrics,
      ),
    ).rejects.toMatchObject({ code: 3 })
    expect(metrics).toHaveLength(1)
  })
})
