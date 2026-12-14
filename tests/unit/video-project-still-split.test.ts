import { describe, expect, it } from 'vitest'
import { applyVideoStillCut } from '../../src/modules/creator-studio/video-project/timeline-still-split'
import type { VideoTimelineView } from '../../src/modules/creator-studio/video-project/timeline-invariants'

const still = {
  id: 'still',
  timelineStartFrame: 10,
  durationFrames: 5,
  mediaRef: { mediaId: 'image', sourceInFrame: 7, sourceOutFrame: 12 },
}
const media = [{ mediaId: 'image', kind: 'image', durationFrames: 16 }]
const project = (clip = still, locked = false): VideoTimelineView => ({
  activeSequenceId: 'main',
  media,
  sequences: [
    {
      id: 'main',
      rate: { num: 30, den: 1 },
      durationFrames: 15,
      tracks: [{ id: 'picture', kind: 'video', locked, clips: [clip] }],
    },
  ],
})
const split = (doc: VideoTimelineView, atFrame: number, rightClipId = 'right') =>
  applyVideoStillCut(doc, 'main', {
    type: 'clip.split',
    payload: { clipId: 'still', atFrame, rightClipId },
  })

describe('native still split', () => {
  it('splits an offset source at an exact boundary and joins back to the original', () => {
    const before = project()
    const splitResult = split(before, 12)
    if (!splitResult.ok) throw new Error(splitResult.reason)
    expect(splitResult.document.sequences[0].tracks[0].clips).toMatchObject([
      {
        id: 'still',
        timelineStartFrame: 10,
        durationFrames: 2,
        mediaRef: { sourceInFrame: 7, sourceOutFrame: 9 },
      },
      {
        id: 'right',
        timelineStartFrame: 12,
        durationFrames: 3,
        mediaRef: { sourceInFrame: 9, sourceOutFrame: 12 },
      },
    ])
    const joined = applyVideoStillCut(splitResult.document, 'main', splitResult.inverse)
    if (!joined.ok) throw new Error(joined.reason)
    expect(JSON.stringify(joined.document)).toBe(JSON.stringify(before))
    expect(applyVideoStillCut(joined.document, 'main', joined.inverse)).toEqual(splitResult)
  })

  it('refuses boundary, fractional, duplicate ID and locked edits', () => {
    const p = project()
    for (const atFrame of [10, 15, 12.5]) expect(split(p, atFrame).ok).toBe(false)
    expect(split(p, 12, 'still').ok).toBe(false)
    expect(split(project(still, true), 12).ok).toBe(false)
    expect(split({ ...p, media: [{ ...media[0], kind: 'video' }] as typeof media }, 12).ok).toBe(
      false,
    )
    const grouped = { ...still, groupId: 'group' }
    expect(split(project(grouped), 12).ok).toBe(false)
  })
})

it('uses verified constant-rate video ranges for both the cut and its inverse', () => {
  const before = {
    ...project(),
    media: [{ mediaId: 'image', kind: 'video', durationFrames: 16 }],
  }
  const cut = {
    type: 'clip.split',
    payload: { clipId: 'still', atFrame: 12, rightClipId: 'right' },
  } as const
  const evidence = { mediaId: 'image', rate: { num: 30, den: 1 }, frameCount: 16 }
  for (const unsafe of [
    { ...evidence, mediaId: 'other' },
    { ...evidence, rate: { num: 24, den: 1 } },
    { ...evidence, frameCount: 12 },
  ])
    expect(applyVideoStillCut(before, 'main', cut, unsafe).ok).toBe(false)
  const split = applyVideoStillCut(before, 'main', cut, evidence)
  if (!split.ok) throw new Error(split.reason)
  expect(applyVideoStillCut(split.document, 'main', split.inverse, evidence)).toMatchObject({
    ok: true,
    document: before,
  })
  expect(applyVideoStillCut(split.document, 'main', split.inverse).ok).toBe(false)
})
