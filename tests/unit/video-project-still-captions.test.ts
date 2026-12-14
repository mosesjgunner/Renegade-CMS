import { describe, expect, it } from 'vitest'
import { canExportPlainStillCaptionCues } from '@/modules/creator-studio/video-project/recipe-conversion'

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
