import type { Payload } from 'payload'

/**
 * RC4-08 / RAI-00: the rate-limit enforcement core shared by every AI
 * dispatch seam (gateway model calls, provider probes/discovery, agent
 * tool invocations).
 *
 * Windows are fixed, one minute long, and counted in the
 * `ai_rate_windows` table (migration 20261205_120000_rc408). Consumption
 * is a single atomic upsert: the row's count is incremented only while
 * it is below the declared limit, so two concurrent callers cannot both
 * slip under it. A rejected call has consumed nothing and — critically
 * for the negative tests — the caller's provider/tool is never invoked.
 */

type Pool = {
  query: (sql: string, values: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>
}
const poolFor = (payload: Payload): Pool => (payload.db as typeof payload.db & { pool: Pool }).pool

export const AI_RATE_WINDOW_MS = 60_000

/** Probes and model discovery run before a connection exists, so they use
 * this declared per-actor ceiling instead of a per-connection limit. */
export const AI_PROBE_REQUESTS_PER_MINUTE = 10

export type RateLimitConsumer = (scopeKey: string, limitPerMinute: number) => Promise<boolean>

/**
 * Parses a ToolManifest rate limit declaration ('60/min', '10/minute',
 * '5/s'). Returns null for anything unparseable: callers must fail
 * closed, because a limit that cannot be read cannot be enforced.
 */
export function parseRateLimitPerMinute(
  declared: string,
): { limit: number; windowMs: number } | null {
  const match = /^\s*(\d+)\s*\/\s*(min|minute|m|s|sec|second)\s*$/.exec(declared)
  if (!match) return null
  const count = Number(match[1])
  if (!Number.isSafeInteger(count) || count <= 0) return null
  const perSecond = ['s', 'sec', 'second'].includes(match[2])
  return perSecond
    ? { limit: count * 60, windowMs: AI_RATE_WINDOW_MS }
    : { limit: count, windowMs: AI_RATE_WINDOW_MS }
}

/** Atomically consume one unit of `scopeKey`'s current one-minute window. */
export async function consumeRateLimit(
  payload: Payload,
  scopeKey: string,
  limitPerMinute: number,
  now = new Date(),
): Promise<boolean> {
  if (!Number.isSafeInteger(limitPerMinute) || limitPerMinute <= 0) return false
  const windowStart = new Date(Math.floor(now.getTime() / AI_RATE_WINDOW_MS) * AI_RATE_WINDOW_MS)
  const result = await poolFor(payload).query(
    `
    INSERT INTO ai_rate_windows (scope_key, window_start, count)
    VALUES ($1, $2, 1)
    ON CONFLICT (scope_key, window_start) DO UPDATE
      SET count = ai_rate_windows.count + 1
      WHERE ai_rate_windows.count < $3
    RETURNING count
  `,
    [scopeKey, windowStart.toISOString(), limitPerMinute],
  )
  return result.rows.length > 0
}

/** A RateLimitConsumer bound to one payload instance (gateway/probe seams). */
export const dbRateLimitConsumer =
  (payload: Payload): RateLimitConsumer =>
  (scopeKey, limitPerMinute) =>
    consumeRateLimit(payload, scopeKey, limitPerMinute)

/**
 * In-memory fixed-window limiter with the same semantics, for the
 * dependency-free agent tool runtime and for unit tests. Production
 * dispatch that has a database uses `consumeRateLimit` instead, so the
 * limit holds across processes.
 */
export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, { windowStart: number; count: number }>()

  constructor(private readonly now: () => number = () => Date.now()) {}

  consume(scopeKey: string, limitPerMinute: number, windowMs = AI_RATE_WINDOW_MS): boolean {
    if (!Number.isSafeInteger(limitPerMinute) || limitPerMinute <= 0) return false
    const windowStart = Math.floor(this.now() / windowMs) * windowMs
    const current = this.windows.get(scopeKey)
    if (!current || current.windowStart !== windowStart) {
      this.windows.set(scopeKey, { windowStart, count: 1 })
      return true
    }
    if (current.count >= limitPerMinute) return false
    current.count += 1
    return true
  }
}
