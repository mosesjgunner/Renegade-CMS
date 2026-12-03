import { describe, expect, it } from 'vitest'

import {
  DEFAULT_REACTION_CODES,
  REACTION_DEFINITIONS,
  canonicalReactionCode,
} from '@/modules/community/reaction-definitions'
import { levelForPoints, XP_POINTS } from '@/modules/community/xp'

describe('RC4-05 reaction vocabulary', () => {
  it('has a stable code/emoji vocabulary with the four defaults first', () => {
    expect(REACTION_DEFINITIONS.map((d) => d.code)).toEqual([
      'thumbs_up',
      'heart',
      'insightful',
      'applause',
      'fire',
      'laugh',
      'celebrate',
      'wow',
    ])
    expect(DEFAULT_REACTION_CODES).toEqual(['thumbs_up', 'heart', 'insightful', 'applause'])
  })

  it('canonicalizes codes, emojis and the legacy like alias to one code', () => {
    expect(canonicalReactionCode('thumbs_up')).toBe('thumbs_up')
    expect(canonicalReactionCode('👍')).toBe('thumbs_up')
    expect(canonicalReactionCode('like')).toBe('thumbs_up')
    expect(canonicalReactionCode('❤️')).toBe('heart')
    expect(canonicalReactionCode('❤')).toBe('heart')
    expect(canonicalReactionCode('💡')).toBe('insightful')
    expect(canonicalReactionCode(' heart ')).toBe('heart')
  })

  it('rejects anything outside the vocabulary', () => {
    expect(canonicalReactionCode('banana')).toBeNull()
    expect(canonicalReactionCode('')).toBeNull()
    expect(canonicalReactionCode('thumbs-up')).toBeNull()
  })
})

describe('RC4-05 XP levels', () => {
  it('awards the documented point values', () => {
    expect(XP_POINTS).toEqual({ thread_created: 5, post_created: 2, reaction_received: 1 })
  })

  it('maps points to levels at the thresholds', () => {
    expect(levelForPoints(0).index).toBe(0)
    expect(levelForPoints(4).index).toBe(0)
    expect(levelForPoints(5).index).toBe(1)
    expect(levelForPoints(19).index).toBe(1)
    expect(levelForPoints(20).index).toBe(2)
    expect(levelForPoints(799).index).toBe(7)
    expect(levelForPoints(800).index).toBe(8)
    expect(levelForPoints(10_000).index).toBe(8)
    expect(levelForPoints(800).nextThreshold).toBeNull()
    expect(levelForPoints(0).nextThreshold).toBe(5)
  })

  it('honors per-site level name overrides without moving thresholds', () => {
    const level = levelForPoints(5, ['A', 'B', 'C'])
    expect(level.index).toBe(1)
    expect(level.name).toBe('B')
    expect(levelForPoints(0, []).name).toBe('Newcomer')
  })
})
