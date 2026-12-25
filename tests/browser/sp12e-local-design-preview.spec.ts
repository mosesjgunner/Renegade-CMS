import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

test('local Figma file preview maps into native builder without saving or publishing', async ({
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
    data: { name: 'Designer local fixture', slug: `designer-${suffix}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)
  await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: 'Designer local fixture',
      slug: `design-pub-${suffix}`,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)
  const user = await payload.create({
    collection: 'users',
    data: { email: `design-${suffix}@renegade.test`, role: 'owner', isGlobalOwner: true },
    overrideAccess: true,
  })
  const session = await createPasskeySession(
    { id: String(user.id), email: user.email },
    loadConfig().payloadSecret,
    async (id, expiresAt) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [id, user.id, expiresAt],
      )
    },
  )
  await context.addCookies([{ name: 'renegade-passkey', value: session.token, url: baseURL }])
  const layout = await payload.create({
    collection: 'page-layouts',
    data: {
      site: site.id,
      path: `/design-${suffix}`,
      themeId: 'neutral-starter',
      surface: 'page',
      slot: 'main',
      status: 'draft',
      layoutVersion: 1,
      blocks: [],
      unknownBlocks: [],
      revision: 1,
      revisionHistory: [],
    },
    overrideAccess: true,
  } as never)
  const undo = await bindPresentationSite(payload, String(site.id), baseURL)
  let remote = 0
  await page.route(/https?:\/\/(?:api\.figma\.com|www\.figma\.com)\//, async (route) => {
    remote++
    await route.abort()
  })
  try {
    await page.goto(`/builder/${layout.id}`)
    await expect(page.getByText('Renegade visual editor')).toBeVisible({ timeout: 60_000 })
    await page.getByText('Designer handoff (local Figma JSON)', { exact: true }).click()
    await page
      .getByLabel('Local Figma JSON file')
      .setInputFiles('tests/fixtures/designer-handoff/figma-synthetic.json')
    await page.getByLabel('Frame node ID (from the JSON)').fill('1:0')
    await page.getByRole('button', { name: 'Preview design', exact: true }).click()
    const result = page.getByRole('region', { name: 'Design mapping result' })
    await expect(result.getByRole('status')).toContainText('14 source layers reviewed', {
      timeout: 60_000,
    })
    await expect(result.getByRole('status')).toContainText('No changes saved')
    const native = result.locator('[aria-label="Native layout preview"]')
    await expect(native.getByRole('heading', { name: 'Make your site yours' })).toBeVisible()
    await expect(native.getByText('Build once and publish your own content.')).toBeVisible()
    await expect(native.getByText('Private design note')).toHaveCount(0)
    await expect(native.getByText('alert(1)')).toHaveCount(0)
    await result.getByLabel('Preview device').selectOption('desktop')
    await expect(native.getByRole('heading', { name: 'Make your site yours' })).toBeVisible()
    const stored = await payload.findByID({
      collection: 'page-layouts',
      id: layout.id,
      overrideAccess: true,
    })
    expect(stored.revision).toBe(1)
    expect(stored.blocks).toEqual([])
    expect(stored.status).toBe('draft')
    expect(remote).toBe(0)
  } finally {
    await undo()
  }
})
