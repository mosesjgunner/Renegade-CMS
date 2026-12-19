import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (hostname: string) => {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return [{ address: hostname, family: 4 }]
    if (hostname === 'localhost') return [{ address: '127.0.0.1', family: 4 }]
    return [{ address: '93.184.216.34', family: 4 }]
  }),
}))

const credentialRegistry = vi.hoisted(() => new Map<string, Record<string, string>>())
vi.mock('../../src/modules/social/provider-runtime', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../src/modules/social/provider-runtime')>()
  return {
    ...original,
    credentialsForSocialAccount: (reference: string | null) =>
      credentialRegistry.get(reference ?? '') ?? null,
  }
})

import { engagementContextForAccount } from '../../src/modules/social/engagement'
import { telegramEngagementAdapter } from '../../src/modules/social/engagement-telegram'
import { discordEngagementAdapter } from '../../src/modules/social/engagement-discord'
import { threadsEngagementAdapter } from '../../src/modules/social/engagement-threads'
import { linkedinEngagementAdapter } from '../../src/modules/social/engagement-linkedin'
import { googleBusinessEngagementAdapter } from '../../src/modules/social/engagement-google'
import { pinterestEngagementAdapter } from '../../src/modules/social/engagement-pinterest'
import { facebookEngagementAdapter } from '../../src/modules/social/engagement-meta'

/**
 * SOI-04 — tranche-two + private send contracts.
 *
 * Same discipline as tranche one: `confirmed` only with a
 * genuine provider ID, definitive refusals are `failed`, lost
 * outcomes are `unknown` (quarantine, never a resend), and
 * undocumented surfaces settle `unsupported` with the reason —
 * Pinterest's whole adapter, LinkedIn moderation, Telegram's
 * history-less reconciliation.
 */

type Captured = {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
}
let captured: Captured[] = []

function stubFetch(
  handler: (
    call: Captured,
  ) => { status?: number; body?: unknown; headers?: Record<string, string> } | null,
) {
  captured = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: Captured = {
        url: String(input),
        method: init?.method ?? 'GET',
        headers: Object.fromEntries(
          Object.entries((init?.headers as Record<string, string>) ?? {}),
        ),
        body: typeof init?.body === 'string' ? init.body : undefined,
      }
      captured.push(call)
      const result = handler(call)
      if (!result) throw new Error(`unexpected fetch ${call.url}`)
      if (result.status === 204) return new Response(null, { status: 204 })
      return new Response(JSON.stringify(result.body ?? {}), {
        status: result.status ?? 200,
        headers: { 'content-type': 'application/json', ...(result.headers ?? {}) },
      })
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  credentialRegistry.clear()
})

const account = (patch: Record<string, unknown>) => ({
  id: 'acc',
  site: 'site-1',
  handle: 'renegade',
  connectionReference: 'test:acc',
  ...patch,
})
const ctx = (patch: Record<string, unknown>, creds: Record<string, string>) => {
  credentialRegistry.set('test:acc', creds)
  return engagementContextForAccount(account(patch) as never)
}

describe('telegram sends', () => {
  const context = () =>
    ctx({ network: 'telegram', externalAccountId: '4242' }, { botToken: '4242:secret' })
  const groupTarget = {
    itemRemoteId: '77',
    threadRemoteId: '-1001234',
    rootRemoteId: '-1001234',
    authorProviderId: '555',
  }

  it('confirms a group reply with reply_parameters threading', async () => {
    stubFetch((call) =>
      call.url.includes('/sendMessage') ? { body: { ok: true, result: { message_id: 78 } } } : null,
    )
    const outcome = await telegramEngagementAdapter.replyPublic(
      context(),
      groupTarget,
      'Welcome!',
      'act_tg1',
    )
    expect(outcome).toEqual({ kind: 'confirmed', remoteId: '78' })
    const sent = JSON.parse(captured[0].body ?? '{}')
    expect(sent.chat_id).toBe('-1001234')
    expect(sent.reply_parameters).toEqual({ message_id: 77 })
  })

  it('confirms a private reply to the private chat without threading', async () => {
    stubFetch((call) =>
      call.url.includes('/sendMessage') ? { body: { ok: true, result: { message_id: 9 } } } : null,
    )
    const outcome = await telegramEngagementAdapter.replyPrivate!(
      context(),
      { itemRemoteId: '5', threadRemoteId: '555', authorProviderId: '555' },
      'DM answer',
      'act_tg2',
    )
    expect(outcome).toEqual({ kind: 'confirmed', remoteId: '9' })
    expect(JSON.parse(captured[0].body ?? '{}').reply_parameters).toBeUndefined()
  })

  it('treats a definitive provider refusal as failed, and hide as unsupported', async () => {
    stubFetch((call) =>
      call.url.includes('/deleteMessage')
        ? {
            status: 400,
            body: { ok: false, description: 'message cannot be deleted' },
          }
        : null,
    )
    const outcome = await telegramEngagementAdapter.moderate(context(), groupTarget, 'delete')
    expect(outcome.kind).toBe('failed')
    const hide = await telegramEngagementAdapter.moderate(context(), groupTarget, 'hide')
    expect(hide.kind).toBe('unsupported')
  })

  it('confirms a reaction and honestly cannot reconcile history', async () => {
    stubFetch((call) =>
      call.url.includes('/setMessageReaction') ? { body: { ok: true, result: true } } : null,
    )
    const outcome = await telegramEngagementAdapter.react!(context(), groupTarget, '👍', 'act_tg3')
    expect(outcome).toEqual({ kind: 'confirmed', remoteId: '77' })
    const body = JSON.parse(captured[0].body ?? '{}')
    expect(body.reaction).toEqual([{ type: 'emoji', emoji: '👍' }])
    const reconciled = await telegramEngagementAdapter.reconcileReply(
      context(),
      groupTarget,
      'Welcome!',
      'act_tg1',
    )
    expect(reconciled.kind).toBe('unknown')
  })
})

describe('discord sends', () => {
  const context = () =>
    ctx({ network: 'discord', externalAccountId: '900' }, { botToken: 'bot-token' })
  const target = {
    itemRemoteId: 'm-1',
    threadRemoteId: 'chan-1',
    rootRemoteId: 'chan-1',
    authorProviderId: 'user-7',
  }

  it('confirms a public reply carrying a message reference', async () => {
    stubFetch((call) =>
      call.method === 'POST' && call.url.includes('/channels/chan-1/messages')
        ? { body: { id: 'm-2' } }
        : null,
    )
    const outcome = await discordEngagementAdapter.replyPublic(
      context(),
      target,
      'Reply!',
      'act_dc1',
    )
    expect(outcome).toEqual({ kind: 'confirmed', remoteId: 'm-2' })
    expect(JSON.parse(captured[0].body ?? '{}').message_reference).toEqual({
      message_id: 'm-1',
    })
  })

  it('confirms a DM reply without a reference and a reaction via the @me endpoint', async () => {
    stubFetch((call) => {
      if (call.method === 'POST') return { body: { id: 'dm-2' } }
      if (call.method === 'PUT' && call.url.includes('/reactions/')) return { status: 204 }
      return null
    })
    const dm = await discordEngagementAdapter.replyPrivate!(
      context(),
      { ...target, threadRemoteId: 'dm-chan' },
      'Private answer',
      'act_dc2',
    )
    expect(dm).toEqual({ kind: 'confirmed', remoteId: 'dm-2' })
    expect(JSON.parse(captured[0].body ?? '{}').message_reference).toBeUndefined()
    const reaction = await discordEngagementAdapter.react!(context(), target, '🔥', 'act_dc3')
    expect(reaction).toEqual({ kind: 'confirmed', remoteId: 'm-1' })
    expect(captured[1].url).toContain('/reactions/%F0%9F%94%A5/@me')
  })

  it('reconciles an unknown DM by exact-content match on own messages', async () => {
    stubFetch((call) =>
      call.method === 'GET'
        ? {
            body: [
              {
                id: 'dm-9',
                author: { id: '900' },
                content: 'Private answer',
                timestamp: new Date().toISOString(),
              },
              {
                id: 'dm-8',
                author: { id: 'user-7' },
                content: 'question',
                timestamp: new Date().toISOString(),
              },
            ],
          }
        : null,
    )
    const outcome = await discordEngagementAdapter.reconcilePrivateReply!(
      context(),
      { ...target, threadRemoteId: 'dm-chan' },
      'Private answer',
      'act_dc2',
    )
    expect(outcome).toEqual({ kind: 'confirmed', remoteId: 'dm-9' })
  })
})

describe('threads sends', () => {
  const context = () =>
    ctx({ network: 'threads', externalAccountId: 'th-user' }, { accessToken: 'tok' })
  const target = { itemRemoteId: 'reply-1', threadRemoteId: 'post-1', rootRemoteId: 'post-1' }

  it('confirms a reply only after the two-step publish returns an id', async () => {
    stubFetch((call) => {
      if (call.url.includes('/threads_publish')) return { body: { id: 'published-1' } }
      if (call.url.endsWith('/th-user/threads')) return { body: { id: 'container-1' } }
      return null
    })
    const outcome = await threadsEngagementAdapter.replyPublic(
      context(),
      target,
      'Threads reply',
      'act_th1',
    )
    expect(outcome).toEqual({ kind: 'confirmed', remoteId: 'published-1' })
    expect(JSON.parse(captured[0].body ?? '{}').reply_to_id).toBe('reply-1')
  })

  it('leaves the outcome unknown when publishing is unproven after container creation', async () => {
    stubFetch((call) => {
      if (call.url.includes('/threads_publish')) return { status: 500, body: {} }
      if (call.url.endsWith('/th-user/threads')) return { body: { id: 'container-1' } }
      return null
    })
    const outcome = await threadsEngagementAdapter.replyPublic(
      context(),
      target,
      'Threads reply',
      'act_th1',
    )
    expect(outcome.kind).toBe('unknown')
  })

  it('hides via the documented parameter and refuses delete', async () => {
    stubFetch((call) => (call.url.includes('hide=true') ? { body: { success: true } } : null))
    const hide = await threadsEngagementAdapter.moderate(context(), target, 'hide')
    expect(hide).toEqual({ kind: 'confirmed', remoteId: 'reply-1' })
    const del = await threadsEngagementAdapter.moderate(context(), target, 'delete')
    expect(del.kind).toBe('unsupported')
  })
})

describe('linkedin sends', () => {
  const context = () =>
    ctx({ network: 'linkedin', externalAccountId: '12345' }, { accessToken: 'tok' })
  const target = {
    itemRemoteId: 'urn:li:comment:(urn:li:activity:700,55)',
    threadRemoteId: 'urn:li:share:700',
    rootRemoteId: 'urn:li:share:700',
  }

  it('confirms a comment reply from the x-restli-id header with parentComment set', async () => {
    stubFetch((call) =>
      call.method === 'POST'
        ? {
            status: 201,
            body: {},
            headers: { 'x-restli-id': 'urn:li:comment:(urn:li:activity:700,56)' },
          }
        : null,
    )
    const outcome = await linkedinEngagementAdapter.replyPublic(
      context(),
      target,
      'Thanks!',
      'act_li1',
    )
    expect(outcome).toEqual({
      kind: 'confirmed',
      remoteId: 'urn:li:comment:(urn:li:activity:700,56)',
    })
    const body = JSON.parse(captured[0].body ?? '{}')
    expect(body.parentComment).toBe(target.itemRemoteId)
    expect(body.actor).toBe('urn:li:organization:12345')
    expect(captured[0].url).toContain('/socialActions/urn%3Ali%3Ashare%3A700/comments')
  })

  it('never confirms without the id header, and moderation is honestly unsupported', async () => {
    stubFetch(() => ({ status: 201, body: {} }))
    const outcome = await linkedinEngagementAdapter.replyPublic(
      context(),
      target,
      'Thanks!',
      'act_li1',
    )
    expect(outcome.kind).toBe('unknown')
    const moderate = await linkedinEngagementAdapter.moderate(context(), target, 'delete')
    expect(moderate.kind).toBe('unsupported')
  })
})

describe('google business review sends', () => {
  const location = 'accounts/111/locations/222'
  const reviewName = `${location}/reviews/abc`
  const context = () =>
    ctx({ network: 'google-business', externalAccountId: location }, { accessToken: 'tok' })
  const target = { itemRemoteId: reviewName, threadRemoteId: location, rootRemoteId: location }

  it('confirms a review reply via the documented PUT and reconciles by exact body', async () => {
    stubFetch((call) => {
      if (call.method === 'PUT') return { body: { comment: 'Thank you!', updateTime: 'x' } }
      if (call.method === 'GET')
        return { body: { name: reviewName, reviewReply: { comment: 'Thank you!' } } }
      return null
    })
    const outcome = await googleBusinessEngagementAdapter.replyPublic(
      context(),
      target,
      'Thank you!',
      'act_gb1',
    )
    expect(outcome).toEqual({ kind: 'confirmed', remoteId: reviewName })
    expect(captured[0].url).toContain(`/v4/${reviewName}/reply`)
    const reconciled = await googleBusinessEngagementAdapter.reconcileReply(
      context(),
      target,
      'Thank you!',
      'act_gb1',
    )
    expect(reconciled).toEqual({ kind: 'confirmed', remoteId: reviewName })
  })

  it('refuses to dress up review moderation', async () => {
    const hide = await googleBusinessEngagementAdapter.moderate(context(), target, 'hide')
    const del = await googleBusinessEngagementAdapter.moderate(context(), target, 'delete')
    expect(hide.kind).toBe('unsupported')
    expect(del.kind).toBe('unsupported')
  })
})

describe('meta private sends', () => {
  const context = () =>
    ctx({ network: 'facebook', externalAccountId: 'page-1' }, { pageToken: 'ptok' })
  const target = {
    itemRemoteId: 'mid-1',
    threadRemoteId: 'psid-9',
    rootRemoteId: 'psid-9',
    authorProviderId: 'psid-9',
  }

  it('confirms a Messenger reply only with a genuine message id', async () => {
    stubFetch((call) =>
      call.url.includes('/page-1/messages')
        ? { body: { recipient_id: 'psid-9', message_id: 'mid-2' } }
        : null,
    )
    const outcome = await facebookEngagementAdapter.replyPrivate!(
      context(),
      target,
      'Private answer',
      'act_fb1',
    )
    expect(outcome).toEqual({ kind: 'confirmed', remoteId: 'mid-2' })
    const body = JSON.parse(captured[0].body ?? '{}')
    expect(body.recipient).toEqual({ id: 'psid-9' })
    expect(body.messaging_type).toBe('RESPONSE')
  })
})

describe('pinterest honest surface', () => {
  const context = () =>
    ctx({ network: 'pinterest', externalAccountId: 'pin-1' }, { accessToken: 't' })
  const target = { itemRemoteId: 'pin-x', threadRemoteId: 'pin-x' }

  it('settles every engagement operation unsupported with the reason', async () => {
    for (const outcome of [
      await pinterestEngagementAdapter.replyPublic(context(), target, 'hi', 'act_p1'),
      await pinterestEngagementAdapter.replyPrivate!(context(), target, 'hi', 'act_p1'),
      await pinterestEngagementAdapter.moderate(context(), target, 'hide'),
      await pinterestEngagementAdapter.react!(context(), target, '❤️', 'act_p1'),
    ]) {
      expect(outcome.kind).toBe('unsupported')
    }
  })
})
