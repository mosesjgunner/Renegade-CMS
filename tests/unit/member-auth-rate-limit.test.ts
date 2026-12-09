import { describe, expect, it } from 'vitest'

import { enforceAuthRateLimit } from '../../src/modules/identity/member-identity'

/**
 * Pool fake emulating the atomic upsert in consumeDbRateLimit against the
 * shared `ai_rate_windows` table: the count increments only while below the
 * limit, keyed by (scope, window). Two distinct pool objects backed by one
 * store model two independent web processes sharing one database — neither
 * process has any limiter state of its own.
 */
const fakePoolOver = (store: Map<string, number>) => ({
  query: async (_sql: string, values: unknown[]) => {
    const [scopeKey, windowStart, limit] = values as [string, string, number]
    const key = `${scopeKey}|${windowStart}`
    const current = store.get(key) ?? 0
    if (current >= limit) return { rows: [] as Array<Record<string, unknown>> }
    store.set(key, current + 1)
    return { rows: [{ count: current + 1 }] as Array<Record<string, unknown>> }
  },
})
const payloadOver = (store: Map<string, number>) => ({ db: { pool: fakePoolOver(store) } })

describe('enforceAuthRateLimit (HARD-02 HF-06)', () => {
  it('shares one 30/min budget across two independent limiter consumers', async () => {
    const sharedDatabase = new Map<string, number>()
    const processA = payloadOver(sharedDatabase)
    const processB = payloadOver(sharedDatabase)

    let allowedTotal = 0
    let lastFromB: Awaited<ReturnType<typeof enforceAuthRateLimit>> | undefined
    for (let index = 0; index < 20; index++) {
      const result = await enforceAuthRateLimit(processA, '203.0.113.7')
      if (result.allowed) allowedTotal++
    }
    for (let index = 0; index < 15; index++) {
      lastFromB = await enforceAuthRateLimit(processB, '203.0.113.7')
      if (lastFromB.allowed) allowedTotal++
    }

    // Process-local buckets would have allowed 20 + 15; the shared budget
    // caps the pair at 30 writes per minute for the client key.
    expect(allowedTotal).toBe(30)
    expect(lastFromB?.allowed).toBe(false)
    expect(lastFromB?.remaining).toBe(0)
    expect(lastFromB?.retryAfter).toBeGreaterThanOrEqual(1)
    expect(lastFromB?.retryAfter).toBeLessThanOrEqual(60)
  })

  it('tracks remaining against the shared budget', async () => {
    const payload = payloadOver(new Map())
    const first = await enforceAuthRateLimit(payload, '198.51.100.9')
    expect(first).toMatchObject({ allowed: true, remaining: 29 })
    const second = await enforceAuthRateLimit(payload, '198.51.100.9')
    expect(second).toMatchObject({ allowed: true, remaining: 28 })
    // A different client key has its own budget.
    const other = await enforceAuthRateLimit(payload, '198.51.100.10')
    expect(other).toMatchObject({ allowed: true, remaining: 29 })
  })

  it('fails closed when no database pool is available', async () => {
    await expect(enforceAuthRateLimit({}, '203.0.113.7')).resolves.toMatchObject({
      allowed: false,
      remaining: 0,
    })
    await expect(enforceAuthRateLimit(undefined, '203.0.113.7')).resolves.toMatchObject({
      allowed: false,
    })
  })

  it('fails closed when the database consume throws', async () => {
    const broken = {
      db: {
        pool: {
          query: async () => {
            throw new Error('connection refused')
          },
        },
      },
    }
    await expect(enforceAuthRateLimit(broken, '203.0.113.7')).resolves.toMatchObject({
      allowed: false,
      remaining: 0,
    })
  })
})
