/** Bound an isolated build by the current durable queue lease and a wall clock.
 * The executor MUST be independently provisioned and honor abort by terminating
 * its process group/container. This helper cannot create execution isolation.
 * A late result is never accepted even if an executor ignores cancellation. */
export type BuildExecutionResult<T> =
  | { state: 'completed'; value: T }
  | { state: 'fenced' | 'timeout' | 'failed' }

type Bounded<T> = { tag: 'value'; value: T } | { tag: 'deadline' } | { tag: 'error' }
async function bounded<T>(promise: Promise<T>, milliseconds: number): Promise<Bounded<T>> {
  if (milliseconds <= 0) {
    void promise.catch(() => undefined)
    return { tag: 'deadline' }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise.then(
        (value) => ({ tag: 'value' as const, value }),
        () => ({ tag: 'error' as const }),
      ),
      new Promise<Bounded<T>>((resolve) => {
        timer = setTimeout(() => resolve({ tag: 'deadline' }), milliseconds)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function runWithBuildLease<T>(
  heartbeat: () => Promise<boolean>,
  executor: (signal: AbortSignal) => Promise<T>,
  {
    heartbeatMs = 15000,
    maximumMs = 15 * 60 * 1000,
  }: { heartbeatMs?: number; maximumMs?: number } = {},
): Promise<BuildExecutionResult<T>> {
  if (
    !Number.isSafeInteger(heartbeatMs) ||
    heartbeatMs < 1 ||
    heartbeatMs > 30000 ||
    !Number.isSafeInteger(maximumMs) ||
    maximumMs < heartbeatMs ||
    maximumMs > 15 * 60 * 1000
  )
    throw Error('Invalid build execution budget.')
  const controller = new AbortController(),
    deadline = performance.now() + maximumMs
  const remaining = () => Math.max(0, Math.floor(deadline - performance.now()))
  const beat = async () =>
    bounded(Promise.resolve().then(heartbeat), Math.min(heartbeatMs, remaining()))
  const terminal = (state: 'fenced' | 'timeout' | 'failed'): BuildExecutionResult<T> => {
    controller.abort()
    return { state }
  }
  const initial = await beat()
  if (initial.tag !== 'value' || !initial.value)
    return terminal(initial.tag === 'deadline' && remaining() === 0 ? 'timeout' : 'fenced')
  if (remaining() === 0) return terminal('timeout')
  // Install rejection handling immediately; if the runner ignores abort, its
  // eventual fulfillment or rejection cannot perform promotion or escape here.
  const execution = Promise.resolve()
    .then(() => executor(controller.signal))
    .then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const }),
    )
  while (remaining() > 0) {
    const next = await bounded(execution, Math.min(heartbeatMs, remaining()))
    if (next.tag === 'value') {
      if (!next.value.ok) return terminal('failed')
      const checked = await beat()
      if (checked.tag !== 'value' || !checked.value)
        return terminal(remaining() === 0 ? 'timeout' : 'fenced')
      return { state: 'completed', value: next.value.value }
    }
    if (next.tag === 'error') return terminal('failed')
    if (remaining() === 0) break
    const checked = await beat()
    if (checked.tag !== 'value' || !checked.value)
      return terminal(remaining() === 0 ? 'timeout' : 'fenced')
  }
  return terminal('timeout')
}
