import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'
import catalog from '@/modules/presentation/tabler-icon-catalog.json'

test('Puck selects licensed local icons by keyboard and publishes accessible inline shapes', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(360_000)
  if (!baseURL || new URL(baseURL).hostname !== 'localhost')
    throw Error('Isolated localhost fixture required.')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const path = `/site-pro-icons-${suffix}`
  const site = await payload.create({
    collection: 'sites',
    data: { name: 'Icon fixture', slug: `icon-${suffix}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)
  await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: 'Icon fixture',
      slug: `icon-pub-${suffix}`,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)
  const user = await payload.create({
    collection: 'users',
    data: { email: `icon-${suffix}@renegade.test`, role: 'owner', isGlobalOwner: true },
    depth: 0,
    overrideAccess: true,
  })
  const session = await createPasskeySession(
    { id: String(user.id), email: String(user.email) },
    loadConfig().payloadSecret,
    async (sessionId, expiresAt) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [sessionId, user.id, expiresAt],
      )
    },
  )
  await context.addCookies([{ name: 'renegade-passkey', value: session.token, url: baseURL }])
  const layout = await payload.create({
    collection: 'page-layouts',
    data: {
      site: site.id,
      path,
      themeId: 'neutral-starter',
      surface: 'page',
      slot: 'main',
      layoutVersion: 1,
      status: 'draft',
      visibility: 'public',
      unknownBlocks: [],
      revision: 1,
      revisionHistory: [],
      blocks: [
        {
          id: 'icon-semantic',
          component: 'publisher.icon',
          componentVersion: 1,
          props: {
            title: 'Store',
            icon: 'shield',
            size: 'medium',
            iconLabel: 'Storefront',
            alignment: 'left',
            spacing: 'normal',
          },
        },
        {
          id: 'icon-decorative',
          component: 'publisher.icon',
          componentVersion: 1,
          props: {
            title: 'Decorative',
            icon: 'tabler-book',
            size: 'small',
            alignment: 'left',
            spacing: 'normal',
          },
        },
      ],
    },
    overrideAccess: true,
  } as never)
  const undo = await bindPresentationSite(payload, String(site.id), baseURL)
  const anonymous = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } })
  let external = 0
  await anonymous.route(
    /https?:\/\/(?:api\.iconify\.design|cdn\.jsdelivr\.net|tabler\.io|unpkg\.com)\//,
    (route) => {
      external++
      return route.abort()
    },
  )
  try {
    expect((await anonymous.request.get(path)).status()).toBe(404)
    await page.goto(`/builder/${layout.id}`)
    await expect(page.getByText('Renegade visual editor')).toBeVisible({ timeout: 60_000 })
    await page.getByLabel('Selected block').selectOption('0')
    const chooser = page.locator('select[aria-label="Icon"]:visible').first()
    await expect(chooser).toBeVisible({ timeout: 30_000 })
    // Native select supports keyboard navigation through the fixed catalog.
    await chooser.focus()
    await chooser.press('End')
    await expect(chooser).toHaveValue('tabler-settings')
    await chooser.press('Home')
    await chooser.press('End')
    await chooser.press('ArrowUp')
    await expect(chooser).toHaveValue('tabler-chart-bar')
    await chooser.selectOption('tabler-building-store')
    await expect(page.getByRole('link', { name: 'MIT license', exact: true }).first()).toBeVisible()
    const license = await page.request.get('/icons/licenses/tabler-MIT.txt')
    expect(license.status()).toBe(200)
    expect(await license.text()).toContain('Copyright (c) 2020-2026 Paweł Kuna')
    await page.getByRole('button', { name: 'Save Draft', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible({
      timeout: 30_000,
    })
    await page.getByRole('button', { name: 'Publish Live', exact: true }).click()
    await page.getByRole('button', { name: 'Confirm publish', exact: true }).click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Published successfully' }),
    ).toBeVisible({ timeout: 30_000 })
    const reader = await anonymous.newPage()
    expect((await reader.goto(path))?.status()).toBe(200)
    const semantic = reader.getByRole('img', { name: 'Storefront' })
    await expect(semantic).toBeVisible()
    expect(
      await semantic.locator('path').evaluateAll((paths) => paths.map((p) => p.getAttribute('d'))),
    ).toEqual(catalog['tabler-building-store'].paths)
    const decorative = reader
      .locator('svg.rg-icon[aria-hidden="true"]')
      .filter({ has: reader.locator(`path[d="${catalog['tabler-book'].paths[0]}"]`) })
    await expect(decorative).toHaveCount(1)
    expect(external).toBe(0)
  } finally {
    await anonymous.close()
    await undo()
  }
})
