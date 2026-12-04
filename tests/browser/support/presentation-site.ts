import type { Payload } from 'payload'

/**
 * The production browser server has one loopback origin. These serial tests
 * create isolated sites, so bind that origin to the fixture for the journey
 * instead of letting localhost route to a previously seeded or installed site.
 */
export async function bindPresentationSite(
  payload: Payload,
  siteId: string,
  baseURL: string,
): Promise<() => Promise<void>> {
  if (process.env.LOCAL_E2E_TEST_MODE !== 'true') {
    throw new Error('Presentation fixtures require the local browser-test environment.')
  }
  const origin = new URL(baseURL)
  const settings = await payload.findGlobal({
    slug: 'site-settings',
    depth: 0,
    overrideAccess: true,
  })
  const original = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
  const otherOrigins = Object.fromEntries(
    Object.entries(original).filter(([id, value]) => {
      if (id === siteId) return false
      try {
        return new URL(value).hostname !== origin.hostname
      } catch {
        return true
      }
    }),
  )
  const update = async (canonicalOriginsBySite: Record<string, string>) => {
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite },
      overrideAccess: true,
    })
  }
  await update({ ...otherOrigins, [siteId]: origin.origin })
  return () => update(original)
}
