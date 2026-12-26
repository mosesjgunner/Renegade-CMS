import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { loadConfig } from '@/modules/core/config'
import { bindPresentationSite } from './support/presentation-site'

test('owner imports a local REST snapshot as drafts and deliberately publishes its public article', async ({
  page,
  context,
  baseURL,
  browser,
}) => {
  test.setTimeout(360_000)
  if (!baseURL || new URL(baseURL).hostname !== 'localhost')
    throw new Error('Local fixture required.')
  const payload = await getPayload({ config })
  const user = await payload.create({
    collection: 'users',
    data: {
      email: 'rest-browser-' + randomUUID() + '@example.test',
      role: 'owner',
      isGlobalOwner: true,
    },
    overrideAccess: true,
  })
  const session = await createPasskeySession(
    { id: String(user.id), email: user.email },
    loadConfig().payloadSecret,
    async (id, expiry) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [id, user.id, expiry],
      )
    },
  )
  await context.addCookies([{ name: 'renegade-passkey', value: session.token, url: baseURL }])
  let external = 0
  await page.route(
    'https://{squarespace.example.test,squarespace.com,assets.example.test}/**',
    async (route) => {
      external++
      await route.abort()
    },
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/admin/migration')
  await page
    .getByLabel('WordPress WXR XML or REST snapshot JSON file')
    .setInputFiles('tests/fixtures/squarespace-wxr/snapshot.json')
  const [preflight] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        new URL(r.url()).pathname === '/api/migration/legacy/preflight',
    ),
    page.getByRole('button', { name: /dry-run preflight/i }).press('Enter'),
  ])
  expect(preflight.ok(), await preflight.text()).toBe(true)
  expect(await preflight.text()).not.toMatch(
    /PRIVATE_SOURCE_SECRET|PRIVATE_BODY_SECRET|PROTECTED_SOURCE_SECRET|PRIVATE_AUTHOR_EMAIL|PRIVATE_COMMENT_EMAIL/,
  )
  const review = page.getByRole('button', { name: 'Review import into an isolated site' })
  await expect(review).toBeVisible({ timeout: 120_000 })
  await expect(page.getByText('Squarespace public article').first()).toBeVisible()
  await expect(page.getByText(/protection-unknown records excluded/).first()).toBeVisible()
  await review.click()
  const dialog = page.getByRole('alertdialog')
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        new URL(r.url()).pathname === '/api/migration/legacy/execute',
    ),
    dialog.getByRole('button', { name: /import/i }).click(),
  ])
  expect(response.ok(), await response.text()).toBe(true)
  const report = await response.json()
  expect(report.stage).toBe('imported')
  const unbind = await bindPresentationSite(payload, report.siteId, baseURL)
  const anonymous = await browser.newContext()
  await anonymous.route(
    'https://{squarespace.example.test,squarespace.com,assets.example.test}/**',
    async (route) => {
      external++
      await route.abort()
    },
  )
  try {
    const visitor = await anonymous.newPage()
    expect((await visitor.goto(baseURL + '/articles/squarespace-article'))?.status()).toBe(404)
    expect((await visitor.goto(baseURL + '/squarespace-page'))?.status()).toBe(404)
    const verification = await page.request.post(
      baseURL + '/api/migration/legacy/verify/' + report.runId,
    )
    expect(verification.ok(), await verification.text()).toBe(true)
    const verified = await verification.json()
    expect(verified.stage).toBe('verified')
    const activation = await page.request.post(
      baseURL + '/api/migration/legacy/activate/' + report.runId,
    )
    expect(activation.ok(), await activation.text()).toBe(true)
    expect((await visitor.goto(baseURL + '/articles/squarespace-article'))?.status()).toBe(200)
    await expect(
      visitor
        .getByRole('main', { name: 'Squarespace public article' })
        .getByRole('paragraph')
        .filter({ hasText: 'Public story.' }),
    ).toBeVisible()
    expect((await visitor.goto(baseURL + '/old/squarespace-article'))?.status()).toBe(200)
    await expect(visitor).toHaveURL(baseURL + '/articles/squarespace-article')
    expect((await visitor.goto(baseURL + '/squarespace-page'))?.status()).toBe(200)
    await expect(visitor.getByText('Public page text.')).toBeVisible()
    expect((await visitor.goto(baseURL + '/articles/private-secret'))?.status()).toBe(404)
    expect(external).toBe(0)
  } finally {
    await anonymous.close()
    await unbind()
    const removed = await page.request.post(
      baseURL + '/api/migration/legacy/rollback/' + report.runId,
    )
    expect(removed.ok(), await removed.text()).toBe(true)
  }
})
