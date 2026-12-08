import { describe, expect, it, vi } from 'vitest'
import type { PayloadRequest } from 'payload'

import {
  loadPublisherWorkspace,
  workspacePublicUrl,
  type WorkspaceContent,
} from '@/modules/admin/publisher-workspace'

const controls = vi.hoisted(() => ({ grant: vi.fn(), settings: vi.fn() }))
vi.mock('@/modules/operations/operator-grants', () => ({
  resolveOperatorGrantContext: controls.grant,
}))
vi.mock('@/modules/core/site-settings', () => ({ resolveSiteSettings: controls.settings }))

const now = new Date('2026-01-01T12:00:00Z')
function fixture(owner = false, error = false) {
  controls.grant.mockResolvedValue({
    authorized: true,
    isGlobalOwner: owner,
    authorizedSiteIds: ['site-a'],
    user: { member: 'writer' },
  })
  controls.settings.mockResolvedValue({
    canonicalOriginsBySite: { 'site-a': 'https://a.example.test' },
  })
  const find = vi.fn(async (input: { collection: string; where: unknown; sort?: string }) => {
    if (input.collection === 'sites') {
      const where = JSON.stringify(input.where)
      return {
        docs: where.includes('foreign')
          ? []
          : [{ id: 'site-a', name: 'Site A', visibility: 'public' }],
      }
    }
    if (input.collection === 'scheduled-publish-jobs') {
      if (error) throw new Error('unavailable')
      return {
        docs: [
          {
            id: 'job',
            article: 'family-a',
            scheduledFor: '2026-01-03T12:00:00Z',
            status: 'queued',
          },
        ],
      }
    }
    if (input.collection === 'article-family-content')
      return { docs: [{ id: 'family-a', content: 'draft-a' }] }
    if (input.collection === 'content' && JSON.stringify(input.where).includes('draft-a'))
      return { docs: [{ id: 'draft-a', title: 'Next article' }] }
    if (input.collection === 'publications') return { docs: [{ id: 'publication' }] }
    if (input.sort === '-publishedAt')
      return {
        docs: [
          {
            id: 'post',
            canonicalPath: '/articles/post',
            visibility: 'public',
            status: 'published',
            publication: 'publication',
          },
        ],
      }
    return { docs: [] }
  })
  const count = vi.fn(async ({ collection }: { collection: string }) => {
    if (collection === 'subscribers' && error) throw new Error('unavailable')
    return { totalDocs: 0 }
  })
  const req = {
    payload: {
      find,
      count,
      collections: { orders: {}, subscribers: {}, 'merchant-connections': {} },
    },
    user: { id: 'operator' },
  } as unknown as PayloadRequest
  return { req, find, count }
}
describe('publisher workspace', () => {
  it('rechecks the site selector and scopes every subsequent read', async () => {
    const { req, find, count } = fixture()
    const result = await loadPublisherWorkspace(req, 'foreign', now)
    expect(result.kind).toBe('ready')
    if (result.kind !== 'ready') return
    expect(result.site.id).toBe('site-a')
    expect(result.staffCanConfigure).toBe(false)
    expect(count).not.toHaveBeenCalled()
    for (const [input] of find.mock.calls.slice(2)) {
      expect(JSON.stringify(input.where)).toContain('site-a')
      expect(input).toMatchObject({ req, overrideAccess: false })
      const batch =
        input.collection === 'article-family-content' ||
        JSON.stringify(input.where).includes('draft-a')
      expect((input as { limit?: number }).limit).toBeLessThanOrEqual(batch ? 10 : 5)
    }
    expect(JSON.stringify(find.mock.calls)).toContain('scheduledFor')
  })

  it('separates unavailable, module disabled, zero, and a valid public URL without extra client requests', async () => {
    const { req, find, count } = fixture(true, true)
    const result = await loadPublisherWorkspace(req, 'site-a', now)
    expect(result.kind).toBe('ready')
    if (result.kind !== 'ready') return
    expect(result.upcoming).toEqual({ kind: 'unavailable' })
    expect(result.community).toEqual({ kind: 'disabled' })
    expect(result.audience).toEqual({ kind: 'unavailable' })
    expect(result.sales).toEqual({ kind: 'ok', value: 0 })
    expect(result.merchant).toEqual({ kind: 'ok', value: 0 })
    expect(result.recent).toMatchObject({
      kind: 'ok',
      value: [{ publicUrl: 'https://a.example.test/articles/post' }],
    })
    expect(find.mock.calls.length + count.mock.calls.length).toBeLessThanOrEqual(14)
  })

  it('uses actual scheduled job time and resolves a scoped title in a bounded batch', async () => {
    const { req, find } = fixture()
    const result = await loadPublisherWorkspace(req, 'site-a', now)
    expect(result.kind).toBe('ready')
    if (result.kind !== 'ready') return
    expect(result.upcoming).toMatchObject({
      kind: 'ok',
      value: [
        {
          title: 'Next article',
          contentId: 'draft-a',
          scheduledFor: '2026-01-03T12:00:00Z',
        },
      ],
    })
    const familyQueries = find.mock.calls.filter(
      ([input]) => input.collection === 'article-family-content',
    )
    expect(familyQueries).toHaveLength(1)
    expect(familyQueries[0][0]).toMatchObject({ overrideAccess: false })
  })

  it('never advertises private, gated, future or off-site URLs as public', () => {
    const origin = 'https://a.example.test'
    const row: WorkspaceContent = {
      id: 'p',
      canonicalPath: '/p',
      visibility: 'public',
      status: 'published',
    }
    const restricted: Partial<WorkspaceContent>[] = [
      { visibility: 'members' },
      { status: 'draft' },
      { requiredEntitlement: { resource: 'x' } },
      { publishedAt: '2026-01-02T00:00:00Z' },
      { canonicalPath: '//other.example.test/p' },
    ]
    for (const change of restricted) {
      expect(workspacePublicUrl({ ...row, ...change }, origin, now)).toBeUndefined()
    }
    expect(workspacePublicUrl(row, undefined, now)).toBeUndefined()
  })
})
