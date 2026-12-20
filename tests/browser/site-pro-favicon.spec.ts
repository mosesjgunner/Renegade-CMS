import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { mediaStorage } from '@/modules/media/storage'
import { bindPresentationSite } from './support/presentation-site'

test('a saved public site favicon is shared by the home, article index and not-found views', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(480_000)
  page.setDefaultNavigationTimeout(150_000)
  if (!baseURL) throw new Error('Browser fixture requires localhost')
  // Keep the cached Payload instance usable by later specs in this worker.
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  let restore: (() => Promise<void>) | undefined
  const settings = await payload.findGlobal({
    slug: 'site-settings',
    depth: 0,
    overrideAccess: true,
  })
  try {
    const site = await payload.create({
      collection: 'sites',
      data: {
        name: 'Favicon fixture',
        slug: `favicon-${suffix}`,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
      },
      overrideAccess: true,
    })
    const key = `site-pro/favicon-${suffix}.png`
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jLRsAAAAASUVORK5CYII=',
      'base64',
    )
    await mediaStorage(loadConfig()).put(key, png, 'image/png')
    const asset = await payload.create({
      collection: 'media-assets',
      data: {
        site: site.id,
        title: 'Favicon fixture',
        storageLocation: key,
        storageProvider: 'local',
        processingState: 'ready',
        retentionMode: 'permanent',
        retentionHold: 'none',
        kind: 'image',
        mimeType: 'image/png',
        publicPolicy: 'site-identity',
      },
      overrideAccess: true,
    })
    restore = await bindPresentationSite(payload, String(site.id), baseURL)
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { favicon: asset.id },
      overrideAccess: true,
    })
    const iconSelector = `link[rel="icon"][href="/media/${asset.id}"]`
    for (const path of ['/', '/articles', `/not-found-${suffix}`]) {
      const response = await page.goto(path)
      expect(response?.status(), path).toBeLessThan(500)
      await expect(page.locator(iconSelector), path).toHaveCount(1)
    }
    const servedIcon = await page.request.get(`/media/${asset.id}`)
    expect(servedIcon.status()).toBe(200)
    expect(await servedIcon.body()).toEqual(png)
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { favicon: null },
      overrideAccess: true,
    })
    await page.goto('/')
    await expect(page.locator(iconSelector)).toHaveCount(0)
  } finally {
    await payload.updateGlobal({
      slug: 'site-settings',
      data: {
        favicon: typeof settings.favicon === 'object' ? settings.favicon?.id : settings.favicon,
      },
      overrideAccess: true,
    })
    await restore?.()
  }
})
