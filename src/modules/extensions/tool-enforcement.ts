import { FixedWindowRateLimiter, parseRateLimitPerMinute } from '../ai/rate-limit'
import type { ToolManifest } from './contracts'

/**
 * RC4-08 / RAI-00: shared enforcement helpers for agent tool dispatch.
 *
 * A ToolManifest declares `rateLimit`, `timeoutMs`, and `idempotency`;
 * before this pass no runtime enforced any of them. These helpers are
 * the single implementation both runtimes (the in-memory
 * AgentToolRuntime and the durable integration agent service) apply, so
 * a declared limit means the same thing at every seam.
 */

export { parseRateLimitPerMinute }

/**
 * Runs `execute` against the manifest deadline. A timeout does NOT mean
 * the tool did nothing: the underlying call may have completed after
 * the deadline, so the outcome is reported as `timed-out` with
 * `outcomeUnknown: true` and must never be silently retried or
 * rewritten as an ordinary failure.
 */
export async function executeWithTimeout<T>(
  execute: () => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<
  | { status: 'completed'; value: T }
  | { status: 'timed-out'; outcomeUnknown: true }
  | { status: 'cancelled'; outcomeUnknown: boolean }
  | { status: 'failed'; error: string }
> {
  if (signal?.aborted) return { status: 'cancelled', outcomeUnknown: false }
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('tool-timeout')), timeoutMs)
  })
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new Error('tool-cancelled'))
    signal?.addEventListener('abort', onAbort, { once: true })
  })
  const work = execute()
  // The work may settle after the race is lost; swallow late rejections so
  // they never surface as unhandled, and never let them rewrite the record.
  work.catch(() => {})
  try {
    const value = await Promise.race([work, deadline, aborted])
    return { status: 'completed', value }
  } catch (error) {
    if (error instanceof Error && error.message === 'tool-timeout')
      return { status: 'timed-out', outcomeUnknown: true }
    if (error instanceof Error && error.message === 'tool-cancelled')
      return { status: 'cancelled', outcomeUnknown: true }
    return {
      status: 'failed',
      error: error instanceof Error ? error.message : 'Tool execution failed.',
    }
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort && signal) signal.removeEventListener('abort', onAbort)
  }
}

/** Per-runtime in-memory limiter for the dependency-free runtime. */
export const newToolRateLimiter = () => new FixedWindowRateLimiter()

export function toolRateLimitScope(manifest: ToolManifest, scope: string): string {
  return `tool:${manifest.name}:${scope}`
}
