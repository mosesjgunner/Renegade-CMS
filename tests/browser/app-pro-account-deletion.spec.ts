import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { getPayload } from 'payload'
import config from '@payload-config'
import { digest, issueMagicLink } from '@/modules/identity/member-identity'

test('APP-04A member reauthenticates and explicitly requests deletion on narrow web UI', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000)
  await page.setViewportSize({ width: 320, height: 720 })
  // Own this Payload instance: destroying the default cache poisons later browser specs.
  const payload = await getPayload({ config, key: 'app04a-account-deletion-' + randomUUID() })
  const email = 'app-delete-' + randomUUID() + '@example.test'
  try {
    const signin = async () => {
      const link = await issueMagicLink(payload as never, email, new Date(), {
        nextPath: '/members/settings/delete',
      })
      expect(link.token).toBeTruthy()
      await page.goto('/member-auth/verify?token=' + encodeURIComponent(link.token!), {
        waitUntil: 'domcontentloaded',
      })
      await expect(page.getByText('Signed in.', { exact: true })).toBeVisible({ timeout: 60_000 })
      await page.getByRole('link', { name: 'Continue' }).click()
      await expect(page).toHaveURL(/\/members\/settings\/delete$/)
    }
    await signin()
    // The real browser consent prompt is part of this mobile-size journey.
    const reject = page.getByRole('button', { name: 'Reject non-essential' })
    if (await reject.isVisible()) await reject.click({ timeout: 15_000 })
    const cookie = (await context.cookies()).find((c) => c.name === 'renegade-member')
    expect(cookie).toBeTruthy()
    const db = payload.db as unknown as {
      pool: {
        query: (q: string, params: string[]) => Promise<{ rows: Array<{ member_id: string }> }>
      }
    }
    const aged = await db.pool.query(
      "UPDATE member_sessions SET created_at=now()-interval '10 minutes' WHERE token_hash=$1 RETURNING member_id",
      [digest(cookie!.value)],
    )
    expect(aged.rows).toHaveLength(1)
    const memberId = aged.rows[0].member_id
    const confirm = page.getByRole('checkbox', { name: /I understand/ })
    const submit = page.getByRole('button', { name: 'Request deletion' })
    await expect(submit).toBeDisabled()
    await confirm.focus()
    await page.keyboard.press('Space')
    await expect(submit).toBeEnabled()
    const staleRequest = page.waitForResponse(
      (response) => response.url().endsWith('/api/member-auth/delete'),
      { timeout: 90_000 },
    )
    await submit.click({ timeout: 20_000 })
    expect((await staleRequest).status()).toBe(409)
    await expect(
      page.getByText('Sign in again to confirm your account deletion request.'),
    ).toBeVisible({ timeout: 90_000 })
    expect(
      (await payload.findByID({ collection: 'members', id: memberId, overrideAccess: true }))
        .status,
    ).toBe('active')
    await page.getByRole('link', { name: 'Sign in again' }).click()
    await expect(page).toHaveURL(/\/member-auth\?next=/)
    await signin()
    const freshCookie = (await context.cookies()).find((c) => c.name === 'renegade-member')
    expect(freshCookie).toBeTruthy()
    expect(
      (
        await db.pool.query('SELECT member_id FROM member_sessions WHERE token_hash=$1', [
          digest(freshCookie!.value),
        ])
      ).rows,
    ).toEqual([{ member_id: memberId }])
    await expect(submit).toBeDisabled()
    await page.evaluate(() => sessionStorage.setItem('member-settings-draft', 'synthetic-draft'))
    await confirm.check()
    await submit.click({ timeout: 20_000 })
    await expect(page.getByText(/Deletion requested\. Your sessions are revoked/)).toBeVisible({
      timeout: 90_000,
    })
    await expect(page.getByText(/Request receipt:/)).toBeVisible()
    expect(await page.evaluate(() => sessionStorage.getItem('member-settings-draft'))).toBeNull()
    expect((await context.cookies()).find((c) => c.name === 'renegade-member')).toBeUndefined()
    expect(
      (await payload.findByID({ collection: 'members', id: memberId, overrideAccess: true }))
        .status,
    ).toBe('deletion-pending')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  } finally {
    await payload.destroy()
  }
})
