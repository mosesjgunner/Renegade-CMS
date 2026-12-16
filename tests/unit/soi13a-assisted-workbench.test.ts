import { describe, expect, it } from 'vitest'

import {
  canTransitionAssisted,
  canTransitionWorkItem,
  formatDualTime,
  workItemDedupeKey,
} from '../../src/modules/social/assisted-workbench'

/**
 * SOI-13A.3/.4 pure state proofs (gates F06/F07/F08/F09):
 * assisted states move only along the recorded lifecycle, terminal
 * reports cannot be re-opened into a duplicate send, requested and
 * reported schedules stay distinct values, work-item dedupe keys are
 * stable per site/account/post/kind, and dual-time display renders
 * the slot in its own zone and in UTC (DST fold included).
 */

describe('SOI-13A assisted session transitions', () => {
  it('walks the golden path ready → opened → reported-scheduled → reported-published', () => {
    expect(canTransitionAssisted('ready', 'opened')).toBe(true)
    expect(canTransitionAssisted('opened', 'reported-scheduled')).toBe(true)
    expect(canTransitionAssisted('reported-scheduled', 'reported-published')).toBe(true)
  })

  it('terminal reports cannot transition anywhere (no duplicate-send path)', () => {
    for (const target of ['ready', 'opened', 'deferred', 'reported-published'] as const) {
      expect(canTransitionAssisted('reported-published', target)).toBe(false)
      expect(canTransitionAssisted('reported-canceled', target)).toBe(false)
    }
  })

  it('defers and parks for review without losing the item', () => {
    expect(canTransitionAssisted('opened', 'deferred')).toBe(true)
    expect(canTransitionAssisted('deferred', 'ready')).toBe(true)
    expect(canTransitionAssisted('opened', 'needs-review')).toBe(true)
    expect(canTransitionAssisted('needs-review', 'ready')).toBe(true)
    expect(canTransitionAssisted('ready', 'reported-published')).toBe(false)
  })
})

describe('SOI-13A work item lifecycle + dedupe', () => {
  it('follows the SOI-01 queue lifecycle with reopen on new work', () => {
    expect(canTransitionWorkItem('new', 'assigned')).toBe(true)
    expect(canTransitionWorkItem('assigned', 'open')).toBe(true)
    expect(canTransitionWorkItem('open', 'snoozed')).toBe(true)
    expect(canTransitionWorkItem('snoozed', 'resolved')).toBe(true)
    expect(canTransitionWorkItem('resolved', 'open')).toBe(true)
    expect(canTransitionWorkItem('resolved', 'assigned')).toBe(false)
    expect(canTransitionWorkItem('new', 'snoozed')).toBe(false)
  })

  it('dedupe keys are stable and suffix-deliberate', () => {
    const base = workItemDedupeKey({
      siteId: 'site-1',
      accountId: 'acc-1',
      postId: '42',
      kind: 'reply-task',
    })
    expect(base).toBe('capture:site-1:acc-1:42:reply-task')
    expect(
      workItemDedupeKey({ siteId: 'site-1', accountId: 'acc-1', postId: '42', kind: 'reply-task' }),
    ).toBe(base)
    expect(
      workItemDedupeKey({
        siteId: 'site-1',
        accountId: 'acc-1',
        postId: '42',
        kind: 'reply-task',
        suffix: 'second',
      }),
    ).not.toBe(base)
    expect(
      workItemDedupeKey({ siteId: 'site-2', accountId: 'acc-1', postId: '42', kind: 'reply-task' }),
    ).not.toBe(base)
  })
})

describe('SOI-13A dual-time display', () => {
  it('renders the requested slot in the item zone and in UTC across the DST fold', () => {
    // 2026-11-01 06:30 UTC is 1:30 AM CDT (first pass through the fold).
    const { local, utc } = formatDualTime('2026-11-01T06:30:00.000Z', 'America/Chicago')
    expect(local).toContain('America/Chicago')
    expect(local).toContain('1:30 AM')
    expect(utc).toContain('6:30 AM')
    expect(utc).toContain('UTC')
  })
})
