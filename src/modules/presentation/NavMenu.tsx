'use client'

import { useEffect, useId, useRef, type ReactNode } from 'react'

export type NavMenuChild = { label: string; href: string }
export type NavMenuItem = { label: string; href: string; children?: NavMenuChild[] }

/**
 * Route-aware marking shared by the PX-07 navigation surfaces. A block
 * renderer is server-pure and never knows the request path, so the
 * current-page state is marked client-side from the real location —
 * the same semantics the shell's PublicNavigation applies (exact
 * match → `page`, section prefix → `location`, external links never
 * marked). Block links are plain anchors, so public navigation is a
 * full document load and the marking is computed fresh on every page;
 * `popstate` re-marks for history moves.
 */
export function isCurrentPath(hrefPath: string, currentPath: string): boolean {
  if (hrefPath === '/') return currentPath === '/'
  return currentPath === hrefPath || currentPath.startsWith(`${hrefPath}/`)
}

export function markCurrentLinks(root: HTMLElement, pathname?: string): void {
  const current = pathname ?? window.location.pathname
  root.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((anchor) => {
    const href = anchor.getAttribute('href') ?? ''
    if (!href.startsWith('/') || href.startsWith('//')) return
    const target = href.split(/[?#]/)[0] || '/'
    if (isCurrentPath(target, current)) {
      anchor.setAttribute('aria-current', target === current ? 'page' : 'location')
      anchor.setAttribute('data-current', 'true')
    } else {
      anchor.removeAttribute('aria-current')
      anchor.removeAttribute('data-current')
    }
  })
}

/**
 * Wrapper that gives a purely server-rendered navigation subtree
 * (mega menu, footer nav) the route-aware marking above. Layout
 * transparent (`display: contents`), like the PX-02/PX-06 scopes.
 */
export function NavCurrentScope({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = ref.current
    if (!root) return
    const mark = () => markCurrentLinks(root)
    mark()
    window.addEventListener('popstate', mark)
    return () => window.removeEventListener('popstate', mark)
  }, [])
  return (
    <div className="rg-nav-scope" ref={ref}>
      {children}
    </div>
  )
}

/**
 * Menu chrome for the PX-07 navigation blocks — a desktop menu with
 * CSS dropdowns plus a mobile drawer, platform-first (no library).
 *
 * Native details/summary is a functional, initially closed mobile menu
 * even without JavaScript. It has the same layout before hydration, so
 * loading the event handlers cannot shift the entire public page. Opening
 * moves focus to the first panel link, Escape closes and returns
 * focus to the toggle, Tab cycles within toggle+panel while open,
 * activating a panel link closes, and switching to the desktop
 * breakpoint closes. Desktop dropdowns open on hover and
 * `:focus-within`, so keyboard users reach child links by Tab with
 * no script involved.
 */
export function NavMenu({
  label,
  items,
  toggleLabel = 'Menu',
}: {
  label: string
  items: NavMenuItem[]
  toggleLabel?: string
}) {
  const ref = useRef<HTMLElement>(null)
  const baseId = useId().replaceAll(':', '')
  const panelId = `${baseId}-panel`

  useEffect(() => {
    const root = ref.current
    if (!root) return
    markCurrentLinks(root)
    const disclosure = root.querySelector<HTMLDetailsElement>('.rg-nav-mobile')
    const toggle = root.querySelector<HTMLElement>('.rg-nav-toggle')
    const panel = root.querySelector<HTMLElement>('.rg-nav-panel')
    if (!disclosure || !toggle || !panel) return
    let open = disclosure.open

    const panelLinks = () => Array.from(panel.querySelectorAll<HTMLAnchorElement>('a[href]'))
    const setOpen = (next: boolean, moveFocus = false) => {
      open = next
      disclosure.open = next
      toggle.setAttribute('aria-expanded', next ? 'true' : 'false')
      if (next) panel.removeAttribute('hidden')
      else panel.setAttribute('hidden', '')
      if (next && moveFocus) panelLinks()[0]?.focus()
      if (!next && moveFocus) toggle.focus()
    }
    const onToggleClick = (event: Event) => {
      event.preventDefault()
      setOpen(!open, true)
    }
    const onPanelClick = (event: Event) => {
      if ((event.target as HTMLElement).closest('a')) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && open) {
        event.preventDefault()
        setOpen(false, true)
        return
      }
      if (event.key !== 'Tab' || !open) return
      const cycle = [toggle, ...panelLinks()]
      const index = cycle.indexOf(document.activeElement as HTMLAnchorElement)
      if (event.shiftKey && index <= 0) {
        event.preventDefault()
        cycle[cycle.length - 1]?.focus()
      } else if (!event.shiftKey && index === cycle.length - 1) {
        event.preventDefault()
        cycle[0]?.focus()
      }
    }
    const desktop = window.matchMedia('(min-width: 768px)')
    const onBreakpoint = (event: MediaQueryListEvent) => {
      if (event.matches && open) setOpen(false)
    }
    const onPopState = () => markCurrentLinks(root)

    toggle.addEventListener('click', onToggleClick)
    panel.addEventListener('click', onPanelClick)
    root.addEventListener('keydown', onKeyDown)
    desktop.addEventListener('change', onBreakpoint)
    window.addEventListener('popstate', onPopState)
    // Keep any menu opened natively before hydration; never collapse it on load.
    setOpen(disclosure.open)
    return () => {
      toggle.removeEventListener('click', onToggleClick)
      panel.removeEventListener('click', onPanelClick)
      root.removeEventListener('keydown', onKeyDown)
      desktop.removeEventListener('change', onBreakpoint)
      window.removeEventListener('popstate', onPopState)
      toggle.removeAttribute('aria-expanded')
      panel.removeAttribute('hidden')
    }
  }, [items])

  if (items.length === 0) return null
  return (
    <nav className="rg-nav" aria-label={label} ref={ref}>
      <ul className="rg-nav-list">
        {items.map((item) => (
          <li className="rg-nav-item" key={`${item.label}:${item.href}`}>
            <a href={item.href}>{item.label}</a>
            {item.children?.length ? (
              <ul className="rg-nav-dropdown">
                {item.children.map((child) => (
                  <li key={`${child.label}:${child.href}`}>
                    <a href={child.href}>{child.label}</a>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
      <details className="rg-nav-mobile">
        <summary className="rg-nav-toggle" aria-controls={panelId}>
          {toggleLabel}
        </summary>
        <div className="rg-nav-panel" id={panelId}>
          <ul className="rg-nav-panel-list">
            {items.map((item) => (
              <li key={`${item.label}:${item.href}`}>
                <a href={item.href}>{item.label}</a>
                {item.children?.length ? (
                  <ul className="rg-nav-panel-children">
                    {item.children.map((child) => (
                      <li key={`${child.label}:${child.href}`}>
                        <a href={child.href}>{child.label}</a>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      </details>
    </nav>
  )
}
