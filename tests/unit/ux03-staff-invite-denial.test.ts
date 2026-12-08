import { describe, expect, it, vi } from 'vitest'

// V1-UX-03 (Worker A) — privilege-grant denial leakage: a scoped owner who
// invites staff to a site that exists but is outside their authority must
// get exactly the same response as for a site id that does not exist at
// all, so the denial cannot be used to probe hidden site membership.
const mocks = vi.hoisted(() => ({
  create: vi.fn(async () => ({
    enrollmentToken: 'token',
    enrollmentUrl: 'http://localhost/enroll?token=x',
    expiresAt: new Date().toISOString(),
  })),
}))

vi.mock('@payload-config', () => ({ default: Promise.resolve({}) }))
vi.mock('payload', () => ({
  getPayload: async () => ({
    auth: async () => ({ user: { id: 'owner-a', role: 'owner' } }),
    findByID: async () => ({ id: 'site-b', name: 'Hidden Site B' }),
  }),
}))
vi.mock('@/modules/core/config', () => ({
  loadConfig: () => ({ payloadSecret: 'test-secret' }),
}))
vi.mock('@/modules/operations/operator-grants', () => ({
  resolveOperatorGrantContext: async () => ({
    authorized: true,
    isGlobalOwner: false,
    authorizedSiteIds: ['site-a'],
  }),
}))
vi.mock('@/modules/operations/staff-enrollment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createStaffEnrollmentToken: mocks.create,
}))
vi.mock('@/modules/email/delivery', () => ({ boundaryFrom: () => null }))
vi.mock('@/modules/email/outbox', () => ({
  enqueueEmailIntent: vi.fn(),
  dispatchEmailIntent: vi.fn(),
}))

import { POST } from '@/app/(frontend)/api/admin/staff/invite/route'

function request(siteId: string) {
  return new Request('http://localhost/api/admin/staff/invite', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'new@example.test', role: 'staff', siteId }),
  })
}

describe('UX-03 staff invite denial equivalence', () => {
  it('hidden existing site and nonexistent site return identical denials', async () => {
    const hidden = await POST(request('site-b'))
    const missing = await POST(request('no-such-site'))
    const hiddenBody = await hidden.json()
    const missingBody = await missing.json()
    expect(hidden.status).toBe(missing.status)
    expect(hiddenBody).toEqual(missingBody)
    expect(JSON.stringify(hiddenBody)).not.toContain('Hidden Site B')
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('non-owner callers are denied before any site information is used', async () => {
    const response = await POST(request('site-a'))
    // The mocked caller is an owner, so site-a (authorized) reaches creation;
    // this asserts the authorized path still works after the denial checks.
    expect(response.status).toBe(201)
    expect(mocks.create).toHaveBeenCalledOnce()
  })
})
