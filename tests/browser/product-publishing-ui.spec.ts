import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import { getPayload } from 'payload'
import config from '@payload-config'
import { test } from './support/setup-fixture'
import { ensureBootstrap } from '@/modules/operations/installation'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'

test('owner can find publishing actions and saved history after ordinary setup', async ({
  page,
  context,
  resetSetup,
  baseURL,
  playwright,
}) => {
  test.setTimeout(90_000)
  if (!baseURL) throw new Error('The browser base URL is required.')
  const payload = await getPayload({ config })
  await resetSetup()
  const warnings: string[] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => warnings.push(String(args[0] ?? ''))
  let status
  try {
    status = await ensureBootstrap(payload, loadConfig())
  } finally {
    console.warn = originalWarn
  }
  expect(status.state).toBe('incomplete')
  const token = warnings.map((line) => line.match(/: ([A-Za-z0-9_-]+)$/)?.[1]).find(Boolean)
  expect(token).toHaveLength(43)

  const client = await context.newCDPSession(page)
  await client.send('WebAuthn.enable')
  await client.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/setup')
  await page.getByLabel('Bootstrap token').fill(token!)
  await page.getByLabel('Owner email').fill('product-ui-owner@example.test')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByLabel('Site or publication name').fill('Product UI Test')
  await page.getByLabel('Site slug').fill('product-ui-test')
  await page.getByLabel('Primary URL').fill('http://localhost:3110')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Enroll passkey & create site' }).click()
  // Same post-enrollment heading assertion as the three sibling wizard
  // specs, which all carry an explicit 20-25s budget for it; this one
  // was left at the 5s default.
  await expect(page.getByRole('heading', { name: 'Your site is ready to shape.' })).toBeVisible({
    timeout: 20_000,
  })

  const site = (
    await payload.find({
      collection: 'sites',
      where: { slug: { equals: 'product-ui-test' } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0]
  expect(site?.id).toBeTruthy()
  const draft = (
    await payload.find({
      collection: 'content',
      where: { site: { equals: site.id }, slug: { equals: 'welcome-draft' } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0]
  expect(draft?.id).toBeTruthy()
  const draftLink = page
    .getByRole('link', { name: 'Your first draft', exact: true })
    .and(page.locator(`a[href="/admin/collections/content/${draft.id}"]`))
  const draftRow = page.getByRole('listitem').filter({ has: draftLink })

  await page.goto('/admin/posts')
  await expect(page.getByRole('heading', { name: 'Posts', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Create Post' })).toBeVisible()
  await expect(draftLink).toBeVisible()
  await draftRow.getByRole('link', { name: 'History' }).click()
  await expect(page.getByRole('heading', { name: 'Saved revisions' })).toBeVisible()
  await expect(page.getByText('Revision 1', { exact: true })).toBeVisible()
  await expect(page.getByText('A private starter draft.', { exact: false })).toBeVisible()
  await page.goto('/admin/posts')
  await page.getByRole('link', { name: 'Create Post' }).click()
  await expect(page.getByRole('link', { name: 'All posts', exact: true })).toBeVisible()

  await page.goto('/admin/pages')
  await expect(page.getByRole('heading', { name: 'Pages', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Create Page' }).click()
  await expect(page.getByRole('link', { name: 'All pages', exact: true })).toBeVisible()

  await page.goto('/admin/posts')
  await draftLink.click()
  const editor = page.locator('[contenteditable="true"]').first()
  await expect(editor).toBeVisible()
  for (const phrase of ['First saved change for history.', 'Second saved change for history.']) {
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await editor.pressSequentially(phrase)
    await expect(editor).toContainText(phrase)
    const saved = page.waitForResponse(
      (response) =>
        response.url().includes('/api/content/') && response.request().method() === 'PATCH',
    )
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    expect((await saved).status()).toBe(200)
    await page.reload()
    await expect(editor).toContainText(phrase)
  }
  await page.goto('/admin/posts')
  await draftRow.getByRole('link', { name: 'History' }).click()
  await expect(page.getByText('Second saved change for history.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Restore revision 2' })).toBeVisible()
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Restore revision 2' }).click()
  await expect(
    page.getByText('Revision 2 was restored as a new saved revision.', { exact: false }),
  ).toBeVisible()
  const restored = page.getByRole('listitem').filter({
    has: page.getByText('Revision 4', { exact: true }),
  })
  await expect(restored).toContainText('restored')
  await expect(restored).toContainText('First saved change for history.')
  await expect(restored).not.toContainText('Second saved change for history.')

  const submitted = await page.request.post('/api/admin/workflow/actions', {
    data: { articleId: draft.id, action: 'submit', role: 'author' },
  })
  expect(submitted.status(), await submitted.text()).toBe(200)

  // Approval is a separate editorial decision, not a raw status update.
  const peer = await payload.create({
    collection: 'users',
    data: {
      email: `product-ui-reviewer-${randomUUID()}@example.test`,
      role: 'owner',
      isGlobalOwner: true,
    },
    depth: 0,
    overrideAccess: true,
  })
  try {
    const session = await createPasskeySession(
      { id: String(peer.id), email: peer.email },
      loadConfig().payloadSecret,
      async (sessionId, expiresAt) => {
        await payload.db.pool.query(
          'INSERT INTO admin_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)',
          [sessionId, peer.id, expiresAt],
        )
      },
    )
    const review = await playwright.request.newContext({
      baseURL,
      storageState: {
        cookies: [
          {
            name: 'renegade-passkey',
            value: session.token,
            domain: new URL(baseURL).hostname,
            path: '/',
            expires: -1,
            httpOnly: true,
            secure: false,
            sameSite: 'Lax',
          },
        ],
        origins: [],
      },
    })
    try {
      const approved = await review.post('/api/admin/workflow/actions', {
        data: { articleId: draft.id, action: 'approve', role: 'publisher' },
      })
      expect(approved.status(), await approved.text()).toBe(200)
    } finally {
      await review.dispose()
    }
  } finally {
    await payload.db.pool.query('DELETE FROM admin_sessions WHERE user_id = $1', [peer.id])
    await payload.delete({ collection: 'users', id: peer.id, overrideAccess: true })
  }
  await page.goto('/admin/posts?status=approved')
  await expect(draftLink).toBeVisible()
  await draftRow.getByText('Schedule', { exact: true }).click()
  await page.getByLabel('Local date and time').fill('2030-01-01T12:00')
  const scheduled = page.waitForResponse(
    (response) =>
      response.url().includes('/api/admin/calendar/schedule') &&
      response.request().method() === 'POST',
  )
  const reloaded = page.waitForEvent('load')
  await page.getByRole('button', { name: 'Confirm schedule' }).click()
  expect((await scheduled).status()).toBe(200)
  await reloaded
  await page.goto('/admin/posts?status=scheduled')
  await expect(draftLink).toBeVisible()
  await page.screenshot({ path: 'test-results/product-publishing-desktop.png', fullPage: true })

  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/admin/posts')
  await expect(page.getByRole('heading', { name: 'Posts', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Create Post' })).toBeVisible()
  await page.screenshot({ path: 'test-results/product-publishing-mobile.png', fullPage: true })

  const denied = await page.request.get('/api/admin/workflow/revisions?contentId=missing')
  expect(denied.status()).toBe(403)
  expect(errors).toEqual([])
})
