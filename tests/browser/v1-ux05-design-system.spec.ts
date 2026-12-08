import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'

test('operator confirmation is keyboard operable and returns focus after Escape and Undo', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000)
  const payload = await getPayload({ config })
  const {
    docs: [staff],
  } = await payload.find({
    collection: 'users',
    where: { email: { equals: 'river@example.test' } },
    limit: 1,
    overrideAccess: true,
  })
  expect(staff).toBeTruthy()
  const session = await createPasskeySession(
    { id: String(staff.id), email: staff.email },
    loadConfig().payloadSecret,
    async (id, expiry) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [id, staff.id, expiry],
      )
    },
  )
  await context.addCookies([
    { name: 'renegade-passkey', value: session.token, url: 'http://localhost:3110' },
  ])
  await page.setViewportSize({ width: 360, height: 780 })
  await page.goto('/admin/design-system', { waitUntil: 'domcontentloaded', timeout: 180_000 })
  await expect(page.getByRole('heading', { name: 'Design system', exact: true })).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByText('Offline. Reconnect to save your changes.')).toBeVisible()
  await expect(page.getByText(/A newer version exists/)).toBeVisible()
  const trigger = page.getByRole('button', { name: 'Try delete confirmation' })
  await trigger.focus()
  await page.keyboard.press('Enter')
  const confirm = page.getByRole('alertdialog', { name: 'Example redirect' })
  await expect(confirm).toHaveAccessibleDescription(/Visitors would stop being redirected/)
  await expect(confirm.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(confirm).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Enter')
  await confirm.getByRole('button', { name: 'Confirm example delete' }).press('Enter')
  const undo = page.getByRole('button', { name: 'Undo example delete' })
  await expect(undo).toBeVisible()
  await undo.press('Enter')
  await expect(page.getByText('Example restored.')).toBeVisible()
  await expect(trigger).toBeFocused()
})
