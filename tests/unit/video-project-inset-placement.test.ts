import { describe, expect, it } from 'vitest'
import {
  insetCornerTransform,
  pictureInPictureRect,
  pipCorners,
  readInsetCandidate,
} from '@/modules/creator-studio/video-project/picture-in-picture-layout'

const canvas = { width: 1280, height: 720 }
const source = { width: 160, height: 96 }
const baseClip = {
  id: 'clip',
  timelineStartFrame: 0,
  durationFrames: 9,
  mediaRef: { mediaId: 'media', sourceInFrame: 0, sourceOutFrame: 9 },
}
const base = () => ({
  activeSequenceId: 'main',
  sequences: [
    {
      id: 'main',
      rate: { num: 30, den: 1 },
      ...canvas,
      tracks: [{ id: 'video', kind: 'video', clips: [{ ...baseClip }] }],
    },
  ],
  media: [
    { mediaId: 'media', assetId: 'first', kind: 'video', checksum: 'sha256:' + 'a'.repeat(64) },
  ],
})
describe('native corner inset placement', () => {
  it('reuses the runtime geometry for each corner without upscaling', () => {
    const results = pipCorners.map((corner) =>
      pictureInPictureRect(insetCornerTransform(source, canvas, corner), source, canvas),
    )
    expect(results).toEqual([
      { x: 16, y: 16, width: 160, height: 96 },
      { x: 1104, y: 16, width: 160, height: 96 },
      { x: 16, y: 608, width: 160, height: 96 },
      { x: 1104, y: 608, width: 160, height: 96 },
    ])
  })
  it('fits larger sources without fractional pixels, or refuses an impossible scale', () => {
    const deck = { width: 1280, height: 720 }
    const transform = insetCornerTransform(deck, canvas, 'bottom-right')
    expect(pictureInPictureRect(transform, deck, canvas)).toEqual({
      x: 848,
      y: 470,
      width: 416,
      height: 234,
    })
    expect(insetCornerTransform({ width: 854, height: 480 }, canvas, 'top-left')).toBeUndefined()
    expect(insetCornerTransform({ width: 79, height: 48 }, canvas, 'top-left')).toBeUndefined()
  })
  it('only offers an inset on an unlocked saved plain clip', () => {
    const project = base()
    expect(readInsetCandidate(project)?.assetId).toBe('first')
    const gap = base()
    gap.sequences[0].tracks[0].clips[0].timelineStartFrame = 1
    expect(readInsetCandidate(gap)).toBeUndefined()
    const converted = { ...project, origin: { kind: 'recipe-v1-converted' } }
    expect(readInsetCandidate(converted)).toBeUndefined()
    const locked = base()
    Object.assign(locked.sequences[0].tracks[0], { locked: true })
    expect(readInsetCandidate(locked)).toBeUndefined()
  })
})
