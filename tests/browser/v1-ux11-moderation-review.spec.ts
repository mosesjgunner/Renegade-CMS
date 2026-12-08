import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'
import config from '@payload-config'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'

test('UX-11 previews a site-wide moderation consequence and never applies it on Escape', async ({
  context,
  page,
  baseURL,
}) => {
  test.setTimeout(90_000)
  const payload = await getPayload({ config })
  const user = (await payload.find({ collection: 'users', limit: 1, overrideAccess: true })).docs[0]
  if (!user?.email || !baseURL) throw new Error('The seeded staff fixture is required.')
  const session = await createPasskeySession(
    { id: String(user.id), email: user.email },
    loadConfig().payloadSecret,
    async (sessionId, expiresAt) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [sessionId, user.id, expiresAt],
      )
    },
  )
  await context.addCookies([{ name: 'renegade-passkey', value: session.token, url: baseURL }])
  let applied = 0
  // Synthetic UI responses; the database integration separately exercises
  // the engine, closed-case lock, authorization fixture and audit.
  await page.route('**/api/community/moderation-sites', (route) =>
    route.fulfill({
      json: { siteId: 'fixture-site', siteName: 'Fixture publication', standingEnforced: false },
    }),
  )
  await page.route(/\/api\/community\/reports\?/, (route) =>
    route.fulfill({
      json: {
        reports: applied
          ? []
          : [
              {
                id: 'report',
                parentCaseId: 'case',
                targetId: 'opaque-item-reference',
                targetType: 'comment',
                reason: 'Synthetic report',
                createdAt: '2026-12-08T12:00:00Z',
                evidence: {
                  title: 'Public example',
                  excerpt: 'Only a public excerpt.',
                  withheld: false,
                },
              },
            ],
      },
    }),
  )
  await page.route(/\/api\/community\/moderation(?:\?.*)?$/, async (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({ json: { actions: [], auditLog: [], auditValid: null } })
    expect(route.request().postDataJSON()).toMatchObject({
      siteId: 'fixture-site',
      caseId: 'case',
      action: 'ban_member',
      scope: 'site_global',
      scopeId: null,
      reviewed: true,
      reason: 'Documented synthetic facts',
    })
    applied++
    return route.fulfill({
      json: { success: true, actionId: 'new-action', action: 'ban_member', scope: 'site_global' },
    })
  })
  await page.goto('/admin/moderation')
  await expect(
    page.getByText('Site-joining requirement: preview only.', { exact: false }),
  ).toBeVisible()
  await page.getByRole('button', { name: /Public example/ }).click()
  await expect(page.getByText('Only a public excerpt.')).toBeVisible()
  await expect(page.getByText('opaque-item-reference')).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Action', exact: true }).selectOption('ban_member')
  await page.getByRole('textbox', { name: 'Audit reason' }).fill('Documented synthetic facts')
  await page.getByRole('button', { name: 'Review decision' }).click()
  const modal = page.getByRole('dialog', { name: 'Confirm moderation decision' })
  await expect(modal.getByText('Affected member on this site')).toBeVisible()
  await expect(modal.getByText('Fixture publication', { exact: true })).toBeVisible()
  await expect(modal.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  expect(applied).toBe(0)
  await page.getByRole('button', { name: 'Review decision' }).click()
  await modal.getByRole('button', { name: 'Apply decision' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'This case is closed.' })).toBeVisible()
  await expect(page.getByText('No open reports for this site.')).toBeVisible()
  expect(applied).toBe(1)
})
