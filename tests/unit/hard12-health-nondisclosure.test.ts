import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { GET as liveGET } from '@/app/(frontend)/health/live/route'

/**
 * HARD-12 / HC-114: public health endpoints disclose no operational
 * detail. Liveness is a bare status; readiness reports check *names*
 * and states only — no versions, no migration names, no counts of
 * records, no error text. Detail belongs in server logs and in the
 * owner-gated diagnostics, never on a public route.
 */
describe('HC-114 health endpoint non-disclosure', () => {
  it('liveness returns exactly a bare status', async () => {
    const response = liveGET()
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toEqual({ status: 'live' })
  })

  it('readiness response bodies carry only status and check states', () => {
    const source = readFileSync(
      path.join(process.cwd(), 'src/app/(frontend)/health/ready/route.ts'),
      'utf8',
    )
    const bodies = [...source.matchAll(/Response\.json\(\s*\{([^}]*)\}/g)].map((match) => match[1])
    expect(bodies.length).toBeGreaterThan(0)
    for (const body of bodies) {
      expect(body).toMatch(/status:/)
      expect(body).not.toMatch(/version|count|appliedNames|missing|error|message|detail/i)
    }
    // The detailed causes stay in server logs, which this pins as the
    // only place missing-migration names may be printed.
    expect(source).toContain('console.error')
  })
})
