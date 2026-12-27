import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

test('SP12K theme palette reroll previews native style without saving or activating', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(240_000)
  page.setDefaultTimeout(30_000)
  if (!baseURL || new URL(baseURL).hostname !== 'localhost')
    throw Error('Isolated localhost fixture required.')
  // Own this Payload instance: destroying the default cache poisons later browser specs.
  const payload = await getPayload({ config, key: 'sp12k-theme-style-' + randomUUID() })
  const suffix = randomUUID().slice(0, 8)
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: 'Design style browser fixture',
      slug: 'design-style-' + suffix,
      lifecycle: 'active',
    },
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
    console.log('SP12K THEME OPEN')
    await page.goto('/admin/capabilities')
    const studio = page.getByRole('region', { name: 'Starter and Theme Lifecycle' })
    await expect(studio).toBeVisible({ timeout: 120_000 })
    await expect(studio.getByLabel('Theme site')).toHaveValue(String(site.id), { timeout: 60_000 })
    await studio.getByRole('tab', { name: 'Themes & Design Tokens' }).click()
    await studio.getByText('Suggest a color and font style', { exact: true }).click()
    const styles = studio
      .locator('details')
      .filter({ has: page.getByText('Suggest a color and font style', { exact: true }) })
      .first()
    const tokenInput = studio.getByLabel('Design token overrides')
    const before = await tokenInput.inputValue()
    const stateBefore = await payload.db.pool.query(
      'SELECT * FROM presentation_theme_state WHERE site_id=$1',
      [site.id],
    )
    await styles.getByLabel('Theme style').selectOption('professional')
    await styles.getByRole('button', { name: 'Preview style', exact: true }).click()
    await expect(styles.getByRole('heading', { name: 'Your own website, your way.' })).toBeVisible()
    await expect(tokenInput).toHaveValue(before)
    await styles.getByRole('button', { name: 'Try another style' }).click()
    await expect(styles.getByLabel('Theme style')).toHaveValue('natural')
    await styles.getByRole('button', { name: 'Discard style preview' }).click()
    await expect(tokenInput).toHaveValue(before)
    await styles.getByLabel('Theme style').selectOption('professional')
    await styles.getByRole('button', { name: 'Preview style', exact: true }).click()
    await styles.getByRole('button', { name: 'Use style in theme draft' }).click()
    const selected = JSON.parse(await tokenInput.inputValue())
    expect(selected['color.accent']).toBe('#1e40af')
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
    await payload.destroy()
  }
})
