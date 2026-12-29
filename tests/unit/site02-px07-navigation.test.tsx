/**
 * SITE-02 PX-07 — navigation & global surfaces.
 *
 * The §8 PX-07 acceptance demonstrations as fixtures: the extended
 * `publisher.navigation` keeps its shipped rendering for existing
 * layouts and gains a menu mode; the new header-nav / mega-menu /
 * breadcrumbs / footer-nav / sticky-bar blocks render real navigation
 * through the existing global slots (slot admission is asserted
 * against the layout template); the NavMenu drawer proves its focus
 * behavior in a DOM (collapse on mount, focus-in on open, Esc close +
 * focus return, Tab trap); route-aware state is marked with the
 * shell navigation's semantics; and starter.css pins the responsive
 * construction (drawer below 768px, dropdown on focus-within, sticky
 * placement, minmax(0,…) tracks). Browser journeys against a running
 * CMS stay NOT RUN (no harness in this lane; see RESULT.md).
 */
// @vitest-environment happy-dom
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  NavCurrentScope,
  NavMenu,
  isCurrentPath,
  type NavMenuItem,
} from '@/modules/presentation/NavMenu'
import { StickyBarDismiss } from '@/modules/presentation/StickyBar'
import { resolveTheme } from '@/modules/presentation/registry'
import { resolveBlockStyle } from '@/modules/presentation/style-engine'
import { starterComponents } from '@/modules/presentation/themes/components'
import {
  publishLayout,
  renderLayout,
  type LayoutBlock,
  type PageLayout,
} from '@/modules/public/page-builder'
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const commonProps = {
  alignment: 'left',
  spacing: 'normal',
  width: 'standard',
  background: 'canvas',
  emphasis: 'normal',
}

const block = (component: string, props: Record<string, unknown> = {}, id = 'b-1'): LayoutBlock =>
  ({
    id,
    component,
    componentVersion: 1,
    props: { ...commonProps, variant: 'default', ...props },
  }) as LayoutBlock

const layout = (blocks: LayoutBlock[]): PageLayout =>
  ({
    version: 1,
    id: 'px07-layout',
    siteId: 'site-a',
    path: '/px07',
    status: 'draft',
    themeId: 'neutral-starter',
    surface: 'page',
    slot: 'main',
    blocks,
    revision: 1,
  }) as PageLayout

const render = (blocks: LayoutBlock[], policy?: 'core-responsive-v2') =>
  renderToStaticMarkup(
    renderLayout(layout(blocks), 'all', policy ? { responsivePolicy: policy } : {}),
  )

const link = (href: string, label: string) => ({ href, label })

let root: Root | undefined
let container: HTMLDivElement | undefined

function mount(node: React.ReactNode) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(node)
  })
  return container
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
  window.history.pushState({}, '', '/')
})

afterEach(() => {
  if (root) act(() => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  vi.unstubAllGlobals()
})

const menuItems: NavMenuItem[] = [
  { label: 'Home', href: '/' },
  {
    label: 'About',
    href: '/about',
    children: [
      { label: 'Team', href: '/about/team' },
      { label: 'History', href: '/about/history' },
    ],
  },
  { label: 'Blog', href: '/blog' },
  { label: 'External', href: 'https://example.com/x' },
]

describe('PX-07 — registry and slot admission', () => {
  it('registers exactly the five new navigation components (92 total: the composed PX-07..09 tranche plus EXTENSION-PRO A07)', () => {
    // PX-07's five take the registry 80 -> 85; the composed tranche also
    // carries PX-08's four query components and PX-09's two overlay
    // components, so the composed total is 91. EXTENSION-PRO A07
    // registers one further core component, `extension.contribution`
    // (the plugin-UI layout block), so the true registry total is 92.
    // (Count updated in EXTENSION-PRO A10 with this reason recorded.)
    expect(Object.keys(starterComponents)).toHaveLength(92)
    for (const id of [
      'publisher.header-nav',
      'publisher.mega-menu',
      'publisher.breadcrumbs',
      'publisher.footer-nav',
      'publisher.sticky-bar',
    ]) {
      expect(starterComponents[id], id).toBeDefined()
      expect(starterComponents[id].category).toBe('Navigation')
      expect(typeof starterComponents[id].render).toBe('function')
      expect(typeof starterComponents[id].fallback).toBe('function')
    }
  })

  it('admits the new blocks into the existing global slots', () => {
    const theme = resolveTheme('neutral-starter')
    const layoutTemplate = theme.templateRegistry['layout']
    expect(layoutTemplate.slots.header?.allowedComponents).toEqual(
      expect.arrayContaining([
        'publisher.header-nav',
        'publisher.mega-menu',
        'publisher.navigation',
        'publisher.sticky-bar',
      ]),
    )
    expect(layoutTemplate.slots.footer?.allowedComponents).toEqual(
      expect.arrayContaining(['publisher.footer-nav', 'publisher.navigation']),
    )
    expect(layoutTemplate.slots.announcement?.allowedComponents).toContain('publisher.sticky-bar')
    // Every admitted component exists in the same theme's registry
    // (validateManifest enforces this at module load; assert the
    // PX-07 names specifically).
    for (const slot of ['header', 'footer', 'announcement'] as const)
      for (const id of layoutTemplate.slots[slot]?.allowedComponents ?? [])
        expect(theme.componentRegistry[id], `${slot}:${id}`).toBeDefined()
  })

  it('keeps the extended navigation field set a strict superset of the shipped one', () => {
    const fields = starterComponents['publisher.navigation'].fields
    for (const key of ['link', 'secondaryLink', 'tertiaryLink'])
      expect(fields[key], key).toBeDefined()
    for (const key of ['display', 'item4Link', 'item5Link', 'item6Link'])
      expect(fields[key], key).toBeDefined()
  })
})

describe('PX-07 — publisher.navigation: legacy preserved, menu opt-in', () => {
  const legacyProps = {
    title: 'Page navigation',
    link: link('/one', 'One'),
    secondaryLink: link('/two', 'Two'),
    tertiaryLink: link('/three', 'Three'),
  }

  it('renders the shipped 3-link nav when display is unset (existing layouts)', () => {
    const html = render([block('publisher.navigation', legacyProps)])
    expect(html).toContain('<nav aria-label="Page navigation">')
    expect(html).toContain('<a href="/one">One</a>')
    expect(html).toContain('<a href="/two">Two</a>')
    expect(html).toContain('<a href="/three">Three</a>')
    expect(html).not.toContain('rg-nav')
  })

  it('renders the NavMenu island in menu mode over all six slots', () => {
    const html = render([
      block('publisher.navigation', {
        ...legacyProps,
        display: 'menu',
        item4Link: link('/four', 'Four'),
        item5Link: link('/five', 'Five'),
      }),
    ])
    expect(html).toContain('class="rg-nav"')
    expect(html).toContain('rg-nav-list')
    for (const label of ['One', 'Two', 'Three', 'Four', 'Five'])
      expect(html).toContain(`>${label}</a>`)
  })

  it('drops unsafe hrefs instead of rendering them', () => {
    const html = render([
      block('publisher.navigation', {
        title: 'Page navigation',
        link: { href: 'javascript:alert(1)', label: 'Evil' },
        secondaryLink: link('/safe', 'Safe'),
      }),
    ])
    expect(html).not.toContain('javascript:')
    expect(html).toContain('<a href="/safe">Safe</a>')
  })
})

describe('PX-07 — header-nav block', () => {
  const props = {
    brandLink: link('/', 'Renegade'),
    item1Link: link('/articles', 'Articles'),
    item2Link: link('/about', 'About'),
    item2Child1Link: link('/about/team', 'Team'),
    item2Child2Link: link('/about/history', 'History'),
    item3Link: link('/contact', 'Contact'),
    ctaLink: link('/subscribe', 'Subscribe'),
  }

  it('renders brand, menu with dropdown children, and CTA', () => {
    const html = render([block('publisher.header-nav', props)])
    expect(html).toContain('<a class="rg-header-nav-brand" href="/">Renegade</a>')
    expect(html).toContain('class="rg-nav-dropdown"')
    expect(html).toContain('<a href="/about/team">Team</a>')
    expect(html).toContain('btn btn-primary rg-header-nav-cta')
    expect(html).toContain(
      '<a class="btn btn-primary rg-header-nav-cta" href="/subscribe">Subscribe</a>',
    )
  })

  it('marks sticky placement as data the stylesheet consumes', () => {
    expect(render([block('publisher.header-nav', { ...props, sticky: 'sticky' })])).toContain(
      'data-sticky="sticky"',
    )
    expect(render([block('publisher.header-nav', props)])).not.toContain('data-sticky')
  })

  it('resolves the contained variant through the PX-02 style cascade', () => {
    const definition = starterComponents['publisher.header-nav']
    // No background/spacing instance props: the variant layer is what
    // resolveBlockStyle should surface (instance props beat variants).
    const bare = (extra: Record<string, unknown>): LayoutBlock =>
      ({
        id: 'b-variant',
        component: 'publisher.header-nav',
        componentVersion: 1,
        props: { alignment: 'left', width: 'standard', emphasis: 'normal', ...extra },
      }) as LayoutBlock
    const resolved = resolveBlockStyle(definition, bare({ variant: 'contained' }))
    expect(resolved.base.background).toBe('surface')
    expect(resolved.base.spacing).toBe('compact')
    // An explicit instance prop still beats the variant layer.
    const overridden = resolveBlockStyle(
      definition,
      bare({ variant: 'contained', background: 'brand' }),
    )
    expect(overridden.base.background).toBe('brand')
  })

  it('falls back to the generic body when nothing is filled', () => {
    const html = render([block('publisher.header-nav', { body: 'Nothing configured.' })])
    expect(html).toContain('Nothing configured.')
    expect(html).not.toContain('rg-header-nav')
  })
})

describe('PX-07 — NavMenu island: drawer focus behavior and route state', () => {
  it('server-renders a closed native disclosure that works without JavaScript', () => {
    const html = renderToStaticMarkup(createElement(NavMenu, { label: 'Site', items: menuItems }))
    expect(html).toContain('<details class="rg-nav-mobile">')
    expect(html).toContain('<summary class="rg-nav-toggle"')
    expect(html).not.toContain('aria-expanded=')
    expect(html).not.toContain('hidden')
    expect(html).toContain('rg-nav-dropdown')
  })

  it('keeps the closed native disclosure stable, opens with focus-in, Esc closes and returns focus', () => {
    const host = mount(createElement(NavMenu, { label: 'Site', items: menuItems }))
    const toggle = host.querySelector<HTMLButtonElement>('.rg-nav-toggle')!
    const panel = host.querySelector<HTMLElement>('.rg-nav-panel')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(panel.hasAttribute('hidden')).toBe(true)

    act(() => {
      toggle.click()
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(panel.hasAttribute('hidden')).toBe(false)
    const firstLink = panel.querySelector('a')!
    expect(document.activeElement).toBe(firstLink)

    act(() => {
      firstLink.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(panel.hasAttribute('hidden')).toBe(true)
    expect(document.activeElement).toBe(toggle)
  })

  it('traps Tab within toggle + panel while open', () => {
    const host = mount(createElement(NavMenu, { label: 'Site', items: menuItems }))
    const toggle = host.querySelector<HTMLButtonElement>('.rg-nav-toggle')!
    const panel = host.querySelector<HTMLElement>('.rg-nav-panel')!
    act(() => {
      toggle.click()
    })
    const links = Array.from(panel.querySelectorAll('a'))
    const last = links[links.length - 1]
    act(() => {
      last.focus()
    })
    act(() => {
      last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    })
    expect(document.activeElement).toBe(toggle)
    act(() => {
      toggle.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }),
      )
    })
    expect(document.activeElement).toBe(last)
  })

  it('closes when a panel link is activated', () => {
    const host = mount(createElement(NavMenu, { label: 'Site', items: menuItems }))
    const toggle = host.querySelector<HTMLButtonElement>('.rg-nav-toggle')!
    const panel = host.querySelector<HTMLElement>('.rg-nav-panel')!
    act(() => {
      toggle.click()
    })
    expect(panel.hasAttribute('hidden')).toBe(false)
    act(() => {
      panel.querySelector('a')!.click()
    })
    expect(panel.hasAttribute('hidden')).toBe(true)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })

  it('marks the current route with page/location semantics; external links untouched', () => {
    window.history.pushState({}, '', '/about/team')
    const host = mount(createElement(NavMenu, { label: 'Site', items: menuItems }))
    const byHref = (href: string) => host.querySelector(`a[href="${href}"]`)!
    expect(byHref('/about/team').getAttribute('aria-current')).toBe('page')
    expect(byHref('/about').getAttribute('aria-current')).toBe('location')
    expect(byHref('/blog').getAttribute('aria-current')).toBeNull()
    expect(byHref('https://example.com/x').getAttribute('aria-current')).toBeNull()
  })

  it('isCurrentPath mirrors the shell navigation semantics', () => {
    expect(isCurrentPath('/', '/')).toBe(true)
    expect(isCurrentPath('/', '/about')).toBe(false)
    expect(isCurrentPath('/about', '/about')).toBe(true)
    expect(isCurrentPath('/about', '/about/team')).toBe(true)
    expect(isCurrentPath('/about', '/about-us')).toBe(false)
  })
})

describe('PX-07 — mega menu, breadcrumbs, footer nav, sticky bar', () => {
  it('mega menu renders columns with heading links and item links', () => {
    const html = render([
      block('publisher.mega-menu', {
        title: 'Browse',
        col1Title: 'Reading',
        col1Link: link('/articles', 'Reading'),
        col1Item1Link: link('/articles/latest', 'Latest'),
        col1Item2Link: link('/articles/archive', 'Archive'),
        col2Title: 'Company',
        col2Item1Link: link('/about', 'About'),
      }),
    ])
    expect(html).toContain('<nav aria-label="Browse" class="rg-mega">')
    expect(html).toContain('<a class="rg-mega-col-title" href="/articles">Reading</a>')
    expect(html).toContain('<p class="rg-mega-col-title">Company</p>')
    expect(html).toContain('<a href="/articles/archive">Archive</a>')
  })

  it('NavCurrentScope marks current links inside server-rendered blocks', () => {
    window.history.pushState({}, '', '/articles/latest')
    const host = mount(
      createElement(
        NavCurrentScope,
        null,
        createElement(
          'nav',
          { 'aria-label': 'Mega' },
          createElement('a', { href: '/articles/latest' }, 'Latest'),
          createElement('a', { href: '/articles' }, 'Articles'),
        ),
      ),
    )
    expect(host.querySelector('a[href="/articles/latest"]')?.getAttribute('aria-current')).toBe(
      'page',
    )
    expect(host.querySelector('a[href="/articles"]')?.getAttribute('aria-current')).toBe('location')
  })

  it('breadcrumbs render the trail with the explicit current end marked', () => {
    const html = render([
      block('publisher.breadcrumbs', {
        homeLink: link('/', 'Home'),
        crumb1Link: link('/articles', 'Articles'),
        crumb2Link: link('/articles/2026', '2026'),
        currentLabel: 'The big story',
      }),
    ])
    expect(html).toContain('<nav aria-label="Breadcrumb" class="rg-breadcrumbs">')
    expect(html).toContain('<span aria-current="page">The big story</span>')
    expect(html).toContain('<a href="/articles/2026">2026</a>')
  })

  it('breadcrumbs fabricate nothing: no home, no current when undeclared', () => {
    const html = render([
      block('publisher.breadcrumbs', { crumb1Link: link('/articles', 'Articles') }),
    ])
    expect(html).not.toContain('aria-current')
    expect(html).not.toContain('>Home</a>')
  })

  it('footer nav renders columns and the legal row', () => {
    const html = render([
      block('publisher.footer-nav', {
        title: 'Footer',
        col1Title: 'Site',
        col1Item1Link: link('/about', 'About'),
        col1Item2Link: link('/contact', 'Contact'),
        legalText: '© 2026 Example. All rights reserved.',
        privacyLink: link('/privacy', 'Privacy'),
        termsLink: link('/terms', 'Terms'),
      }),
    ])
    expect(html).toContain('<nav aria-label="Footer" class="rg-footer-main">')
    expect(html).toContain('<p class="rg-footer-col-title">Site</p>')
    expect(html).toContain('© 2026 Example. All rights reserved.')
    expect(html).toContain('<a href="/privacy">Privacy</a>')
    expect(html).toContain('<a href="/terms">Terms</a>')
  })

  it('sticky bar renders message, link and dismiss; static placement drops the sticky data', () => {
    const html = render([
      block('publisher.sticky-bar', {
        message: 'Submissions are open.',
        link: link('/submit', 'Submit'),
        dismissible: true,
      }),
    ])
    expect(html).toContain('class="rg-sticky-bar"')
    expect(html).toMatch(
      /<section [^>]*data-component="publisher.sticky-bar"[^>]*data-sticky="sticky"/,
    )
    expect(html).not.toMatch(/<div class="rg-sticky-bar"[^>]*data-sticky/)
    expect(html).toContain('Submissions are open.')
    expect(html).toContain('aria-label="Dismiss announcement"')
    const staticHtml = render([
      block('publisher.sticky-bar', { message: 'Hello.', placement: 'static' }),
    ])
    expect(staticHtml).not.toContain('data-sticky')
    expect(staticHtml).not.toContain('Dismiss announcement')
  })

  it('sticky bar dismiss hides the entire announcement and sends focus to main', () => {
    const host = mount(
      createElement(
        'div',
        null,
        createElement('main', { id: 'publication-main', tabIndex: -1 }),
        createElement(
          'section',
          { 'data-component': 'publisher.sticky-bar' },
          createElement('h2', null, 'Announcement'),
          createElement('div', { className: 'rg-sticky-bar' }, createElement(StickyBarDismiss)),
        ),
      ),
    )
    const section = host.querySelector<HTMLElement>('section')!
    const button = host.querySelector<HTMLButtonElement>('.rg-sticky-bar-dismiss')!
    act(() => {
      button.focus()
      button.click()
    })
    expect(section.hidden).toBe(true)
    expect(document.activeElement).toBe(host.querySelector('main'))
  })
})

describe('PX-07 — publish equivalence for global surfaces', () => {
  it('a published layout renders the header-nav block identically to the draft render', () => {
    const draft = layout([
      block('publisher.header-nav', {
        brandLink: { id: 'brand', siteId: 'site-a', label: 'Renegade', href: '/' },
        item1Link: { id: 'articles', siteId: 'site-a', label: 'Articles', href: '/articles' },
      }),
    ])
    const published = publishLayout(draft, ['layout:publish'])
    expect(published.status).toBe('published')
    expect(renderToStaticMarkup(renderLayout(published, 'all'))).toBe(
      renderToStaticMarkup(renderLayout(draft, 'all')),
    )
  })
})

describe('PX-07 — starter.css construction pins', () => {
  it('carries the drawer, dropdown, sticky and no-overflow rules', async () => {
    const css = await readFile(
      path.join(process.cwd(), 'src/modules/presentation/themes/starter.css'),
      'utf8',
    )
    const section = css.slice(css.indexOf('SITE-02 PX-07'))
    expect(section).toContain('.rg-nav-item:focus-within .rg-nav-dropdown')
    expect(section).toContain('@media screen and (max-width: 767px)')
    expect(section).toContain('.rg-nav-panel[hidden]')
    // CE04-02: the sticky contract moved from the inner flex div to
    // the block's kitShell section (the div's parent was the section
    // itself — zero travel room). The pin follows the contract.
    expect(section).toContain("[data-component='publisher.header-nav'][data-sticky='sticky']")
    expect(section).toContain('position: sticky')
    expect(section).toContain('minmax(min(100%, 12rem), 1fr)')
    expect(section).toContain('overflow-wrap: anywhere')
    expect(section).toContain('outline: 2px solid #0369a1')
  })
})
