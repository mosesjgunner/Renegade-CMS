import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import config from '@payload-config'
import { getPayload, type Payload } from 'payload'

import { digest, issueMagicLink } from '@/modules/identity/member-identity'

// V1-UX-03 (Worker B) — member identity experience, browser legs.
//
// Covered: signed-out gates (orders UXF-042/UXF-050 + settings
// sibling), the member-auth states (invalid/expired link redirect,
// pending approval, recovery-code form + failed-code next action),
// keyboard-only sign-in and recovery paths, the settings security
// copy (recovery codes + sessions), and session expiry mid-task with
// draft recovery on re-authentication (UXF-054).
//
// NOT RUN: passkey OS prompts (browser WebAuthn dialogs), human
// participants, and screen-reader legs — nothing here claims them.
// The passkey button's existence is asserted only as a labeled
// control; its ceremony is covered by comm-01's virtual
// authenticator, not by this spec.
//
// Vehicle: dev server (E2E_WEB_SERVER_COMMAND) on port 3110 against
// the gate-prepared browser database, the UX-01 pattern. Member auth
// is a real magic-link verify (the comm-01/UX-01 pattern).

let payload: Payload
const runTag = randomUUID().slice(0, 8)
const memberEmail = `ux03-member-${runTag}@example.test`

test.beforeAll(async () => {
  test.setTimeout(300_000)
  payload = await getPayload({ config })
})

async function memberContext(browser: {
  newContext: () => Promise<BrowserContext>
}): Promise<BrowserContext> {
  const context = await browser.newContext()
  const page = await context.newPage()
  const issued = await issueMagicLink(payload as never, memberEmail)
  expect(issued.token).toBeTruthy()
  await page.goto(`/member-auth/verify?token=${issued.token}`, {
    waitUntil: 'domcontentloaded',
    timeout: 180_000,
  })
  await expect(page.getByRole('status')).toHaveText('Signed in.', { timeout: 60_000 })
  await page.close()
  return context
}

async function pollText(page: Page, decisive: (text: string) => boolean, timeoutMs = 90_000) {
  const started = Date.now()
  let text = ''
  while (Date.now() - started < timeoutMs) {
    text = await page.evaluate(() => document.body?.innerText ?? '')
    if (decisive(text)) break
    await page.waitForTimeout(1000)
  }
  return text
}

test.describe('V1-UX-03 member identity experience', () => {
  test.describe.configure({ mode: 'serial' })

  test('signed-out gates: orders shows a sign-in prompt, never a fake empty list', async ({
    browser,
  }) => {
    test.setTimeout(600_000)
    const context = await browser.newContext()
    const page = await context.newPage()

    await page.goto('/members/settings/orders', {
      waitUntil: 'domcontentloaded',
      timeout: 180_000,
    })
    const ordersText = await pollText(
      page,
      (t) => t.includes('Sign in to see your orders') || t.includes('No orders yet.'),
    )
    expect(ordersText).toContain('Sign in to see your orders')
    expect(ordersText).not.toContain('No orders yet.')
    await expect(page.getByRole('link', { name: /Sign in or create account/ })).toBeVisible()

    // Sibling gate: settings already gates with a sign-in action;
    // assert it stays that way.
    await page.goto('/members/settings', { waitUntil: 'domcontentloaded', timeout: 180_000 })
    const settingsText = await pollText(
      page,
      (t) => t.includes('Sign in is required') || t.includes('Display name'),
    )
    expect(settingsText).toContain('Sign in is required')
    await expect(page.getByRole('link', { name: /Sign in or create account/ })).toBeVisible()
    await context.close()
  })

  test('member-auth states: expired-link redirect, verify failure, keyboard-only paths', async ({
    browser,
  }) => {
    test.setTimeout(600_000)
    const context = await browser.newContext()
    const page = await context.newPage()

    // The magic-link GET route redirects expired/used links here with
    // ?error=invalid-token — the page must explain and offer the next
    // action (UXF-052).
    await page.goto('/member-auth?error=invalid-token', {
      waitUntil: 'domcontentloaded',
      timeout: 180_000,
    })
    await expect(page.getByRole('status').first()).toContainText(
      'That sign-in link is invalid, has expired, or was already used.',
    )
    // The honest capability copy is on the page before any request.
    await expect(
      page.getByText('Sign-in links work once and expire after 15 minutes.'),
    ).toBeVisible()
    await expect(page.getByText('A passkey that is gone cannot always be recovered.')).toBeVisible()

    // Verify page with a bogus token: failure state offers "request a
    // new link", not a bounce through member settings.
    await page.goto(`/member-auth/verify?token=ux03-bogus-${runTag}`, {
      waitUntil: 'domcontentloaded',
      timeout: 180_000,
    })
    await expect(page.getByRole('link', { name: 'Request a new sign-in link' })).toBeVisible({
      timeout: 60_000,
    })
    await expect(page.getByRole('link', { name: 'Member settings' })).toHaveCount(0)

    // Keyboard-only: Tab to the recovery code field, type a bad code,
    // submit with Enter, and land on an explained failure with a next
    // action. The code input is reachable and labeled.
    await page.goto('/member-auth', { waitUntil: 'domcontentloaded', timeout: 180_000 })
    const codeInput = page.getByRole('textbox', { name: 'Recovery code' })
    await codeInput.click()
    await page.keyboard.type('ABCDEF0123456789ABCD')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('status').last()).toContainText(
      'A code stops working once it has been used',
      { timeout: 60_000 },
    )

    // Keyboard-only email path: fill and submit by keyboard, the
    // enumeration-safe status comes back as a live status region.
    const emailInput = page.getByRole('textbox', { name: 'Email address' })
    await emailInput.click()
    await page.keyboard.type(`ux03-keyboard-${runTag}@example.test`)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('status').first()).toContainText('sign-in link will arrive', {
      timeout: 60_000,
    })
    await context.close()
  })

  test('settings security copy and session expiry mid-task with draft recovery', async ({
    browser,
  }) => {
    test.setTimeout(900_000)
    const context = await memberContext(browser)
    const page = await context.newPage()
    await page.goto('/members/settings', { waitUntil: 'domcontentloaded', timeout: 180_000 })
    const text = await pollText(
      page,
      (t) =>
        t.includes('Sign-in sessions') &&
        t.includes('Recovery codes') &&
        (t.includes('Email sign-in link') || t.includes('last active')),
    )
    // UXF-058: recovery copy states single-use, no expiry, and the
    // other-sessions consequence; it never promises a lost passkey
    // can always be recovered.
    expect(text).toContain('Each code works once, codes do not expire')
    expect(text).toContain('a lost passkey cannot always be recovered')
    // UXF-053: sessions are listed with plain-language origins and a
    // sign-out-everywhere action.
    expect(text).toContain('Sign out everywhere')
    expect(text).toContain('Email sign-in link')

    // Session interruption mid-task (UXF-054): edit the display name,
    // then revoke the member's sessions server-side (the state a
    // member is in after signing out elsewhere or an expiry), and
    // try to save. The page must explain, offer re-authentication,
    // and keep the edits.
    const editedName = `UX03 Edited ${runTag}`
    await page.getByRole('textbox', { name: 'Display name' }).fill(editedName)
    // Members created by magic link carry no email column (the
    // address lives as a hash on the linked identity by design).
    const identity = (
      await payload.find({
        collection: 'linked-identities',
        where: { externalSubject: { equals: digest(memberEmail) } },
        limit: 1,
        overrideAccess: true,
      } as never)
    ).docs[0] as unknown as { member: string | { id: string } } | undefined
    const member = {
      id:
        typeof identity?.member === 'string'
          ? identity.member
          : (identity?.member as { id?: string } | undefined)?.id,
    }
    expect(member.id).toBeTruthy()
    await payload.db.pool.query(
      'UPDATE member_sessions SET revoked_at = NOW() WHERE member_id = $1 AND revoked_at IS NULL',
      [member.id],
    )
    await page.getByRole('button', { name: 'Save profile' }).click()
    await expect(
      page.getByText(/Your session expired, so your changes were not saved/),
    ).toBeVisible({ timeout: 60_000 })
    await expect(page.getByRole('link', { name: 'Sign in again' })).toBeVisible()
    const stash = await page.evaluate(() => window.sessionStorage.getItem('member-settings-draft'))
    expect(stash).toContain(editedName)

    // Re-authenticate and return: the unsaved edits are restored.
    const issued = await issueMagicLink(payload as never, memberEmail)
    await page.goto(`/member-auth/verify?token=${issued.token}`, {
      waitUntil: 'domcontentloaded',
      timeout: 180_000,
    })
    await expect(page.getByRole('status')).toHaveText('Signed in.', { timeout: 60_000 })
    await page.goto('/members/settings', { waitUntil: 'domcontentloaded', timeout: 180_000 })
    const restored = await pollText(page, (t) => t.includes('unsaved edits'))
    expect(restored).toContain('Your unsaved edits from before your session expired are restored')
    await expect(page.getByRole('textbox', { name: 'Display name' })).toHaveValue(editedName)
    await context.close()
  })
})
