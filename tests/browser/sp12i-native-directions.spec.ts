import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'
import config from '@payload-config'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

test('SP-12I native contact and hours edit, publish, and deliberate external directions handoff', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(360_000)
  if (!baseURL || !process.env.LOCAL_E2E_TEST_MODE) throw new Error('Local fixture required.')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const path = '/visit-' + suffix
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: 'Directions demo ' + suffix,
      slug: 'directions-demo-' + suffix,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
    },
    overrideAccess: true,
  })
  await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: 'Directions demo ' + suffix,
      slug: 'directions-publication-' + suffix,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)
  const operator = await payload.create({
    collection: 'users',
    data: { email: 'directions-' + suffix + '@example.test', role: 'owner', isGlobalOwner: true },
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
  await context.addCookies([{ name: 'renegade-passkey', value: session.token, url: baseURL }])
  const common = {
    alignment: 'left',
    spacing: 'normal',
    width: 'standard',
    background: 'canvas',
    emphasis: 'normal',
  }
  const layout = await payload.create({
    collection: 'page-layouts',
    data: {
      site: site.id,
      path,
      themeId: 'neutral-starter',
      surface: 'page',
      slot: 'main',
      layoutVersion: 1,
      status: 'draft',
      visibility: 'public',
      revision: 1,
      revisionHistory: [],
      unknownBlocks: [],
      blocks: [
        {
          id: 'contact',
          component: 'publisher.contact-info',
          componentVersion: 1,
          props: {
            ...common,
            title: 'Find our shop',
            phone: '(210) 555-0100',
            address: '10 Example Road',
          },
        },
        {
          id: 'hours',
          component: 'publisher.business-hours',
          componentVersion: 1,
          props: { ...common, title: 'Opening hours', mondayHours: '9 AM – 5 PM' },
        },
      ],
    },
    overrideAccess: true,
  } as never)
  const restore = await bindPresentationSite(payload, String(site.id), baseURL)
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  })
  let externalRequests = 0
  await mobile.route('https://maps.example.test/**', async (route) => {
    externalRequests++
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<p>Synthetic directions handoff</p>',
    })
  })
  try {
    await page.goto('/builder/' + layout.id)
    await page.getByLabel('Selected block').selectOption('0', { timeout: 120_000 })
    await page.locator('textarea[id$="directionsNote"]:visible').fill('Use the west door.')
    await page.locator('input[id$="directionsUrl"]:visible').fill('https://maps.example.test/visit')
    await page.getByRole('button', { name: 'Save Draft', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible({
      timeout: 120_000,
    })
    const stored = await payload.findByID({
      collection: 'page-layouts',
      id: layout.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(JSON.stringify(stored.blocks)).toContain('Use the west door.')
    const visitor = await mobile.newPage()
    const draft = await visitor.goto(baseURL + path)
    expect(draft?.status()).toBe(404)
    await page.getByRole('button', { name: 'Publish Live', exact: true }).click()
    await page
      .getByRole('region', { name: 'Review publication' })
      .getByRole('button', { name: 'Confirm publish', exact: true })
      .click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Published successfully' }),
    ).toBeVisible({ timeout: 120_000 })
    expect((await visitor.goto(baseURL + path))?.status()).toBe(200)
    await expect(visitor.getByText('10 Example Road')).toBeVisible()
    await expect(visitor.getByText('Use the west door.')).toBeVisible()
    await expect(visitor.getByText('9 AM – 5 PM')).toBeVisible()
    expect(externalRequests).toBe(0)
    await expect(visitor.locator('iframe[src*="maps.example.test"]')).toHaveCount(0)
    const reject = visitor.getByRole('button', { name: 'Reject non-essential' })
    if (await reject.isVisible()) await reject.click()
    await visitor.getByRole('link', { name: 'Directions (external website)' }).focus()
    await visitor.keyboard.press('Enter')
    await expect(visitor.getByText('Synthetic directions handoff')).toBeVisible()
    expect(externalRequests).toBe(1)
  } finally {
    await mobile.close()
    await restore()
  }
})
