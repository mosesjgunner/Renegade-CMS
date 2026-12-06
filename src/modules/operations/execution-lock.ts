import type { Payload } from 'payload'

type LockClient = {
  query: (sql: string, values: unknown[]) => Promise<unknown>
  release: () => void
}
type LockPool = { connect: () => Promise<LockClient> }

const poolOf = (payload: Payload): LockPool | undefined =>
  (
    payload.db as unknown as
      | {
          pool?: LockPool
        }
      | undefined
  )?.pool

/** Session locks serialize side effects across web and worker processes and die with the process. */
export async function withExecutionLock<T>(
  payload: Payload,
  key: string,
  execute: () => Promise<T>,
): Promise<T> {
  const pool = poolOf(payload)
  // Non-database contract tests supply an in-memory Payload double.
  if (!pool) return execute()
  const client = await pool.connect()
  try {
    await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [key])
    return await execute()
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key])
    } finally {
      client.release()
    }
  }
}

/**
 * Keys held by this process when no database pool exists (in-memory
 * Payload doubles in contract tests). With a real pool the advisory
 * lock itself is the cross-process guard, so this set stays empty.
 */
const locallyHeldKeys = new Set<string>()

export type TryExecutionLockResult<T> = { acquired: true; value: T } | { acquired: false }

/**
 * Non-blocking sibling of `withExecutionLock`: instead of waiting for a
 * lock held elsewhere, it reports `{ acquired: false }` so single-flight
 * operations (e.g. the operational backup job) can refuse/coalesce a
 * second concurrent request honestly instead of running two at once.
 */
export async function tryWithExecutionLock<T>(
  payload: Payload,
  key: string,
  execute: () => Promise<T>,
): Promise<TryExecutionLockResult<T>> {
  const pool = poolOf(payload)
  if (!pool) {
    if (locallyHeldKeys.has(key)) return { acquired: false }
    locallyHeldKeys.add(key)
    try {
      return { acquired: true, value: await execute() }
    } finally {
      locallyHeldKeys.delete(key)
    }
  }
  const client = await pool.connect()
  try {
    const result = (await client.query(
      'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked',
      [key],
    )) as { rows?: Array<{ locked?: boolean }> } | unknown
    const locked =
      (result as { rows?: Array<{ locked?: boolean }> })?.rows?.[0]?.locked === true ||
      (Array.isArray(result) && (result[0] as { locked?: boolean })?.locked === true)
    if (!locked) return { acquired: false }
    try {
      return { acquired: true, value: await execute() }
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key])
    }
  } finally {
    client.release()
  }
}
