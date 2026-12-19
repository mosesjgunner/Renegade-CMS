import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

test('SP-02: nested canvas selection must not target an unrelated root block', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(360_000)
  if (!baseURL) throw new Error('Presentation test requires the Playwright base URL.')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const path = `/sp02-keyboard-${suffix}`
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: `SP-02 Keyboard ${suffix}`,
      slug: `sp02-keyboard-${suffix}`,
      lifecycle: 'active',
    },
    overrideAccess: true,
  } as never)
  await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: `SP-02 Keyboard ${suffix}`,
      slug: `sp02-keyboard-pub-${suffix}`,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)
  // The seed's first user is scoped to the demo site, not this fixture.
  const user = await payload.create({
    collection: 'users',
    data: {
      email: `sp02-keyboard-owner-${suffix}@renegade.test`,
      role: 'owner',
      isGlobalOwner: true,
    },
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

  const common = {
    alignment: 'left',
    spacing: 'normal',
    width: 'standard',
    background: 'canvas',
    emphasis: 'normal',
  }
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
      blocks: [
        {
          id: 'sp02-root',
          component: 'publisher.hero',
          componentVersion: 1,
          props: { ...common, title: 'Root hero kept' },
        },
        {
          id: 'sp02-container',
          component: 'publisher.section',
          componentVersion: 1,
          props: {
            ...common,
            title: 'Parent section kept',
            children: [
              {
                id: 'sp02-nested',
                component: 'publisher.rich-content',
                componentVersion: 1,
                props: { ...common, title: 'Nested target', body: 'Nested body' },
              },
            ],
          },
        },
      ],
      unknownBlocks: [],
      revision: 1,
      revisionHistory: [],
    },
    overrideAccess: true,
  } as never)
  const restore = await bindPresentationSite(payload, String(site.id), baseURL)
  try {
    await page.goto(`/builder/${layout.id}`)
    const rootSelection = page.getByLabel('Selected block')
    const deleteButton = page.getByRole('button', { name: 'Delete block', exact: true })
    await rootSelection.selectOption('0', { timeout: 120_000 })
    await expect(deleteButton).toBeEnabled()
    const consent = page.getByRole('button', { name: 'Reject non-essential', exact: true })
    if (await consent.isVisible()) await consent.click({ timeout: 6000 })
    await page
      .getByRole('navigation')
      .getByText('Outline', { exact: true })
      .click({ timeout: 8000 })
    const parent = page.locator('[data-puck-layer-tree-id="sp02-container"]')
    const nested = page.locator('[data-puck-layer-tree-id="sp02-nested"]')
    await expect(parent).toBeVisible({ timeout: 8000 })
    if (!(await nested.isVisible())) {
      const toggle = parent.locator('button[title="Expand"]').first()
      await toggle.press('Enter', { timeout: 8000 })
    }
    await nested
      .locator('button')
      .filter({ hasText: /rich content|nested target/i })
      .press('Enter', { timeout: 8000 })
    await expect(page.locator('input[id$="_text_title"]:visible')).toHaveValue('Nested target')
    await expect(deleteButton).toBeDisabled({ timeout: 3000 })
    await expect(rootSelection).toHaveValue('')
    await rootSelection.selectOption('0')
    await expect(deleteButton).toBeEnabled()
    await page.getByRole('button', { name: 'Move down', exact: true }).press('Enter')
    await expect(rootSelection.locator('option').nth(2)).toContainText('Root hero kept')
    await expect(rootSelection.locator('option').nth(1)).toContainText('Parent section kept')
  } finally {
    await restore()
  }
})
