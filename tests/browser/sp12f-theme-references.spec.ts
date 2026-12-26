import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

test('owner reviews local directory references while native packages remain selectable', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(360_000)
  if (!baseURL || new URL(baseURL).hostname !== 'localhost')
    throw Error('Isolated localhost fixture required.')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const site = await payload.create({
    collection: 'sites',
    data: { name: 'Reference browser fixture', slug: 'reference-' + suffix, lifecycle: 'active' },
    overrideAccess: true,
  } as never)
  const user = await payload.create({
    collection: 'users',
    data: { email: `reference-${suffix}@example.test`, role: 'owner', isGlobalOwner: true },
    overrideAccess: true,
  })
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
  await context.addCookies([
    { name: 'renegade-passkey', value: session.token, url: baseURL },
    { name: 'renegade-active-site', value: String(site.id), url: baseURL },
  ])
  const undo = await bindPresentationSite(payload, String(site.id), baseURL)
  let external = 0
  await page.route(
    /https?:\/\/(?:[^/]+\.)?(?:wordpress\.org|envato\.com|untrusted\.example\.test)\//,
    async (route) => {
      external++
      await route.abort()
    },
  )
  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/admin/capabilities')
    const studio = page.getByRole('region', { name: 'Starter and Theme Lifecycle' })
    await expect(studio).toBeVisible({ timeout: 120_000 })
    await expect(studio.getByLabel('Theme site')).toHaveValue(String(site.id), { timeout: 60_000 })
    await studio.getByRole('tab', { name: 'Themes & Design Tokens' }).click()
    const panel = studio.getByRole('region', { name: 'External theme references' })
    await expect(panel).toContainText('Live catalog search is disabled')
    const native = studio.getByLabel('Draft package')
    await expect(native.locator('option').filter({ hasText: 'neutral-starter@1.0.0' })).toHaveCount(
      1,
    )
    const stateBefore = await payload.db.pool.query(
      'SELECT * FROM presentation_theme_state WHERE site_id=$1',
      [site.id],
    )
    const inspect = panel.getByRole('button', { name: 'Inspect references' })
    await expect(inspect).toBeDisabled()
    await panel
      .getByLabel('Local directory JSON')
      .setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{') })
    await inspect.press('Enter')
    await expect(panel.getByRole('alert')).toContainText('Invalid directory JSON')
    await expect(native).toBeEnabled()
    await panel
      .getByLabel('Local directory JSON')
      .setInputFiles('tests/fixtures/theme-references/wordpress-directory-synthetic.json')
    await panel.getByLabel('Filter references').fill('editorial')
    await inspect.press('Enter')
    await expect(panel.getByRole('status')).toContainText('1 matching references')
    await expect(
      panel.getByRole('link', { name: 'View Synthetic editorial theme on WordPress.org' }),
    ).toHaveAttribute('href', 'https://wordpress.org/themes/synthetic-editorial/')
    await expect(panel).toContainText(
      'Rights and entitlement not verified; Renegade compatibility unknown.',
    )
    await expect(panel.getByRole('link', { name: /Synthetic shop/ })).toHaveCount(0)
    await expect(panel.getByRole('img')).toHaveCount(0)
    await expect(native).toBeEnabled()
    await panel.getByLabel('Filter references').fill('not found')
    await inspect.press('Enter')
    await expect(panel.getByText('No matching references.', { exact: false })).toBeVisible()
    expect(
      (
        await payload.db.pool.query('SELECT * FROM presentation_theme_state WHERE site_id=$1', [
          site.id,
        ])
      ).rows,
    ).toEqual(stateBefore.rows)
    expect(external).toBe(0)
  } finally {
    await undo()
  }
})
