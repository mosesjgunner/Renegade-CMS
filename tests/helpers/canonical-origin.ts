import type { Payload } from 'payload'

/**
 * Canonical-origin claim discipline for the shared browser-gate database.
 *
 * Production invariant (SiteSettings beforeValidate, unit-tested in
 * tests/unit/site-settings-multisite.test.ts): one hostname may be claimed
 * as the canonical origin of exactly ONE site, because host-based tenant
 * resolution (publicSiteForHost) matches on hostname as well as host — two
 * claimants make resolution ambiguous and the request resolves to no
 * tenant. That check is deliberate and stays.
 *
 * The browser gate, however, simulates many independent installs and
 * tenants inside ONE database against ONE server origin
 * (http://localhost:3110). Fixtures that need localhost to resolve to
 * their tenant — or that re-run the first-run wizard, whose provisioning
 * registers the new site's primary URL as a claim — must therefore first
 * RELEASE the claims earlier fixtures left on that hostname. A truly
 * fresh install starts from an empty origins map; releasing restores
 * exactly that precondition without weakening the production check.
 */

export type CanonicalOriginsMap = Record<string, string>

function hostnameOf(origin: string): string | null {
  try {
    return new URL(origin).hostname.toLowerCase()
  } catch {
    return null
  }
}

/** The map with every entry whose origin claims `hostname` removed. */
export function canonicalOriginsWithoutHost(
  map: CanonicalOriginsMap,
  hostname: string,
): CanonicalOriginsMap {
  const target = hostname.toLowerCase()
  return Object.fromEntries(
    Object.entries(map).filter(([, origin]) => hostnameOf(origin) !== target),
  )
}

async function readCanonicalOrigins(payload: Payload): Promise<CanonicalOriginsMap> {
  const settings = (await payload.findGlobal({
    slug: 'site-settings',
    overrideAccess: true,
  } as never)) as unknown as Record<string, unknown> | null
  const raw = settings?.canonicalOriginsBySite
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as CanonicalOriginsMap) : {}
}

async function writeCanonicalOrigins(
  payload: Payload,
  next: CanonicalOriginsMap,
  current: CanonicalOriginsMap,
): Promise<void> {
  if (JSON.stringify(next) === JSON.stringify(current)) return
  await payload.updateGlobal({
    slug: 'site-settings',
    data: { canonicalOriginsBySite: next },
    overrideAccess: true,
  } as never)
}

/**
 * Drop every canonical-origin claim on the hostname of `origin` (any
 * scheme or port). Wizard specs call this beside their
 * `DELETE FROM installation_state` reset: the reset re-opens the install
 * gate, and releasing restores the fresh-install origins map the wizard's
 * provisioning expects to write into.
 */
export async function releaseCanonicalOriginClaims(
  payload: Payload,
  origin: string,
): Promise<void> {
  const hostname = hostnameOf(origin)
  if (!hostname) return
  const current = await readCanonicalOrigins(payload)
  await writeCanonicalOrigins(payload, canonicalOriginsWithoutHost(current, hostname), current)
}

/**
 * Make `siteId` the sole claimant of `origin`'s hostname: release every
 * other site's claim on that hostname, then record this site's claim.
 * Fixtures that browse anonymously (or otherwise depend on host-based
 * tenant resolution reaching their tenant) call this during setup.
 */
export async function claimCanonicalOrigin(
  payload: Payload,
  siteId: string | number,
  origin: string,
): Promise<void> {
  const hostname = hostnameOf(origin)
  if (!hostname) throw new Error(`claimCanonicalOrigin: invalid origin "${origin}".`)
  const current = await readCanonicalOrigins(payload)
  const next = canonicalOriginsWithoutHost(current, hostname)
  next[String(siteId)] = origin
  await writeCanonicalOrigins(payload, next, current)
}
