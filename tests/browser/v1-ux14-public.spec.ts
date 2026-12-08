import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import config from '@payload-config'
import { getPayload } from 'payload'
import { isDedicatedDatabase } from '@/scripts/verification-contract'

const axeSource = readFileSync('node_modules/axe-core/axe.min.js', 'utf8')
const wcagTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

test.beforeAll(() => {
  if (
    process.env.LOCAL_E2E_TEST_MODE !== 'true' ||
    !isDedicatedDatabase(process.env.DATABASE_URL ?? '', '_release_acceptance')
  ) {
    throw new Error('UX-14 fixtures require a disposable release-acceptance database.')
  }
})

async function expectReflow(page: Page) {
  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth,
  }))
  expect(widths.content, new URL(page.url()).pathname).toBeLessThanOrEqual(widths.viewport + 1)
}

async function axeViolations(page: Page, selector?: string) {
  await page.addScriptTag({ content: axeSource })
  return page.evaluate(
    async ({ scope, tags }) => {
      const { axe } = window as unknown as { axe: typeof import('axe-core') }
      const result = await axe.run(scope ?? document, { runOnly: { type: 'tag', values: tags } })
      return result.violations.map(({ id, nodes }) => ({
        id,
        targets: nodes.map((node) => node.target),
      }))
    },
    { scope: selector, tags: wcagTags },
  )
}

test('mobile navigation bypasses the header, wraps long labels and restores keyboard focus', async ({
  page,
}) => {
  test.setTimeout(120_000)
  const payload = await getPayload({ config })
  const publication = (
    await payload.find({
      collection: 'publications',
      where: { slug: { equals: 'analytics-e2e' } },
      depth: 0,
      limit: 1,
      overrideAccess: true,
    })
  ).docs[0]
  expect(publication).toBeTruthy()
  // Local fixture only. Preserve the real publication's existing name and nav
  // data, and avoid writing fixture versions into the editorial revision log.
  const longLabel = 'CommunityResources'.repeat(5)
  try {
    await payload.db.pool.query(
      'UPDATE publications SET name = $1, navigation = $2 WHERE id = $3',
      [
        'IndependentPublication'.repeat(5),
        JSON.stringify({
          primary: [
            {
              label: 'Read',
              href: '/articles',
              children: [{ label: longLabel, href: '/community' }],
            },
            { label: 'Find stories', href: '/search' },
          ],
          secondary: [{ label: 'Shop', href: '/store' }],
          footer: [{ label: longLabel, href: '/community' }],
        }),
        publication.id,
      ],
    )

    await page.setViewportSize({ width: 320, height: 580 })
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
    expect((await page.goto('/articles'))?.ok()).toBe(true)
    await page.keyboard.press('Tab')
    const skip = page.getByRole('link', { name: 'Skip to content' })
    await expect(skip).toBeFocused()
    await expect(skip).toBeInViewport()
    await page.keyboard.press('Enter')
    await expect(page.locator('#publication-main')).toBeFocused()
    expect(await page.locator('html').evaluate((el) => getComputedStyle(el).scrollBehavior)).toBe(
      'auto',
    )

    await page.reload()
    const disclosure = page.locator('details').filter({ has: page.locator('#mobile-navigation') })
    const summary = disclosure.locator('summary')
    await page.keyboard.press('Tab') // skip
    await page.keyboard.press('Tab') // home
    await page.keyboard.press('Tab') // menu
    await expect(summary).toBeFocused()
    expect((await summary.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await page.keyboard.press('Enter')
    const navigation = page.getByRole('navigation', { name: 'Mobile navigation' })
    const child = navigation.getByRole('link', { name: longLabel })
    await expect(child).toBeVisible()
    await expect(navigation.getByRole('link', { name: 'Read' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expectReflow(page)
    expect(await axeViolations(page, 'body > header')).toEqual([])
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(child).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(navigation).toBeHidden()
    await expect(summary).toBeFocused()

    await page.setViewportSize({ width: 667, height: 320 })
    await page.keyboard.press('Enter')
    await expect(navigation).toBeVisible()
    await expectReflow(page)
    await navigation.getByRole('link', { name: 'Find stories' }).click()
    await expect(page).toHaveURL(/\/search$/)
    await expect(navigation).toBeHidden()
  } finally {
    await payload.db.pool.query(
      'UPDATE publications SET name = $1, navigation = $2 WHERE id = $3',
      [
        publication.name,
        publication.navigation == null ? null : JSON.stringify(publication.navigation),
        publication.id,
      ],
    )
  }
})

test('public route sample stays reachable and reflows at 320 CSS pixels', async ({
  page,
}, info) => {
  test.setTimeout(240_000)
  const payload = await getPayload({ config })
  const site = (
    await payload.find({
      collection: 'sites',
      where: { slug: { equals: 'analytics-e2e' } },
      limit: 1,
    })
  ).docs[0]
  const publication = (
    await payload.find({
      collection: 'publications',
      where: { slug: { equals: 'analytics-e2e' } },
      limit: 1,
      overrideAccess: true,
    })
  ).docs[0]
  const slug = `ux14-reading-${randomUUID().slice(0, 8)}`
  const articlePath = `/articles/${slug}`
  const title = 'Reading on a narrow screen'
  const content = await payload.create({
    collection: 'content',
    data: {
      site: site.id,
      publication: publication.id,
      contentType: 'article',
      title,
      slug,
      canonicalPath: articlePath,
      summary: 'Public reading fixture for UX‑14.',
      body: {
        root: {
          type: 'root',
          version: 1,
          direction: null,
          format: '',
          indent: 0,
          children: [
            {
              type: 'paragraph',
              version: 1,
              children: [{ type: 'text', version: 1, text: 'An article published for this test.' }],
            },
          ],
        },
      },
      status: 'published',
      visibility: 'public',
      commentsPolicy: 'open',
      publicChangeHistoryPolicy: 'summary',
      structuredDataMode: 'none',
      knowledgeGraphProjectionStatus: 'disabled',
      retentionMode: 'permanent',
      retentionHold: 'none',
      publishedAt: new Date().toISOString(),
    },
    overrideAccess: true,
  })
  const settings = await payload.findGlobal({ slug: 'site-settings', overrideAccess: true })
  const audit: Array<Record<string, unknown>> = []
  try {
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { themeId: 'neutral-starter', indexingMode: 'index', launchState: 'live' },
      overrideAccess: true,
    })
    await page.setViewportSize({ width: 320, height: 720 })
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    for (const path of [
      '/',
      articlePath,
      '/articles',
      '/search',
      '/videos',
      '/community',
      '/member-auth',
      '/store',
      '/cart',
      '/checkout',
    ]) {
      expect((await page.goto(path))?.ok(), path).toBe(true)
      await expect(page.getByRole('main'), path).toBeVisible()
      if (path === articlePath)
        await expect(page.getByRole('heading', { name: title })).toBeVisible()
      if (path === '/articles') {
        const feed = page.getByRole('link', { name: 'RSS feed' })
        await expect(feed).toHaveAttribute('href', '/feed.xml')
        const response = await page.request.get('/feed.xml')
        expect(response.ok()).toBe(true)
        expect(response.headers()['content-type']).toMatch(/xml/)
      }
      if (path === '/cart' || path === '/checkout') {
        await expect(page.getByText('Your cart is currently empty.')).toBeVisible()
      }
      await expectReflow(page)
      const violations = await axeViolations(page)
      audit.push({ path, violations })
      if (path === articlePath) {
        expect(violations.filter(({ id }) => id === 'color-contrast')).toEqual([])
      }
    }
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { themeId: 'renegade-party' },
      overrideAccess: true,
    })
    await page.goto(articlePath)
    await expect(page.locator('body')).toHaveAttribute('data-theme', 'renegade-party')
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    await expectReflow(page)
    audit.push({
      path: articlePath,
      theme: 'renegade-party',
      violations: await axeViolations(page),
    })
  } finally {
    await info.attach('UX-14 automated WCAG scan (findings, not conformance)', {
      body: JSON.stringify(audit, null, 2),
      contentType: 'application/json',
    })
    await payload.updateGlobal({
      slug: 'site-settings',
      data: {
        themeId: settings.themeId,
        indexingMode: settings.indexingMode,
        launchState: settings.launchState,
        launchedAt: settings.launchedAt,
      },
      overrideAccess: true,
    })
    // A published fixture has revision history; use the supported retirement path.
    await payload.update({
      collection: 'content',
      id: content.id,
      data: { status: 'archived' },
      overrideAccess: true,
    })
  }
})

test('checkout announces an unavailable cart and can retry without starting payment', async ({
  page,
}) => {
  test.setTimeout(120_000)
  let serviceAvailable = false
  let retries = 0
  const mutations: string[] = []
  page.on('request', (request) => {
    if (
      new URL(request.url()).pathname.startsWith('/api/commerce/') &&
      request.method() !== 'GET'
    ) {
      mutations.push(new URL(request.url()).pathname)
    }
  })
  await page.route('**/api/commerce/cart', async (route) => {
    if (!serviceAvailable) {
      await route.fulfill({ status: 503, json: { error: 'Test outage' } })
    } else {
      retries += 1
      await route.continue()
    }
  })
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/checkout')
  await expect(page.getByRole('main').getByRole('alert')).toHaveText(
    'We couldn’t load your cart. Try again before continuing.',
  )
  await expect(page.getByText('Your cart is currently empty.')).toHaveCount(0)
  const retry = page.getByRole('button', { name: 'Try again' })
  await expect(retry).toBeVisible()
  await retry.focus()
  serviceAvailable = true
  await page.keyboard.press('Enter')
  await expect(page.getByText('Your cart is currently empty.')).toBeVisible()
  await expectReflow(page)
  await expect(page.getByRole('heading', { name: 'Checkout' })).toBeFocused()
  expect(retries).toBe(1)
  expect(mutations).toEqual([])
})
