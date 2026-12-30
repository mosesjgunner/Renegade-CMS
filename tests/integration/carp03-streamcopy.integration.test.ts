import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { hasFfmpeg, hasFfprobe } from '../helpers/ffmpeg-availability'
import { resolveFfmpegBinary, resolveFfprobeBinary } from '../../src/modules/media/ffmpeg'

const resolveFfmpegCommand = resolveFfmpegBinary
const resolveFfprobeCommand = resolveFfprobeBinary
import { LocalFfmpegVideoProcessor, localVideoRecipe } from '../../src/modules/media/video'

/**
 * CARP-03 integration: the streamcopy delivery path against real
 * FFmpeg-generated fixtures. The gate under test: zero stream encodes
 * when delivery can reuse all encoded streams, verified per artifact
 * (decoded-frame hashes, segment keyframe starts, seek agreement),
 * and an honest encode — disclosed in the receipt — whenever a
 * delivery budget or an unprovable source demands one.
 */

const run = promisify(execFile)
const processor = new LocalFfmpegVideoProcessor()
const TEST_TIMEOUT = 240_000

let dir = ''
const fixture = new Map<string, Buffer>()

const sha = (bytes: Buffer | Uint8Array) =>
  `sha256:${createHash('sha256').update(bytes).digest('hex')}`

async function generate(name: string, args: string[]) {
  const out = path.join(dir, name)
  await run(resolveFfmpegCommand(), ['-hide_banner', '-loglevel', 'error', '-y', ...args, out], {
    maxBuffer: 64 * 1024 * 1024,
  })
  fixture.set(name, await readFile(out))
}

async function probeBytes(bytes: Buffer, name: string) {
  const file = path.join(dir, `probe-${name}`)
  await writeFile(file, bytes)
  const { stdout } = await run(
    resolveFfprobeCommand(),
    [
      '-v',
      'error',
      '-show_streams',
      '-show_format',
      '-show_entries',
      'stream_side_data=rotation',
      '-of',
      'json',
      file,
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  )
  return JSON.parse(stdout) as {
    streams: Array<Record<string, unknown>>
    format: Record<string, unknown>
  }
}

const videoStream = (probe: Awaited<ReturnType<typeof probeBytes>>) =>
  probe.streams.find((stream) => stream.codec_type === 'video')
const audioStream = (probe: Awaited<ReturnType<typeof probeBytes>>) =>
  probe.streams.find((stream) => stream.codec_type === 'audio')

const output = (
  result: Awaited<ReturnType<typeof processor.process>>,
  key: string,
  mimeType: string,
) => result.outputs.find((item) => item.key === key && item.mimeType === mimeType)

/** Patch a tkhd display matrix to -90 degrees (ffmpeg 9 ignores rotate metadata tags). */
function withTkhdRotation(source: Buffer): Buffer {
  const bytes = Buffer.from(source)
  const typeAt = bytes.indexOf('tkhd')
  if (typeAt < 0) throw new Error('fixture has no tkhd')
  const matrixAt = typeAt - 4 + 48
  const matrix = [0, 0x10000, 0, -0x10000, 0, 0, 0, 0, 0x40000000]
  matrix.forEach((value, index) => bytes.writeInt32BE(value, matrixAt + index * 4))
  return bytes
}

beforeAll(async () => {
  if (!hasFfmpeg || !hasFfprobe) return
  dir = await mkdtemp(path.join(tmpdir(), 'carp03-fixtures-'))
  const av = (extra: string[] = []) => [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=30:duration=6',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=6',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-colorspace',
    'bt709',
    '-g',
    '60',
    '-c:a',
    'aac',
    '-profile:a',
    'aac_low',
    '-ac',
    '2',
    ...extra,
  ]
  await generate('conforming.mp4', [...av(), '-movflags', '+faststart'])
  await generate('conforming-nofs.mp4', av())
  await generate('long-gop.mp4', [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=30:duration=6',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=6',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '240',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
  ])
  await generate('wide.mp4', [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1920x1080:rate=30:duration=6',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=6',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '60',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
  ])
  await generate('noaudio.mp4', [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=30:duration=6',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '60',
    '-an',
    '-movflags',
    '+faststart',
  ])
  await generate('ac3.mp4', [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=30:duration=6',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=6',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '60',
    '-c:a',
    'ac3',
    '-movflags',
    '+faststart',
  ])
  // VFR: 3s at 15fps concatenated with 3s at 60fps, stream-copied.
  await generate('vfr-a.mp4', [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=15:duration=3',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '30',
    '-an',
  ])
  await generate('vfr-b.mp4', [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=60:duration=3',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '120',
    '-an',
  ])
  await writeFile(
    path.join(dir, 'vfr-list.txt'),
    `file '${path.join(dir, 'vfr-a.mp4')}'\nfile '${path.join(dir, 'vfr-b.mp4')}'\n`,
  )
  await run(
    resolveFfmpegCommand(),
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      path.join(dir, 'vfr-list.txt'),
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      path.join(dir, 'vfr.mp4'),
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  )
  fixture.set('vfr.mp4', await readFile(path.join(dir, 'vfr.mp4')))
  fixture.set('rotated.mp4', withTkhdRotation(fixture.get('conforming.mp4')!))
  const conforming = fixture.get('conforming.mp4')!
  fixture.set('truncated.mp4', conforming.subarray(0, Math.floor(conforming.byteLength * 0.4)))
}, 300_000)

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

describe.skipIf(!hasFfmpeg || !hasFfprobe)('CARP-03 streamcopy delivery (real FFmpeg)', () => {
  it(
    'delivers a conforming fast-start source with ZERO stream encodes, verified',
    async () => {
      const source = fixture.get('conforming.mp4')!
      const result = await processor.process({
        source,
        recipe: localVideoRecipe,
        delivery: { streamcopy: true },
      })
      const delivery = result.delivery!
      expect(delivery.mode).toBe('streamcopy-delivery')
      expect(delivery.plan!.baseline.action).toBe('reuse-original')
      expect(delivery.plan!.hls.action).toBe('streamcopy')
      expect(delivery.streamEncodeCalls).toBe(0)
      expect(delivery.verificationStatus).toBe('verified')
      expect(delivery.artifacts.every((artifact) => artifact.status === 'verified')).toBe(true)
      const baseline = output(result, 'baseline', 'video/mp4')!
      expect(sha(baseline.bytes)).toBe(sha(source))
      const segments = result.outputs.filter((item) => item.mimeType === 'video/mp2t')
      expect(segments.length).toBeGreaterThanOrEqual(1)
    },
    TEST_TIMEOUT,
  )

  it(
    'remuxes a non-fast-start conforming source with zero encodes',
    async () => {
      const source = fixture.get('conforming-nofs.mp4')!
      const result = await processor.process({
        source,
        recipe: localVideoRecipe,
        delivery: { streamcopy: true },
      })
      expect(result.delivery!.plan!.baseline.action).toBe('remux')
      expect(result.delivery!.streamEncodeCalls).toBe(0)
      expect(result.delivery!.verificationStatus).toBe('verified')
      const baseline = output(result, 'baseline', 'video/mp4')!
      expect(sha(baseline.bytes)).not.toBe(sha(source))
      const probe = await probeBytes(Buffer.from(baseline.bytes), 'remux-baseline.mp4')
      expect(videoStream(probe)?.codec_name).toBe('h264')
    },
    TEST_TIMEOUT,
  )

  it(
    'keeps the legacy path byte-behavior when the flag is off (two encodes, disclosed)',
    async () => {
      const result = await processor.process({
        source: fixture.get('conforming.mp4')!,
        recipe: localVideoRecipe,
        delivery: { streamcopy: false },
      })
      expect(result.delivery!.mode).toBe('legacy-encode')
      expect(result.delivery!.streamEncodeCalls).toBe(2)
      const baseline = output(result, 'baseline', 'video/mp4')!
      const probe = await probeBytes(Buffer.from(baseline.bytes), 'legacy-baseline.mp4')
      expect(videoStream(probe)?.codec_name).toBe('h264')
    },
    TEST_TIMEOUT,
  )

  it(
    'packages HLS from the single baseline encode for a long-GOP source (one encode)',
    async () => {
      const result = await processor.process({
        source: fixture.get('long-gop.mp4')!,
        recipe: localVideoRecipe,
        delivery: { streamcopy: true },
      })
      expect(result.delivery!.plan!.baseline.reasons).toContain('keyframe_interval_too_long')
      expect(result.delivery!.plan!.hls.action).toBe('package-shared-encode')
      expect(result.delivery!.streamEncodeCalls).toBe(1)
      expect(result.delivery!.verificationStatus).toBe('verified')
    },
    TEST_TIMEOUT,
  )

  it(
    'streamcopies 1080p HLS at source resolution while the baseline encodes down (one encode)',
    async () => {
      const result = await processor.process({
        source: fixture.get('wide.mp4')!,
        recipe: localVideoRecipe,
        delivery: { streamcopy: true },
      })
      expect(result.delivery!.plan!.baseline.action).toBe('encode')
      expect(result.delivery!.plan!.hls.action).toBe('streamcopy')
      expect(result.delivery!.streamEncodeCalls).toBe(1)
      const baseline = output(result, 'baseline', 'video/mp4')!
      expect(baseline.width).toBe(1280)
      const segment = result.outputs.find((item) => item.mimeType === 'video/mp2t')!
      const probe = await probeBytes(Buffer.from(segment.bytes), 'wide-segment.ts')
      expect(videoStream(probe)?.width).toBe(1920)
    },
    TEST_TIMEOUT,
  )

  it(
    'encodes a VFR source and discloses the reason',
    async () => {
      const result = await processor.process({
        source: fixture.get('vfr.mp4')!,
        recipe: localVideoRecipe,
        delivery: { streamcopy: true },
      })
      expect(result.delivery!.plan!.baseline.reasons).toContain('variable_frame_rate')
      expect(result.delivery!.streamEncodeCalls).toBeGreaterThanOrEqual(1)
      expect(result.delivery!.verificationStatus).toBe('verified')
    },
    TEST_TIMEOUT,
  )

  it(
    'encodes a rotated source upright instead of copying the rotation',
    async () => {
      const result = await processor.process({
        source: fixture.get('rotated.mp4')!,
        recipe: localVideoRecipe,
        delivery: { streamcopy: true },
      })
      expect(result.delivery!.plan!.baseline.reasons).toContain('rotation_present')
      const baseline = output(result, 'baseline', 'video/mp4')!
      expect(baseline.width).toBe(720)
      expect(baseline.height).toBe(1280)
      const probe = await probeBytes(Buffer.from(baseline.bytes), 'rotated-baseline.mp4')
      const video = videoStream(probe)!
      expect(video.width).toBe(720)
      const sideData = (video.side_data_list ?? []) as Array<Record<string, unknown>>
      expect(sideData.some((entry) => 'rotation' in entry)).toBe(false)
    },
    TEST_TIMEOUT,
  )

  it(
    'copies a video-only source with zero encodes',
    async () => {
      const result = await processor.process({
        source: fixture.get('noaudio.mp4')!,
        recipe: localVideoRecipe,
        delivery: { streamcopy: true },
      })
      expect(result.delivery!.streamEncodeCalls).toBe(0)
      const baseline = output(result, 'baseline', 'video/mp4')!
      const probe = await probeBytes(Buffer.from(baseline.bytes), 'noaudio-baseline.mp4')
      expect(audioStream(probe)).toBeUndefined()
    },
    TEST_TIMEOUT,
  )

  it(
    'encodes an unsupported audio codec to AAC and discloses it',
    async () => {
      const result = await processor.process({
        source: fixture.get('ac3.mp4')!,
        recipe: localVideoRecipe,
        delivery: { streamcopy: true },
      })
      expect(result.delivery!.plan!.baseline.reasons).toContain('unsupported_audio_codec')
      expect(result.delivery!.streamEncodeCalls).toBeGreaterThanOrEqual(1)
      const baseline = output(result, 'baseline', 'video/mp4')!
      const probe = await probeBytes(Buffer.from(baseline.bytes), 'ac3-baseline.mp4')
      expect(audioStream(probe)?.codec_name).toBe('aac')
    },
    TEST_TIMEOUT,
  )

  it(
    'rejects a truncated source on the delivery path instead of publishing anything',
    async () => {
      // A 40%-truncated file (headers intact, essence missing) never
      // publishes on the delivery path: a processing stage or the
      // duration verification rejects it. The legacy path predates
      // that proof and tolerates the truncation exactly as v2 did —
      // flag-off behavior is unchanged by design; the gap is recorded
      // in the CARP-03 RESULT.
      await expect(
        processor.process({
          source: fixture.get('truncated.mp4')!,
          recipe: localVideoRecipe,
          delivery: { streamcopy: true },
        }),
      ).rejects.toThrow()
    },
    TEST_TIMEOUT,
  )

  it(
    'produces identical output checksums under concurrent replay',
    async () => {
      const source = fixture.get('conforming.mp4')!
      const [a, b] = await Promise.all([
        processor.process({ source, recipe: localVideoRecipe, delivery: { streamcopy: true } }),
        processor.process({ source, recipe: localVideoRecipe, delivery: { streamcopy: true } }),
      ])
      const checksums = (result: typeof a) =>
        result.outputs.map((item) => `${item.key}:${item.mimeType}:${item.checksum}`).sort()
      expect(checksums(a)).toEqual(checksums(b))
    },
    TEST_TIMEOUT,
  )

  it(
    'honors cancellation during a long encode',
    async () => {
      const controller = new AbortController()
      const pending = processor.process({
        source: fixture.get('wide.mp4')!,
        recipe: localVideoRecipe,
        delivery: { streamcopy: false },
        signal: controller.signal,
      })
      setTimeout(() => controller.abort(), 150)
      await expect(pending).rejects.toThrow()
    },
    TEST_TIMEOUT,
  )
})
