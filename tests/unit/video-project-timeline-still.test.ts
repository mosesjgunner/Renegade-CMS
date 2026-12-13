import { describe, expect, it } from 'vitest'
import { applyVideoClipMove } from '../../src/modules/creator-studio/video-project/timeline-clip-move'
import { appendTimelineStill } from '../../src/modules/creator-studio/video-project/timeline-still'
import { type VideoTimelineView } from '../../src/modules/creator-studio/video-project/timeline-invariants'

const blank: VideoTimelineView = {
  activeSequenceId: 'main',
  media: [],
  sequences: [
    {
      id: 'main',
      rate: { num: 30, den: 1 },
      durationFrames: 0,
      tracks: [{ id: 'video', kind: 'video', clips: [] }],
    },
  ],
}

describe('native timeline stills', () => {
  it('extends the timeline without duplicating a picked image or changing the original', () => {
    const a = appendTimelineStill(blank, 'fixture-a', 'clip-a')!
    const b = appendTimelineStill(a, 'fixture-a', 'clip-b')!
    expect(b.media).toHaveLength(1)
    expect(b.sequences[0].durationFrames).toBe(60)
    expect(b.sequences[0].tracks[0].clips.map((clip) => clip.timelineStartFrame)).toEqual([0, 30])
    expect(blank.sequences[0].tracks[0].clips).toEqual([])
    expect(
      applyVideoClipMove(b, 'main', {
        type: 'clip.move',
        payload: { clipId: 'clip-a', toFrame: 15 },
      }),
    ).toEqual({ ok: false, reason: 'invalid-placement' })
    const moved = applyVideoClipMove(b, 'main', {
      type: 'clip.move',
      payload: { clipId: 'clip-a', toFrame: 75 },
    })
    if (!moved.ok) throw new Error(moved.reason)
    expect(moved.document.sequences[0].durationFrames).toBe(105)
    expect(applyVideoClipMove(moved.document, 'main', moved.inverse)).toMatchObject({
      ok: true,
      document: b,
    })
  })

  it('refuses locked tracks and timelines with markers rather than silently shifting them', () => {
    const base = blank.sequences[0]
    for (const sequence of [
      { ...base, tracks: [{ ...base.tracks[0], locked: true }] },
      { ...base, markers: [{ startFrame: 0 }] },
    ]) {
      expect(
        appendTimelineStill({ ...blank, sequences: [sequence] }, 'fixture-a', 'clip-a'),
      ).toBeUndefined()
    }
  })
})
