import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

test('owner can save and disconnect an unverified stock key within Connections Center', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(240_000)
  if (!baseURL || new URL(baseURL).hostname !== 'localhost')
    throw new Error('This fixture requires the isolated localhost harness.')
  const payload = await getPayload({ config })
  const title = `Stock fixture ${randomUUID().slice(0, 8)}`
  const site = await payload.create({
    collection: 'sites',
    data: { name: title, slug: title.toLowerCase().replaceAll(' ', '-'), lifecycle: 'active' },
    overrideAccess: true,
  } as never)
  const user = await payload.create({
    collection: 'users',
    data: { email: `${site.id}@stock.example.test`, role: 'owner', isGlobalOwner: true },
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
    await page.goto('/connections', { waitUntil: 'domcontentloaded', timeout: 180_000 })
    const consent = page.getByRole('button', { name: 'Reject non-essential' })
    if (await consent.isVisible()) await consent.click()
    const panel = page.getByRole('region', { name: 'Stock media connections' })
    await expect(async () => {
      const select = panel.getByLabel('Site', { exact: true })
      if (!(await select.isVisible()))
        await panel
          .getByRole('button', { name: 'Manage stock connections' })
          .click({ timeout: 5000 })
      await expect(select).toBeVisible({ timeout: 2000 })
    }).toPass({ timeout: 60_000 })
    await panel.getByLabel('Site', { exact: true }).selectOption(String(site.id))
    await expect(panel.getByText('Pexels: Not connected')).toBeVisible({ timeout: 60_000 })
    await expect(panel.getByText('Stock search is not enabled', { exact: false })).toBeVisible()
    const key = 'fixture-browser-never-real-api-key'
    const input = panel.getByLabel('Your provider API key')
    await input.fill(key)
    await panel.getByRole('button', { name: 'Save key (not verified)' }).click()
    await expect(
      panel.getByText('Key saved. Provider verification is not yet available.'),
    ).toBeVisible()
    await expect(input).toHaveValue('')
    const row = (
      await payload.db.pool.query(
        'SELECT credential_envelope,status FROM extension_runtime_connections WHERE site_id=$1 AND provider_key=$2',
        [site.id, 'stock.pexels'],
      )
    ).rows[0]
    expect(row.status).toBe('unconfigured')
    expect(JSON.stringify(row)).not.toContain(key)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(async () => {
      const select = panel.getByLabel('Site', { exact: true })
      if (!(await select.isVisible()))
        await panel
          .getByRole('button', { name: 'Manage stock connections' })
          .click({ timeout: 5000 })
      await expect(select).toBeVisible({ timeout: 2000 })
    }).toPass({ timeout: 60_000 })
    await panel.getByLabel('Site', { exact: true }).selectOption(String(site.id))
    await expect(
      panel.getByText('Pexels: Saved; not available for search (not verified)'),
    ).toBeVisible()
    await panel.getByRole('button', { name: 'Disconnect Pexels' }).click()
    await panel.getByRole('button', { name: 'Keep connection' }).click()
    await expect(
      panel.getByText('Pexels: Saved; not available for search (not verified)'),
    ).toBeVisible()
    await panel.getByRole('button', { name: 'Disconnect Pexels' }).click()
    await panel.getByRole('button', { name: 'Confirm disconnect' }).click()
    await expect(panel.getByText('Disconnected locally.')).toBeVisible()
    await expect(panel.getByText('Pexels: Not connected')).toBeVisible()
    const after = (
      await payload.db.pool.query(
        'SELECT credential_envelope,credential_ref,status FROM extension_runtime_connections WHERE site_id=$1 AND provider_key=$2',
        [site.id, 'stock.pexels'],
      )
    ).rows[0]
    expect(after).toEqual({
      credential_envelope: null,
      credential_ref: null,
      status: 'disconnected',
    })
  } finally {
    await restore()
  }
})
