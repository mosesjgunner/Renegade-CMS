import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'
import config from '@payload-config'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'

test('GUI-00C Launch Control mounts its report and Rendered Quality remains reachable', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000)
  if (!baseURL || process.env.LOCAL_E2E_TEST_MODE !== 'true')
    throw new Error('Local fixture required.')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: 'Launch fixture ' + suffix,
      slug: 'launch-fixture-' + suffix,
      lifecycle: 'active',
    },
    overrideAccess: true,
  } as never)
  const operator = await payload.create({
    collection: 'users',
    data: {
      email: 'launch-fixture-' + suffix + '@example.test',
      role: 'owner',
      isGlobalOwner: true,
    },
    overrideAccess: true,
  })
  const session = await createPasskeySession(
    { id: String(operator.id), email: operator.email },
    loadConfig().payloadSecret,
    async (id, expiry) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [id, operator.id, expiry],
      )
    },
  )
  await context.addCookies([
    { name: 'renegade-passkey', value: session.token, url: baseURL },
    { name: 'renegade-active-site', value: String(site.id), url: baseURL },
  ])
  const response = await page.goto('/admin/launch-control')
  expect(response?.status()).toBe(200)
  await expect(
    page.getByRole('heading', { name: 'Site Health & Launch', exact: true }),
  ).toBeVisible({
    timeout: 60_000,
  })
  await expect(page.getByRole('button', { name: 'Run launch checks' })).toBeVisible()
  await expect(page.getByText('Launch checklist', { exact: true })).toBeVisible({
    timeout: 60_000,
  })
  const report = await page.request.get('/api/admin/site-health')
  expect(report.status()).toBe(200)
  expect((await report.json()).site.id).toBe(String(site.id))

  await page.goto('/admin/rendered-quality')
  await expect(
    page.getByRole('heading', { name: 'Rendered Quality & Discovery', exact: true }),
  ).toBeVisible({ timeout: 60_000 })
  await page.goBack()
  await expect(
    page.getByRole('heading', { name: 'Site Health & Launch', exact: true }),
  ).toBeVisible()

  const anonymous = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    serviceWorkers: 'block',
  })
  try {
    expect(await anonymous.cookies()).toHaveLength(0)
    expect((await anonymous.request.get(baseURL + '/api/admin/site-health')).status()).toBe(403)
    const visitor = await anonymous.newPage()
    for (const route of ['launch-control', 'rendered-quality']) {
      await visitor.goto(baseURL + '/admin/' + route)
      await expect(visitor).toHaveURL(baseURL + '/login')
      await expect(visitor.getByRole('heading', { name: 'Site Health & Launch' })).toHaveCount(0)
      await expect(
        visitor.getByRole('heading', { name: 'Rendered Quality & Discovery' }),
      ).toHaveCount(0)
      await expect(visitor.getByText('Launch checklist', { exact: true })).toHaveCount(0)
    }
    await anonymous.addCookies([
      { name: 'renegade-passkey', value: 'expired-fixture', url: baseURL },
    ])
    await visitor.goto(baseURL + '/admin/launch-control')
    await expect(visitor).toHaveURL(
      baseURL + '/login?reason=signin-required&next=%2Fadmin%2Flaunch-control',
    )
    expect((await anonymous.request.get(baseURL + '/api/admin/site-health')).status()).toBe(403)
  } finally {
    await anonymous.close()
  }
})
