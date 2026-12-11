import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { memberFromUser } from '@/modules/collaboration/http'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const encoder = new TextEncoder()
const sse = (event: string, id: number, data: unknown) =>
  encoder.encode(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

/**
 * PERF-11 real-time audit: per-member stream bound, mirroring the
 * notification stream's lease cap. Each open stream polls the database
 * every 2 s, so an unbounded client could multiply foreground query
 * load without limit; the cap keeps the worst case per member at
 * MAX_STREAMS_PER_MEMBER × the poll rate. Module scope is per-process,
 * exactly like the community notification lease manager.
 */
const MAX_STREAMS_PER_MEMBER = 5
const activeStreamsByMember = new Map<string, number>()
const acquireStreamSlot = (memberId: string): boolean => {
  const current = activeStreamsByMember.get(memberId) ?? 0
  if (current >= MAX_STREAMS_PER_MEMBER) return false
  activeStreamsByMember.set(memberId, current + 1)
  return true
}
const releaseStreamSlot = (memberId: string): void => {
  const current = (activeStreamsByMember.get(memberId) ?? 0) - 1
  if (current <= 0) activeStreamsByMember.delete(memberId)
  else activeStreamsByMember.set(memberId, current)
}

export async function GET(request: Request) {
  const appConfig = loadConfig()
  if (!appConfig.realtime.enabled)
    return Response.json(
      { error: 'Realtime is disabled; use ordinary HTTP refresh.' },
      { status: 503 },
    )
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  const memberId = memberFromUser(auth.user)
  if (!memberId)
    return Response.json({ error: 'Authenticated team member required.' }, { status: 401 })
  const scopeKey = new URL(request.url).searchParams.get('scope')
  if (!scopeKey) return Response.json({ error: 'scope is required.' }, { status: 400 })
  const [kind, value] = scopeKey.split(':', 2)
  if (!value || !['site', 'publication', 'space'].includes(kind))
    return Response.json({ error: 'Invalid scope.' }, { status: 400 })
  // Use the stored membership scope directly; its site relation is irrelevant to this check.
  try {
    const membership = await payload.find({
      collection: 'team-memberships',
      where: {
        and: [
          { member: { equals: memberId } },
          { scopeKey: { equals: scopeKey } },
          { status: { equals: 'active' } },
        ],
      },
      limit: 1,
      overrideAccess: true,
    } as never)
    if (!membership.docs[0]) throw new Error('Team scope access denied.')
  } catch {
    return Response.json({ error: 'Team scope access denied.' }, { status: 403 })
  }
  if (!acquireStreamSlot(memberId))
    return Response.json(
      { error: `Too many concurrent realtime streams (max ${MAX_STREAMS_PER_MEMBER}).` },
      { status: 429 },
    )
  let cursor = Number(
    request.headers.get('last-event-id') ?? new URL(request.url).searchParams.get('after') ?? 0,
  )
  if (!Number.isSafeInteger(cursor) || cursor < 0) cursor = 0
  let cancelStream: (() => void) | undefined
  const stream = new ReadableStream({
    async start(controller) {
      let released = false
      const release = () => {
        if (released) return
        released = true
        releaseStreamSlot(memberId)
      }
      // Returns true when access was revoked (the caller then closes).
      const send = async (): Promise<boolean> => {
        const membership = await payload.find({
          collection: 'team-memberships',
          where: {
            and: [
              { member: { equals: memberId } },
              { scopeKey: { equals: scopeKey } },
              { status: { equals: 'active' } },
            ],
          },
          limit: 1,
          overrideAccess: true,
        } as never)
        if (!membership.docs[0]) {
          controller.enqueue(sse('access.revoked', cursor, { scope: scopeKey }))
          return true
        }
        const result = await payload.find({
          collection: 'realtime-events',
          where: {
            and: [{ scopeKey: { equals: scopeKey } }, { sequence: { greater_than: cursor } }],
          },
          sort: 'sequence',
          limit: 100,
          overrideAccess: true,
        } as never)
        for (const event of result.docs as unknown as Array<Record<string, unknown>>) {
          const recipient = event.recipientMember
          if (recipient && String(recipient) !== memberId) continue
          cursor = Number(event.sequence)
          controller.enqueue(
            sse(String(event.kind), cursor, {
              sequence: cursor,
              payload: event.payload,
              occurredAt: event.occurredAt,
            }),
          )
        }
        return false
      }
      let closed = false
      let clearTimer: () => void = () => {}
      const close = () => {
        if (closed) return
        closed = true
        clearTimer()
        release()
        try {
          controller.close()
        } catch {}
      }
      try {
        if (await send()) {
          close()
          return
        }
      } catch {
        release()
        controller.error(new Error('Realtime stream unavailable.'))
        return
      }
      // PERF-11: ticks are serialized (a slow query can no longer stack
      // overlapping polls behind the interval), and a failed tick now
      // clears the interval — previously the timer kept firing every
      // 2 s for a stream that was already closed, polling forever.
      let tickInFlight = false
      const timer = setInterval(() => {
        if (tickInFlight || closed) return
        tickInFlight = true
        void send()
          .then((revoked) => {
            if (revoked) close()
          })
          .catch(() => close())
          .finally(() => {
            tickInFlight = false
          })
      }, 2000)
      clearTimer = () => clearInterval(timer)
      request.signal.addEventListener('abort', close, { once: true })
      cancelStream = close
      controller.enqueue(encoder.encode(': connected\n\n'))
    },
    cancel() {
      // Runtime-side cancellation without an abort event still
      // releases the slot and stops the poll timer.
      cancelStream?.()
    },
  })
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  })
}
