import { describe, expect, it } from 'vitest'
import {
  applyVideoClipMove,
  type VideoClipMove,
} from '../../src/modules/creator-studio/video-project/timeline-clip-move'
import { type VideoTimelineView } from '../../src/modules/creator-studio/video-project/timeline-invariants'

type Sequence = VideoTimelineView['sequences'][number]
type Track = Sequence['tracks'][number]
type Clip = Track['clips'][number]

const clip = (id: string, timelineStartFrame: number): Clip => ({
  id,
  timelineStartFrame,
  durationFrames: 10,
  mediaRef: { mediaId: 'camera', sourceInFrame: 2, sourceOutFrame: 12 },
})
const picture = (id: string, clips: Clip[], opts: Partial<Track> = {}): Track => ({
  id,
  kind: 'video',
  clips,
  ...opts,
})
const sample = (tracks: Track[], opts: Partial<Sequence> = {}): VideoTimelineView => ({
  activeSequenceId: 'primary',
  media: [{ mediaId: 'camera', durationFrames: 30 }],
  sequences: [{ id: 'primary', rate: { num: 30, den: 1 }, tracks, ...opts }],
})
const move = (doc: VideoTimelineView, toFrame: number, toTrackId?: string) =>
  applyVideoClipMove(doc, 'primary', {
    type: 'clip.move',
    payload: { clipId: 'target', toFrame, toTrackId },
  })

describe('VideoProject v2 ordinary clip move', () => {
  it('moves across compatible tracks without touching the source window and undoes exactly', () => {
    const before = sample(
      [picture('a', [clip('target', 10)]), picture('b', [clip('other', 40)]), picture('c', [])],
      { durationFrames: 50 },
    )
    const original = JSON.stringify(before)
    const result = move(before, 50, 'b')
    if (!result.ok) throw new Error(result.reason)
    const updated = result.document.sequences[0]
    expect(updated.tracks[0].clips).toEqual([])
    expect(updated.tracks[1].clips.map(({ id }) => id)).toEqual(['other', 'target'])
    expect(updated.tracks[1].clips[1].mediaRef).toBe(
      before.sequences[0].tracks[0].clips[0].mediaRef,
    )
    expect(updated.tracks[2]).toBe(before.sequences[0].tracks[2])
    expect(updated.durationFrames).toBe(60)
    const undone = applyVideoClipMove(result.document, 'primary', result.inverse)
    if (!undone.ok) throw new Error(undone.reason)
    expect(JSON.stringify(undone.document)).toBe(original)
    expect(JSON.stringify(before)).toBe(original)
  })

  it('orders same-track moves canonically without creating a gap in undo state', () => {
    const before = sample([picture('a', [clip('target', 20), clip('other', 40)])])
    const result = move(before, 50)
    if (!result.ok) throw new Error(result.reason)
    expect(result.document.sequences[0].tracks[0].clips.map(({ id }) => id)).toEqual([
      'other',
      'target',
    ])
    expect(result.document.sequences[0].durationFrames).toBeUndefined()
    const undone = applyVideoClipMove(result.document, 'primary', result.inverse)
    if (!undone.ok) throw new Error(undone.reason)
    expect(undone.document).toEqual(before)
  })

  it('refuses occupied, locked, incompatible and out-of-range destinations without changing input', () => {
    const before = sample([
      picture('a', [clip('target', 0), clip('other', 20)]),
      picture('b', [], { locked: true }),
      picture('c', [], { kind: 'audio' }),
    ])
    const serialized = JSON.stringify(before)
    expect(move(before, 15)).toEqual({ ok: false, reason: 'invalid-placement' })
    expect(move(before, 15, 'b')).toEqual({ ok: false, reason: 'locked-track' })
    expect(move(before, 15, 'c')).toEqual({ ok: false, reason: 'incompatible-track' })
    expect(move(before, Number.MAX_SAFE_INTEGER)).toEqual({ ok: false, reason: 'invalid-frame' })
    expect(move(before, 2.5)).toEqual({ ok: false, reason: 'invalid-frame' })
    expect(JSON.stringify(before)).toBe(serialized)
  })

  it('refuses shortening a sequence that would invalidate a nested clip elsewhere', () => {
    const before = sample([picture('a', [clip('target', 20)])], { durationFrames: 30 })
    const parent: Sequence = {
      id: 'parent',
      rate: { num: 30, den: 1 },
      tracks: [
        picture('a', [
          {
            id: 'nested',
            timelineStartFrame: 0,
            durationFrames: 30,
            sequenceRef: { sequenceId: 'primary', sourceInFrame: 0, sourceOutFrame: 30 },
          },
        ]),
      ],
    }
    expect(move({ ...before, sequences: [...before.sequences, parent] }, 0)).toEqual({
      ok: false,
      reason: 'invalid-placement',
    })
  })

  it('reverses a deterministic sequence of 100 moves and restores the exact snapshot', () => {
    const start = sample([picture('a', [clip('target', 5)]), picture('b', []), picture('c', [])], {
      durationFrames: 15,
    })
    let document = start
    const inverses: VideoClipMove[] = []
    let seed = 19
    for (let i = 0; i < 100; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const result = move(document, seed % 600, ['a', 'b', 'c'][seed % 3])
      if (!result.ok) throw new Error(result.reason)
      document = result.document
      inverses.unshift(result.inverse)
    }
    for (const inverse of inverses) {
      const result = applyVideoClipMove(document, 'primary', inverse)
      if (!result.ok) throw new Error(result.reason)
      document = result.document
    }
    expect(JSON.stringify(document)).toBe(JSON.stringify(start))
  })

  it('does not change the duration around markers before marker range edits are supported', () => {
    const before = sample([picture('a', [clip('target', 5)])], {
      markers: [{ startFrame: 2 }],
    })
    expect(move(before, 30)).toEqual({ ok: false, reason: 'compound-edit-required' })
  })

  it('refuses to move linked clips or attached transitions alone', () => {
    const linked = sample([picture('a', [{ ...clip('target', 0), linkedGroupId: 'av' }])])
    const transition = sample([picture('a', [clip('target', 0), clip('other', 10)])], {
      transitions: [{ leftClipId: 'target', rightClipId: 'other' }],
    })
    for (const document of [linked, transition])
      expect(move(document, 30)).toEqual({ ok: false, reason: 'compound-edit-required' })
  })
})
