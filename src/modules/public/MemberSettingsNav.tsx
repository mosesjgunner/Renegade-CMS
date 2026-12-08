'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

const links = [
  { label: 'Settings', href: '/members/settings' },
  { label: 'Orders', href: '/members/settings/orders' },
]

export function MemberSettingsNav() {
  const path = usePathname()
  const current =
    links.find(
      ({ href }) => href !== '/members/settings' && (path === href || path.startsWith(href + '/')),
    ) ?? links[0]
  return (
    <nav aria-label="Member settings" className="mx-auto flex max-w-xl flex-wrap gap-2 px-6 pt-8">
      {links.map(({ label, href }) => (
        <Link
          key={href}
          href={href}
          aria-current={current.href === href ? 'page' : undefined}
          className="rounded-md border px-4 py-2 font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 aria-[current=page]:border-current aria-[current=page]:bg-current/10"
        >
          {label}
        </Link>
      ))}
    </nav>
  )
}
