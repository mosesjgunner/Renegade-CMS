'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useRef } from 'react'

import { isActiveMenuItem, type PublicMenuItem, type PublicNavigation } from './navigation'

function MenuLink({
  item,
  nested = false,
  mobile = false,
  onNavigate,
}: {
  item: PublicMenuItem
  nested?: boolean
  mobile?: boolean
  onNavigate?: () => void
}) {
  const path = usePathname()
  const active = isActiveMenuItem(item, path ?? '/')
  const external = !item.href.startsWith('/')
  const className = `rounded px-3 py-2 text-sm ${active ? 'font-bold text-red-700 dark:text-red-300 underline underline-offset-4' : 'text-stone-700 hover:text-red-700 dark:text-stone-200'} ${mobile || nested ? 'block [overflow-wrap:anywhere]' : 'inline-block [overflow-wrap:anywhere]'}`
  return external ? (
    <a href={item.href} className={className} target="_blank" rel="noreferrer">
      {item.label}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  ) : (
    <Link
      href={item.href}
      onNavigate={onNavigate}
      aria-current={active ? (path === item.href ? 'page' : 'location') : undefined}
      className={className}
    >
      {item.label}
    </Link>
  )
}

function Menu({
  items,
  mobile = false,
  onNavigate,
}: {
  items: PublicMenuItem[]
  mobile?: boolean
  onNavigate?: () => void
}) {
  return (
    <ul className={mobile ? 'space-y-1' : 'flex flex-wrap items-center gap-1'}>
      {items.map((item) => (
        <li key={`${item.label}:${item.href}`} className={mobile ? '' : 'relative group'}>
          <MenuLink item={item} mobile={mobile} onNavigate={onNavigate} />
          {item.children.length ? (
            <ul
              className={
                mobile
                  ? 'ml-4 border-l pl-2'
                  : 'absolute right-0 hidden w-48 rounded border bg-white p-1 shadow group-focus-within:block group-hover:block dark:bg-stone-900'
              }
            >
              {item.children.map((child) => (
                <li key={`${child.label}:${child.href}`}>
                  <MenuLink item={child} nested onNavigate={onNavigate} />
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

export function PublicNavigationBar({
  siteName,
  logoUrl,
  navigation,
}: {
  siteName: string
  logoUrl?: string | null
  navigation: PublicNavigation
}) {
  const disclosure = useRef<HTMLDetailsElement>(null)
  const summary = useRef<HTMLElement>(null)

  function closeMobileNavigation() {
    if (!disclosure.current?.open) return
    disclosure.current.open = false
    summary.current?.focus()
  }

  return (
    <header className="relative z-50 border-b border-stone-200 bg-white/95 backdrop-blur dark:border-stone-800 dark:bg-stone-950/95">
      <div className="mx-auto grid min-h-16 max-w-7xl grid-cols-1 items-center gap-x-4 px-4 py-2 sm:px-6 lg:grid-cols-[minmax(12rem,1fr)_minmax(0,3fr)] lg:gap-y-1">
        <Link
          href="/"
          className="flex min-w-0 w-fit items-center gap-2 font-bold tracking-tight text-stone-950 dark:text-white"
        >
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={logoUrl}
              alt=""
              aria-hidden="true"
              className="h-8 w-auto max-w-16 shrink-0 object-contain sm:max-w-[140px]"
            />
          ) : null}
          <span className="min-w-0 [overflow-wrap:anywhere]">{siteName}</span>
        </Link>
        <nav aria-label="Primary navigation" className="hidden lg:block">
          <Menu items={navigation.primary} />
        </nav>
        {navigation.secondary.length ? (
          <nav aria-label="Secondary navigation" className="col-start-2 hidden lg:block">
            <Menu items={navigation.secondary} />
          </nav>
        ) : null}
        <details
          ref={disclosure}
          className="lg:hidden"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && disclosure.current?.open) {
              event.preventDefault()
              closeMobileNavigation()
            }
          }}
        >
          <summary
            ref={summary}
            className="ml-auto min-h-11 w-fit cursor-pointer content-center rounded border px-3 py-2 text-sm"
            aria-controls="mobile-navigation"
          >
            Menu
          </summary>
          <nav id="mobile-navigation" aria-label="Mobile navigation" className="mt-2 border-t py-2">
            <Menu
              items={[...navigation.primary, ...navigation.secondary]}
              mobile
              onNavigate={closeMobileNavigation}
            />
          </nav>
        </details>
      </div>
    </header>
  )
}
