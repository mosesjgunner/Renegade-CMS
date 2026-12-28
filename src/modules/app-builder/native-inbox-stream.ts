import { randomUUID } from 'node:crypto'
import { communityRealtime } from '../community/realtime'
import { notificationStreamManager } from '../community/notification-stream'

/** Hints are generic invalidations, never data or durable delivery receipts.
 * Initial and periodic reconciliation handles missed hints and process restarts.
 * All emissions reauthenticate; slow or disconnected readers cannot buffer. */
export function nativeInboxStream(input: {
  siteId: string
  memberId: string
  signal: AbortSignal
  authorize: () => Promise<boolean>
  heartbeatMs?: number
}) {
  let close = () => {}
  let accepted = false
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder()
      let closed = false
      let checking = false
      let last = 0
      const cleanup: Array<() => void> = []
      const connection = {
        id: randomUUID(),
        siteId: input.siteId,
        memberId: input.memberId,
        send: () => {
          void resync()
        },
        close: () => close(),
      }
      close = () => {
        if (closed) return
        closed = true
        for (const dispose of cleanup.splice(0)) dispose()
        input.signal.removeEventListener('abort', close)
        notificationStreamManager.releaseLease(input.memberId, connection)
        try {
          controller.close()
        } catch {}
      }
      async function resync() {
        if (closed || checking || Date.now() - last < 1000) return
        checking = true
        try {
          if (!(await input.authorize()) || closed || (controller.desiredSize ?? 0) <= 0) {
            close()
            return
          }
          last = Date.now()
          controller.enqueue(encoder.encode('event: resync\ndata: {}\n\n'))
        } catch {
          close()
        } finally {
          checking = false
        }
      }
      accepted = notificationStreamManager.acquireLease(input.memberId, connection)
      if (!accepted || input.signal.aborted) {
        close()
        return
      }
      input.signal.addEventListener('abort', close, { once: true })
      const unsubscribe = communityRealtime.subscribeMember(input.memberId, (event) => {
        if (event.siteId === input.siteId && event.type === 'community.notification_dispatched')
          void resync()
      })
      const timer = setInterval(() => void resync(), input.heartbeatMs ?? 15_000)
      const deadline = setTimeout(close, 60_000)
      cleanup.push(
        unsubscribe,
        () => clearInterval(timer),
        () => clearTimeout(deadline),
      )
      void resync()
    },
    cancel() {
      close()
    },
  })
  return accepted
    ? new Response(body, {
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'private, no-store, no-transform',
          'X-Accel-Buffering': 'no',
          'Referrer-Policy': 'no-referrer',
        },
      })
    : Response.json(
        { error: 'Notification stream capacity reached.' },
        { status: 429, headers: { 'Cache-Control': 'private, no-store' } },
      )
}
