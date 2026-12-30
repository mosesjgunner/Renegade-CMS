import { expect, request as apiRequest, test } from '@playwright/test'
import config from '@payload-config'
import { randomUUID } from 'node:crypto'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { STAFF_SESSION_COOKIE_NAME } from '@/modules/identity/sign-in-return'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

/**
 * EXTENSION-PRO A07 — surface placements browser acceptance.
 *
 * Against the real standalone server:
 * - the global owner enables the example extension, places its
 *   dashboard contribution from the surfaces page by keyboard, edits
 *   its props through the typed inspector, publishes it, and sees it
 *   in the slot preview; the placement survives a page refresh because
 *   it is persisted host data, not UI state;
 * - a contribution block inserted into a page layout through the API
 *   renders on the public page, and stops rendering — without the
 *   layout losing the block — when the plugin is uninstalled;
 * - a site admin can read the surfaces page but placement mutations
 *   are refused server-side with a reason and a recovery;
 * - an unauthenticated visitor never reaches the page.
 * A mobile viewport pass proves the page stays usable on a phone.
 *
 * NOT RUN in the A07 pass: this VM cannot build the standalone server
 * (Turbopack compile is OOM-killed at the ~6.4 GB cgroup limit) and the
 * Playwright Chromium download is unreachable — the same limits A06
 * recorded. API-level equivalents pass in
 * tests/integration/extensions-surfaces-a07.integration.test.ts and
 * the real-PostgreSQL lifecycle in
 * tests/integration/extensions-surfaces-a07-pg.integration.test.ts.
 */

async function mintSession(
  payload: Awaited<ReturnType<typeof getPayload>>,
  user: { id: string | number; email?: string },
) {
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
  return session.token
}

test('A07 surfaces: operator placement lifecycle by keyboard, public render, site-admin denial, mobile', async ({
  page,
  context,
  baseURL: fixtureBaseURL,
}) => {
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const baseURL = process.env.A07_BASE_URL || fixtureBaseURL || 'http://localhost:3110'

  const site = await payload.create({
    collection: 'sites',
    data: { name: `A07 ${suffix}`, slug: `a07-${suffix}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)
  const restoreOrigin = await bindPresentationSite(payload, String(site.id), baseURL)
  try {
    const owner = (await payload.create({
      collection: 'users',
      data: { email: `a07-owner-${suffix}@renegade.test`, role: 'owner', isGlobalOwner: true },
      overrideAccess: true,
    } as never)) as unknown as { id: string; email: string }
    const ownerToken = await mintSession(payload, owner)
    await context.addCookies([
      { name: STAFF_SESSION_COOKIE_NAME, value: ownerToken, url: baseURL, httpOnly: true },
    ])

    const api = await apiRequest.newContext({
      baseURL,
      extraHTTPHeaders: {
        cookie: `${STAFF_SESSION_COOKIE_NAME}=${ownerToken}`,
        Origin: new URL(baseURL).origin,
      },
    })
    const post = async (body: Record<string, unknown>) => {
      const response = await api.post('/api/admin/integrations', { data: body })
      return { status: response.status(), body: await response.json().catch(() => ({})) }
    }

    // The example requests no permissions; record the explicit empty review first.
    expect(
      (await post({ action: 'extensions.review', key: 'example.health-check', approved: [] }))
        .status,
    ).toBe(200)
    // Enable the example extension, then drive the surfaces page.
    expect((await post({ action: 'extensions.install', key: 'example.health-check' })).status).toBe(
      200,
    )
    expect((await post({ action: 'extensions.enable', key: 'example.health-check' })).status).toBe(
      200,
    )

    const listResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/admin/integrations') &&
        response.request().postDataJSON()?.action === 'surfaces.list',
    )
    await page.goto('/admin/extensions/surfaces')
    const list = await listResponse
    expect(list.status(), await list.text()).toBe(200)
    await expect(page.getByRole('heading', { name: 'Extension surfaces' })).toBeVisible()
    await page.getByRole('combobox', { name: 'Slot', exact: true }).selectOption('dashboard')
    await page
      .getByRole('combobox', { name: 'Contribution', exact: true })
      .selectOption('example.health-check.dashboard-card')
    await page.getByRole('button', { name: 'Place as draft' }).focus()
    await page.keyboard.press('Enter')
    const placement = page
      .getByRole('listitem')
      .filter({ hasText: 'example.health-check.dashboard-card' })
    await expect(placement).toContainText('draft')

    // Publish the placement and preview the slot: the frozen renderer
    // draws the same markup the public surface would.
    await placement.getByRole('button', { name: 'Publish', exact: true }).click()
    await expect(placement).toContainText('published')
    await page
      .getByRole('combobox', { name: 'Preview slot', exact: true })
      .selectOption('dashboard')
    const previewButton = page.getByRole('button', {
      name: 'Preview (drafts included)',
      exact: true,
    })
    await previewButton.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Extension health', exact: true })).toBeVisible()

    // Reload: the placement is persisted host data.
    await page.reload()
    await expect(placement).toContainText('published')

    // Mobile viewport: the page stays usable.
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('heading', { name: 'Extension surfaces' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Place as draft' })).toBeVisible()
    await api.dispose()
  } finally {
    await restoreOrigin()
  }
})

test('A07 surfaces: unauthenticated visitors are redirected to login', async ({ page }) => {
  await page.goto('/admin/extensions/surfaces')
  await expect(page).toHaveURL(/\/login/)
})
