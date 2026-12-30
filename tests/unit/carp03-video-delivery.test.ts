import { describe, expect, it } from 'vitest'

import {
  assessHlsSegments,
  classifyVideoDelivery,
  deliveryFingerprint,
  frameHashesEqual,
  isFastStartMp4,
  streamcopyEnabledFromEnv,
  type DetailedVideoProbe,
  type HlsSegmentFact,
} from '../../src/modules/media/video-delivery'

/** A fully proven-compatible 720p AVC/AAC source; tests mutate one fact at a time. */
const facts = (overrides: Partial<DetailedVideoProbe> = {}): DetailedVideoProbe => ({
  durationSeconds: 12,
  width: 1280,
  height: 720,
  container: 'mov,mp4,m4a,3gp,3g2,mj2',
  videoCodec: 'h264',
  audioCodec: 'aac',
  checksum: 'sha256:source',
  sizeBytes: 4_800_000,
  videoProfile: 'High',
  videoLevel: 31,
  pixelFormat: 'yuv420p',
  colorSpace: 'bt709',
  colorTransfer: 'bt709',
  colorPrimaries: 'bt709',
  videoBitrateBps: 2_800_000,
  frameCount: 360,
  averageFrameRate: 30,
  rotationDegrees: 0,
  fastStart: true,
  encrypted: false,
  audioProfile: 'LC',
  audioChannels: 2,
  audioSampleRate: 48000,
  audioBitrateBps: 128_000,
  packetAnalysis: {
    keyframeIntervalMaxSeconds: 2,
    firstPacketPtsSeconds: 0,
    variableFrameRate: false,
    monotonicPts: true,
  },
  ...overrides,
})

describe('CARP-03 delivery classifier', () => {
  it('copies a conforming fast-start source end to end with zero encodes', () => {
    const plan = classifyVideoDelivery(facts())
    expect(plan.baseline.action).toBe('reuse-original')
    expect(plan.hls.action).toBe('streamcopy')
    expect(plan.plannedStreamEncodeCalls).toBe(0)
    expect(plan.byteBudgetEncode).toBe(false)
  })

  it('remuxes a conforming source that is not fast-start', () => {
    const plan = classifyVideoDelivery(facts({ fastStart: false }))
    expect(plan.baseline.action).toBe('remux')
    expect(plan.baseline.reasons).toContain('compatible_remux_faststart')
    expect(plan.hls.action).toBe('streamcopy')
    expect(plan.plannedStreamEncodeCalls).toBe(0)
  })

  it('refuses copy for a long GOP and packages HLS from the single baseline encode', () => {
    const plan = classifyVideoDelivery(
      facts({
        packetAnalysis: {
          keyframeIntervalMaxSeconds: 8,
          firstPacketPtsSeconds: 0,
          variableFrameRate: false,
          monotonicPts: true,
        },
      }),
    )
    expect(plan.baseline.action).toBe('encode')
    expect(plan.baseline.reasons).toContain('keyframe_interval_too_long')
    expect(plan.hls.action).toBe('package-shared-encode')
    expect(plan.plannedStreamEncodeCalls).toBe(1)
  })

  it('keeps 1080p HLS at source resolution via streamcopy while the baseline encodes down', () => {
    const plan = classifyVideoDelivery(
      facts({ width: 1920, height: 1080, videoBitrateBps: 9_000_000 }),
    )
    expect(plan.baseline.action).toBe('encode')
    expect(plan.baseline.reasons).toContain('width_exceeds_profile')
    expect(plan.hls.action).toBe('streamcopy')
    expect(plan.plannedStreamEncodeCalls).toBe(1)
  })

  it('encodes VFR, rotated, encrypted, HDR and unknown sources — never copies', () => {
    const vfr = classifyVideoDelivery(
      facts({
        packetAnalysis: {
          keyframeIntervalMaxSeconds: 2,
          firstPacketPtsSeconds: 0,
          variableFrameRate: true,
          monotonicPts: true,
        },
      }),
    )
    expect(vfr.baseline.action).toBe('encode')
    expect(vfr.baseline.reasons).toContain('variable_frame_rate')

    const rotated = classifyVideoDelivery(facts({ rotationDegrees: -90 }))
    expect(rotated.baseline.reasons).toContain('rotation_present')
    expect(rotated.plannedStreamEncodeCalls).toBe(1) // shared packaging at 720p

    const encrypted = classifyVideoDelivery(facts({ encrypted: true }))
    expect(encrypted.baseline.reasons).toContain('encrypted_input')
    expect(encrypted.hls.action).not.toBe('streamcopy')

    const hdr = classifyVideoDelivery(
      facts({ colorTransfer: 'smpte2084', colorPrimaries: 'bt2020' }),
    )
    expect(hdr.baseline.reasons).toContain('hdr_color')

    const unknown = classifyVideoDelivery(facts({ videoCodec: 'unknown' }))
    expect(unknown.baseline.reasons).toContain('unknown_video_codec')
  })

  it('encodes unsupported codecs and audio, and treats missing packet proof as unprovable', () => {
    expect(classifyVideoDelivery(facts({ videoCodec: 'vp9' })).baseline.reasons).toContain(
      'unsupported_video_codec',
    )
    expect(classifyVideoDelivery(facts({ audioCodec: 'ac3' })).baseline.reasons).toContain(
      'unsupported_audio_codec',
    )
    expect(classifyVideoDelivery(facts({ audioCodec: 'opus' })).hls.action).not.toBe('streamcopy')
    const unprovable = classifyVideoDelivery(facts({ packetAnalysis: null }))
    expect(unprovable.baseline.reasons).toContain('timestamps_unprovable')
    expect(unprovable.plannedStreamEncodeCalls).toBeGreaterThan(0)
  })

  it('allows a video-only source to copy', () => {
    const plan = classifyVideoDelivery(
      facts({
        audioCodec: undefined,
        audioProfile: null,
        audioChannels: null,
        audioSampleRate: null,
        audioBitrateBps: null,
      }),
    )
    expect(plan.baseline.action).toBe('reuse-original')
    expect(plan.hls.action).toBe('streamcopy')
  })

  it('discloses a byte-budget encode: over the baseline ceiling but under the HLS ceiling', () => {
    const plan = classifyVideoDelivery(facts({ videoBitrateBps: 20_000_000 }))
    expect(plan.baseline.action).toBe('encode')
    expect(plan.baseline.reasons).toContain('byte_budget_requires_encode')
    expect(plan.hls.action).toBe('streamcopy')
    expect(plan.byteBudgetEncode).toBe(true)
  })

  it('discloses a byte-budget encode over both ceilings and shares the encode at 720p', () => {
    const plan = classifyVideoDelivery(facts({ videoBitrateBps: 45_000_000 }))
    expect(plan.baseline.reasons).toContain('byte_budget_requires_encode')
    expect(plan.hls.action).toBe('package-shared-encode')
    expect(plan.plannedStreamEncodeCalls).toBe(1)
    expect(plan.byteBudgetEncode).toBe(true)
  })

  it('never shares the encode when the baseline downscales (genuinely distinct streams)', () => {
    const plan = classifyVideoDelivery(
      facts({
        width: 1920,
        height: 1080,
        packetAnalysis: {
          keyframeIntervalMaxSeconds: 9,
          firstPacketPtsSeconds: 0,
          variableFrameRate: false,
          monotonicPts: true,
        },
      }),
    )
    expect(plan.baseline.action).toBe('encode')
    expect(plan.hls.action).toBe('encode')
    expect(plan.plannedStreamEncodeCalls).toBe(2)
  })
})

describe('CARP-03 fast-start scan', () => {
  const box = (type: string, payloadBytes: number) => {
    const bytes = new Uint8Array(8 + payloadBytes)
    const size = 8 + payloadBytes
    bytes[0] = (size >>> 24) & 0xff
    bytes[1] = (size >>> 16) & 0xff
    bytes[2] = (size >>> 8) & 0xff
    bytes[3] = size & 0xff
    bytes.set(new TextEncoder().encode(type), 4)
    return bytes
  }
  const join = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0))
    let at = 0
    for (const part of parts) {
      out.set(part, at)
      at += part.byteLength
    }
    return out
  }
  it('detects moov before mdat and rejects the reverse', () => {
    expect(isFastStartMp4(join(box('ftyp', 8), box('moov', 16), box('mdat', 32)))).toBe(true)
    expect(isFastStartMp4(join(box('ftyp', 8), box('mdat', 32), box('moov', 16)))).toBe(false)
    expect(isFastStartMp4(new Uint8Array(4))).toBe(false)
  })
})

describe('CARP-03 HLS verification assessment', () => {
  const segment = (overrides: Partial<HlsSegmentFact> = {}): HlsSegmentFact => ({
    index: 0,
    durationSeconds: 4,
    exists: true,
    firstPacketIsKeyframe: true,
    decodable: true,
    ...overrides,
  })
  it('verifies a complete independent-segment set', () => {
    const result = assessHlsSegments(
      [segment({ index: 0 }), segment({ index: 1 }), segment({ index: 2 })],
      12,
    )
    expect(result.status).toBe('verified')
    expect(result.failureReasons).toEqual([])
  })
  it('fails a missing segment, a non-keyframe start, and a duration gap', () => {
    expect(assessHlsSegments([segment({ exists: false })], 4).failureReasons).toContain(
      'hls_segment_missing',
    )
    expect(
      assessHlsSegments([segment({ firstPacketIsKeyframe: false })], 4).failureReasons,
    ).toContain('hls_segment_not_keyframe_started')
    expect(
      assessHlsSegments([segment({ index: 0 }), segment({ index: 2 })], 12).failureReasons,
    ).toContain('hls_segment_index_gap')
    expect(assessHlsSegments([segment({ durationSeconds: 2 })], 12).failureReasons).toContain(
      'hls_duration_mismatch',
    )
  })
  it('compares frame hashes exactly', () => {
    expect(frameHashesEqual(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(frameHashesEqual(['a', 'b'], ['a', 'c'])).toBe(false)
    expect(frameHashesEqual(['a'], ['a', 'b'])).toBe(false)
  })
})

describe('CARP-03 fingerprint + rollout flag', () => {
  it('is tenant-scoped and engine-sensitive', () => {
    const base = {
      siteId: 'site-a',
      sourceChecksum: 'sha256:x',
      recipeKey: 'web-video-v1',
      recipeVersion: 3,
      ffmpegVersion: '9.1',
      ffprobeVersion: '9.1',
    }
    const a = deliveryFingerprint(base)
    expect(deliveryFingerprint(base)).toBe(a)
    expect(deliveryFingerprint({ ...base, siteId: 'site-b' })).not.toBe(a)
    expect(deliveryFingerprint({ ...base, ffmpegVersion: '7.0.2' })).not.toBe(a)
    expect(deliveryFingerprint({ ...base, sourceChecksum: 'sha256:y' })).not.toBe(a)
  })
  it('is opt-in only', () => {
    expect(streamcopyEnabledFromEnv({})).toBe(false)
    expect(streamcopyEnabledFromEnv({ CARP_VIDEO_STREAMCOPY: 'off' })).toBe(false)
    expect(streamcopyEnabledFromEnv({ CARP_VIDEO_STREAMCOPY: 'on' })).toBe(true)
    expect(streamcopyEnabledFromEnv({ CARP_VIDEO_STREAMCOPY: '1' })).toBe(true)
  })
})
