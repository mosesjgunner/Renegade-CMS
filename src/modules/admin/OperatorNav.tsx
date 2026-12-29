'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

export type OperatorNavLink = { label: string; href: string }
export type OperatorNavGroup = { label: string; links: OperatorNavLink[] }

const interviewsLink: OperatorNavLink = { label: 'Interviews', href: '/admin/interviews' }

/**
 * Task-oriented operator navigation (UX2F-001). Group labels are
 * validated against what the links actually are: Catalog is the
 * products catalog (Commerce), AI Studio sits with Media & Creator,
 * and there is no Community link in the operator shell, so no empty
 * Community group is rendered. Every href, label and conditional
 * visibility rule is preserved from the previous flat list — only the
 * grouping and the current-marker logic changed.
 *
 * CI-FIX-319: the Menus / Guided setup group is labelled "Setup", not
 * "Site". A group landmark named "Site" collides with the "Site"
 * form control labelled on operator pages (e.g. the AI Studio site
 * picker): two elements answering to the same accessible name is an
 * a11y defect and broke the AI proposal browser journey with a
 * strict-mode locator violation. "Setup" names what both links do
 * (guided setup, and menus as site structure setup) without
 * colliding with any form control on the shell's pages.
 */
const NAV_GROUPS: OperatorNavGroup[] = [
  {
    label: 'Publishing',
    links: [
      { label: 'Dashboard', href: '/admin' },
      { label: 'Posts', href: '/admin/posts' },
      { label: 'Pages', href: '/admin/pages' },
      { label: 'Editorial Workflow', href: '/admin/workflow' },
      { label: 'Releases', href: '/admin/releases' },
      { label: 'Calendar', href: '/admin/calendar' },
    ],
  },
  {
    label: 'Setup',
    links: [
      { label: 'Menus', href: '/admin/navigation' },
      { label: 'Guided setup', href: '/guided-setup' },
    ],
  },
  {
    label: 'Media & Creator',
    links: [
      { label: 'Media', href: '/admin/media-library' },
      { label: 'AI Studio', href: '/admin/ai' },
    ],
  },
  {
    label: 'Audience & Distribution',
    links: [
      { label: 'Audience', href: '/admin/audience' },
      { label: 'Social Distribution', href: '/admin/social' },
      { label: 'Email Composer', href: '/admin/email-composer' },
    ],
  },
  {
    label: 'Commerce',
    links: [
      { label: 'Catalog', href: '/admin/catalog' },
      { label: 'Commerce Operations', href: '/admin/commerce' },
      { label: 'Earn Center', href: '/admin/earn' },
      { label: 'POD & Fulfillment', href: '/admin/fulfillment' },
    ],
  },
  {
    label: 'Operations',
    links: [
      { label: 'Telemetry & Experiments', href: '/admin/telemetry' },
      { label: 'Operations', href: '/admin/operations' },
      { label: 'Extension Center', href: '/admin/extensions' },
      { label: 'Migration', href: '/admin/migration' },
    ],
  },
]

/** The nav groups for a given Interviews visibility. */
export function operatorNavGroups(
  showInterviews: boolean,
  showAppBuilder = false,
): OperatorNavGroup[] {
  if (!showInterviews && !showAppBuilder) return NAV_GROUPS
  return NAV_GROUPS.map((group) => {
    if (group.label === 'Setup' && showAppBuilder)
      return {
        ...group,
        links: [...group.links, { label: 'App Builder', href: '/admin/app-builder' }],
      }
    if (group.label !== 'Media & Creator' || !showInterviews) return group
    // Interviews keeps its historical position: immediately after Media.
    const [media, ...rest] = group.links
    return { ...group, links: [media, interviewsLink, ...rest] }
  })
}

/** The flat link list for a given Interviews visibility, in group order. */
export function operatorNavItems(
  showInterviews: boolean,
  showAppBuilder = false,
): OperatorNavLink[] {
  return operatorNavGroups(showInterviews, showAppBuilder).flatMap((group) => group.links)
}

/**
 * Truthful current-location resolution (UX2F-001): a non-dashboard
 * link is current on an exact or nested match; Dashboard is current
 * ONLY on the dashboard route itself. Any other route returns
 * undefined — no link claims to be current.
 */
export function operatorNavCurrentHref(
  pathname: string | null,
  items: OperatorNavLink[],
): string | undefined {
  if (!pathname) return undefined
  const nested = items.find(
    ({ href }) => href !== '/admin' && (pathname === href || pathname.startsWith(href + '/')),
  )
  if (nested) return nested.href
  return pathname === '/admin' ? '/admin' : undefined
}

export function OperatorNav({
  showInterviews = false,
  showAppBuilder = false,
}: {
  showInterviews?: boolean
  showAppBuilder?: boolean
}) {
  const path = usePathname()
  const groups = operatorNavGroups(showInterviews, showAppBuilder)
  const currentHref = operatorNavCurrentHref(path, operatorNavItems(showInterviews, showAppBuilder))
  return (
    <nav aria-label="Operator" className="flex flex-wrap items-start gap-x-5 gap-y-3">
      {groups.map((group) => (
        <div key={group.label} role="group" aria-label={group.label} className="space-y-1">
          <p className="text-[11px] font-semibold tracking-wide text-stone-500 uppercase dark:text-stone-400">
            {group.label}
          </p>
          <div className="flex flex-wrap gap-2">
            {group.links.map(({ label, href }) => (
              <Link
                key={href}
                href={href}
                aria-current={currentHref === href ? 'page' : undefined}
                className="btn btn-secondary text-xs aria-[current=page]:border-current aria-[current=page]:bg-current/10"
              >
                {label}
              </Link>
            ))}
          </div>
        </div>
      ))}
    </nav>
  )
}
