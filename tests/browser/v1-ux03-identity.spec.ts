import { randomUUID } from 'node:crypto'

import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { createStaffEnrollmentToken, hashValue } from '@/modules/operations/staff-enrollment'

import {
  currentMember,
  issueMagicLink,
  issueMemberRecoveryCodes,
} from '@/modules/identity/member-identity'

test('member recovery is discoverable, uses a code once, and does not grant staff access', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000)
  const payload = await getPayload({ config })
  const email = `ux03-${randomUUID()}@example.test`
  const issued = await issueMagicLink(payload as never, email)
  expect(issued.token).toBeTruthy()
  await page.goto(`/member-auth/verify?token=${encodeURIComponent(issued.token!)}`)
  await expect(page.getByRole('status')).toHaveText('Signed in.')
  const original = (await context.cookies()).find((cookie) => cookie.name === 'renegade-member')
  const id = await currentMember(payload as never, original?.value, undefined, {
    touchSession: false,
  })
  expect(id).toBeTruthy()
  const { recoveryCodes } = await issueMemberRecoveryCodes(payload as never, id!)
  await context.clearCookies()

  async function submit(code: string) {
    await page.goto('/member-auth')
    const help = page.getByText('Can’t use your passkey?', { exact: true })
    await help.focus()
    await page.keyboard.press('Enter')
    await page.getByLabel('Member recovery code', { exact: true }).fill(code)
    await page.getByRole('button', { name: 'Sign in with a member recovery code' }).press('Enter')
  }

  await submit(recoveryCodes[0])
  await expect(page).toHaveURL(/\/members\/settings/)
  const cookies = await context.cookies()
  expect(cookies.some(({ name, httpOnly }) => name === 'renegade-member' && httpOnly)).toBe(true)
  expect(cookies.some(({ name }) => name === 'renegade-passkey')).toBe(false)
  expect(
    await currentMember(payload as never, original?.value, undefined, { touchSession: false }),
  ).toBeNull()

  await context.clearCookies()
  await submit(recoveryCodes[0])
  await expect(page.getByRole('status')).toContainText('That code could not be used')
  await expect(page.getByLabel('Member recovery code', { exact: true })).toHaveValue('')
  expect((await context.cookies()).some(({ name }) => name === 'renegade-member')).toBe(false)
})

test('staff enrollment gives a safe next step when the invitation cannot be used', async ({
  page,
}) => {
  await page.goto('/enroll')
  await expect(page.getByRole('heading', { name: 'Invalid Invitation' })).toBeFocused()
  await expect(page.getByRole('link', { name: /go to sign in/i })).toHaveAttribute('href', '/login')
})

test('real invitation enrollment clears the link and replay offers staff sign-in', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000)
  const payload = await getPayload({ config })
  const runtime = loadConfig()
  const site = await payload.find({
    collection: 'sites',
    where: { slug: { equals: 'analytics-e2e' } },
    limit: 1,
  })
  expect(site.docs).toHaveLength(1)
  const email = `ux03-staff-${randomUUID()}@example.test`
  const invite = await createStaffEnrollmentToken(payload, runtime, {
    email,
    siteId: site.docs[0].id,
  })
  const auth = await context.newCDPSession(page)
  await auth.send('WebAuthn.enable')
  await auth.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })

  const link = new URL(invite.enrollmentUrl)
  const cleanLink = '/enroll'
  await page.goto(link.pathname + link.hash)
  await expect(page.getByRole('heading', { name: 'Staff Passkey Enrollment' })).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`${cleanLink}$`))
  const enroll = page.getByRole('button', { name: /register hardware passkey/i })
  await enroll.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Save emergency recovery codes' })).toBeVisible()

  // Legacy links still work, but are removed from the active history entry.
  await page.goto(`/enroll?token=${encodeURIComponent(invite.enrollmentToken)}`)
  await expect(page.getByRole('heading', { name: 'Invitation Already Used' })).toBeFocused()
  await expect(page).toHaveURL(new RegExp(`${cleanLink}$`))
  await expect(page.getByRole('main')).not.toContainText(email)

  const expired = await createStaffEnrollmentToken(payload, runtime, {
    email: `ux03-expired-${randomUUID()}@example.test`,
    siteId: site.docs[0].id,
  })
  await payload.db.pool.query(
    "UPDATE identity_tokens SET expires_at = now() - interval '1 hour' WHERE token_hash = $1",
    [hashValue(expired.enrollmentToken, runtime.payloadSecret)],
  )
  await page.goto('/login')
  await page.goto(`/enroll#token=${encodeURIComponent(expired.enrollmentToken)}`)
  await expect(page.getByRole('heading', { name: 'Invitation Expired' })).toBeFocused()
  await expect(page.getByRole('main')).toContainText('new private link')
})
