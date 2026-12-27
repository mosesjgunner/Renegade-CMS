import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { getPayload } from 'payload'
import config from '@payload-config'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

test('SP-12K native design suggestions preserve locked sections and publish only explicitly', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000)
  page.setDefaultTimeout(30_000)
  if (!baseURL || process.env.LOCAL_E2E_TEST_MODE !== 'true')
    throw new Error('Local fixture required.')
  // Own this Payload instance: destroying the default cache poisons later browser specs.
  const payload = await getPayload({ config, key: 'sp12k-native-design-' + randomUUID() })
  const suffix = randomUUID().slice(0, 8)
  const path = '/design-' + suffix
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: 'Design ' + suffix,
      slug: 'design-' + suffix,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up'],
    },
    overrideAccess: true,
  })
  await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: 'Design ' + suffix,
      slug: 'design-pub-' + suffix,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)
  const operator = await payload.create({
    collection: 'users',
    data: { email: 'design-' + suffix + '@example.test', role: 'owner', isGlobalOwner: true },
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
          id: 'main',
          component: 'publisher.hero',
          componentVersion: 1,
          props: { ...common, title: 'Original hero', headingLevel: 'h1', variant: 'contained' },
        },
        {
          id: 'skip',
          component: 'publisher.contact-info',
          componentVersion: 1,
          props: { ...common, title: 'Original contact', headingLevel: 'h2', phone: '555-0100' },
        },
      ],
    },
    overrideAccess: true,
  } as never)
  const restore = await bindPresentationSite(payload, String(site.id), baseURL)
  const external: string[] = []
  const visit = async (check: (visitor: Page) => Promise<void>) => {
    const mobile = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })
    try {
      await mobile.route('**/*', async (route) => {
        const target = new URL(route.request().url())
        if (
          target.origin === new URL(baseURL).origin ||
          ['data:', 'blob:'].includes(target.protocol)
        )
          await route.continue()
        else {
          external.push(target.origin)
          await route.abort()
        }
      })
      await check(await mobile.newPage())
    } finally {
      await mobile.close()
    }
  }
  const publish = async () => {
    await page.getByRole('button', { name: 'Publish Live', exact: true }).click()
    await page
      .getByRole('region', { name: 'Review publication' })
      .getByRole('button', { name: 'Confirm publish', exact: true })
      .click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Published successfully' }),
    ).toBeVisible({ timeout: 120_000 })
  }
  try {
    console.log('SP12K NATIVE OPEN')
    await page.goto('/builder/' + layout.id)
    await expect(page.getByLabel('Selected block')).toBeVisible({ timeout: 120_000 })
    await publish()
    console.log('SP12K NATIVE ORIGINAL PUBLISHED')
    await page.getByText('Suggest a design', { exact: true }).click()
    const panel = page.locator('details').filter({ hasText: 'Suggest a design' })
    await panel.getByRole('checkbox', { name: '2. Original contact' }).check()
    await panel.getByLabel('Design style').selectOption('centered')
    await panel.getByRole('button', { name: 'Preview design', exact: true }).click()
    await expect(
      panel.getByRole('status').filter({ hasText: '1 sections would change' }),
    ).toBeVisible()
    const initial = await payload.findByID({
      collection: 'page-layouts',
      id: layout.id,
      depth: 0,
      overrideAccess: true,
    })
    await expect(
      panel
        .getByLabel('Suggested native design preview')
        .locator('h1')
        .filter({ hasText: 'Original hero' }),
    ).toBeVisible()
    await panel.getByRole('button', { name: 'Try another design' }).click()
    await expect(panel.getByLabel('Design style')).toHaveValue('compact')
    await panel.getByRole('button', { name: 'Discard preview' }).click()
    console.log('SP12K NATIVE PREVIEW DISCARDED')
    const discarded = await payload.findByID({
      collection: 'page-layouts',
      id: layout.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(discarded.revision).toBe(initial.revision)
    expect(discarded.blocks).toEqual(initial.blocks)
    await panel.getByLabel('Design style').selectOption('centered')
    await panel.getByRole('button', { name: 'Preview design', exact: true }).click()
    await panel.getByRole('button', { name: 'Use design in draft' }).click()
    await page.getByRole('button', { name: 'Save Draft', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible({
      timeout: 120_000,
    })
    console.log('SP12K NATIVE DRAFT SAVED')
    const saved = await payload.findByID({
      collection: 'page-layouts',
      id: layout.id,
      depth: 0,
      overrideAccess: true,
    })
    const originalBlocks = initial.blocks as unknown as {
      id: string
      props: Record<string, unknown>
    }[]
    const savedBlocks = saved.blocks as unknown as { id: string; props: Record<string, unknown> }[]
    expect(savedBlocks[0].props.alignment).toBe('center')
    expect(savedBlocks[0].props.title).toBe('Original hero')
    expect(savedBlocks[1]).toEqual(originalBlocks[1])
    expect(saved.publishedPresentation).toEqual(initial.publishedPresentation)
    await page.goto('about:blank')
    await visit(async (visitor) => {
      expect((await visitor.goto(baseURL + path))?.status()).toBe(200)
      await expect(visitor.getByRole('heading', { name: 'Original hero' })).toBeVisible()
      await expect(visitor.locator('[data-block="Hero"]')).toHaveAttribute(
        'data-variant',
        'contained',
      )
    })
    await page.goto('/builder/' + layout.id)
    await expect(page.getByLabel('Selected block')).toBeVisible({ timeout: 120_000 })
    await publish()
    await page.goto('about:blank')
    await visit(async (visitor) => {
      expect((await visitor.goto(baseURL + path))?.status()).toBe(200)
      await expect(visitor.getByRole('heading', { name: 'Original hero' })).toBeVisible()
      await expect(visitor.locator('[data-block="Hero"]')).toHaveAttribute(
        'data-variant',
        'default',
      )
    })
    expect(external).toEqual([])
  } finally {
    await restore()
    await payload.destroy()
  }
})
