/* eslint-disable @typescript-eslint/no-explicit-any -- Payload documents are runtime-shaped at this read boundary. */
import { resolveSiteSettings } from '@/modules/core/site-settings'
import { publicSiteForHost } from '@/modules/public/site-scope'

/**
 * Host→show binding for the token member-feed and enclosure routes,
 * mirroring the public feed route (`[slug]/feed.xml/route.ts`): a show
 * is bound to the site the request host identifies. A host that
 * POSITIVELY identifies a site speaks only for that site; a host the
 * resolver cannot place (unknown or ambiguous on a multi-site install)
 * fails closed. Local/dev hosts (localhost, loopback, *.local, *.test)
 * carry no authority and neither bind nor block.
 *
 * The lookup considers EVERY show carrying the slug (slugs are not
 * globally unique across sites): exactly one host-bound show wins;
 * zero — or more than one still bound (e.g. two same-slug shows on a
 * dev host) — resolves to null, so callers fail closed with their
 * usual 404 shape instead of serving an arbitrary first match.
 */
export async function findHostBoundShow(
  payload: any,
  request: Request,
  slug: string,
  depth: number,
): Promise<{ show: any | null; settings: any }> {
  const settings = await resolveSiteSettings(payload, { includeTheme: false })
  const host = request.headers.get('host') ?? new URL(request.url).host
  const siteId = await publicSiteForHost(payload, host)

  const shows = await payload.find({
    collection: 'podcast-shows',
    where: { slug: { equals: slug } },
    limit: 10,
    depth,
    overrideAccess: true,
  } as never)

  const hostname = host.split(':')[0]?.toLowerCase() ?? ''
  const isLocalHost = (name: string) =>
    name === 'localhost' ||
    name === '127.0.0.1' ||
    name === '[::1]' ||
    name.endsWith('.local') ||
    name.endsWith('.test')
  const hostIsLocal = isLocalHost(hostname)
  const exactSiteIds = Object.entries(settings.canonicalOriginsBySite)
    .filter(([, origin]) => {
      try {
        const url = new URL(origin as string)
        if (isLocalHost(url.hostname.toLowerCase())) return false
        return url.host === host || url.hostname === hostname
      } catch {
        return false
      }
    })
    .map(([id]) => id)
  let canonicalHost = ''
  let canonicalIsLocal = false
  try {
    const canonicalUrl = new URL(settings.canonicalOrigin)
    canonicalHost = canonicalUrl.host
    canonicalIsLocal = isLocalHost(canonicalUrl.hostname.toLowerCase())
  } catch {
    canonicalHost = ''
  }

  const isBound = (show: any): boolean => {
    const showSiteId =
      typeof show.site === 'string' ? show.site : show.site?.id ? String(show.site.id) : undefined
    if (!showSiteId) return true // legacy install-global show: no site to bind to
    if (hostIsLocal) return true // dev host: no authority to bind or block
    if (exactSiteIds.length > 1) return false // two sites claim this host — ambiguous, fail closed
    if (exactSiteIds.length === 1) return exactSiteIds[0] === showSiteId
    if (siteId === '') return false // host cannot be placed — fail closed
    if (siteId === showSiteId) return true
    if (host === canonicalHost && !canonicalIsLocal) return false
    return true // resolver primary heuristic (local/dev hosts only)
  }

  const bound = (shows.docs as any[]).filter(isBound)
  return { show: bound.length === 1 ? bound[0] : null, settings }
}
