import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativeInboxStream } from '@/modules/app-builder/native-inbox-stream'
import { notificationStreamManager } from '@/modules/community/notification-stream'
import { communityRealtime } from '@/modules/community/realtime'

const decode = (bytes?: Uint8Array) => new TextDecoder().decode(bytes)
describe('native inbox reconnect', () => {
  afterEach(() => {
    vi.useRealTimers()
    notificationStreamManager.clear()
  })
  it('reconciles on reconnect, coalesces same-site hints, and reauthorizes before each heartbeat', async () => {
    vi.useFakeTimers()
    const abort = new AbortController()
    let authorized = true
    const check = vi.fn(async () => authorized)
    const response = nativeInboxStream({
      siteId: 'site-a',
      memberId: 'member-a',
      signal: abort.signal,
      authorize: check,
    })
    const reader = response.body!.getReader()
    expect(decode((await reader.read()).value)).toBe('event: resync\ndata: {}\n\n')
    await vi.advanceTimersByTimeAsync(1100)
    const hint = {
      type: 'community.notification_dispatched' as const,
      siteId: 'site-b',
      recipientMemberId: 'member-a',
      payload: { secret: 'do not leak' },
      occurredAt: new Date().toISOString(),
    }
    communityRealtime.emitCommunityEvent(hint)
    expect(check).toHaveBeenCalledTimes(1)
    communityRealtime.emitCommunityEvent({ ...hint, siteId: 'site-a' })
    communityRealtime.emitCommunityEvent({ ...hint, siteId: 'site-a' })
    expect(decode((await reader.read()).value)).toBe('event: resync\ndata: {}\n\n')
    expect(check).toHaveBeenCalledTimes(2)
    authorized = false
    await vi.advanceTimersByTimeAsync(15_000)
    expect((await reader.read()).done).toBe(true)
    expect(notificationStreamManager.getActiveLeaseCount('member-a')).toBe(0)
  })
  it('bounds leases and frees them on cancellation or abort', async () => {
    const abort = new AbortController()
    const input = { siteId: 'a', memberId: 'm', signal: abort.signal, authorize: async () => true }
    const streams = Array.from({ length: 5 }, () => nativeInboxStream(input))
    expect(nativeInboxStream(input).status).toBe(429)
    const reader = streams[0]!.body!.getReader()
    await reader.read()
    await reader.cancel()
    expect(notificationStreamManager.getActiveLeaseCount('m')).toBe(4)
    abort.abort()
    expect(notificationStreamManager.getActiveLeaseCount('m')).toBe(0)
  })
})
