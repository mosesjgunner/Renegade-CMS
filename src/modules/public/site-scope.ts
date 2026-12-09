import { cache } from 'react'
import type { Payload } from 'payload'
import { resolveSiteSettings } from '../core/site-settings'

/**
 * Unknown or ambiguous hosts never select the first tenant on a multi-site installation.
 */
async function resolvePublicSiteForHostUncached(
  payload: Payload,
  hostValue: string | null,
): Promise<string> {
  const host = hostValue?.toLowerCase() ?? ''
  if (!host) return ''
  const settings = await resolveSiteSettings(payload, { includeTheme: false })
  const matches = Object.entries(settings.canonicalOriginsBySite).filter(([, origin]) => {
    try {
      const u = new URL(origin)
      const uHost = u.host.toLowerCase()
      const uHostname = u.hostname.toLowerCase()
      const hostWithoutPort = host.split(':')[0]
      return (
        uHost === host ||
        uHostname === host ||
        uHostname === hostWithoutPort ||
        uHost === hostWithoutPort
      )
    } catch {
      return false
    }
  })
  if (matches.length === 1) return matches[0][0]
  if (matches.length > 1) return ''
  // PERF-04: only docs/docs.length are read here, never totalDocs, so
  // pagination:false skips the count(*) query. The installed Payload
  // find still applies `limit` when pagination is false, so the docs
  // returned are identical.
  const sites = await payload.find({
    collection: 'sites',
    where: { lifecycle: { equals: 'active' } },
    limit: 2,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  } as never)
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host)
  const hostWithoutPort = host.split(':')[0]
  let canonical = false
  try {
    const canUrl = new URL(settings.canonicalOrigin)
    canonical =
      canUrl.host.toLowerCase() === host ||
      canUrl.hostname.toLowerCase() === host ||
      canUrl.hostname.toLowerCase() === hostWithoutPort
  } catch {}
  if (process.env.LOCAL_E2E_TEST_MODE === 'true' && local) {
    const e2eSite = await payload.find({
      collection: 'sites',
      where: { slug: { equals: 'analytics-e2e' } },
      limit: 1,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    } as never)
    if (e2eSite.docs[0]) return String(e2eSite.docs[0].id)
    if (sites.docs[0]) return String(sites.docs[0].id)
  }
  if (sites.docs.length === 1 && (local || canonical)) return String(sites.docs[0].id)
  if (matches.length === 0 && (canonical || local)) {
    const otherSitesOrigins = Object.values(settings.canonicalOriginsBySite).flatMap((o) => {
      try {
        const u = new URL(o)
        return [u.host.toLowerCase(), u.hostname.toLowerCase()]
      } catch {
        return []
      }
    })
    if (!otherSitesOrigins.includes(host) && !otherSitesOrigins.includes(hostWithoutPort)) {
      // PERF-04: count-free like the finds above, but this find had no
      // explicit limit — Payload's paginated default capped it at 10
      // docs. Pinning limit:10 alongside pagination:false preserves the
      // exact docs; pagination:false alone would lift the cap to all
      // matching rows.
      const allActive = await payload.find({
        collection: 'sites',
        where: { lifecycle: { equals: 'active' } },
        limit: 10,
        pagination: false,
        depth: 0,
        overrideAccess: true,
      } as never)
      const primarySite =
        allActive.docs.find((s) => !settings.canonicalOriginsBySite[s.id]) || allActive.docs[0]
      if (primarySite) return String(primarySite.id)
    }
  }
  return ''
}

/**
 * Render-path host → site resolution, wrapped in React `cache`
 * (Perf Pass 0, lane 01): host → site resolution is re-derived by the
 * layout, page, metadata and discovery phases of a single render; the
 * memo is scoped to that one request, so tenant resolution is never
 * shared across requests. Callers without a Payload request object
 * (render path, route handlers) use exactly this behaviour.
 */
export const publicSiteForHost = cache(
  async (payload: Payload, hostValue: string | null): Promise<string> =>
    resolvePublicSiteForHostUncached(payload, hostValue),
)

/**
 * In-flight host-resolution dedupe for the access path (PERF-05,
 * mirroring the RC2-H-07 grant dedupe in operator-grants.ts).
 *
 * Payload's permissions pass (`payload.auth()`) evaluates access for
 * every registered collection concurrently, and each access evaluation
 * that resolves the host site used to re-run this resolution's queries
 * (the site-settings global read plus the sites finds — PERF-00
 * Bundle H, ~19 evaluations per request). When the caller passes its
 * Payload request object, concurrent resolutions of the same
 * (request, host) share one in-flight promise. The entry is dropped
 * the moment the resolution settles, so SEQUENTIAL calls always
 * resolve fresh: a mid-request change to the site/settings state is
 * honored by the next evaluation, and nothing is ever shared across
 * requests (the WeakMap key is the request object identity, which is
 * also the actor boundary — one request object is one actor's
 * request). Without a request object this delegates to the React
 * `cache()` render-path export above, unchanged.
 */
const publicSiteByRequest = new WeakMap<object, Map<string, Promise<string>>>()

export function publicSiteForHostInRequest(
  payload: Payload,
  hostValue: string | null,
  req?: object,
): Promise<string> {
  if (!req) return publicSiteForHost(payload, hostValue)
  const key = hostValue?.toLowerCase() ?? ''
  let perRequest = publicSiteByRequest.get(req)
  if (!perRequest) {
    perRequest = new Map()
    publicSiteByRequest.set(req, perRequest)
  }
  const inFlight = perRequest.get(key)
  if (inFlight) return inFlight
  const pending = resolvePublicSiteForHostUncached(payload, hostValue)
  perRequest.set(key, pending)
  const evict = () => {
    if (perRequest.get(key) === pending) perRequest.delete(key)
  }
  pending.then(evict, evict)
  return pending
}

/** Compare the browser origin with configured public origins, not the HTTP proxy upstream URL. */
export async function samePublicOrigin(payload: Payload, request: Request, requireOrigin = false) {
  const origin = request.headers.get('origin')
  if (!origin) return !requireOrigin
  const site = await publicSiteForHost(payload, request.headers.get('host'))
  if (!site) return false
  const settings = await resolveSiteSettings(payload, { includeTheme: false })
  const expected = settings.canonicalOriginsBySite[site] ?? settings.canonicalOrigin
  try {
    return new URL(origin).origin === new URL(expected).origin
  } catch {
    return false
  }
}
