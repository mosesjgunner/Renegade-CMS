import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

test('SP-02: style inspector shows what will be inherited and resets the selected block', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(360_000)
  if (!baseURL) throw new Error('Presentation test requires the Playwright base URL.')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const path = `/sp02-style-${suffix}`
  const site = await payload.create({
    collection: 'sites',
    data: { name: `SP-02 Style ${suffix}`, slug: `sp02-style-${suffix}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)
  await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: `SP-02 Style ${suffix}`,
      slug: `sp02-style-pub-${suffix}`,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)
  // The seed's first user is scoped to the demo site, not this fixture.
  const user = await payload.create({
    collection: 'users',
    data: { email: `sp02-style-owner-${suffix}@renegade.test`, role: 'owner', isGlobalOwner: true },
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

  const common = { alignment: 'left', spacing: 'normal', width: 'standard', emphasis: 'normal' }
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
          id: 'sp02-variant',
          component: 'publisher.hero',
          componentVersion: 1,
          props: { ...common, title: 'Variant hero', variant: 'contained' },
          style: { breakpoints: { mobile: { background: 'muted' } } },
        },
        {
          id: 'sp02-explicit',
          component: 'publisher.hero',
          componentVersion: 1,
          props: { ...common, title: 'Explicit hero', variant: 'contained', background: 'brand' },
        },
      ],
    },
    overrideAccess: true,
  } as never)
  const restore = await bindPresentationSite(payload, String(site.id), baseURL)
  try {
    await page.goto(`/builder/${layout.id}`)
    const selected = page.getByLabel('Selected block')
    const mobile = page.getByRole('combobox', { name: 'Mobile Background', exact: true })
    const hover = page.getByRole('combobox', { name: 'Hover Background', exact: true })
    await selected.selectOption('0', { timeout: 120_000 })
    await expect(mobile.locator('option[value=""]')).toHaveText('Inherit component style')
    await expect(mobile).toHaveValue('muted')
    await expect(hover.locator('option[value=""]')).toHaveText('Inherit current screen size style')
    await page.getByRole('button', { name: 'Reset Mobile styles', exact: true }).click()
    await expect(mobile).toHaveValue('')
    await selected.selectOption('1')
    await expect(mobile.locator('option[value=""]')).toHaveText('Inherit: brand (block setting)')
    await selected.selectOption('0')
    await expect(mobile).toHaveValue('')
    await expect(mobile.locator('option[value=""]')).toHaveText('Inherit component style')
  } finally {
    await restore()
  }
})
