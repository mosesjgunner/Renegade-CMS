import { describe, expect, it } from 'vitest'

import {
  facebookWebhookNormalizer,
  instagramWebhookNormalizer,
} from '../../src/modules/social/engagement-meta'
import { telegramWebhookNormalizer } from '../../src/modules/social/engagement-telegram'

/**
 * SOI-04 — webhook normalizers for private conversations.
 *
 * Messenger / Instagram messaging events project as `direct`
 * items with private visibility, keyed on the participant's
 * scoped id (the same key the poll path uses, so transports
 * converge on one conversation). Echoes of the account's own
 * sends never project as inbound. Telegram updates share the
 * poll mapper.
 */

describe('facebook messaging normalizer', () => {
  it('projects a Messenger event as a private direct item and skips echoes', () => {
    const items = facebookWebhookNormalizer({
      id: 'page-1',
      time: 1_700_000_000,
      messaging: [
        {
          sender: { id: 'psid-9' },
          recipient: { id: 'page-1' },
          timestamp: 1_700_000_000_000,
          message: { mid: 'mid-1', text: 'question?' },
        },
        {
          sender: { id: 'page-1' },
          recipient: { id: 'psid-9' },
          timestamp: 1_700_000_001_000,
          message: { mid: 'mid-2', text: 'our answer', is_echo: true },
        },
      ],
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      remoteObjectId: 'mid-1',
      channelType: 'direct',
      visibility: 'private',
      threadRemoteId: 'psid-9',
      body: 'question?',
    })
    expect(items[0].participant?.providerActorId).toBe('psid-9')
  })

  it('still projects feed comments alongside messaging events', () => {
    const items = facebookWebhookNormalizer({
      id: 'page-1',
      changes: [
        {
          field: 'feed',
          value: {
            item: 'comment',
            verb: 'add',
            comment_id: 'c-1',
            post_id: 'p-1',
            message: 'public words',
            from: { id: 'u-1', name: 'Jo' },
            created_time: 1_700_000_000,
          },
        },
      ],
      messaging: [
        {
          sender: { id: 'psid-9' },
          recipient: { id: 'page-1' },
          timestamp: 1_700_000_000_000,
          message: { mid: 'mid-1', text: 'private words' },
        },
      ],
    })
    expect(items.map((item) => item.channelType).sort()).toEqual(['direct', 'public-comment'])
  })
})

describe('instagram messaging normalizer', () => {
  it('projects an IG messaging event as a private direct item', () => {
    const items = instagramWebhookNormalizer({
      id: 'ig-1',
      messaging: [
        {
          sender: { id: 'igsid-3' },
          recipient: { id: 'ig-1' },
          timestamp: 1_700_000_000_000,
          message: { mid: 'mid-9', text: 'dm hello' },
        },
      ],
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      channelType: 'direct',
      visibility: 'private',
      threadRemoteId: 'igsid-3',
    })
  })
})

describe('telegram webhook normalizer', () => {
  it('maps updates through the shared poll mapper', () => {
    const items = telegramWebhookNormalizer({
      update_id: 42,
      message: {
        message_id: 7,
        date: 1_700_000_000,
        chat: { id: 555, type: 'private' },
        from: { id: 555, first_name: 'Jo' },
        text: 'webhook hello',
      },
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      channelType: 'direct',
      visibility: 'private',
      body: 'webhook hello',
    })
  })
})
