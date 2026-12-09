import { describe, expect, it, vi } from 'vitest'
import { formAccess } from '@/modules/audience/form-access'

/**
 * V1-PERF-05 freshness guard for fix part 1 (threading `req` through
 * the form-access grant calls, PERF-00 §5).
 *
 * Threading `req` makes `formAccess` evaluations ELIGIBLE for the
 * RC2-H-07 in-flight grant dedupe — it must never make them STALE.
 * This test pins the invariant at unit level: a grant revoked between
 * two SEQUENTIAL `formAccess` evaluations within one request (same req
 * object) must be honored by the second evaluation. It passes on the
 * pre-fix tree (req-less calls always resolve fresh) and must keep
 * passing after the fix (dedupe is in-flight only, evicted on settle).
 * A whole-request grant memo would fail this test — that is the point,
 * mirroring tests/unit/related-site-access.test.ts for the grant path.
 */

function fakeWorld() {
  const state = { grantActive: true }
  const find = vi.fn(async (args: Record<string, unknown>) => {
    const collection = (args as { collection?: string }).collection
    if (collection === 'sites') return { docs: [{ id: 'site-1' }], totalDocs: 1 }
    if (collection === 'member-site-roles') {
      return {
        docs: state.grantActive
          ? [{ site: 'site-1', member: 'member-1', role: 'contributor' }]
          : [],
        totalDocs: state.grantActive ? 1 : 0,
      }
    }
    return { docs: [], totalDocs: 0 }
  })
  const payload = {
    find,
    findGlobal: vi.fn(async () => ({
      canonicalOrigin: 'https://canonical.example.com',
      canonicalOriginsBySite: {} as Record<string, string>,
    })),
  }
  const req = {
    payload: payload as never,
    user: { id: 'user-1', email: 'staff@example.test', role: 'staff', member: 'member-1' },
    headers: new Headers({ host: 'localhost:3000' }),
  }
  return { state, payload, req }
}

describe('PERF-05 freshness: formAccess honors a mid-request grant revocation', () => {
  it('second sequential evaluation in the same request sees the revoked grant', async () => {
    const { state, req } = fakeWorld()
    const access = formAccess()
    const first = await access({ req } as never)
    expect(first).toEqual({ site: { equals: 'site-1' } })

    // Revoke the grant mid-request, then re-evaluate with the SAME req.
    state.grantActive = false
    const second = await access({ req } as never)
    expect(second).toBe(false)
  })

  it('concurrent evaluations in the same request agree on the grant state', async () => {
    const { req } = fakeWorld()
    const access = formAccess()
    const [a, b] = await Promise.all([access({ req } as never), access({ req } as never)])
    expect(a).toEqual({ site: { equals: 'site-1' } })
    expect(b).toEqual(a)
  })
})
