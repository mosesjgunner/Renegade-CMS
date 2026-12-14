import { describe, expect, it } from 'vitest'
import {
  applyVideoPointMarkerMove,
  applyVideoPointMarkerUpdate,
} from '../../src/modules/creator-studio/video-project/timeline-point-marker'
import type { VideoTimelineView } from '../../src/modules/creator-studio/video-project/timeline-invariants'

const sequence = {
  id: 'main',
  rate: { num: 30, den: 1 },
  tracks: [{ id: 'picture', clips: [{ id: 'one', timelineStartFrame: 0, durationFrames: 12 }] }],
  markers: [
    { id: 'point', startFrame: 5, title: 'Keep me', note: 'Note', colorHex: '#abcdef' },
    { id: 'range', startFrame: 3, durationFrames: 3, kind: 'marker' },
    { id: 'chapter', startFrame: 0, kind: 'chapter' },
  ],
}
const project = {
  activeSequenceId: 'main',
  sequences: [sequence, { ...sequence, id: 'other' }],
  media: [],
}
const move = (toFrame: number, markerId = 'point', sequenceId = 'main') =>
  ({ type: 'marker.move', payload: { sequenceId, markerId, toFrame } }) as const

describe('saved sequence point-marker move', () => {
  it('moves one point without rippling, reordering, or losing any other fields', () => {
    const result = applyVideoPointMarkerMove(project, move(1))
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Marker was not moved')
    expect(result.document).toStrictEqual({
      ...project,
      sequences: [
        {
          ...sequence,
          markers: [{ ...sequence.markers[0], startFrame: 1 }, ...sequence.markers.slice(1)],
        },
        project.sequences[1],
      ],
    })
    expect(result.document.sequences[0].tracks).toBe(sequence.tracks)
    expect(result.document.sequences[1]).toBe(project.sequences[1])
    expect(applyVideoPointMarkerMove(result.document, result.inverse)).toMatchObject({
      ok: true,
      document: project,
    })
    expect(applyVideoPointMarkerMove(project, move(5))).toMatchObject({
      ok: true,
      document: project,
    })
  })

  it('refuses invalid frames, ambiguous IDs, non-point markers and missing sequences', () => {
    for (const op of [
      move(-1),
      move(1.5),
      move(12),
      move(Number.MAX_SAFE_INTEGER + 1),
      move(1, 'chapter'),
      move(1, 'range'),
      move(1, 'missing'),
      move(1, 'point', 'missing'),
    ])
      expect(applyVideoPointMarkerMove(project, op)).toEqual({ ok: false })

    for (const markers of [
      [...sequence.markers, sequence.markers[0]],
      [{ ...sequence.markers[0], startFrame: 99 }],
    ]) {
      expect(
        applyVideoPointMarkerMove({ ...project, sequences: [{ ...sequence, markers }] }, move(1)),
      ).toEqual({ ok: false })
    }
  })

  it('allows only a no-op at frame zero in an empty sequence', () => {
    const empty: VideoTimelineView = {
      ...project,
      sequences: [{ ...sequence, tracks: [], markers: [{ id: 'point', startFrame: 0 }] }],
    }
    const unchanged = applyVideoPointMarkerMove(empty, move(0))
    expect(unchanged.ok && unchanged.document).toBe(empty)
    expect(applyVideoPointMarkerMove(empty, move(1))).toEqual({ ok: false })
  })
})

describe('saved sequence point-marker title update', () => {
  const update = (title: string | null, markerId = 'point') =>
    ({ type: 'marker.update', payload: { sequenceId: 'main', markerId, title } }) as const

  it('distinguishes removing the title, renaming it, and storing an empty title', () => {
    const removed = applyVideoPointMarkerUpdate(project, update(null))
    if (!removed.ok) throw new Error('Marker did not update')
    const withoutTitle = removed.document
    expect(withoutTitle.sequences[0].markers?.[0]).not.toHaveProperty('title')
    const restoredTitle = applyVideoPointMarkerUpdate(withoutTitle, removed.inverse)
    expect(restoredTitle.ok && restoredTitle.document).toStrictEqual(project)
    const named = applyVideoPointMarkerUpdate(withoutTitle, update(''))
    if (!named.ok) throw new Error('Marker did not update')
    expect(named.document.sequences[0].markers?.[0]).toMatchObject({ title: '', startFrame: 5 })
    expect(named.inverse.payload.title).toBeNull()
    const restoredAbsent = applyVideoPointMarkerUpdate(named.document, named.inverse)
    expect(restoredAbsent.ok && restoredAbsent.document).toStrictEqual(withoutTitle)
    const unchanged = applyVideoPointMarkerUpdate(named.document, update(''))
    expect(unchanged.ok && unchanged.document).toBe(named.document)
  })

  it('rejects out-of-contract titles and nonordinary markers', () => {
    for (const op of [update('x'.repeat(201)), update('new', 'chapter'), update('new', 'range')])
      expect(applyVideoPointMarkerUpdate(project, op)).toEqual({ ok: false })
  })
})
