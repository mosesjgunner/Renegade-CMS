import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

test('stock picker defaults off and searches only after an explicit user action (fixture HTTP reply)', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(240_000)
  if (!baseURL || new URL(baseURL).hostname !== 'localhost')
    throw Error('Isolated localhost fixture required.')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const site = await payload.create({
    collection: 'sites',
    data: { name: `Stock picker ${suffix}`, slug: `stock-picker-${suffix}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)
  const user = await payload.create({
    collection: 'users',
    data: { email: `stock-picker-${suffix}@renegade.test`, role: 'owner', isGlobalOwner: true },
    depth: 0,
    overrideAccess: true,
  })
  const restore = await bindPresentationSite(payload, String(site.id), baseURL)
  try {
    const session = await createPasskeySession(
      { id: String(user.id), email: user.email },
      loadConfig().payloadSecret,
      async (id, expiry) => {
        await payload.db.pool.query(
          'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
          [id, user.id, expiry],
        )
      },
    )
    await context.addCookies([{ name: 'renegade-passkey', value: session.token, url: baseURL }])
    await page.goto('/graphics-studio', { waitUntil: 'domcontentloaded' })
    await page.getByTestId('graphics-site-id').fill(String(site.id))
    const picker = page.getByTestId('media-picker')
    await picker.getByRole('button', { name: 'Stock media', exact: true }).click()
    await expect(picker.getByRole('alert')).toContainText('Stock-media search is unavailable')
    await picker.getByRole('button', { name: 'Library', exact: true }).click()
    const id = randomUUID()
    let searches = 0
    let external = 0
    await page.route(/https:\/\/(?:[^/]+\.)?(?:pexels|pixabay)\.com\//, async (route) => {
      external++
      await route.abort()
    })
    await page.route('**/api/media/stock-library**', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          json: { connections: [{ id, providerKey: 'stock.pexels', label: 'Pexels' }] },
        })
        return
      }
      searches++
      expect(route.request().postDataJSON()).toEqual({
        siteId: String(site.id),
        connectionId: id,
        provider: 'pexels',
        kind: 'image',
        query: 'mountains',
      })
      await route.fulfill({
        json: {
          cached: false,
          results: [
            {
              providerId: '123',
              provider: 'pexels',
              kind: 'image',
              title: 'Fixture mountain',
              creator: 'Fixture artist',
              sourcePageUrl: 'https://www.pexels.com/photo/fixture-123/',
            },
          ],
        },
      })
    })
    await picker.getByRole('button', { name: 'Stock media', exact: true }).click()
    const panel = picker.getByTestId('stock-media-panel')
    await expect(panel.getByLabel('Stock provider')).toHaveValue(id)
    expect(searches).toBe(0)
    await panel.getByLabel('Search stock media').fill('mountains')
    expect(searches).toBe(0)
    await panel.getByRole('button', { name: 'Search stock media' }).click()
    await expect(panel.getByText('Fixture mountain — Fixture artist')).toBeVisible()
    await expect(panel.getByRole('status')).toContainText('Import is not available yet')
    await expect(panel.locator('img')).toHaveCount(0)
    expect(searches).toBe(1)
    expect(external).toBe(0)
  } finally {
    await restore()
  }
})
