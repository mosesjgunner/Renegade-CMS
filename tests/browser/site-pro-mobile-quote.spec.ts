import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

test('SP-02: edit a Local Services draft and take a real local mobile quote through intake', async ({
  page,
  context,
  browser,
  baseURL,
}, info) => {
  test.setTimeout(360_000)
  if (!baseURL) throw new Error('Missing local browser URL')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const site = await payload.create({
    collection: 'sites',
    data: { name: `Service demo ${suffix}`, slug: `service-demo-${suffix}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)
  const siteId = String(site.id)
  // The Playwright transform rewrites JSX imported directly into a test.
  // Install in ordinary Node so the real server render verifier sees React nodes.
  execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `import config from './src/payload.config.ts';
       import { getPayload } from 'payload';
       import { installStarter } from './src/modules/starters/service.ts';
       if (process.env.LOCAL_E2E_TEST_MODE !== 'true') throw new Error('Local browser fixtures only');
       const payload = await getPayload({ config });
       try {
         const result = await installStarter(payload, { siteId: process.argv[1], starterId: 'local-services' });
         if (!result.success || !result.verification?.verified) throw new Error('Starter install not verified');
       } finally { await payload.destroy(); } process.exit(0);`,
      siteId,
    ],
    { stdio: 'inherit', timeout: 90_000 },
  )
  const home = (
    await payload.find({
      collection: 'page-layouts',
      where: {
        and: [
          { site: { equals: siteId } },
          { path: { equals: '/' } },
          { slot: { equals: 'main' } },
        ],
      },
      limit: 1,
      overrideAccess: true,
    })
  ).docs[0]
  expect(home).toBeDefined()
  const user = await payload.create({
    collection: 'users',
    data: { email: `sp02-demo-owner-${suffix}@renegade.test`, role: 'owner', isGlobalOwner: true },
    overrideAccess: true,
  })
  const session = await createPasskeySession(
    { id: String(user.id), email: String(user.email) },
    loadConfig().payloadSecret,
    async (sessionId, expiresAt) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [sessionId, user.id, expiresAt],
      )
    },
  )
  await context.addCookies([{ name: 'renegade-passkey', value: session.token, url: baseURL }])
  const restore = await bindPresentationSite(payload, siteId, baseURL)
  const mobile = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  })
  try {
    for (const viewer of [context, mobile]) {
      await viewer.route('http**', (route) => {
        const origin = new URL(route.request().url()).origin
        return origin === new URL(baseURL).origin ? route.continue() : route.abort()
      })
    }
    await page.goto(`/builder/${home.id}`)
    await page.getByLabel('Selected block').selectOption('0', { timeout: 120_000 })
    const title = page.locator('input[id$="_text_title"]:visible')
    await expect(title).toHaveValue(/repairs and remodels/i)
    const updated = 'Small repairs, done right'
    await title.fill(updated)
    await page.getByRole('button', { name: 'Mobile preview', exact: true }).click()
    const previewLink = page.getByRole('link', { name: 'Preview Draft (mobile)', exact: true })
    await expect(previewLink).toHaveAttribute('aria-disabled', 'false', { timeout: 20_000 })
    const [preview] = await Promise.all([page.waitForEvent('popup'), previewLink.click()])
    const draft = preview.locator('[data-authenticated-draft-preview][data-viewport=mobile]')
    await expect(draft).toContainText(updated, { timeout: 30_000 })
    await expect(draft).toContainText('Request a quote')
    await preview.screenshot({ path: info.outputPath('mobile-draft.png') })
    const visitor = await mobile.newPage()
    await visitor.goto('/')
    await expect(visitor.getByRole('heading', { name: /repairs and remodels/i })).toBeVisible({
      timeout: 25_000,
    })
    await expect(visitor.getByText(updated, { exact: true })).toHaveCount(0)
    await visitor
      .getByRole('link', { name: 'Request a quote', exact: true })
      .filter({ visible: true })
      .last()
      .tap()
    await expect(visitor).toHaveURL(/\/request-quote$/, { timeout: 45_000 })
    const form = visitor.locator('form[data-form-id]')
    const email = `sp02-lead-${suffix}@example.test`
    await form.getByLabel('Your name').fill('Pat Demo')
    await form.getByLabel('Email address').fill(email)
    await form.getByLabel('What do you need done?').fill('Repair a cabinet door')
    await form
      .getByLabel('Tell us about the job')
      .fill('The hinge on a lower kitchen cabinet has come loose.')
    await form.getByRole('button', { name: 'Submit', exact: true }).tap()
    await expect(visitor.getByText('Thanks — your submission was received.')).toBeVisible({
      timeout: 25_000,
    })
    const formId = await form.getAttribute('data-form-id')
    const received = await payload.find({
      collection: 'form-submissions',
      where: { and: [{ site: { equals: siteId } }, { form: { equals: formId } }] },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    expect(received.docs).toHaveLength(1)
    const intake = await payload.jobs.queue({
      task: 'audience-form-intake',
      input: {},
      queue: 'operations',
    })
    await payload.jobs.run({
      queue: 'operations',
      where: { id: { equals: intake.id } },
      silent: true,
    })
    const contacts = await payload.find({
      collection: 'contacts',
      where: { and: [{ site: { equals: siteId } }, { email: { equals: email } }] },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    expect(contacts.docs).toHaveLength(1)
    expect(contacts.docs[0].status).toBe('lead')
    const tasks = await payload.find({
      collection: 'workflow-items',
      where: { and: [{ site: { equals: siteId } }, { type: { equals: 'form-intake' } }] },
      limit: 10,
      overrideAccess: true,
    })
    expect(tasks.docs).toHaveLength(1)
    expect(tasks.docs[0].status).toBe('open')
    await visitor.screenshot({ path: info.outputPath('mobile-quote-received.png'), fullPage: true })
  } finally {
    await mobile.close()
    await restore()
  }
})
