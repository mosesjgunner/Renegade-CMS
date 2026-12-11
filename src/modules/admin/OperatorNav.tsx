'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

const links = [
  { label: 'Dashboard', href: '/admin' },
  { label: 'Posts', href: '/admin/posts' },
  { label: 'Pages', href: '/admin/pages' },
  { label: 'Media', href: '/admin/media-library' },
  { label: 'Menus', href: '/admin/navigation' },
  { label: 'Calendar', href: '/admin/calendar' },
  { label: 'Editorial Workflow', href: '/admin/workflow' },
  { label: 'Releases', href: '/admin/releases' },
  { label: 'Audience', href: '/admin/audience' },
  { label: 'Social Distribution', href: '/admin/social' },
  { label: 'Email Composer', href: '/admin/email-composer' },
  { label: 'Catalog', href: '/admin/catalog' },
  { label: 'Commerce Operations', href: '/admin/commerce' },
  { label: 'Earn Center', href: '/admin/earn' },
  { label: 'POD & Fulfillment', href: '/admin/fulfillment' },
  { label: 'AI Studio', href: '/admin/ai' },
  { label: 'Telemetry & Experiments', href: '/admin/telemetry' },
  { label: 'Operations', href: '/admin/operations' },
  { label: 'Migration', href: '/admin/migration' },
  { label: 'Guided setup', href: '/guided-setup' },
]

export function OperatorNav({ showInterviews = false }: { showInterviews?: boolean }) {
  const items = showInterviews
    ? [...links.slice(0, 4), { label: 'Interviews', href: '/admin/interviews' }, ...links.slice(4)]
    : links
  const path = usePathname()
  const current =
    items.find(({ href }) => href !== '/admin' && (path === href || path.startsWith(href + '/'))) ??
    items[0]
  return (
    <nav aria-label="Operator" className="flex flex-wrap gap-2">
      {items.map(({ label, href }) => (
        <Link
          key={href}
          href={href}
          aria-current={current.href === href ? 'page' : undefined}
          className="btn btn-secondary text-xs aria-[current=page]:border-current aria-[current=page]:bg-current/10"
        >
          {label}
        </Link>
      ))}
    </nav>
  )
}
