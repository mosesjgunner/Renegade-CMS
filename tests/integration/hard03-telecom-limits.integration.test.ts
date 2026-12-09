/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { consumeRateLimit } from '../../src/modules/ai/rate-limit'

/**
 * V1-HARD-03 REQ-3 (integration leg): the telecom dispatch path enforces
 * each adapter's declared messagesPerSecond through the shared atomic
 * DB limiter under the scope key `telecom:<adapter>:<site>`. This file
 * proves the limiter's atomicity for a telecom scope against the real
 * database: 10 concurrent consumers at a limit of 5 — exactly 5 win.
 * (The delivery task's deferral branch on refusal is proven at unit
 * level in tests/unit/hard03-telecom-dispatch.test.ts, where the fake
 * payload's pool double drives the real consumeRateLimit code.)
 */

let payload: Payload
const scopeKey = `telecom:telecom-emulator:hard03-${randomUUID().slice(0, 8)}`

beforeAll(async () => {
  payload = await getPayload({ config })
})

afterAll(async () => {
  await payload?.db.pool.query('DELETE FROM ai_rate_windows WHERE scope_key = $1', [scopeKey])
  await payload?.db.destroy?.()
})

describe('HARD-03 telecom provider rate limit (real DB)', () => {
  it('admits exactly the limit under concurrency for a telecom scope key', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () => consumeRateLimit(payload, scopeKey, 5)),
    )
    expect(results.filter(Boolean)).toHaveLength(5)
    expect(results.filter((r) => !r)).toHaveLength(5)
  })
})
