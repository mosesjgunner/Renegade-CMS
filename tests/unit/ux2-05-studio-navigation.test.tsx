// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  StudioNavigation,
  studioCurrentHref,
  studioLinks,
} from '../../src/modules/creator-studio/StudioNavigation'

const navigation = vi.hoisted(() => ({ pathname: '/studio' as string }))
vi.mock('next/navigation', () => ({ usePathname: () => navigation.pathname }))
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string
    children: unknown
    [key: string]: unknown
  }) => createElement('a', { href, ...props }, children as never),
}))

let root: Root | null = null
let container: HTMLDivElement | null = null

const renderNav = async (pathname: string) => {
  navigation.pathname = pathname
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(StudioNavigation))
  })
  return container
}

const hrefs = (el: HTMLElement) =>
  Array.from(el.querySelectorAll('a')).map((a) => a.getAttribute('href'))
const currentHref = (el: HTMLElement) =>
  el.querySelector('a[aria-current="page"]')?.getAttribute('href') ?? null

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = null
  container?.remove()
  container = null
})

describe('UX2-05 / UX2F-003 StudioNavigation (TP-A04)', () => {
  it('exposes every real studio destination, including the TP-A04 targets', async () => {
    const el = await renderNav('/studio')
    const found = hrefs(el)
    for (const target of [
      '/studio/catalog-import',
      '/studio/submissions',
      '/studio/external-video',
      '/studio/media-edit',
      '/studio/portability',
    ]) {
      expect(found, `TP-A04 destination ${target} reachable from studio nav`).toContain(target)
    }
    expect(found).toEqual(studioLinks.map(({ href }) => href))
    expect(found.length).toBeGreaterThanOrEqual(12)
  })

  it('marks My Studio current only on /studio itself', async () => {
    expect(currentHref(await renderNav('/studio'))).toBe('/studio')
  })

  it('marks the real destination current on nested studio routes, never My Studio', async () => {
    expect(currentHref(await renderNav('/studio/catalog-import'))).toBe('/studio/catalog-import')
    expect(currentHref(await renderNav('/studio/submissions'))).toBe('/studio/submissions')
    expect(currentHref(await renderNav('/studio/external-video'))).toBe('/studio/external-video')
    expect(currentHref(await renderNav('/studio/media-edit'))).toBe('/studio/media-edit')
    expect(currentHref(await renderNav('/studio/portability'))).toBe('/studio/portability')
    expect(currentHref(await renderNav('/studio/catalog-release'))).toBe('/studio/catalog-release')
    expect(currentHref(await renderNav('/studio/record'))).toBe('/studio/record')
    expect(currentHref(await renderNav('/studio/portfolio'))).toBe('/studio/portfolio')
  })

  it('prefers the longest match: Upload and Go Live beat Create', async () => {
    expect(currentHref(await renderNav('/studio/create/upload'))).toBe('/studio/create/upload')
    expect(currentHref(await renderNav('/studio/create/live'))).toBe('/studio/create/live')
    expect(currentHref(await renderNav('/studio/create'))).toBe('/studio/create')
  })

  it('marks nothing current on a show studio route with no nav destination', async () => {
    const el = await renderNav('/studio/some-show-id')
    expect(el.querySelector('a[aria-current="page"]')).toBeNull()
  })

  it('still hides the navigation under /studio/guest/', async () => {
    const el = await renderNav('/studio/guest/some-token')
    expect(el.querySelector('nav')).toBeNull()
  })

  it('studioCurrentHref is exact for /studio and null for unknown routes', () => {
    expect(studioCurrentHref('/studio')).toBe('/studio')
    expect(studioCurrentHref('/studio/unknown-thing')).toBeNull()
    expect(studioCurrentHref('/studio/portfolio/preview/x/y')).toBe('/studio/portfolio')
  })
})
