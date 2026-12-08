import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'
import config from '@payload-config'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'

test('UX-10 refund controls separate preview, confirmation and read-only recovery', async ({
  context,
  page,
  baseURL,
}) => {
  test.setTimeout(90_000)
  const payload = await getPayload({ config })
  if (!baseURL) throw new Error('A browser origin is required.')
  const user = await payload.create({
    collection: 'users',
    data: {
      email: `refund-review-${randomUUID()}@example.test`,
      role: 'owner',
      isGlobalOwner: true,
    },
    overrideAccess: true,
  })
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
  const order = {
    id: 'fixture-order',
    orderNumber: 'UX10-012',
    state: 'paid',
    amountMinor: '5000',
    currency: 'USD',
    siteName: 'Fixture shop',
    auditEntries: [],
  }
  let mutations = 0
  let checks = 0
  await page.route('**/api/admin/commerce/dashboard', (route) =>
    route.fulfill({
      json: {
        orders: [order],
        refunds: [],
        disputes: [],
        webhookFailures: [],
        reconciliationCases: [],
        pendingActions: [],
        health: [],
        summaryScope: { sampled: false, rows: 1, totalRows: 1 },
        summary: { counts: {}, totalsMinorByCurrency: {}, oldestAgeMs: {} },
        disclaimer: 'Synthetic presentation fixture.',
      },
    }),
  )
  // Stub only the browser responses for the UX journey. Real PostgreSQL and
  // deterministic-provider behavior are covered by the commerce integration.
  await page.route('**/api/admin/commerce/refunds', async (route) => {
    const body = route.request().postDataJSON()
    if (body.action === 'preview') {
      expect(body).toMatchObject({
        amountMinor: '1250',
        orderId: order.id,
        reason: 'Synthetic browser test',
      })
      return route.fulfill({
        json: {
          reviewToken: 'browser-fixture-token',
          currency: 'USD',
          providerMode: 'deterministic-test',
          providerKey: 'deterministic-test',
          preview: {
            requestedAmountMinor: '1250',
            refundableBeforeMinor: '5000',
            remainingAfterMinor: '3750',
            outcome: 'partial',
            requiresSecondApproval: false,
          },
        },
      })
    }
    if (body.action === 'request') {
      mutations++
      expect(body.reviewToken).toBe('browser-fixture-token')
      return route.abort('failed')
    }
    expect(body.action).toBe('check')
    checks++
    return route.fulfill({ json: { refund: { id: 'fixture-refund', state: 'unknown' } } })
  })
  try {
    await page.goto('/admin/commerce')
    const panel = page.getByRole('region', { name: 'Refunds' })
    await expect(panel.getByRole('heading', { name: 'Refunds', exact: true })).toBeVisible()
    const orders = panel.getByRole('combobox', { name: 'Order', exact: true })
    await expect(orders.getByRole('option', { name: /UX10-012/ })).toHaveCount(1)
    await orders.selectOption(order.id)
    await panel.getByLabel('Refund amount (USD)').fill('12.50')
    await panel.getByLabel('Reason for the audit log').fill('Synthetic browser test')
    await panel.getByRole('button', { name: 'Preview refund' }).click()
    const dialog = page.getByRole('dialog', { name: 'Confirm refund request' })
    await expect(dialog.getByText('USD 12.50')).toBeVisible()
    await expect(dialog.getByText('USD 37.50')).toBeVisible()
    await expect(dialog.getByText('Local test processor', { exact: false })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(mutations).toBe(0)

    await panel.getByRole('button', { name: 'Preview refund' }).click()
    await dialog.getByRole('button', { name: 'Submit refund' }).click()
    await expect(panel.getByRole('alert')).toContainText('do not submit it again')
    await panel.getByRole('button', { name: 'Check this refund request' }).click()
    await expect(panel.getByRole('alert')).toContainText('Refund outcome unknown')
    expect(mutations).toBe(1)
    expect(checks).toBe(1)
  } finally {
    await payload.db.pool.query('DELETE FROM admin_sessions WHERE id = $1', [session.sessionId])
    await payload.delete({ collection: 'users', id: user.id, overrideAccess: true })
  }
})
