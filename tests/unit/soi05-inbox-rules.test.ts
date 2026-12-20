/**
 * SOI-05 — pure inbox rules (gates A17–A19 semantics; pre-clear
 * defaults adopted 2026-12-18): previews never leak private
 * content, unread is per staff, the reopen rule is explicit, bulk
 * send does not exist, export withholds by default.
 */
import { describe, expect, it } from 'vitest'

import {
  computeUnread,
  effectiveStatus,
  exportIncludesPrivate,
  findPossibleDuplicates,
  isBulkActionAllowed,
  isUnresolved,
  normalizeInboxFilters,
  previewForConversation,
  reopenDecision,
} from '../../src/modules/social/inbox-rules'

describe('previewForConversation — private content never previews', () => {
  const publicItem = {
    direction: 'inbound',
    visibility: 'public',
    body: 'Hello there',
    deleted: false,
  }

  it('previews a public item on a public channel', () => {
    expect(previewForConversation({ channelType: 'public-comment' }, publicItem)).toBe(
      'Hello there',
    )
  })

  it('never previews a direct conversation, even a public-flagged item', () => {
    expect(previewForConversation({ channelType: 'direct' }, publicItem)).toBeNull()
  })

  it('never previews a private item', () => {
    expect(
      previewForConversation(
        { channelType: 'public-comment' },
        { ...publicItem, visibility: 'private' },
      ),
    ).toBeNull()
  })

  it('never previews a staff note as content', () => {
    expect(
      previewForConversation(
        { channelType: 'public-comment' },
        { direction: 'note', visibility: 'private', body: 'internal' },
      ),
    ).toBeNull()
  })

  it('never previews a deleted item, and truncates long bodies', () => {
    expect(
      previewForConversation({ channelType: 'mention' }, { ...publicItem, deleted: true }),
    ).toBeNull()
    const long = previewForConversation(
      { channelType: 'mention' },
      { ...publicItem, body: 'x'.repeat(200) },
    )
    expect(long).toHaveLength(138)
    expect(long?.endsWith('…')).toBe(true)
  })
})

describe('computeUnread — per staff, distinct from unresolved', () => {
  const items = [
    { direction: 'inbound', remoteAt: '2026-12-19T10:00:00.000Z', deleted: false },
    { direction: 'outbound', remoteAt: '2026-12-19T11:00:00.000Z', deleted: false },
  ]

  it('is unread when nothing was ever read', () => {
    expect(computeUnread(items, null)).toBe(true)
  })

  it('is read once the marker passes the latest inbound item', () => {
    expect(computeUnread(items, { readThroughAt: '2026-12-19T10:00:00.000Z' })).toBe(false)
  })

  it('a newer inbound item makes it unread again; outbound never does', () => {
    const withNewer = [
      ...items,
      { direction: 'inbound', remoteAt: '2026-12-19T12:00:00.000Z', deleted: false },
    ]
    expect(computeUnread(withNewer, { readThroughAt: '2026-12-19T10:00:00.000Z' })).toBe(true)
    const deletedNewer = [
      ...items,
      { direction: 'inbound', remoteAt: '2026-12-19T12:00:00.000Z', deleted: true },
    ]
    expect(computeUnread(deletedNewer, { readThroughAt: '2026-12-19T10:00:00.000Z' })).toBe(false)
  })

  it('explicit mark-unread wins over the marker', () => {
    expect(
      computeUnread(items, { readThroughAt: '2026-12-19T12:00:00.000Z', markedUnread: true }),
    ).toBe(true)
  })
})

describe('reopen rule + effective status', () => {
  it('reopens resolved and snoozed, nothing else', () => {
    expect(reopenDecision('resolved')).toBe('open')
    expect(reopenDecision('snoozed')).toBe('open')
    expect(reopenDecision('open')).toBeNull()
    expect(reopenDecision('new')).toBeNull()
    expect(reopenDecision('pending')).toBeNull()
    expect(reopenDecision(null)).toBeNull()
  })

  it('an expired snooze reads as open and unresolved', () => {
    const conversation = { status: 'snoozed', snoozedUntil: '2026-12-19T10:00:00.000Z' }
    const now = Date.parse('2026-12-19T11:00:00.000Z')
    expect(effectiveStatus(conversation, now)).toBe('open')
    expect(isUnresolved(conversation, now)).toBe(true)
    const earlier = Date.parse('2026-12-19T09:00:00.000Z')
    expect(effectiveStatus(conversation, earlier)).toBe('snoozed')
  })

  it('resolved is not unresolved', () => {
    expect(isUnresolved({ status: 'resolved' }, Date.now())).toBe(false)
  })
})

describe('bulk whitelist — bulk external send does not exist', () => {
  it('allows assign, tag and resolve only', () => {
    expect(isBulkActionAllowed('assign')).toBe(true)
    expect(isBulkActionAllowed('tag')).toBe(true)
    expect(isBulkActionAllowed('resolve')).toBe(true)
    expect(isBulkActionAllowed('reply')).toBe(false)
    expect(isBulkActionAllowed('send')).toBe(false)
    expect(isBulkActionAllowed('direct-message')).toBe(false)
    expect(isBulkActionAllowed('delete')).toBe(false)
  })
})

describe('export rule', () => {
  it('withholds private content unless a global owner explicitly asks', () => {
    expect(exportIncludesPrivate({ isGlobalOwner: false, includePrivateRequested: true })).toBe(
      false,
    )
    expect(exportIncludesPrivate({ isGlobalOwner: true, includePrivateRequested: false })).toBe(
      false,
    )
    expect(exportIncludesPrivate({ isGlobalOwner: true, includePrivateRequested: true })).toBe(true)
  })
})

describe('duplicate detection', () => {
  const subject = {
    conversationId: 'c1',
    participantId: 'p1',
    body: '  Same   Message ',
    remoteAt: '2026-12-19T10:00:00.000Z',
  }

  it('flags the same normalized body from the same person nearby', () => {
    const found = findPossibleDuplicates(subject, [
      {
        conversationId: 'c2',
        participantId: 'p1',
        body: 'same message',
        remoteAt: '2026-12-19T10:05:00.000Z',
      },
    ])
    expect(found).toHaveLength(1)
  })

  it('ignores other people, other conversations and distant repeats', () => {
    const found = findPossibleDuplicates(subject, [
      {
        conversationId: 'c2',
        participantId: 'p2',
        body: 'same message',
        remoteAt: '2026-12-19T10:05:00.000Z',
      },
      {
        conversationId: 'c1',
        participantId: 'p1',
        body: 'same message',
        remoteAt: '2026-12-19T10:05:00.000Z',
      },
      {
        conversationId: 'c3',
        participantId: 'p1',
        body: 'same message',
        remoteAt: '2026-12-19T12:00:00.000Z',
      },
    ])
    expect(found).toHaveLength(0)
  })
})

describe('normalizeInboxFilters', () => {
  it('keeps only known, well-typed filters', () => {
    expect(
      normalizeInboxFilters({
        status: 'open',
        accountId: ' a1 ',
        unreadOnly: true,
        evil: 'drop table',
        limit: 99999,
      }),
    ).toEqual({ status: 'open', accountId: 'a1', unreadOnly: true })
    expect(normalizeInboxFilters('nonsense')).toEqual({})
    expect(normalizeInboxFilters(null)).toEqual({})
  })
})
