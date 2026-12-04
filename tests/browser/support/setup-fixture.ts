import { test as base } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

// The browser suite shares one disposable database and one loopback origin.
// Reopening the installer must also free that origin from the seed or an
// earlier journey, otherwise onboarding cannot register it for its new site.
export const test = base.extend<{ resetSetup: () => Promise<void> }>({
  resetSetup: async ({ baseURL }, provide) => {
    const payload = await getPayload({ config })
    let restore: (() => Promise<void>) | undefined
    await provide(async () => {
      if (process.env.LOCAL_E2E_TEST_MODE !== 'true' || !baseURL) {
        throw new Error('Setup fixtures require the local browser-test environment.')
      }
      const hostname = new URL(baseURL).hostname
      const settings = await payload.findGlobal({
        slug: 'site-settings',
        depth: 0,
        overrideAccess: true,
      })
      const original = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
      const updateOrigins = async (canonicalOriginsBySite: Record<string, string>) => {
        await payload.updateGlobal({
          slug: 'site-settings',
          data: { canonicalOriginsBySite },
          overrideAccess: true,
        })
      }
      restore = () => updateOrigins(original)
      const otherOrigins = Object.fromEntries(
        Object.entries(original).filter(([, value]) => new URL(value).hostname !== hostname),
      )
      await updateOrigins(otherOrigins)
      await payload.db.pool.query('DELETE FROM installation_state')
    })
    await restore?.()
  },
})
