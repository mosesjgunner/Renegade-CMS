import { describe, expect, it } from 'vitest'

import {
  facebookWebhookNormalizer,
  instagramWebhookNormalizer,
} from '../../src/modules/social/engagement-meta'

/**
 * SOI-03 — Meta webhook normalizers (charter §7 SOI-03, A11).
 *
 * The SOI-02 Meta verifier splits a verified delivery into
 * per-entry units; these normalizers turn an entry into canonical
 * items for the SOI-02 projection. Only documented comment shapes
 * project — posts, reactions and unrecognized shapes produce no
 * items (the envelope stays durable; nothing is invented).
 */

const fbEntry = (changes: unknown[]) => ({ id: 'page-1', time: 1_767_000_000, changes })

describe('facebook webhook normalizer', () => {
  it('projects a comment add with thread, parent and participant', () => {
    const items = facebookWebhookNormalizer(
      fbEntry([
        {
          field: 'feed',
          value: {
            item: 'comment',
            verb: 'add',
            post_id: 'post-9',
            comment_id: 'c-1',
            parent_id: 'post-9',
            message: 'Great episode!',
            from: { id: 'user-7', name: 'Jamie' },
            created_time: 1_767_000_100,
          },
        },
      ]),
    )
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      remoteObjectId: 'c-1',
      eventKind: 'create',
      channelType: 'public-comment',
      threadRemoteId: 'post-9',
      rootRemoteId: 'post-9',
      body: 'Great episode!',
      participant: { providerActorId: 'user-7', displayName: 'Jamie' },
    })
    expect(items[0].parentRemoteId).toBeUndefined()
    expect(items[0].version).toBe(1_767_000_100_000)
  })

  it('keeps a reply parent distinct from the post and maps edit/remove verbs', () => {
    const items = facebookWebhookNormalizer(
      fbEntry([
        {
          field: 'feed',
          value: {
            item: 'comment',
            verb: 'edited',
            post_id: 'post-9',
            comment_id: 'c-2',
            parent_id: 'c-1',
            message: 'edited text',
            from: { id: 'user-8' },
            created_time: 1_767_000_200,
          },
        },
        {
          field: 'feed',
          value: {
            item: 'comment',
            verb: 'remove',
            post_id: 'post-9',
            comment_id: 'c-3',
            from: { id: 'user-8' },
            created_time: 1_767_000_300,
          },
        },
      ]),
    )
    expect(items).toHaveLength(2)
    expect(items[0].parentRemoteId).toBe('c-1')
    expect(items[0].eventKind).toBe('edit')
    expect(items[1].eventKind).toBe('delete')
  })

  it('ignores non-comment feed items and non-feed fields', () => {
    const items = facebookWebhookNormalizer(
      fbEntry([
        { field: 'feed', value: { item: 'post', verb: 'add', post_id: 'post-9' } },
        { field: 'feed', value: { item: 'reaction', verb: 'add', post_id: 'post-9' } },
        { field: 'mention', value: { post_id: 'post-9', comment_id: 'c-9' } },
        { field: 'feed', value: { item: 'comment', verb: 'add', post_id: 'post-9' } },
      ]),
    )
    expect(items).toHaveLength(0)
  })
})

describe('instagram webhook normalizer', () => {
  it('projects a comments change with media thread and author', () => {
    const items = instagramWebhookNormalizer({
      id: 'ig-1',
      time: 1_767_000_000,
      changes: [
        {
          field: 'comments',
          value: {
            id: 'ic-1',
            text: 'Love this',
            from: { id: 'ig-user-2', username: 'jamie' },
            media: { id: 'media-5', media_product_type: 'REELS' },
            timestamp: '2026-12-17T10:00:00+0000',
          },
        },
      ],
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      remoteObjectId: 'ic-1',
      channelType: 'public-comment',
      threadRemoteId: 'media-5',
      body: 'Love this',
      participant: { providerActorId: 'ig-user-2', handle: 'jamie' },
    })
  })

  it('lands a mention as an identity-only item with an honestly empty body', () => {
    const items = instagramWebhookNormalizer({
      id: 'ig-1',
      time: 1_767_000_000,
      changes: [{ field: 'mentions', value: { media_id: 'media-5', comment_id: 'ic-2' } }],
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      remoteObjectId: 'ic-2',
      channelType: 'mention',
      threadRemoteId: 'media-5',
      body: '',
    })
  })

  it('drops malformed changes without inventing items', () => {
    const items = instagramWebhookNormalizer({
      id: 'ig-1',
      changes: [
        { field: 'comments', value: { text: 'no ids here' } },
        { field: 'live_comments', value: {} },
      ],
    })
    expect(items).toHaveLength(0)
  })
})
