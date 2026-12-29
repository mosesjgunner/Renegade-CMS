import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'

// UX2-01 / UX2F-001 (TP-A02, unit leg): task-grouped operator nav,
// truthful current marker, and a visible failure state when the
// operator layout cannot resolve the active site.
//
// Fail-before notes (against the pre-fix tree at 666103a4):
// - OperatorNav rendered one flat list and its `?? items[0]` fallback
//   marked Dashboard aria-current on EVERY unmatched route — the
//   '/admin/capabilities' render case below fails on that code.
// - admin/layout.tsx caught active-site resolution errors and
//   rendered an empty <span/> — the layout failure case below fails
//   on that code (no "Active site unavailable" text exists).

const state = vi.hoisted(() => ({
  pathname: '/admin' as string | null,
  grantBehavior: 'ok' as 'ok' | 'throw',
}))

vi.mock('next/navigation', () => ({
  usePathname: () => state.pathname,
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`)
  },
}))

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}))

vi.mock('@payload-config', () => ({ default: {} }))

vi.mock('payload', () => ({
  getPayload: async () => ({
    auth: async () => ({ user: { id: 'owner-1', role: 'owner', email: 'owner@example.test' } }),
    collections: { interviews: {} },
    find: async () => ({
      docs: [{ id: 'site-1', name: 'Harbor Light', visibility: 'public' }],
    }),
  }),
}))

vi.mock('@/modules/operations/operator-grants', () => ({
  resolveOperatorGrantContext: async () => {
    if (state.grantBehavior === 'throw') throw new Error('grant store unavailable')
    return { authorized: true, isGlobalOwner: true, authorizedSiteIds: [] }
  },
}))

vi.mock('@/modules/public/site-visibility', () => ({
  normalizeSiteVisibility: (value: unknown) =>
    value === 'coming-soon' || value === 'private' ? value : 'public',
}))

import {
  OperatorNav,
  operatorNavCurrentHref,
  operatorNavGroups,
  operatorNavItems,
} from '@/modules/admin/OperatorNav'
import OperatorLayout from '@/app/(frontend)/admin/layout'

const LEGACY_HREFS = [
  '/admin',
  '/admin/posts',
  '/admin/pages',
  '/admin/media-library',
  '/admin/navigation',
  '/admin/calendar',
  '/admin/workflow',
  '/admin/releases',
  '/admin/audience',
  '/admin/social',
  '/admin/email-composer',
  '/admin/catalog',
  '/admin/commerce',
  '/admin/earn',
  '/admin/fulfillment',
  '/admin/ai',
  '/admin/telemetry',
  '/admin/operations',
  '/admin/extensions',
  '/admin/migration',
  '/guided-setup',
]

describe('UX2F-001 grouped operator nav', () => {
  it('adds App Builder Settings only to explicitly enabled operator navigation', () => {
    expect(operatorNavItems(false, false).some((item) => item.href === '/admin/app-builder')).toBe(
      false,
    )
    expect(
      operatorNavGroups(false, true).find((group) => group.label === 'Setup')?.links,
    ).toContainEqual({ label: 'App Builder', href: '/admin/app-builder' })
    expect(operatorNavCurrentHref('/admin/app-builder', operatorNavItems(false, true))).toBe(
      '/admin/app-builder',
    )
  })
  it('preserves every legacy URL exactly (21 static links)', () => {
    const hrefs = operatorNavItems(false).map((item) => item.href)
    expect(hrefs).toHaveLength(21)
    expect(new Set(hrefs)).toEqual(new Set(LEGACY_HREFS))
  })

  it('groups links under task-oriented labels with no empty group', () => {
    const groups = operatorNavGroups(false)
    expect(groups.map((group) => group.label)).toEqual([
      'Publishing',
      'Setup',
      'Media & Creator',
      'Audience & Distribution',
      'Commerce',
      'Operations',
    ])
    for (const group of groups) expect(group.links.length).toBeGreaterThan(0)
  })

  it('renders group landmarks and headings in the nav', () => {
    state.pathname = '/admin'
    const html = renderToStaticMarkup(createElement(OperatorNav, { showInterviews: false }))
    for (const label of ['Publishing', 'Setup', 'Media &amp; Creator', 'Commerce', 'Operations']) {
      expect(html).toContain(`aria-label="${label}"`)
    }
    expect(html).toContain('aria-label="Audience &amp; Distribution"')
    expect(html.match(/role="group"/g)).toHaveLength(6)
  })

  it('Interviews appears only when enabled, immediately after Media', () => {
    const withInterviews = operatorNavItems(true)
    expect(withInterviews).toHaveLength(22)
    const mediaIndex = withInterviews.findIndex((item) => item.href === '/admin/media-library')
    expect(withInterviews[mediaIndex + 1].href).toBe('/admin/interviews')
    expect(operatorNavItems(false).some((item) => item.href === '/admin/interviews')).toBe(false)

    state.pathname = '/admin'
    const shown = renderToStaticMarkup(createElement(OperatorNav, { showInterviews: true }))
    expect(shown).toContain('href="/admin/interviews"')
    const hidden = renderToStaticMarkup(createElement(OperatorNav, { showInterviews: false }))
    expect(hidden).not.toContain('href="/admin/interviews"')
  })
})

describe('UX2F-001 truthful current marker', () => {
  const items = operatorNavItems(true)

  it('Dashboard is current only on the dashboard route itself', () => {
    expect(operatorNavCurrentHref('/admin', items)).toBe('/admin')
    expect(operatorNavCurrentHref('/admin/operations', items)).toBe('/admin/operations')
  })

  it('exact and nested matches resolve to their link', () => {
    expect(operatorNavCurrentHref('/admin/posts', items)).toBe('/admin/posts')
    expect(operatorNavCurrentHref('/admin/catalog/preview/42', items)).toBe('/admin/catalog')
    expect(operatorNavCurrentHref('/guided-setup', items)).toBe('/guided-setup')
  })

  it('unmatched routes claim NO current link (fail-before regression)', () => {
    expect(operatorNavCurrentHref('/admin/capabilities', items)).toBeUndefined()
    expect(operatorNavCurrentHref('/admin/no-such-surface', items)).toBeUndefined()
    expect(operatorNavCurrentHref('/adminx', items)).toBeUndefined()
    expect(operatorNavCurrentHref(null, items)).toBeUndefined()
  })

  it('rendered nav carries no aria-current on an unmatched route', () => {
    state.pathname = '/admin/capabilities'
    const html = renderToStaticMarkup(createElement(OperatorNav, { showInterviews: false }))
    expect(html).not.toContain('aria-current')
  })

  it('rendered nav marks exactly the matching link current', () => {
    state.pathname = '/admin/operations'
    const html = renderToStaticMarkup(createElement(OperatorNav, { showInterviews: false }))
    expect(html.match(/aria-current="page"/g)).toHaveLength(1)
    expect(html).toMatch(/<a aria-current="page"[^>]*href="\/admin\/operations"/)
    state.pathname = '/admin'
    const dashboard = renderToStaticMarkup(createElement(OperatorNav, { showInterviews: false }))
    expect(dashboard.match(/aria-current="page"/g)).toHaveLength(1)
    expect(dashboard).toMatch(/<a aria-current="page"[^>]*href="\/admin"/)
  })
})

describe('UX2F-001 visible active-site failure state (layout)', () => {
  it('renders a plain-language notice, not silence, when resolution throws', async () => {
    state.grantBehavior = 'throw'
    state.pathname = '/admin/operations'
    const element = await OperatorLayout({
      children: createElement('p', null, 'page body marker'),
    })
    const html = renderToStaticMarkup(element)
    expect(html).toContain('Active site unavailable')
    expect(html).toContain('role="alert"')
    // The shell itself still renders: nav and page content survive.
    expect(html).toContain('aria-label="Operator"')
    expect(html).toContain('page body marker')
    expect(html).not.toContain('Site: <strong>Harbor Light</strong>')
  })

  it('renders the site indicator and no notice when resolution succeeds', async () => {
    state.grantBehavior = 'ok'
    state.pathname = '/admin/operations'
    const element = await OperatorLayout({
      children: createElement('p', null, 'page body marker'),
    })
    const html = renderToStaticMarkup(element)
    expect(html).toContain('Harbor Light')
    expect(html).not.toContain('Active site unavailable')
    expect(html).toContain('page body marker')
  })
})
