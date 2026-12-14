import { describe, expect, it } from 'vitest'
import {
  canExportPlainStillCaptionCues,
  convertedStillCaptionCues,
  stillCaptionInsertionIndex,
} from '@/modules/creator-studio/video-project/still-captions'

describe('converted still caption export scope', () => {
  const opening = { startFrame: 1, endFrame: 3, text: 'Café intro' }
  const closing = { startFrame: 5, endFrame: 8, text: 'Next still' }

  it('accepts ordered plain Unicode cues with a deliberate gap', () => {
    expect(canExportPlainStillCaptionCues([opening, closing], 9)).toBe(true)
  })

  it.each(
    [
      [opening, { ...closing, startFrame: 2 }],
      [opening, { ...closing, endFrame: 10 }],
      [opening, { ...closing, startFrame: 5.5 }],
      [{ ...opening, startFrame: -1 }],
      [{ ...opening, text: '<i>styled</i>' }],
      [{ ...opening, text: 'two\nlines' }],
      [{ ...opening, text: ' trailing space ' }],
    ].map((cues) => ({ cues })),
  )('rejects unsupported timing or text without rewriting cues', ({ cues }) => {
    expect(canExportPlainStillCaptionCues(cues, 9)).toBe(false)
  })
})

describe('shared still caption binding', () => {
  const fixture = () => ({
    activeSequenceId: 'main',
    origin: { kind: 'recipe-v1-converted', converterVersion: 'still-recipe-v1.3' },
    media: [{ mediaId: 'image', kind: 'image' }],
    captionTracks: [
      {
        id: 'legacy-captions',
        language: 'en',
        source: 'manual',
        cues: [{ id: 'cue', startFrame: 2, endFrame: 7, text: 'First still' }],
      },
    ],
    sequences: [
      {
        id: 'main',
        rate: { num: 30, den: 1 },
        tracks: [
          {
            id: 'main-picture',
            kind: 'video',
            clips: [
              {
                id: 'still',
                timelineStartFrame: 0,
                durationFrames: 10,
                mediaRef: { mediaId: 'image', sourceInFrame: 0, sourceOutFrame: 10 },
              },
            ],
          },
          {
            id: 'caption',
            kind: 'caption',
            clips: [
              {
                id: 'legacy-caption-span',
                timelineStartFrame: 0,
                durationFrames: 10,
                captionRef: { captionTrackId: 'legacy-captions' },
              },
            ],
          },
        ],
      },
    ],
  })
  it('preserves exact frame bounds for a valid converted still copy', () => {
    const document = fixture()
    expect(convertedStillCaptionCues(document, 10)).toEqual(document.captionTracks[0].cues)
  })
  it('declines a stale span, a different active sequence, and moving media', () => {
    expect(convertedStillCaptionCues(fixture(), 11)).toBeUndefined()
    expect(
      convertedStillCaptionCues({ ...fixture(), activeSequenceId: 'other' }, 10),
    ).toBeUndefined()
    const moving = fixture()
    moving.media[0].kind = 'video'
    expect(convertedStillCaptionCues(moving, 10)).toBeUndefined()
  })
  it('rejects a styled cue or a picture effect it cannot present', () => {
    const styled = fixture()
    Object.assign(styled.captionTracks[0].cues[0], { style: 'outlined' })
    expect(convertedStillCaptionCues(styled, 10)).toBeUndefined()
    const effected = fixture()
    Object.assign(effected.sequences[0].tracks[0].clips[0], { effects: [] })
    expect(convertedStillCaptionCues(effected, 10)).toBeUndefined()
  })
})

describe('insert a caption without reflow', () => {
  const cues = [
    { id: 'original-1', startFrame: 2, endFrame: 6, text: 'First still' },
    { id: 'original-2', startFrame: 7, endFrame: 11, text: 'Second still' },
  ]
  it('finds available slots at the start, between two cues and at the end', () => {
    expect(stillCaptionInsertionIndex(cues, { startFrame: 0, endFrame: 2, text: 'Lead' }, 12)).toBe(
      0,
    )
    expect(stillCaptionInsertionIndex(cues, { startFrame: 6, endFrame: 7, text: 'Gap' }, 12)).toBe(
      1,
    )
    expect(
      stillCaptionInsertionIndex(cues, { startFrame: 11, endFrame: 12, text: 'End' }, 12),
    ).toBe(2)
  })
  it('rejects overlap on either side, zero duration and an out-of-span end', () => {
    for (const [startFrame, endFrame] of [
      [5, 7],
      [6, 8],
      [6, 6],
      [11, 13],
    ]) {
      expect(
        stillCaptionInsertionIndex(cues, { startFrame, endFrame, text: 'No' }, 12),
      ).toBeUndefined()
    }
  })
})
