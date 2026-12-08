import { expect, test, type BrowserContext } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import config from '@payload-config'
import { getPayload, type Payload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { createStaffEnrollmentToken, hashValue } from '@/modules/operations/staff-enrollment'

// V1-UX-03 (Worker A) — staff identity UX states in the browser:
//  - /login recovery mode carries the honest "no codes, no way back" text.
//  - /enroll invalid / expired / already-used invitations each render their
//    own heading and a next action (sign-in link).
//  - /enroll valid invitation shows the pre-registration recovery warning
//    and the site-scope row BEFORE the register button, and enrollment
//    completes with a CDP virtual authenticator (scripted WebAuthn — the
//    OS prompt / human legs are NOT RUN and nothing here claims them).
//  - /guided-setup signed out renders the sign-in gate (UXF-041 fix).
//  - Staff invitation privilege-change summary (Security view): runs only
//    when the fixture operator is an owner and the view is served in this
//    shell; otherwise skipped and reported, never faked.

const runTag = randomUUID().slice(0, 8)

// Dev-server vehicle: first compile of each route can take well over the
// default 30s test timeout on this VM, so every test gets a generous cap.
test.describe.configure({ timeout: 300_000 })

let payload: Payload
let ownerCookie = ''
let ownerIsOwner = false
let hostSiteId = ''
let validToken = ''
let expiredToken = ''
let usedToken = ''
const inviteeEmail = `ux03-invitee-${runTag}@example.test`

test.beforeAll(async () => {
  test.setTimeout(300_000)
  payload = await getPayload({ config })
  const runtimeConfig = loadConfig()

  const user = (
    await payload.find({
      collection: 'users',
      where: { email: { equals: 'river@example.test' } },
      limit: 1,
      overrideAccess: true,
    } as never)
  ).docs[0] as unknown as { id: string; email?: string; role?: string }
  expect(user, 'fixture seed must provide an operator user').toBeTruthy()
  ownerIsOwner = String(user.role) === 'owner'

  const session = await createPasskeySession(
    { id: String(user.id), email: String(user.email) },
    runtimeConfig.payloadSecret,
    async (sessionId, expiresAt) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [sessionId, user.id, expiresAt],
      )
    },
  )
  ownerCookie = session.token

  const hostSite = (
    await payload.find({
      collection: 'sites',
      where: { slug: { equals: 'analytics-e2e' } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
  ).docs[0] as unknown as { id: string }
  expect(hostSite, 'global-setup must provide the analytics-e2e host site').toBeTruthy()
  hostSiteId = String(hostSite.id)

  const valid = await createStaffEnrollmentToken(payload, runtimeConfig, {
    email: inviteeEmail,
    role: 'staff',
    siteId: hostSiteId,
  })
  validToken = valid.enrollmentToken

  const expired = await createStaffEnrollmentToken(payload, runtimeConfig, {
    email: `ux03-expired-${runTag}@example.test`,
    role: 'staff',
    siteId: hostSiteId,
  })
  expiredToken = expired.enrollmentToken
  const expiredRecord = (
    await payload.find({
      collection: 'identity-tokens',
      where: { tokenHash: { equals: hashValue(expiredToken, runtimeConfig.payloadSecret) } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0] as unknown as { id: string }
  await payload.update({
    collection: 'identity-tokens',
    id: expiredRecord.id,
    data: { expiresAt: new Date(Date.now() - 60_000).toISOString() } as never,
    overrideAccess: true,
  })

  const used = await createStaffEnrollmentToken(payload, runtimeConfig, {
    email: `ux03-used-${runTag}@example.test`,
    role: 'administrator',
    siteId: hostSiteId,
  })
  usedToken = used.enrollmentToken
  const usedRecord = (
    await payload.find({
      collection: 'identity-tokens',
      where: { tokenHash: { equals: hashValue(usedToken, runtimeConfig.payloadSecret) } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0] as unknown as { id: string }
  await payload.update({
    collection: 'identity-tokens',
    id: usedRecord.id,
    data: { consumedAt: new Date().toISOString() } as never,
    overrideAccess: true,
  })
})

async function anonContext(browser: {
  newContext: () => Promise<BrowserContext>
}): Promise<BrowserContext> {
  return browser.newContext()
}

test('login recovery mode states the honest no-way-back rule', async ({ browser }) => {
  const context = await anonContext(browser)
  const page = await context.newPage()
  await page.goto('/login')
  await expect(page.getByRole('heading', { name: 'Passkey Sign-in' })).toBeVisible({
    timeout: 120_000,
  })
  await page.getByRole('button', { name: 'Emergency Recovery Code' }).click()
  await expect(page.getByText(/no unused recovery code left/)).toBeVisible()
  await expect(page.getByText(/must send you a new enrollment invitation/)).toBeVisible()
  await context.close()
})

test('enroll invalid, expired and used invitations each offer a next action', async ({
  browser,
}) => {
  const context = await anonContext(browser)
  const page = await context.newPage()

  await page.goto(`/enroll?token=ux03-bogus-${runTag}`)
  await expect(page.getByRole('heading', { name: 'Invalid Invitation' })).toBeVisible({
    timeout: 120_000,
  })
  await expect(page.getByRole('link', { name: /Go to Sign In/ })).toBeVisible()

  await page.goto(`/enroll?token=${expiredToken}`)
  await expect(page.getByRole('heading', { name: 'Invitation Expired' })).toBeVisible()
  await expect(page.getByText(/request a new invitation/)).toBeVisible()

  await page.goto(`/enroll?token=${usedToken}`)
  await expect(page.getByRole('heading', { name: 'Invitation Already Used' })).toBeVisible()
  await expect(page.getByText(/sign in normally/)).toBeVisible()
  await context.close()
})

test('enroll valid invitation warns before registration and enrolls via virtual authenticator', async ({
  browser,
}) => {
  const context = await anonContext(browser)
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })

  await page.goto(`/enroll?token=${validToken}`)
  await expect(page.getByRole('heading', { name: 'Staff Passkey Enrollment' })).toBeVisible({
    timeout: 120_000,
  })
  await expect(page.getByText('Before you register — read this')).toBeVisible()
  await expect(page.getByText(/no “forgot passkey” reset/)).toBeVisible()
  await expect(page.getByText(/One site only/)).toBeVisible()
  await expect(page.getByText(inviteeEmail)).toBeVisible()

  // Keyboard-only path: the register control is a native button; tab to it
  // and activate with Enter (no pointer involved).
  await page.getByRole('button', { name: /Register Passkey/ }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Passkey registered successfully!')).toBeVisible()
  await expect(page.getByText('Save emergency recovery codes')).toBeVisible()
  await context.close()
})

test('guided-setup signed out shows the sign-in gate (UXF-041)', async ({ browser }) => {
  const context = await anonContext(browser)
  const page = await context.newPage()
  await page.goto('/guided-setup')
  await expect(page.getByRole('heading', { name: 'Guided setup' })).toBeVisible({
    timeout: 120_000,
  })
  await expect(page.getByText(/You need to sign in to use guided setup/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible()
  await context.close()
})

test('staff invitation shows a privilege summary before confirming', async ({ browser }) => {
  test.skip(!ownerIsOwner, 'fixture operator is not an owner; invite UI is owner-only')
  const context = await browser.newContext()
  await context.addCookies([
    { name: 'renegade-passkey', value: ownerCookie, url: 'http://localhost:3110' },
  ])
  const page = await context.newPage()
  await page.goto('/admin/security')
  const inviteHeading = page.getByRole('heading', { name: 'Invite staff', exact: true })
  if ((await inviteHeading.count()) === 0) {
    test.skip(true, 'Security view is not served in this shell (UX-01 dual-shell finding)')
  }
  await expect(inviteHeading).toBeVisible()
  await page.getByLabel('Staff email', { exact: true }).fill(`ux03-new-${runTag}@example.test`)
  await page.getByRole('button', { name: 'Review invitation' }).click()
  await expect(page.getByText(/You are about to invite/)).toBeVisible()
  await expect(page.getByText(/does not grant access to any other site/)).toBeVisible()
  await page.getByRole('button', { name: 'Confirm invitation' }).click()
  await expect(page.getByText(/Invitation created:/)).toBeVisible()
  await expect(page.getByLabel('Private enrollment link')).toHaveValue(/\/enroll\?token=/)
  await page.getByRole('button', { name: 'Revoke invitation' }).click()
  await expect(page.getByText(/Invitation revoked/)).toBeVisible()
  await context.close()
})
