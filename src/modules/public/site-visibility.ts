import { cache } from 'react'
import type { Payload } from 'payload'

import { resolveOperatorGrantContext } from '../operations/operator-grants'

/**
 * Site-level visibility policy (UXI-06). Three states, stored on the
 * site record (`sites.visibility`):
 *
 * - `public` — everyone can read the site (the historical behavior and
 *   the default for every existing site).
 * - `coming-soon` — anonymous visitors get the designed holding page
 *   (site name + a plain note) and NO site content; signed-in users
 *   with an operator grant on the site can still preview it.
 * - `private` — same holding page for anonymous visitors, plus a
 *   sign-in link; authorized preview works the same way.
 *
 * Enforcement is at the server render boundary: the public page routes
 * (`src/app/(frontend)/page.tsx` and `[...path]/page.tsx`) call
 * `resolvePublicSiteAccess` before loading any site content, so a
 * non-public site never reaches the content queries for anonymous
 * visitors. `noindex` is not the mechanism.
 */
export type SiteVisibility = 'public' | 'coming-soon' | 'private'

export const SITE_VISIBILITIES: readonly SiteVisibility[] = ['public', 'coming-soon', 'private']

export function normalizeSiteVisibility(value: unknown): SiteVisibility {
  return value === 'coming-soon' || value === 'private' ? value : 'public'
}

async function getSiteVisibilityUncached(
  payload: Payload,
  siteId: string,
): Promise<{ visibility: SiteVisibility; siteName: string }> {
  const site = (await payload
    .findByID({ collection: 'sites', id: siteId, depth: 0, overrideAccess: true })
    .catch(() => null)) as { name?: unknown; visibility?: unknown } | null
  return {
    visibility: normalizeSiteVisibility(site?.visibility),
    siteName: typeof site?.name === 'string' && site.name.trim() ? site.name : 'This site',
  }
}

/**
 * Per-request dedupe for the site visibility read (PERF-06, following
 * the `site-scope.ts` / `site-settings.ts` pattern). The metadata and
 * page phases of one request each read the site record to gate
 * rendering; the read is actor-independent (a public site row, read
 * with overrideAccess exactly as before), keyed on the scalar
 * (siteId). React `cache` scopes the memo to one request render, so a
 * visibility change is honored by the next request, by construction.
 */
export const getSiteVisibility = cache(
  async (
    payload: Payload,
    siteId: string,
  ): Promise<{ visibility: SiteVisibility; siteName: string }> =>
    getSiteVisibilityUncached(payload, siteId),
)

/**
 * Whether the request behind `headers` belongs to a signed-in user who
 * may operate (and therefore preview) this site. Staff authentication
 * alone is not enough: the user needs an operator grant covering the
 * site (a global owner qualifies).
 */
export async function isAuthorizedSiteViewer(
  payload: Payload,
  headers: Headers,
  siteId: string,
): Promise<boolean> {
  try {
    const { user } = await payload.auth({ headers })
    if (!user) return false
    const grant = await resolveOperatorGrantContext(payload, user)
    if (!grant.authorized) return false
    return grant.isGlobalOwner || grant.authorizedSiteIds.includes(siteId)
  } catch {
    return false
  }
}

export type PublicSiteAccess =
  | { allowed: true; visibility: SiteVisibility; siteName: string }
  | { allowed: false; visibility: Exclude<SiteVisibility, 'public'>; siteName: string }

/**
 * The single gate the public routes consult before rendering site
 * content. Public sites always pass; non-public sites pass only for
 * authorized previewers.
 */
async function resolvePublicSiteAccessUncached(
  payload: Payload,
  input: { siteId: string; headers: Headers },
): Promise<PublicSiteAccess> {
  const { visibility, siteName } = await getSiteVisibility(payload, input.siteId)
  if (visibility === 'public') return { allowed: true, visibility, siteName }
  const authorized = await isAuthorizedSiteViewer(payload, input.headers, input.siteId)
  return authorized
    ? { allowed: true, visibility, siteName }
    : { allowed: false, visibility, siteName }
}

/**
 * Per-request dedupe for the site-access gate (PERF-06). This result
 * embeds an authorization decision for non-public sites, so the keying
 * discipline is the whole correctness argument (plan §9:
 * authorization work may be deduped only within one request for one
 * actor):
 *
 * - The cache key is (payload, siteId, headers) where `headers` is
 *   the request's own Headers object. React `cache` keys object
 *   arguments by identity, so two different actors — two different
 *   Headers objects — can NEVER share an entry. Callers holding the
 *   identical headers object (the metadata and page phases of one
 *   request, when they pass the object they resolved once) share
 *   exactly one evaluation; callers holding distinct wrapper objects
 *   for the same request simply evaluate again, exactly as before —
 *   identity keying can under-share, never over-share. This is the
 *   same identity discipline as PERF-05's WeakMap keyed on the
 *   request object.
 * - The memo is scoped to one request render by React `cache`:
 *   nothing is shared across requests, so a grant revocation or a
 *   visibility change is honored by the next request, and callers
 *   without a request store resolve fresh exactly as before.
 */
const resolvePublicSiteAccessCached = cache(
  async (payload: Payload, siteId: string, headers: Headers): Promise<PublicSiteAccess> =>
    resolvePublicSiteAccessUncached(payload, { siteId, headers }),
)

export async function resolvePublicSiteAccess(
  payload: Payload,
  input: { siteId: string; headers: Headers },
): Promise<PublicSiteAccess> {
  return resolvePublicSiteAccessCached(payload, input.siteId, input.headers)
}
