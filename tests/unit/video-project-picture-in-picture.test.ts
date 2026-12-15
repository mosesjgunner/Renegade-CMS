import { describe, expect, it } from 'vitest'
import {
  pictureInPictureRect,
  readPictureInPictureLayout,
  readPictureInPictureSoundtrack,
} from '@/modules/creator-studio/video-project/picture-in-picture-layout'

const canvas = { width: 160, height: 96 }
const source = { width: 80, height: 48 }
const transform = {
  anchorXHundredthsPx: 0,
  anchorYHundredthsPx: 0,
  positionXHundredthsPx: 9600,
  positionYHundredthsPx: 1600,
  scaleXTenThousandths: 5000,
  scaleYTenThousandths: 5000,
  opacityTenThousandths: 10000,
  rotationHundredthsDeg: 0,
}
const checksum = 'sha256:' + 'a'.repeat(64)
const project = () => ({
  activeSequenceId: 'main',
  media: [
    {
      mediaId: 'one',
      assetId: 'owned-one',
      kind: 'video',
      checksum,
      durationFrames: 24,
      sourceTimebase: { kind: 'cfr' },
      ...canvas,
    },
    {
      mediaId: 'two',
      assetId: 'owned-two',
      kind: 'video',
      checksum,
      durationFrames: 24,
      sourceTimebase: { kind: 'cfr' },
      ...source,
    },
  ],
  sequences: [
    {
      id: 'main',
      rate: { num: 30, den: 1 },
      ...canvas,
      durationFrames: 24,
      tracks: [
        {
          id: 'base',
          kind: 'video',
          clips: [
            {
              id: 'base-cut',
              timelineStartFrame: 0,
              durationFrames: 24,
              mediaRef: { mediaId: 'one', sourceInFrame: 0, sourceOutFrame: 24 },
            },
          ],
        },
        {
          id: 'inset',
          kind: 'video',
          clips: [
            {
              id: 'inset-cut',
              timelineStartFrame: 5,
              durationFrames: 12,
              mediaRef: { mediaId: 'two', sourceInFrame: 3, sourceOutFrame: 15 },
              transform: { ...transform },
            },
          ],
        },
      ],
    },
  ],
})

describe('bounded picture-in-picture layout', () => {
  it('maps both sources onto one timeline with an above inset', () => {
    expect(readPictureInPictureLayout(project())).toMatchObject({
      frames: 24,
      width: 160,
      height: 96,
      base: { assetId: 'owned-one', from: 0, to: 24, start: 0, duration: 24 },
      inset: {
        assetId: 'owned-two',
        from: 3,
        to: 15,
        start: 5,
        duration: 12,
        rect: { x: 96, y: 16, width: 40, height: 24 },
      },
    })
  })

  it('rejects transforms beyond the tested subset instead of degrading', () => {
    for (const patch of [
      { positionXHundredthsPx: 9700 },
      { positionXHundredthsPx: 14000 },
      { rotationHundredthsDeg: 9000 },
      { anchorXHundredthsPx: 100 },
      { scaleXTenThousandths: 5100 },
      { opacityTenThousandths: 5000 },
      { keyframes: [] },
    ])
      expect(pictureInPictureRect({ ...transform, ...patch }, source, canvas)).toBeUndefined()
  })

  it('rejects reversed roles, out-of-range source and overlapping independent audio', () => {
    const reversed = project()
    reversed.sequences[0].tracks.reverse()
    expect(readPictureInPictureLayout(reversed)).toBeUndefined()
    const bounds = project()
    bounds.sequences[0].tracks[1].clips[0].mediaRef.sourceOutFrame = 25
    expect(readPictureInPictureLayout(bounds)).toBeUndefined()
    const multi = project()
    multi.sequences[0].tracks.push({ id: 'audio', kind: 'audio', clips: [] })
    expect(readPictureInPictureLayout(multi)).toBeUndefined()
    const unpinned = project()
    unpinned.media[1].checksum = 'not-pinned'
    expect(readPictureInPictureLayout(unpinned)).toBeUndefined()
  })
})

describe('picture-in-picture soundtrack export shape', () => {
  const withSound = () => {
    const base = project()
    const sequence = base.sequences[0]
    const sound = {
      id: 'dialogue',
      kind: 'audio',
      clips: [
        {
          id: 'sound-cut',
          timelineStartFrame: 5,
          durationFrames: 12,
          mediaRef: { mediaId: 'sound', sourceInFrame: 3, sourceOutFrame: 15 },
        },
      ],
    }
    return {
      input: {
        ...base,
        media: [...base.media, { mediaId: 'sound', kind: 'audio', assetId: 'owned-wav' }],
        sequences: [{ ...sequence, tracks: [...sequence.tracks, sound] }],
      },
      sound,
    }
  }
  it('accepts one bounded soundtrack for export without allowing silent preview', () => {
    const { input } = withSound()
    expect(readPictureInPictureLayout(input)).toBeUndefined()
    expect(readPictureInPictureSoundtrack(input)).toMatchObject({
      picture: { frames: 24 },
      soundtrack: { assetId: 'owned-wav', start: 5, from: 3, to: 15 },
    })
  })
  it('refuses overrun or extra audio rather than exporting incomplete sound', () => {
    const overrun = withSound()
    overrun.sound.clips[0].timelineStartFrame = 13
    expect(readPictureInPictureSoundtrack(overrun.input)).toBeUndefined()
    const extra = withSound()
    extra.input.sequences[0].tracks.push({ ...extra.sound, id: 'second' })
    expect(readPictureInPictureSoundtrack(extra.input)).toBeUndefined()
  })
})
