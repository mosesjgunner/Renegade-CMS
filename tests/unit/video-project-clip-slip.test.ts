import { describe, expect, it } from 'vitest'
import { applyVideoClipTrim } from '../../src/modules/creator-studio/video-project/timeline-clip-trim'
import { applyVideoClipSlip } from '../../src/modules/creator-studio/video-project/timeline-clip-slip'
import {
  inspectVideoTimeline,
  type VideoTimelineView,
} from '../../src/modules/creator-studio/video-project/timeline-invariants'

type Sequence = VideoTimelineView['sequences'][number]
type Track = Sequence['tracks'][number]
type Clip = Track['clips'][number]
const rate = { num: 30000, den: 1001 }
const timing = {
  clipId: 'target',
  mediaId: 'camera',
  rate,
  basis: 'cfr-silent-unit-speed',
  frameCount: 30,
} as const
function project(clip: Partial<Clip> = {}, track: Partial<Track> = {}): VideoTimelineView {
  return {
    activeSequenceId: 'primary',
    media: [{ mediaId: 'camera', durationFrames: 30 }],
    sequences: [
      {
        id: 'primary',
        rate,
        durationFrames: 20,
        markers: [{ startFrame: 10 }],
        tracks: [
          {
            id: 'picture',
            kind: 'video',
            clips: [
              {
                id: 'target',
                timelineStartFrame: 10,
                durationFrames: 10,
                mediaRef: { mediaId: 'camera', sourceInFrame: 2, sourceOutFrame: 12 },
                ...clip,
              },
            ],
            ...track,
          },
          { id: 'untouched', kind: 'audio', clips: [] },
        ],
      },
    ],
  }
}
const slip = (document: VideoTimelineView, deltaFrames: number) =>
  applyVideoClipSlip(
    document,
    'primary',
    { type: 'clip.slip', payload: { clipId: 'target', deltaFrames } },
    timing,
  )
const target = (document: VideoTimelineView) => document.sequences[0].tracks[0].clips[0]

describe('ordinary Video Studio clip slip', () => {
  it('shifts the source window without moving the clip, markers, or other tracks', () => {
    const before = project()
    const original = JSON.stringify(before)
    const result = slip(before, 5)
    if (!result.ok) throw new Error(result.reason)
    const { document } = result
    expect(target(document)).toEqual({
      ...target(before),
      mediaRef: { mediaId: 'camera', sourceInFrame: 7, sourceOutFrame: 17 },
    })
    expect(document.sequences[0].markers).toBe(before.sequences[0].markers)
    expect(document.sequences[0].tracks[1]).toBe(before.sequences[0].tracks[1])
    expect(inspectVideoTimeline(document).issues).toEqual([])
    const undo = applyVideoClipSlip(document, 'primary', result.inverse, timing)
    if (!undo.ok) throw new Error(undo.reason)
    expect(JSON.stringify(undo.document)).toBe(original)
    expect(JSON.stringify(before)).toBe(original)
    expect(applyVideoClipSlip(undo.document, 'primary', undo.inverse, timing)).toEqual(result)
  })

  it('accepts exact source boundaries and rejects crossing them or overflowing', () => {
    const before = project()
    for (const [delta, frame] of [
      [-2, 0],
      [18, 20],
    ]) {
      const result = slip(before, delta)
      if (!result.ok) throw new Error(result.reason)
      expect(target(result.document).mediaRef?.sourceInFrame).toBe(frame)
    }
    for (const delta of [-3, 19, Number.MAX_SAFE_INTEGER]) {
      expect(slip(before, delta)).toEqual({ ok: false, reason: 'insufficient-handles' })
    }
    for (const delta of [0.5, Infinity, NaN]) {
      expect(slip(before, delta)).toEqual({ ok: false, reason: 'invalid-frame' })
    }
    const noOp = slip(before, -0)
    if (!noOp.ok) throw new Error(noOp.reason)
    expect(noOp.document).toBe(before)
    expect(noOp.inverse.payload.deltaFrames).toBe(0)
  })

  it('rejects unverified durations and retiming', () => {
    expect(slip(project({ speed: { kind: 'constant' } }), 2)).toEqual({
      ok: false,
      reason: 'unsupported-source',
    })
    expect(slip({ ...project(), media: [{ mediaId: 'camera', durationFrames: 31 }] }, 2)).toEqual({
      ok: false,
      reason: 'unsupported-source',
    })
  })

  it('refuses locked tracks, groups, linked clips and transitions', () => {
    expect(slip(project({}, { locked: true }), 2)).toEqual({ ok: false, reason: 'locked-track' })
    for (const doc of [project({ groupId: 'a' }), project({ linkedGroupId: 'a' })]) {
      expect(slip(doc, 2)).toEqual({ ok: false, reason: 'compound-edit-required' })
    }
    const doc = project()
    const [seq] = doc.sequences
    expect(
      slip(
        {
          ...doc,
          sequences: [{ ...seq, transitions: [{ leftClipId: 'left', rightClipId: 'target' }] }],
        },
        2,
      ),
    ).toEqual({ ok: false, reason: 'compound-edit-required' })
  })

  it('does not infer timing or handles from an unsupported or unprobed clip', () => {
    const doc = project()
    const operation = { type: 'clip.slip', payload: { clipId: 'target', deltaFrames: 2 } } as const
    for (const metadata of [
      undefined,
      { ...timing, rate: { num: 30, den: 1 } },
      { ...timing, mediaId: 'other' },
    ]) {
      expect(applyVideoClipSlip(doc, 'primary', operation, metadata)).toEqual({
        ok: false,
        reason: 'unsupported-source',
      })
    }
    for (const unsupported of [
      { ...doc, media: [{ mediaId: 'camera' }] },
      project({ audio: {} }),
      project({}, { kind: 'audio' }),
      project({ mediaRef: { mediaId: 'camera', sourceInFrame: 2, sourceOutFrame: 13 } }),
    ]) {
      expect(slip(unsupported, 2)).toEqual({ ok: false, reason: 'unsupported-source' })
    }
  })
})

describe('ordinary Video Studio clip trim', () => {
  const trim = (doc: VideoTimelineView, edge: 'head' | 'tail', deltaFrames: number) =>
    applyVideoClipTrim(
      doc,
      'primary',
      { type: 'clip.trim', payload: { clipId: 'target', edge, deltaFrames, mode: 'trim' } },
      timing,
    )

  it('trims each edge without shifting the other and reverses byte-for-byte', () => {
    const before = project()
    const doc = { ...before, sequences: [{ ...before.sequences[0], markers: [] }] }
    const head = trim(doc, 'head', 4)
    const tail = trim(doc, 'tail', -4)
    if (!head.ok || !tail.ok) throw new Error('Both trims should apply')
    expect(target(head.document)).toMatchObject({
      timelineStartFrame: 14,
      durationFrames: 6,
      mediaRef: { sourceInFrame: 6, sourceOutFrame: 12 },
    })
    expect(head.document.sequences[0].durationFrames).toBe(20)
    expect(target(tail.document)).toMatchObject({
      timelineStartFrame: 10,
      durationFrames: 6,
      mediaRef: { sourceInFrame: 2, sourceOutFrame: 8 },
    })
    expect(tail.document.sequences[0].durationFrames).toBe(16)
    for (const change of [head, tail]) {
      const undo = applyVideoClipTrim(change.document, 'primary', change.inverse, timing)
      if (!undo.ok) throw new Error(undo.reason)
      expect(JSON.stringify(undo.document)).toBe(JSON.stringify(doc))
    }
  })

  it('refuses overlap, marker reflow, absent handles, and unverified timing', () => {
    const before = project()
    expect(trim(before, 'head', -3)).toMatchObject({ reason: 'insufficient-handles' })
    expect(trim(before, 'head', 10)).toMatchObject({ reason: 'insufficient-handles' })
    expect(trim(before, 'tail', -1)).toMatchObject({ reason: 'compound-edit-required' })
    expect(trim(project({ groupId: 'group' }), 'head', 1)).toMatchObject({
      reason: 'compound-edit-required',
    })
    expect(trim(project({}, { locked: true }), 'head', 1)).toMatchObject({
      reason: 'invalid-placement',
    })
    const clip = target(before)
    const blocked = project({}, { clips: [clip, { ...clip, id: 'next', timelineStartFrame: 20 }] })
    const doc = { ...blocked, sequences: [{ ...blocked.sequences[0], durationFrames: 30 }] }
    expect(trim(doc, 'tail', 1)).toMatchObject({ reason: 'invalid-placement' })
    expect(
      trim({ ...before, media: [{ mediaId: 'camera', durationFrames: 31 }] }, 'head', 1),
    ).toMatchObject({ reason: 'unsupported-source' })
  })
})
