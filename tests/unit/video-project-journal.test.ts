import { describe, expect, it } from 'vitest'

import {
  recoverTimelineJournal,
  TimelineJournalError,
} from '../../src/modules/creator-studio/video-project/journal'

const checkpoint = Object.freeze({ revision: 4, state: Object.freeze(['first']) })
const frame = (baseRevision: number, operation: unknown, revision = baseRevision + 1) =>
  JSON.stringify({ baseRevision, revision, operation })

function recover(journal: string) {
  return recoverTimelineJournal({
    checkpoint,
    journal,
    decode: (operation) => {
      if (typeof operation !== 'string') throw new Error('Unknown edit')
      return operation
    },
    apply: (state, operation) => {
      if (state.includes(operation)) throw new Error('Duplicate edit')
      return [...state, operation]
    },
  })
}

describe('timeline journal recovery', () => {
  it('replays consecutive complete edits after the checkpoint', () => {
    expect(recover(`${frame(4, 'second')}\n${frame(5, 'third')}\n`)).toEqual({
      revision: 6,
      state: ['first', 'second', 'third'],
      discardedTail: false,
    })
    expect(recover('')).toEqual({ ...checkpoint, discardedTail: false })
  })

  it('discards an interrupted final frame at every possible cut, including complete JSON without the delimiter', () => {
    const last = frame(5, 'third')
    for (let i = 1; i <= last.length; i += 1) {
      expect(recover(`${frame(4, 'second')}\n${last.slice(0, i)}`)).toEqual({
        revision: 5,
        state: ['first', 'second'],
        discardedTail: true,
      })
    }
  })

  it.each([
    'bad JSON',
    '',
    frame(3, 'stale'),
    frame(5, 'skipped'),
    frame(4, 'jumped', 6),
    frame(4, null),
    frame(4, 'first'),
  ])('rejects invalid terminated operations: %s', (invalid) => {
    expect(() => recover(`${invalid}\n`)).toThrow(TimelineJournalError)
  })

  it('fails closed on an invalid middle frame without mutating the checkpoint', () => {
    expect(() =>
      recover(`${frame(4, 'second')}\n${frame(5, 'second')}\n${frame(6, 'fourth')}\n`),
    ).toThrow('Invalid timeline journal at line 2')
    expect(checkpoint).toEqual({ revision: 4, state: ['first'] })
  })
})
