import { describe, expect, it } from 'vitest'
import {
  inspectVideoTimeline,
  MAX_VIDEO_SEQUENCE_NESTING,
  type VideoTimelineView,
} from '../../src/modules/creator-studio/video-project/timeline-invariants'
import {
  applyVideoTimelineMetadata,
  decodeVideoTimelineMetadata,
  type VideoTimelineMetadataDocument,
  type VideoTimelineMetadataOperation,
} from '../../src/modules/creator-studio/video-project/timeline-metadata'

import {
  recoverTimelineJournal,
  TimelineJournalError,
} from '../../src/modules/creator-studio/video-project/journal'

type Clip = VideoTimelineView['sequences'][number]['tracks'][number]['clips'][number]
const video = (start = 0, duration = 10): Clip => ({
  id: `clip-${start}`,
  timelineStartFrame: start,
  durationFrames: duration,
  mediaRef: { mediaId: 'camera', sourceInFrame: 4, sourceOutFrame: 14 },
})
const nest = (id: string, out = 1): Clip => ({
  id: `nest-${id}`,
  timelineStartFrame: 0,
  durationFrames: 1,
  sequenceRef: { sequenceId: id, sourceInFrame: 0, sourceOutFrame: out },
})
const seq = (id: string, clips: Clip[], rate = { num: 30000, den: 1001 }) => ({
  id,
  name: id,
  rate,
  tracks: [{ id: 'picture', clips }],
})
const project = (...sequences: ReturnType<typeof seq>[]): VideoTimelineMetadataDocument => ({
  title: 'Original',
  activeSequenceId: sequences[0].id,
  media: [{ mediaId: 'camera', durationFrames: 20 }],
  sequences,
})
const codes = (value: VideoTimelineView) =>
  inspectVideoTimeline(value).issues.map(({ code }) => code)

describe('VideoProject v2 timeline placement and nesting', () => {
  it('allows cuts that touch and measures the furthest clip end without mutating its input', () => {
    const value = project(seq('main', [video(), video(10), video(25)]))
    const before = JSON.stringify(value)
    expect(codes(value)).toEqual([])
    expect(inspectVideoTimeline(value).durations.get('main')).toBe(35)
    expect(JSON.stringify(value)).toBe(before)
  })

  it('rejects overlap, unsorted clips and fractions or overflowing frame ranges', () => {
    expect(codes(project(seq('main', [video(), video(9)])))).toContain('track-overlap')
    expect(codes(project(seq('main', [video(10), video()])))).toContain('track-order')
    expect(codes(project(seq('main', [video(0.5)])))).toContain('clip-frame-range')
    expect(codes(project(seq('main', [video(Number.MAX_SAFE_INTEGER)])))).toContain(
      'clip-frame-range',
    )
  })

  it('rejects invalid active sequence, stale duration and unreduced rate', () => {
    const value = project(seq('main', [video()], { num: 60000, den: 2002 }))
    expect(
      codes({
        ...value,
        activeSequenceId: 'absent',
        sequences: [{ ...value.sequences[0], durationFrames: 9 }],
      }),
    ).toEqual(expect.arrayContaining(['active-sequence', 'sequence-rate', 'sequence-duration']))
  })

  it('uses the nested sequence duration, not its cached duration or the parent rate', () => {
    const parent = seq('parent', [nest('child', 10)])
    const child = seq('child', [video()], { num: 24, den: 1 })
    expect(codes(project(parent, child))).toEqual([])
    const value = project(seq('parent', [nest('child', 11)]), child)
    expect(codes(value)).toContain('source-range')
    expect(codes(project(seq('main', [nest('missing')])))).toContain('source-reference')
    expect(codes({ ...project(seq('main', [video()])), media: [] })).toContain('source-reference')
    expect(
      codes({
        ...project(seq('main', [video()])),
        media: [{ mediaId: 'camera', durationFrames: 13 }],
      }),
    ).toContain('source-range')
  })

  it('rejects cyclic nesting and caps the longest route through a shared child', () => {
    expect(codes(project(seq('a', [nest('b')]), seq('b', [nest('a')])))).toContain('nested-cycle')
    const chain = (length: number) =>
      Array.from({ length }, (_, i) =>
        seq(`s${i}`, i === length - 1 ? [video()] : [nest(`s${i + 1}`)]),
      )
    const shared = seq('short', [nest('s2')])
    expect(codes(project(shared, ...chain(MAX_VIDEO_SEQUENCE_NESTING + 1)))).toEqual([])
    expect(codes(project(shared, ...chain(MAX_VIDEO_SEQUENCE_NESTING + 2)))).toContain(
      'nested-depth',
    )
  })

  it('compares mixed frame and sample fades using the exact sequence clock', () => {
    const clip = { ...video(0, 10), audio: { fadeInFrames: 4, fadeOutSamples: 9610 } }
    expect(codes(project(seq('main', [clip])))).toEqual([])
    expect(
      codes(project(seq('main', [{ ...clip, audio: { ...clip.audio, fadeOutSamples: 9611 } }]))),
    ).toContain('fade-range')
  })
})

describe('VideoProject v2 metadata operations', () => {
  it('applies the supported metadata changes in order and inverses restore identical JSON', () => {
    const before = project(seq('a', [video()]), seq('b', []))
    const serialized = JSON.stringify(before)
    const operations: VideoTimelineMetadataOperation[] = [
      { type: 'project.rename', payload: { title: 'New title' } },
      { type: 'sequence.rename', payload: { sequenceId: 'a', name: 'Cut A' } },
      { type: 'project.setActiveSequence', payload: { sequenceId: 'b' } },
    ]
    let document = before
    const undo: VideoTimelineMetadataOperation[] = []
    for (const operation of operations) {
      const result = applyVideoTimelineMetadata(document, operation)
      if (!result.ok) throw new Error(result.reason)
      document = result.document
      undo.unshift(result.inverse)
    }
    expect(document.title).toBe('New title')
    expect(document.sequences[0].name).toBe('Cut A')
    expect(document.activeSequenceId).toBe('b')
    expect(document.sequences[0].tracks).toBe(before.sequences[0].tracks)
    for (const operation of undo) {
      const result = applyVideoTimelineMetadata(document, operation)
      if (!result.ok) throw new Error(result.reason)
      document = result.document
    }
    expect(JSON.stringify(document)).toBe(serialized)
    expect(JSON.stringify(before)).toBe(serialized)
  })

  it('recovers a committed metadata edit and refuses an unknown committed journal frame', () => {
    const before = project(seq('a', [video()]))
    const frame = (operation: unknown) =>
      JSON.stringify({ baseRevision: 0, revision: 1, operation }) + '\n'
    const replay = (journal: string) =>
      recoverTimelineJournal({
        checkpoint: { revision: 0, state: before },
        journal,
        decode: decodeVideoTimelineMetadata,
        apply: (state, operation) => {
          const result = applyVideoTimelineMetadata(state, operation)
          if (!result.ok) throw new Error(result.reason)
          return result.document
        },
      })
    const line = frame({ type: 'project.rename', payload: { title: 'Recovered' } })
    expect(replay(line + '{').state.title).toBe('Recovered')
    expect(replay(line + '{').discardedTail).toBe(true)
    expect(() => replay(frame({ type: 'unknown.op', payload: {} }))).toThrow(TimelineJournalError)
    expect(before.title).toBe('Original')
  })

  it('explicitly refuses invalid state, unknown sequences and operations outside this subset', () => {
    const before = project(seq('a', [video()]))
    expect(
      applyVideoTimelineMetadata(before, { type: 'project.rename', payload: { title: ' ' } }),
    ).toEqual({
      ok: false,
      reason: 'invalid-name',
    })
    expect(
      applyVideoTimelineMetadata(before, {
        type: 'project.setActiveSequence',
        payload: { sequenceId: 'b' },
      }),
    ).toEqual({
      ok: false,
      reason: 'unknown-sequence',
    })
    expect(
      applyVideoTimelineMetadata(
        { ...before, activeSequenceId: 'missing' },
        { type: 'project.rename', payload: { title: 'X' } },
      ),
    ).toEqual({
      ok: false,
      reason: 'invalid-document',
    })
    expect(
      applyVideoTimelineMetadata(before, {
        kind: 'clip.trim',
      } as unknown as VideoTimelineMetadataOperation),
    ).toEqual({
      ok: false,
      reason: 'unsupported-op',
    })
  })
})
