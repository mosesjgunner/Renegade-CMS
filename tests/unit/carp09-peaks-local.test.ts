/**
 * CARP-09 — local waveform peaks.
 *
 * The browser preview reducer must produce the identical format-v1
 * object the server pipeline stores for the same PCM (fixture-pinned,
 * exact — the reduction is integer/deterministic), must label itself
 * advisory, must cache by source/version, and must fail with typed
 * errors (never a silent zero-peaks artifact) on corrupt, unsupported
 * or out-of-bound input.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { beforeAll, describe, expect, it } from 'vitest'

import { computePeaksFromPcm, type WaveformPeaksData } from '../../src/modules/media/peaks-core'
import {
  LocalPeaksCache,
  LocalPeaksError,
  computeLocalPeaks,
  decodeWavPcm,
  DEFAULT_LOCAL_PEAKS_LIMITS,
} from '../../src/modules/media/peaks-local'
import { materializeBinaryFixtures } from '../fixtures/carp-0911-prep/decode'

const fixtureDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/carp-0911-prep',
)

beforeAll(async () => {
  await materializeBinaryFixtures()
})

const buildWav = (options: {
  sampleRate?: number
  channels?: number
  bits?: 16 | 24 | 32
  format?: 1 | 3
  samples?: number[]
}): Uint8Array => {
  const sampleRate = options.sampleRate ?? 48000
  const channels = options.channels ?? 1
  const bits = options.bits ?? 16
  const format = options.format ?? 1
  const samples = options.samples ?? [0, 16384, -16384, 32767]
  const bytesPerSample = bits / 8
  const dataBytes = samples.length * bytesPerSample * channels
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, format, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * bytesPerSample, true)
  view.setUint16(32, channels * bytesPerSample, true)
  view.setUint16(34, bits, true)
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)
  samples.forEach((sample, index) => {
    for (let channel = 0; channel < channels; channel++) {
      const offset = 44 + (index * channels + channel) * bytesPerSample
      if (format === 3) view.setFloat32(offset, sample, true)
      else if (bits === 16) view.setInt16(offset, sample, true)
      else if (bits === 24) {
        view.setUint8(offset, sample & 0xff)
        view.setUint8(offset + 1, (sample >> 8) & 0xff)
        view.setUint8(offset + 2, (sample >> 16) & 0xff)
      } else if (bits === 32) view.setInt32(offset, sample, true)
    }
  })
  return new Uint8Array(buffer)
}

describe('CARP-09 local peaks — fixture parity with the canonical reducer', () => {
  it('deep-equals waveform/reference-peaks.json for the fixture WAV', async () => {
    const wav = await readFile(path.join(fixtureDir, 'waveform/source.wav'))
    const reference = JSON.parse(
      (await readFile(path.join(fixtureDir, 'waveform/reference-peaks.json'))).toString('utf8'),
    ) as WaveformPeaksData
    const result = computeLocalPeaks(new Uint8Array(wav), {
      sourceChecksum: reference.sourceChecksum,
      cache: new LocalPeaksCache(),
    })
    expect(result.data).toEqual(reference)
    expect(result.data.durationSec).toBe(2.5)
    expect(result.data.min).toHaveLength(250)
    // Advisory labelling: a preview, never the canonical artifact.
    expect(result.provenance).toBe('local-preview')
    expect(result.canonical).toBe(false)
    expect(result.cache).toBe('miss')
  })

  it('serves the second compute for one source from the cache, keyed by checksum + version', async () => {
    const wav = await readFile(path.join(fixtureDir, 'waveform/source.wav'))
    const cache = new LocalPeaksCache()
    const first = computeLocalPeaks(new Uint8Array(wav), {
      sourceChecksum: 'sha256:fixture',
      cache,
    })
    const second = computeLocalPeaks(new Uint8Array([1, 2, 3]), {
      sourceChecksum: 'sha256:fixture',
      cache,
    })
    expect(second.cache).toBe('hit')
    expect(second.data).toBe(first.data)
    expect(cache.size).toBe(1)
  })

  it('merges stereo channels by extremes, identical to computePeaksFromPcm', () => {
    const wav = buildWav({ channels: 2, samples: [1000, -2000, 3000, -4000, 5000, -6000] })
    const decoded = decodeWavPcm(wav, DEFAULT_LOCAL_PEAKS_LIMITS)
    expect(decoded.frames).toBe(6)
    const viaLocal = computeLocalPeaks(wav, {
      sourceChecksum: 'sha256:stereo',
      cache: new LocalPeaksCache(),
    })
    const direct = computePeaksFromPcm(decoded.channels, 48000, 'sha256:stereo')
    expect(viaLocal.data).toEqual(direct)
  })

  it('decodes float32 WAV and resamples a non-48k source to the working rate', () => {
    const wav = buildWav({
      format: 3,
      bits: 32,
      sampleRate: 24000,
      samples: [0.5, -0.5, 0.25, -0.25],
    })
    const result = computeLocalPeaks(wav, {
      sourceChecksum: 'sha256:float',
      cache: new LocalPeaksCache(),
    })
    expect(result.data.sampleRate).toBe(48000)
    expect(result.data.durationSec).toBeCloseTo(4 / 24000, 3)
    expect(Math.max(...result.data.max)).toBeGreaterThan(0)
  })
})

describe('CARP-09 local peaks — typed failures, never silent zeros', () => {
  const expectCode = (run: () => unknown, code: string) => {
    try {
      run()
    } catch (error) {
      expect(error).toBeInstanceOf(LocalPeaksError)
      expect((error as LocalPeaksError).code).toBe(code)
      return
    }
    throw new Error(`expected LocalPeaksError ${code}`)
  }

  it('rejects a corrupt header', () => {
    const bytes = new Uint8Array(64).fill(7)
    expectCode(
      () => computeLocalPeaks(bytes, { sourceChecksum: 'sha256:x', cache: new LocalPeaksCache() }),
      'corrupt-wav',
    )
  })

  it('rejects empty PCM', () => {
    const wav = buildWav({ samples: [] })
    expectCode(
      () => computeLocalPeaks(wav, { sourceChecksum: 'sha256:x', cache: new LocalPeaksCache() }),
      'empty-pcm',
    )
  })

  it('rejects an unsupported encoding (24-bit PCM) and >2 channels', () => {
    expectCode(
      () =>
        computeLocalPeaks(buildWav({ bits: 24 }), {
          sourceChecksum: 'sha256:x',
          cache: new LocalPeaksCache(),
        }),
      'unsupported-format',
    )
    expectCode(
      () =>
        computeLocalPeaks(buildWav({ channels: 4 }), {
          sourceChecksum: 'sha256:x',
          cache: new LocalPeaksCache(),
        }),
      'unsupported-format',
    )
  })

  it('enforces the byte and duration bounds', () => {
    const wav = buildWav({ samples: [1, 2, 3, 4] })
    expectCode(
      () =>
        computeLocalPeaks(wav, {
          sourceChecksum: 'sha256:x',
          cache: new LocalPeaksCache(),
          limits: { maxBytes: 10 },
        }),
      'too-large',
    )
    expectCode(
      () =>
        computeLocalPeaks(wav, {
          sourceChecksum: 'sha256:x',
          cache: new LocalPeaksCache(),
          limits: { maxDurationSeconds: 0 },
        }),
      'duration-bound',
    )
  })
})
