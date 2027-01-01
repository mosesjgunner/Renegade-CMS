/**
 * CARP-06 — Video Studio export qualification + WorkSpec builder.
 *
 * Turns a canonical v2 video project document into a CARP-01 WorkSpec
 * for the first end-to-end browser export, or refuses with a precise
 * reason. Qualification is exactly what the shipped timeline truth
 * supports today — nothing is silently downgraded:
 *
 * - the canonical CFR30 frame-plan compiler (`compileCfr30FramePlan`)
 *   is the only timeline truth: one sequence at 30/1, no transitions,
 *   no caption tracks, CFR sources only, mono 48 kHz sound;
 * - the 06 profile caps the export at 30 s and 720p (1280×720) SDR
 *   AVC — longer/larger timelines are CARP-07's to qualify;
 * - at most two picture lanes: the base lane plus one picture-in-
 *   picture overlay lane (the PiP preview's semantics);
 * - the document revision is bound into the spec, so a stale edit can
 *   never ride an old plan: callers compare `spec.revision` against
 *   the saved project before executing or uploading.
 *
 * The normalized recipe carries a digest of the compiled frame plan,
 * so two different edits of the same project never share a CARP-01
 * fingerprint (and identical edits always do — that is what makes the
 * contract's reuse route and the derivative dedupe rule reachable).
 */

import {
  canonicalStringify,
  sha256Hex,
  WORK_SPEC_VERSION,
  type WorkSpec,
} from '../../core/compute-policy'
import {
  compileCfr30FramePlan,
  type Cfr30FramePlanSource,
} from '../video-project/canonical-frame-plan'
import type { buildFramePlan } from '../video-project/frame-plan'
import { readVideoProjectDocument } from '../video-project/project-document'

export type CompiledFramePlan = ReturnType<typeof buildFramePlan>

/**
 * The plan digest bound into the WorkSpec (and re-verified by the
 * executor before it encodes): every picture span on every picture
 * lane plus every audio window, with bigint positions as strings.
 * Any edit that changes what would render changes this digest.
 */
export function framePlanDigest(
  plan: CompiledFramePlan,
  facts: { frames: number; width: number; height: number; pictureLaneIds: readonly string[] },
): string {
  return sha256Hex(
    canonicalStringify({
      digestOf: 'carp06-frame-plan-v1',
      frames: facts.frames,
      width: facts.width,
      height: facts.height,
      picture: [...facts.pictureLaneIds].sort().map((laneId) => ({
        laneId,
        spans: plan.pictureSpans(laneId).map((clip) => ({
          clipId: clip.id,
          mediaId: clip.mediaId,
          start: String(clip.start),
          end: String(clip.end),
          sourceIn: String(clip.sourceIn),
          sourceFrames: String(clip.sourceFrames),
        })),
      })),
      audio: plan.audioBetween(0n, BigInt(facts.frames)).map((window) => ({
        laneId: window.laneId,
        clipId: window.clipId,
        mediaId: window.mediaId,
        outStart: String(window.output.start),
        outEnd: String(window.output.end),
        srcStart: String(window.source.start),
        srcEnd: String(window.source.end),
      })),
    }),
  )
}

export const VIDEO_EXPORT_OPERATION = 'creator-studio.export'
export const VIDEO_EXPORT_PROFILE = '720p30-avc-sdr'
export const VIDEO_EXPORT_CODEC = 'avc1.640028'
export const VIDEO_EXPORT_MAX_FRAMES = 900 // 30 s at 30 fps
export const VIDEO_EXPORT_MAX_WIDTH = 1280
export const VIDEO_EXPORT_MAX_HEIGHT = 720
export const VIDEO_EXPORT_VIDEO_BITRATE = 5_000_000
export const VIDEO_EXPORT_AUDIO_BITRATE = 128_000
/** Engine identity folded into the WorkSpec fingerprint. Bump when the
 * executor/muxer output semantics change. */
export const VIDEO_EXPORT_ENGINE_VERSION = 'carp06-executor-v1'

export type VideoExportFacts = {
  frames: number
  durationSeconds: number
  width: number
  height: number
  hasAudio: boolean
  pictureLanes: number
  planDigest: string
}

export type VideoExportSpecResult =
  | { ok: true; spec: WorkSpec; facts: VideoExportFacts }
  | {
      ok: false
      reason:
        | 'document'
        | 'sequence'
        | 'track'
        | 'clip'
        | 'source'
        | 'placement'
        | 'profile'
        | 'empty'
      detail: string
    }

/**
 * Build the WorkSpec for one Video Studio export. `sources` are the
 * caller-pinned, caller-probed source facts the frame-plan compiler
 * requires; `pinned` carries the authoritative record facts (digest
 * of the concatenated source set as recorded server-side, byte total)
 * — this builder never invents them.
 */
export function buildVideoExportSpec(input: {
  document: unknown
  sources: ReadonlyMap<string, Cfr30FramePlanSource>
  siteId: string
  projectId: string
  revision: string
  sourceDigest: string
  sourceBytes: number
  attemptId: string
}): VideoExportSpecResult {
  const compiled = compileCfr30FramePlan(input.document, input.sources)
  if (!compiled.ok) {
    return {
      ok: false,
      reason: compiled.reason,
      detail: `frame plan refused (${compiled.reason}${compiled.id ? `: ${compiled.id}` : ''})`,
    }
  }
  const parsed = readVideoProjectDocument(input.document)
  if (!parsed.ok) return { ok: false, reason: 'document', detail: 'document unreadable' }
  const sequence = parsed.document.sequences[0]
  // Width/height are schema-validated on the sequence but not part of
  // the narrower timeline view type; read them off the raw document.
  const rawSequence = (input.document as { sequences?: readonly Record<string, unknown>[] })
    .sequences?.[0]
  const frames = sequence.durationFrames ?? 0
  const width = typeof rawSequence?.width === 'number' ? rawSequence.width : 0
  const height = typeof rawSequence?.height === 'number' ? rawSequence.height : 0
  if (!frames || !width || !height)
    return { ok: false, reason: 'empty', detail: 'sequence has no duration or dimensions' }
  if (
    frames > VIDEO_EXPORT_MAX_FRAMES ||
    width > VIDEO_EXPORT_MAX_WIDTH ||
    height > VIDEO_EXPORT_MAX_HEIGHT
  )
    return {
      ok: false,
      reason: 'profile',
      detail: `exceeds the CARP-06 profile (max ${VIDEO_EXPORT_MAX_FRAMES} frames, ${VIDEO_EXPORT_MAX_WIDTH}×${VIDEO_EXPORT_MAX_HEIGHT}); got ${frames} frames at ${width}×${height}`,
    }

  // Lane census from the compiled plan itself: picture spans per lane
  // plus one probe frame, and an audio probe over the full range.
  const pictureLaneIds = new Set<string>()
  for (let frame = 0n; frame < BigInt(frames); frame += 1n) {
    for (const hit of compiled.plan.pictureAt(frame)) pictureLaneIds.add(hit.laneId)
    if (frame > 0n && pictureLaneIds.size > 2) break
  }
  if (pictureLaneIds.size === 0)
    return { ok: false, reason: 'empty', detail: 'no picture clips in range' }
  if (pictureLaneIds.size > 2)
    return {
      ok: false,
      reason: 'profile',
      detail: `at most two picture lanes (base + overlay) are qualified; got ${pictureLaneIds.size}`,
    }
  const hasAudio = compiled.plan.audioBetween(0n, BigInt(frames)).length > 0

  const planDigest = framePlanDigest(compiled.plan, {
    frames,
    width,
    height,
    pictureLaneIds: [...pictureLaneIds],
  })

  const spec: WorkSpec = {
    specVersion: WORK_SPEC_VERSION,
    operation: VIDEO_EXPORT_OPERATION,
    siteId: input.siteId,
    projectId: input.projectId,
    revision: input.revision,
    source: {
      digest: input.sourceDigest,
      bytes: input.sourceBytes,
      durationSeconds: frames / 30,
      width,
      height,
      frames,
      ...(hasAudio ? { channels: 1 } : {}),
    },
    recipe: {
      id: input.projectId,
      version: 2,
      normalized: {
        profile: VIDEO_EXPORT_PROFILE,
        codec: VIDEO_EXPORT_CODEC,
        width,
        height,
        fps: 30,
        frames,
        videoBitrate: VIDEO_EXPORT_VIDEO_BITRATE,
        ...(hasAudio
          ? {
              audioCodec: 'mp4a.40.2',
              audioBitrate: VIDEO_EXPORT_AUDIO_BITRATE,
              audioSampleRate: 48000,
            }
          : {}),
        planDigest,
      },
      outputProfile: VIDEO_EXPORT_PROFILE,
    },
    engineVersion: VIDEO_EXPORT_ENGINE_VERSION,
    attempt: { attemptId: input.attemptId },
    budgetHints: {
      // 30 s at the profile bitrates, with headroom for the muxer.
      maxOutputBytes: Math.ceil(
        ((VIDEO_EXPORT_VIDEO_BITRATE + VIDEO_EXPORT_AUDIO_BITRATE) / 8) * 32,
      ),
      capDurationSeconds: 30,
    },
  }
  return {
    ok: true,
    spec,
    facts: {
      frames,
      durationSeconds: frames / 30,
      width,
      height,
      hasAudio,
      pictureLanes: pictureLaneIds.size,
      planDigest,
    },
  }
}
