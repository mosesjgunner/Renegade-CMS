import { describe, it, expect, vi, beforeEach } from 'vitest'
import { POST as dispatchPost } from '@/app/(frontend)/api/admin/social/dispatch/route'
import { GET as accountsGet } from '@/app/(frontend)/api/admin/social/accounts/route'
import { GET as analyticsGet } from '@/app/(frontend)/api/admin/social/analytics/route'

vi.mock('@payload-config', () => ({
  default: Promise.resolve({}),
}))

let mockUser: { id: string; role: string; email?: string } | null = {
  id: 'usr-admin-1',
  role: 'administrator',
  email: 'admin@renegadeparty.org',
}
let mockFindDocs: any[] = []

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({
    auth: vi.fn(async () => ({ user: mockUser })),
    find: vi.fn(async ({ collection }: { collection: string }) => {
      if (collection === 'members')
        return { docs: [{ id: 'mem-admin-1', email: 'admin@renegadeparty.org' }] }
      if (collection === 'member-site-roles')
        return { docs: [{ site: 'site-default', role: 'administrator' }] }
      return { docs: mockFindDocs }
    }),
  })),
}))

describe('Social Distribution Admin API Routes', () => {
  beforeEach(() => {
    mockUser = { id: 'usr-admin-1', role: 'administrator', email: 'admin@renegadeparty.org' }
    mockFindDocs = []
  })

  describe('POST /api/admin/social/dispatch', () => {
    it('rejects unauthenticated requests with 403', async () => {
      mockUser = null
      const req = new Request('http://localhost:3000/api/admin/social/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseCopy: 'Test' }),
      })
      const res = await dispatchPost(req)
      expect(res.status).toBe(403)
    })

    it('rejects empty copy payload with 400', async () => {
      const req = new Request('http://localhost:3000/api/admin/social/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseCopy: '' }),
      })
      const res = await dispatchPost(req)
      expect(res.status).toBe(400)
    })

    it('truthfully defers the non-persisting composer dispatch', async () => {
      const req = new Request('http://localhost:3000/api/admin/social/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Spring Campaign Launch',
          baseCopy: 'Exciting announcement across all networks!',
          canonicalUrl: 'https://renegadeparty.org/post-1',
          variants: [
            { accountId: 'acc-mastodon-1', network: 'mastodon' },
            {
              accountId: 'acc-bsky-1',
              network: 'bluesky',
              customCopy: 'Short bsky copy',
              isOverridden: true,
            },
            { accountId: 'acc-fb-1', network: 'facebook' },
          ],
        }),
      })

      const res = await dispatchPost(req)
      expect(res.status).toBe(410)
      const data = await res.json()
      expect(data.error).toContain('persisted Social Drafts')
    })
  })

  describe('GET /api/admin/social/accounts', () => {
    it('returns registered social accounts for staff users', async () => {
      mockFindDocs = [
        {
          id: 'acc-1',
          displayName: 'Mastodon Main',
          network: 'mastodon',
          capabilityState: 'available',
        },
        {
          id: 'acc-2',
          displayName: 'LinkedIn Page',
          network: 'linkedin',
          capabilityState: 'available',
          diagnostics: { mode: 'live' },
        },
      ]

      const req = new Request('http://localhost:3000/api/admin/social/accounts')
      const res = await accountsGet(req)
      expect(res.status).toBe(200)
      const data = await res.json()
      expect(data.accounts).toHaveLength(2)
      expect(data.accounts[0].network).toBe('mastodon')
      expect(data.accounts[1].diagnostics.mode).toBe('manual-handoff')
    })

    it('enforces staff role requirement', async () => {
      mockUser = { id: 'usr-subscriber', role: 'subscriber' }
      const req = new Request('http://localhost:3000/api/admin/social/accounts')
      const res = await accountsGet(req)
      expect(res.status).toBe(403)
    })
  })

  describe('GET /api/admin/social/analytics', () => {
    // ACQ-01F: the previous test mocked `network` and `metrics` fields
    // onto external-posts docs — fields the collection has never had
    // and no writer has ever written. It encoded the SOI-01 defect
    // (the route aggregated zeros from phantom fields) as expected
    // behavior. The route now reports the delivery telemetry the
    // records actually carry and marks provider metrics unavailable.
    it('reports delivery telemetry and refuses to invent provider metrics', async () => {
      mockFindDocs = [
        {
          id: 'post-del-1',
          remoteId: 'at://did:plc:123/app.bsky.feed.post/abc',
          deliveryMethod: 'provider-api',
          remoteState: 'published',
          publishedAt: '2026-12-10T15:00:00.000Z',
          variant: { network: 'bluesky' },
        },
        {
          id: 'post-del-2',
          remoteId: 'masto-status-999',
          deliveryMethod: 'manual-handoff',
          remoteState: 'published',
          publishedAt: '2026-12-10T16:00:00.000Z',
          variant: { network: 'mastodon' },
        },
      ]

      const req = new Request(
        'http://localhost:3000/api/admin/social/analytics?canonicalPostId=canon-1',
      )
      const res = await analyticsGet(req)
      expect(res.status).toBe(200)
      const data = await res.json()
      expect(data.canonicalPostId).toBe('canon-1')
      expect(data.trackedDeliveriesCount).toBe(2)
      expect(data.deliveries[0].network).toBe('bluesky')
      expect(data.deliveries[0].deliveryMethod).toBe('provider-api')
      expect(data.deliveries[1].deliveryMethod).toBe('manual-handoff')
      expect(data.providerMetrics.status).toBe('unavailable')
      expect(data.aggregate).toBeNull()
    })
  })
})
