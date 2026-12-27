import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

test('map connection saves unverified scoped display key and disconnects without a provider call', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(360_000)
  if (
    !baseURL ||
    new URL(baseURL).hostname !== 'localhost' ||
    process.env.LOCAL_E2E_TEST_MODE !== 'true'
  )
    throw new Error('Local fixture required.')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const createSite = async (name: string) =>
    payload.create({
      collection: 'sites',
      data: {
        name,
        slug: name.toLowerCase().replaceAll(' ', '-'),
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
      },
      overrideAccess: true,
    })
  const adminSite = await createSite('Map admin ' + suffix)
  const target = await createSite('Map target ' + suffix)
  const restore = await bindPresentationSite(payload, String(adminSite.id), baseURL)
  const original = await payload.findGlobal({
    slug: 'site-settings',
    depth: 0,
    overrideAccess: true,
  })
  const mapOrigin = 'https://maps-' + suffix + '.example.test'
  const originalOrigins = (original.canonicalOriginsBySite ?? {}) as Record<string, string>
  await payload.updateGlobal({
    slug: 'site-settings',
    data: { canonicalOriginsBySite: { ...originalOrigins, [target.id]: mapOrigin } },
    overrideAccess: true,
  })
  const owner = await payload.create({
    collection: 'users',
    data: { email: 'map-' + suffix + '@example.test', role: 'owner', isGlobalOwner: true },
    overrideAccess: true,
  })
  const session = await createPasskeySession(
    { id: String(owner.id), email: owner.email },
    loadConfig().payloadSecret,
    async (id, expiry) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [id, owner.id, expiry],
      )
    },
  )
  await context.addCookies([{ name: 'renegade-passkey', value: session.token, url: baseURL }])
  let providerRequests = 0
  await context.route(
    'https://{www.google.com,mybusinessbusinessinformation.googleapis.com}/**',
    async (route) => {
      providerRequests++
      await route.abort()
    },
  )
  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/connections', { waitUntil: 'domcontentloaded', timeout: 180_000 })
    const reject = page.getByRole('button', { name: 'Reject non-essential' })
    if (await reject.isVisible()) await reject.click()
    const panel = page.getByRole('region', { name: 'Location provider connections' })
    await panel
      .getByLabel('Site for location provider')
      .selectOption(String(target.id), { timeout: 120_000 })
    await expect(panel.getByText('Public site origin: ' + mapOrigin)).toBeVisible({
      timeout: 60_000,
    })
    await expect(panel.getByText(/NOT VERIFIED/)).toBeVisible()
    const key = 'AIza' + 'x'.repeat(35)
    const input = panel.getByLabel('Restricted public-display key')
    await input.fill(key)
    await expect(panel.getByRole('button', { name: 'Save map configuration' })).toBeDisabled()
    await panel.getByRole('checkbox').check()
    await panel.getByRole('button', { name: 'Save map configuration' }).click()
    await expect(panel.getByRole('status')).toContainText('Saved; not verified.')
    await expect(input).toHaveValue('')
    expect(providerRequests).toBe(0)
    const row = (
      await payload.db.pool.query(
        "SELECT credential_envelope,status,verification_source FROM extension_runtime_connections WHERE site_id=$1 AND provider_key='location.google-embed'",
        [target.id],
      )
    ).rows[0]
    expect(row).toMatchObject({ status: 'unconfigured', verification_source: null })
    expect(JSON.stringify(row)).not.toContain(key)
    await panel.getByRole('button', { name: 'Disconnect map', exact: true }).click()
    await panel.getByRole('button', { name: 'Keep map connection' }).click()
    await expect(panel.getByText('Google Maps: configured, not verified')).toBeVisible()
    await panel.getByRole('button', { name: 'Disconnect map', exact: true }).click()
    await panel.getByRole('button', { name: 'Confirm disconnect map' }).click()
    await expect(panel.getByRole('status')).toContainText('Map disconnected.')
    expect(providerRequests).toBe(0)
    expect(
      (
        await payload.db.pool.query(
          "SELECT credential_envelope,status FROM extension_runtime_connections WHERE site_id=$1 AND provider_key='location.google-embed'",
          [target.id],
        )
      ).rows[0],
    ).toEqual({ credential_envelope: null, status: 'disconnected' })
  } finally {
    await restore()
  }
})
