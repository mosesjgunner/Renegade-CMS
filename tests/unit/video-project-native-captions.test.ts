import { describe, expect, it } from 'vitest'
import {
  hasNativeCaptionBinding,
  nativeCaptionBinding,
  nativeCaptionLayout,
} from '@/modules/creator-studio/video-project/native-captions'

const rate = { num: 30, den: 1 }
const clip = {
  id: 'camera-cut',
  timelineStartFrame: 4,
  durationFrames: 8,
  mediaRef: { mediaId: 'camera', sourceInFrame: 4, sourceOutFrame: 12 },
}
const project = {
  activeSequenceId: 'main',
  sequences: [{ id: 'main', rate, tracks: [{ id: 'pictures', kind: 'video', clips: [clip] }] }],
  media: [
    {
      mediaId: 'camera',
      kind: 'video',
      assetId: 'owned-video',
      durationFrames: 24,
      checksum: 'sha256:' + 'a'.repeat(64),
      sourceTimebase: { kind: 'cfr', nominalRate: rate },
    },
  ],
}
const cue = { id: 'first', text: 'First line', startFrame: 5, endFrame: 9 }

describe('bounded native caption layout', () => {
  it('binds and removes one lane without moving clips or changing source evidence', () => {
    expect(nativeCaptionLayout(project)).toEqual({ frames: 12, cues: [] })
    const saved = { ...project, ...nativeCaptionBinding(project, 12, [cue]) }
    expect(saved.sequences[0].tracks[0]).toEqual(project.sequences[0].tracks[0])
    expect(saved.media).toBe(project.media)
    expect(nativeCaptionLayout(saved)).toEqual({ frames: 12, cues: [cue] })
    expect(hasNativeCaptionBinding(saved)).toBe(true)
    const removed = { ...saved, ...nativeCaptionBinding(saved, 12, []) }
    expect(nativeCaptionLayout(removed)).toEqual({ frames: 12, cues: [] })
    expect(hasNativeCaptionBinding(removed)).toBe(false)
  })

  it('rejects markup, off-timeline, duplicate IDs, overlap and unverified geometry', () => {
    for (const cues of [
      [{ ...cue, text: '<b>Markup</b>' }],
      [{ ...cue, endFrame: 13 }],
      [cue, { ...cue, startFrame: 9, endFrame: 10 }],
      [cue, { ...cue, id: 'second', startFrame: 8, endFrame: 10 }],
    ]) {
      const saved = { ...project, ...nativeCaptionBinding(project, 12, cues) }
      expect(hasNativeCaptionBinding(saved)).toBe(true)
      expect(nativeCaptionLayout(saved)).toBeUndefined()
    }
    expect(
      nativeCaptionLayout({ ...project, ...nativeCaptionBinding(project, 11, [cue]) }),
    ).toBeUndefined()
    const withoutPin = { ...project, media: [{ ...project.media[0], checksum: 'unproven' }] }
    const vfr = { ...project, media: [{ ...project.media[0], sourceTimebase: { kind: 'vfr' } }] }
    expect(nativeCaptionLayout(withoutPin)).toBeUndefined()
    expect(nativeCaptionLayout(vfr)).toBeUndefined()
  })

  it('does not treat legacy copies or an independent audio track as native caption input', () => {
    const legacy = { ...project, origin: { kind: 'recipe-v1-converted' } }
    expect(nativeCaptionLayout(legacy)).toBeUndefined()
    const withAudio = {
      ...project,
      sequences: [
        {
          ...project.sequences[0],
          tracks: [...project.sequences[0].tracks, { id: 'soundtrack', kind: 'audio', clips: [] }],
        },
      ],
    }
    expect(nativeCaptionLayout(withAudio)).toBeUndefined()
  })
})
