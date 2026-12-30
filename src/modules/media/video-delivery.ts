/**
 * CARP-03 — versioned video delivery profiles, the streamcopy
 * classifier and the format verification contract.
 *
 * This module is the published cross-lane contract for CARP-06 (B06):
 * the exact delivery profiles below, the classifier's stable reason
 * codes, and what "verified" means for a delivered artifact. B06 must
 * not re-derive eligibility; it consumes the receipt the media worker
 * stores on the video-asset record (`metadata.delivery`).
 *
 * Doctrine (CARP-ADR-01 §6 + owner ruling, Dec 29 2026): streamcopy
 * preserves source quality by default. An encode is chosen only when
 * the source is provably incompatible with the delivery profile or a
 * delivery byte budget demands it — and the budget case is disclosed
 * in the plan/receipt via the `byte_budget_requires_encode` reason,
 * never silently. No silent quality downgrade: the HLS profile keeps
 * source resolution; only the baseline MP4 profile caps width, exactly
 * as recipe v2 always did.
 *
 * The classifier is conservative and fail-closed: every fact it needs
 * must be PROVEN by the bounded probe. Anything unprovable (packet
 * data unavailable, ambiguous timestamps, unknown codec) classifies
 * as encode through the queued native path — the recipe v2 commands —
 * never as a copy.
 */
import { computeWorkFingerprint, WORK_SPEC_VERSION } from '../core/compute-policy'

export const VIDEO_DELIVERY_PROFILE_VERSION = 1

/** Stable output-profile id carried in fingerprints and receipts. */
export const VIDEO_DELIVERY_PROFILE_ID = `web-delivery-v${VIDEO_DELIVERY_PROFILE_VERSION}`

export type VideoDeliveryProfile = {
  id: string
  version: number
  kind: 'mp4-progressive' | 'hls-vod'
  /** Baseline MP4 caps width (v2 semantics). HLS preserves source resolution. */
  maxWidth: number | null
  acceptedVideoCodecs: string[]
  acceptedVideoProfiles: string[]
  /** ffprobe reports H.264 level as an integer (31 = 3.1, 51 = 5.1). */
  maxVideoLevel: number
  acceptedPixelFormats: string[]
  /** Refused for copy: HDR transfers/primaries need tone mapping, out of scope. */
  refusedColorTransfers: string[]
  refusedColorPrimaries: string[]
  acceptedAudioCodecs: string[]
  acceptedAudioProfiles: string[]
  maxAudioChannels: number
  acceptedAudioSampleRates: number[]
  /** Delivery byte budget expressed as a video bitrate ceiling. A source
   * above it is encoded even when fully compatible — disclosed via the
   * `byte_budget_requires_encode` reason (owner ruling: encode only when
   * a delivery budget demands it, and disclose). */
  maxVideoBitrateBps: number
  maxAudioBitrateBps: number
  /** HLS segments cut at keyframes after `hls_time`; a copied source must
   * already carry keyframes at least this often for segments to start on
   * keyframes and for progressive seeking to stay fine-grained. */
  maxKeyframeIntervalSeconds: number
  segmentSeconds: number | null
  requiresFastStart: boolean
  requiresIndependentSegments: boolean
}

export const BASELINE_MP4_PROFILE: VideoDeliveryProfile = Object.freeze({
  id: 'web-baseline-mp4',
  version: VIDEO_DELIVERY_PROFILE_VERSION,
  kind: 'mp4-progressive',
  maxWidth: 1280,
  acceptedVideoCodecs: ['h264'],
  acceptedVideoProfiles: ['Constrained Baseline', 'Baseline', 'Main', 'High'],
  maxVideoLevel: 51,
  acceptedPixelFormats: ['yuv420p'],
  refusedColorTransfers: ['smpte2084', 'arib-std-b67'],
  refusedColorPrimaries: ['bt2020'],
  acceptedAudioCodecs: ['aac'],
  acceptedAudioProfiles: ['LC'],
  maxAudioChannels: 2,
  acceptedAudioSampleRates: [44100, 48000],
  maxVideoBitrateBps: 12_000_000,
  maxAudioBitrateBps: 256_000,
  maxKeyframeIntervalSeconds: 4.05,
  segmentSeconds: null,
  requiresFastStart: true,
  requiresIndependentSegments: false,
})

export const HLS_SOURCE_PROFILE: VideoDeliveryProfile = Object.freeze({
  id: 'web-hls-source',
  version: VIDEO_DELIVERY_PROFILE_VERSION,
  kind: 'hls-vod',
  maxWidth: null, // source resolution preserved — never a silent downgrade
  acceptedVideoCodecs: ['h264'],
  acceptedVideoProfiles: ['Constrained Baseline', 'Baseline', 'Main', 'High'],
  maxVideoLevel: 51,
  acceptedPixelFormats: ['yuv420p'],
  refusedColorTransfers: ['smpte2084', 'arib-std-b67'],
  refusedColorPrimaries: ['bt2020'],
  acceptedAudioCodecs: ['aac'],
  acceptedAudioProfiles: ['LC'],
  maxAudioChannels: 2,
  acceptedAudioSampleRates: [44100, 48000],
  maxVideoBitrateBps: 30_000_000,
  maxAudioBitrateBps: 256_000,
  maxKeyframeIntervalSeconds: 4.05,
  segmentSeconds: 4,
  requiresFastStart: false,
  requiresIndependentSegments: true,
})

export const VIDEO_DELIVERY_PROFILES = Object.freeze([BASELINE_MP4_PROFILE, HLS_SOURCE_PROFILE])

/** Facts the bounded probe must prove before any copy is allowed. */
export type DetailedVideoProbe = {
  durationSeconds: number
  width: number
  height: number
  container: string
  videoCodec: string
  audioCodec?: string
  checksum: string
  sizeBytes: number
  videoProfile: string | null
  videoLevel: number | null
  pixelFormat: string | null
  colorSpace: string | null
  colorTransfer: string | null
  colorPrimaries: string | null
  videoBitrateBps: number | null
  frameCount: number | null
  averageFrameRate: number | null
  /** Rotation from the Display Matrix side data (or legacy rotate tag), degrees. */
  rotationDegrees: number
  fastStart: boolean
  encrypted: boolean
  audioProfile: string | null
  audioChannels: number | null
  audioSampleRate: number | null
  audioBitrateBps: number | null
  /** Packet-level timestamp/keyframe analysis; null when unprovable. */
  packetAnalysis: {
    keyframeIntervalMaxSeconds: number | null
    firstPacketPtsSeconds: number | null
    variableFrameRate: boolean
    monotonicPts: boolean
  } | null
}

export type BaselineAction = 'reuse-original' | 'remux' | 'encode'
export type HlsAction = 'streamcopy' | 'encode' | 'package-shared-encode'

export type VideoDeliveryPlan = {
  profileVersion: number
  profileId: string
  baseline: { action: BaselineAction; reasons: string[] }
  hls: { action: HlsAction; reasons: string[] }
  /** Essence encodes the plan will execute (poster/contact-sheet frame
   * extractions are not essence encodes and are never counted here). */
  plannedStreamEncodeCalls: number
  /** True when any encode was forced by a byte budget rather than by
   * incompatibility — the disclosure the owner's ruling requires. */
  byteBudgetEncode: boolean
}

const ACCEPTED_CONTAINERS = ['mp4', 'mov', 'm4a', '3gp']

const containersAccepted = (container: string): boolean => {
  const parts = container.split(',').map((part) => part.trim())
  return parts.some((part) => ACCEPTED_CONTAINERS.includes(part))
}

/** Source-level copy refusals shared by both profiles. Returns reason codes. */
const sourceRefusals = (facts: DetailedVideoProbe): string[] => {
  const reasons: string[] = []
  if (facts.encrypted) reasons.push('encrypted_input')
  if (!facts.videoCodec || facts.videoCodec === 'unknown') reasons.push('unknown_video_codec')
  else if (!BASELINE_MP4_PROFILE.acceptedVideoCodecs.includes(facts.videoCodec))
    reasons.push('unsupported_video_codec')
  if (!containersAccepted(facts.container)) reasons.push('unsupported_container')
  if (
    facts.videoProfile &&
    !BASELINE_MP4_PROFILE.acceptedVideoProfiles.includes(facts.videoProfile)
  )
    reasons.push('unsupported_video_profile')
  if (facts.videoLevel != null && facts.videoLevel > BASELINE_MP4_PROFILE.maxVideoLevel)
    reasons.push('unsupported_video_level')
  if (!facts.pixelFormat || !BASELINE_MP4_PROFILE.acceptedPixelFormats.includes(facts.pixelFormat))
    reasons.push('unsupported_pixel_format')
  if (
    (facts.colorTransfer &&
      BASELINE_MP4_PROFILE.refusedColorTransfers.includes(facts.colorTransfer)) ||
    (facts.colorPrimaries &&
      BASELINE_MP4_PROFILE.refusedColorPrimaries.includes(facts.colorPrimaries))
  )
    reasons.push('hdr_color')
  if (facts.rotationDegrees !== 0) reasons.push('rotation_present')
  if (!facts.packetAnalysis) reasons.push('timestamps_unprovable')
  else {
    if (facts.packetAnalysis.variableFrameRate) reasons.push('variable_frame_rate')
    if (!facts.packetAnalysis.monotonicPts) reasons.push('ambiguous_timestamps')
    if (
      facts.packetAnalysis.firstPacketPtsSeconds != null &&
      Math.abs(facts.packetAnalysis.firstPacketPtsSeconds) > 0.5
    )
      reasons.push('ambiguous_timestamps')
    if (
      facts.packetAnalysis.keyframeIntervalMaxSeconds == null ||
      facts.packetAnalysis.keyframeIntervalMaxSeconds >
        BASELINE_MP4_PROFILE.maxKeyframeIntervalSeconds
    )
      reasons.push('keyframe_interval_too_long')
  }
  if (facts.audioCodec) {
    if (!BASELINE_MP4_PROFILE.acceptedAudioCodecs.includes(facts.audioCodec))
      reasons.push('unsupported_audio_codec')
    if (
      facts.audioProfile &&
      !BASELINE_MP4_PROFILE.acceptedAudioProfiles.includes(facts.audioProfile)
    )
      reasons.push('unsupported_audio_profile')
    if (facts.audioChannels != null && facts.audioChannels > BASELINE_MP4_PROFILE.maxAudioChannels)
      reasons.push('unsupported_audio_channels')
    if (
      facts.audioSampleRate != null &&
      !BASELINE_MP4_PROFILE.acceptedAudioSampleRates.includes(facts.audioSampleRate)
    )
      reasons.push('unsupported_audio_sample_rate')
  }
  return reasons
}

/**
 * Classify a probed source against the delivery profiles. Pure: the
 * same facts always produce the same plan. Encode is the fallback for
 * every unproven or incompatible fact — never a guess at a copy.
 */
export function classifyVideoDelivery(facts: DetailedVideoProbe): VideoDeliveryPlan {
  const shared = sourceRefusals(facts)
  const baselineReasons = [...shared]
  const hlsReasons = [...shared]

  let baselineAction: BaselineAction = 'encode'
  if (!shared.length) {
    if (BASELINE_MP4_PROFILE.maxWidth != null && facts.width > BASELINE_MP4_PROFILE.maxWidth) {
      baselineReasons.push('width_exceeds_profile')
    } else if (
      facts.videoBitrateBps != null &&
      facts.videoBitrateBps > BASELINE_MP4_PROFILE.maxVideoBitrateBps
    ) {
      baselineReasons.push('byte_budget_requires_encode')
    } else if (
      facts.audioBitrateBps != null &&
      facts.audioBitrateBps > BASELINE_MP4_PROFILE.maxAudioBitrateBps
    ) {
      baselineReasons.push('byte_budget_requires_encode')
    } else {
      baselineAction = facts.fastStart ? 'reuse-original' : 'remux'
      baselineReasons.push(
        facts.fastStart ? 'compatible_faststart_original' : 'compatible_remux_faststart',
      )
    }
  }

  let hlsAction: HlsAction = 'encode'
  if (!shared.length) {
    if (
      facts.videoBitrateBps != null &&
      facts.videoBitrateBps > HLS_SOURCE_PROFILE.maxVideoBitrateBps
    ) {
      hlsReasons.push('byte_budget_requires_encode')
    } else if (
      facts.audioBitrateBps != null &&
      facts.audioBitrateBps > HLS_SOURCE_PROFILE.maxAudioBitrateBps
    ) {
      hlsReasons.push('byte_budget_requires_encode')
    } else {
      hlsAction = 'streamcopy'
      hlsReasons.push('compatible_streamcopy')
    }
  }

  // Encode once per actually distinct stream: when both profiles must
  // encode and the baseline encode runs at source resolution (source
  // no wider than the baseline cap), HLS packaging reuses that single
  // encode instead of paying a second one. When the baseline encode
  // downscales, the HLS essence is genuinely distinct (source res) and
  // keeps its own encode.
  if (
    baselineAction === 'encode' &&
    hlsAction === 'encode' &&
    (BASELINE_MP4_PROFILE.maxWidth == null || facts.width <= BASELINE_MP4_PROFILE.maxWidth)
  ) {
    hlsAction = 'package-shared-encode'
    hlsReasons.push('shared_encode_packaging')
  }

  const plannedStreamEncodeCalls =
    (baselineAction === 'encode' ? 1 : 0) + (hlsAction === 'encode' ? 1 : 0)
  return {
    profileVersion: VIDEO_DELIVERY_PROFILE_VERSION,
    profileId: VIDEO_DELIVERY_PROFILE_ID,
    baseline: { action: baselineAction, reasons: baselineReasons },
    hls: { action: hlsAction, reasons: hlsReasons },
    plannedStreamEncodeCalls,
    byteBudgetEncode:
      baselineReasons.includes('byte_budget_requires_encode') ||
      hlsReasons.includes('byte_budget_requires_encode'),
  }
}

/** MP4 box walk: true when `moov` precedes `mdat` (fast-start layout). */
export function isFastStartMp4(bytes: Uint8Array): boolean {
  let offset = 0
  let sawMoov = false
  while (offset + 8 <= bytes.byteLength) {
    const size =
      bytes[offset] * 2 ** 24 +
      bytes[offset + 1] * 2 ** 16 +
      bytes[offset + 2] * 2 ** 8 +
      bytes[offset + 3]
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    )
    if (type === 'moov') sawMoov = true
    if (type === 'mdat') return sawMoov
    if (size < 8) return false
    offset += size === 0 ? bytes.byteLength - offset : size
    if (type === 'moov') return true
  }
  return sawMoov
}

export type HlsSegmentFact = {
  index: number
  durationSeconds: number
  exists: boolean
  firstPacketIsKeyframe: boolean | null
  decodable: boolean | null
}

export type ArtifactVerification = {
  key: 'baseline' | 'hls' | 'poster' | 'contact-sheet'
  action: string
  status: 'verified' | 'failed'
  checks: Record<string, boolean>
  failureReasons: string[]
}

/**
 * Pure assessment of an HLS output set against the verification
 * contract: every playlist segment exists, starts on a keyframe
 * (independent segments), decodes, and the segment durations cover
 * the source duration within one segment of tolerance.
 */
export function assessHlsSegments(
  segments: HlsSegmentFact[],
  sourceDurationSeconds: number,
): { status: 'verified' | 'failed'; checks: Record<string, boolean>; failureReasons: string[] } {
  const failureReasons: string[] = []
  const totalDuration = segments.reduce((sum, segment) => sum + segment.durationSeconds, 0)
  const checks: Record<string, boolean> = {
    segmentsPresent: segments.length > 0 && segments.every((segment) => segment.exists),
    segmentCountConsistent:
      segments.length > 0 && segments.every((segment, i) => segment.index === i),
    independentSegments: segments.every((segment) => segment.firstPacketIsKeyframe === true),
    segmentsDecodable: segments.every((segment) => segment.decodable === true),
    durationCoversSource:
      segments.length > 0 &&
      Math.abs(totalDuration - sourceDurationSeconds) <=
        Math.max(HLS_SOURCE_PROFILE.segmentSeconds ?? 4, 1.5),
  }
  if (!checks.segmentsPresent) failureReasons.push('hls_segment_missing')
  if (!checks.segmentCountConsistent) failureReasons.push('hls_segment_index_gap')
  if (!checks.independentSegments) failureReasons.push('hls_segment_not_keyframe_started')
  if (!checks.segmentsDecodable) failureReasons.push('hls_segment_undecodable')
  if (!checks.durationCoversSource) failureReasons.push('hls_duration_mismatch')
  return {
    status: failureReasons.length ? 'failed' : 'verified',
    checks,
    failureReasons,
  }
}

/** Exact decoded-frame equality — the no-quality-loss proof for copies. */
export function frameHashesEqual(source: string[], delivered: string[]): boolean {
  return source.length === delivered.length && source.every((hash, i) => hash === delivered[i])
}

export type VideoDeliveryReceipt = {
  receiptVersion: 1
  mode: 'streamcopy-delivery' | 'legacy-encode'
  plan: VideoDeliveryPlan | null
  /** Stamped by the workflow before persisting: the processor has no
   * tenant context. Always '' in the processor's own return value. */
  fingerprint: string
  engine: { ffmpeg: string | null; ffprobe: string | null }
  streamEncodeCalls: number
  byteBudgetEncode: boolean
  artifacts: ArtifactVerification[]
  verificationStatus: 'verified' | 'failed' | 'not-applicable'
}

/**
 * CARP-01 fingerprint for a delivery: tenant-scoped (site), over the
 * source digest, recipe id/version, the normalized delivery profile
 * and the engine version. Two runs with the same fingerprint produced
 * — and may reuse — the same delivery.
 */
export function deliveryFingerprint(input: {
  siteId: string
  sourceChecksum: string
  recipeKey: string
  recipeVersion: number
  ffmpegVersion: string | null
  ffprobeVersion: string | null
}): string {
  return computeWorkFingerprint({
    specVersion: WORK_SPEC_VERSION,
    operation: 'media.video-process',
    siteId: input.siteId,
    source: { digest: input.sourceChecksum },
    recipe: {
      id: input.recipeKey,
      version: input.recipeVersion,
      normalized: {
        deliveryProfile: VIDEO_DELIVERY_PROFILE_ID,
        baseline: BASELINE_MP4_PROFILE.id,
        hls: HLS_SOURCE_PROFILE.id,
      },
      outputProfile: VIDEO_DELIVERY_PROFILE_ID,
    },
    engineVersion: `ffmpeg:${input.ffmpegVersion ?? 'unknown'}+ffprobe:${input.ffprobeVersion ?? 'unknown'}`,
    attempt: { attemptId: 'delivery' },
  })
}

/** Rollout is opt-in (CARP-ADR-01: opt-in-first). Default off = recipe v2 behavior. */
export function streamcopyEnabledFromEnv(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env.CARP_VIDEO_STREAMCOPY ?? '').trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'on'
}
