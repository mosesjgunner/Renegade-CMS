import { describe, expect, it } from 'vitest'
import { retainsPublicRevision } from '@/modules/editorial/publication-status'

describe('editorial publication continuity', () => {
  it('keeps a distinct immutable live revision through draft review decisions', () => {
    for (const current of ['published', 'updated']) {
      for (const lifecycle of [
        'updated',
        'review',
        'approved',
        'rejected',
        'changes-requested',
        'cancelled',
        'scheduled',
      ]) {
        expect(retainsPublicRevision(current, 'live', 'draft', lifecycle)).toBe(true)
      }
    }
  })
  it('never restores an archived or otherwise hidden article or advances a public pointer', () => {
    for (const status of ['archived', 'draft', 'review', 'approved', 'scheduled', 'rejected']) {
      expect(retainsPublicRevision(status, 'live', 'draft', 'approved')).toBe(false)
    }
    expect(retainsPublicRevision('updated', 'live', 'draft', 'published')).toBe(false)
    expect(retainsPublicRevision('updated', 'live', 'draft', 'archived')).toBe(false)
    expect(retainsPublicRevision('updated', 'live', 'live', 'review')).toBe(false)
    expect(retainsPublicRevision('updated', null, 'draft', 'review')).toBe(false)
  })
})
