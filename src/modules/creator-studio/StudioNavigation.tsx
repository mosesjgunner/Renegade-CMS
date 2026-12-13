'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

/**
 * UX2-05 / UX2F-003: the studio route tree is the navigation's source of
 * truth. Every destination below is a real page route under
 * `src/app/(frontend)/studio/` — no invented routes. Order is task-based:
 * home, make something, manage it, share it, take it with you.
 */
export const studioLinks = [
  { label: 'My Studio', href: '/studio' },
  { label: 'Create', href: '/studio/create' },
  { label: 'Record', href: '/studio/record' },
  { label: 'Upload', href: '/studio/create/upload' },
  { label: 'Go Live', href: '/studio/create/live' },
  { label: 'Media Editor', href: '/studio/media-edit' },
  { label: 'Submissions', href: '/studio/submissions' },
  { label: 'External Videos', href: '/studio/external-video' },
  { label: 'Catalog Import', href: '/studio/catalog-import' },
  { label: 'Catalog Releases', href: '/studio/catalog-release' },
  { label: 'My Portfolio', href: '/studio/portfolio' },
  { label: 'Export My Data', href: '/studio/portability' },
] as const

/**
 * The current destination is the longest nav href that matches the path
 * exactly or as a path prefix. `/studio` itself only matches exactly, so
 * routes with no nav destination (a show's podcast studio at
 * `/studio/<showId>`, guest pages) mark nothing current instead of
 * falsely claiming "My Studio".
 */
export function studioCurrentHref(path: string): string | null {
  let current: string | null = null
  for (const { href } of studioLinks) {
    const matches =
      href === '/studio' ? path === href : path === href || path.startsWith(href + '/')
    if (matches && (current === null || href.length > current.length)) current = href
  }
  return current
}

export function StudioNavigation() {
  const path = usePathname()
  if (path.startsWith('/studio/guest/')) return null
  const currentHref = studioCurrentHref(path)
  return (
    <nav aria-label="Creator Studio" className="mx-auto flex max-w-5xl flex-wrap gap-2 px-4 pt-4">
      {studioLinks.map(({ label, href }) => (
        <Link
          key={href}
          href={href}
          aria-current={currentHref === href ? 'page' : undefined}
          className="rounded-md border px-4 py-2 font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 aria-[current=page]:border-current aria-[current=page]:bg-current/10"
        >
          {label}
        </Link>
      ))}
    </nav>
  )
}
