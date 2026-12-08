import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'

test('UX-06: live settings keep the draft through rejected and unconfirmed saves', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(120_000)
  const payload = await getPayload({ config })
  const id = randomUUID().slice(0, 8)
  const sites = await payload.find({
    collection: 'sites',
    where: { slug: { equals: 'analytics-e2e' } },
    limit: 1,
    overrideAccess: true,
  })
  const site = sites.docs[0]
  expect(site).toBeTruthy()
  const owner = await payload.create({
    collection: 'users',
    data: { email: `ux06-${id}@example.test`, role: 'owner', isGlobalOwner: true },
    overrideAccess: true,
  } as never)
  const user = owner as unknown as { id: string; email: string }
  const show = await payload.create({
    collection: 'podcast-shows',
    data: { site: site.id, title: 'UX-06 test show', slug: `ux06-${id}`, status: 'draft' },
    overrideAccess: true,
  } as never)
  const showId = String((show as unknown as { id: string }).id)
  const session = await createPasskeySession(
    { id: String(user.id), email: user.email },
    loadConfig().payloadSecret,
    async (sessionId, expiresAt) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)',
        [sessionId, user.id, expiresAt],
      )
    },
  )
  await context.addCookies([
    { name: 'renegade-passkey', value: session.token, url: baseURL ?? 'http://localhost:3110' },
  ])

  let attempts = 0
  await page.route(
    (url) => url.pathname === '/api/podcast-studio/live',
    async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      attempts++
      if (attempts === 1)
        return route.fulfill({ status: 401, json: { error: 'Authentication required.' } })
      if (attempts === 2)
        return route.fulfill({
          status: 200,
          contentType: 'text/plain',
          body: 'not a saved profile',
        })
      const response = await route.fetch()
      return route.fulfill({ response })
    },
  )

  try {
    await page.goto(`/studio/${showId}`)
    const panel = page.getByRole('region', { name: 'Live-stream settings' })
    const save = panel.getByRole('button', { name: 'Save live settings' })
    const source = panel.getByRole('textbox', { name: 'Server address (stream URL)' })
    const title = panel.getByRole('textbox', { name: 'Stream title' })

    await expect(save).toBeDisabled()
    await title.fill('Test title to preserve')
    await save.click()
    await expect(source).toBeFocused()
    await expect(source).toHaveAttribute('aria-invalid', 'true')
    await expect(panel.getByRole('link', { name: 'Server address (stream URL)' })).toBeVisible()
    expect(attempts).toBe(0)

    await source.fill('https://stream.example.test/test-mount')
    await save.click()
    await expect(panel.getByRole('link', { name: 'Sign in again (opens a new tab)' })).toBeVisible()
    await expect(title).toHaveValue('Test title to preserve')

    await save.click()
    await expect(panel.getByText('No confirmation received.', { exact: false })).toBeVisible()
    await expect(panel.locator('[data-save-state="saved"]')).toHaveCount(0)
    await expect(title).toHaveValue('Test title to preserve')
    await expect(save).toBeDisabled()

    await panel.getByRole('button', { name: 'I’ve checked; allow another attempt' }).click()
    await save.evaluate((button: HTMLButtonElement) => {
      button.click()
      button.click()
    })
    await expect(panel.locator('[data-save-state="saved"]')).toBeVisible()
    expect(attempts).toBe(3)
    await title.fill('Unsaved edit')
    await expect(panel.getByText('Unsaved changes', { exact: true })).toBeVisible()
    await expect(panel.locator('[data-save-state="saved"]')).toHaveCount(0)
  } finally {
    await payload.db.pool.query('DELETE FROM admin_sessions WHERE id = $1', [session.sessionId])
    await payload.delete({ collection: 'podcast-shows', id: showId, overrideAccess: true } as never)
    await payload.delete({ collection: 'users', id: user.id, overrideAccess: true } as never)
  }
})

test('UX-06: editing a redirect does not enable it or change query handling', async ({
  context,
  baseURL,
}) => {
  const payload = await getPayload({ config })
  const id = randomUUID().slice(0, 8)
  const sites = await payload.find({
    collection: 'sites',
    where: { slug: { equals: 'analytics-e2e' } },
    limit: 1,
    overrideAccess: true,
  })
  const site = sites.docs[0]
  expect(site).toBeTruthy()
  const owner = await payload.create({
    collection: 'users',
    data: { email: `ux06-redirect-${id}@example.test`, role: 'owner', isGlobalOwner: true },
    overrideAccess: true,
  } as never)
  const user = owner as unknown as { id: string; email: string }
  const session = await createPasskeySession(
    { id: String(user.id), email: user.email },
    loadConfig().payloadSecret,
    async (sessionId, expiresAt) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)',
        [sessionId, user.id, expiresAt],
      )
    },
  )
  await context.addCookies([
    { name: 'renegade-passkey', value: session.token, url: baseURL ?? 'http://localhost:3110' },
  ])

  let ruleId: string | undefined
  const fromPath = `/ux06-old-${id}`
  try {
    const created = await context.request.post('/api/admin/redirects', {
      data: {
        siteId: site.id,
        fromPath,
        toPath: `/ux06-target-${id}`,
        enabled: false,
        preserveQuery: false,
      },
    })
    expect(created.status()).toBe(201)
    ruleId = (await created.json()).rule.id
    const updated = await context.request.post('/api/admin/redirects', {
      data: { id: ruleId, fromPath, toPath: `/ux06-edited-${id}` },
    })
    expect(updated.ok()).toBe(true)
    await expect(updated.json()).resolves.toMatchObject({
      updated: true,
      rule: { id: ruleId, enabled: false, preserveQuery: false, toPath: `/ux06-edited-${id}` },
    })
  } finally {
    if (ruleId)
      await context.request.delete(`/api/admin/redirects?id=${encodeURIComponent(ruleId)}`)
    await payload.db.pool.query('DELETE FROM admin_sessions WHERE id = $1', [session.sessionId])
    await payload.delete({ collection: 'users', id: user.id, overrideAccess: true } as never)
  }
})
