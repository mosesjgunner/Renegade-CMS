import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { getPayload } from 'payload'
import config from '@payload-config'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'
import type { RenderedAuditIssue } from '@/modules/public/discovery-audit'

async function axeHeading(page: Page) {
  await page.addScriptTag({ content: readFileSync('node_modules/axe-core/axe.min.js', 'utf8') })
  return page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: {
          run: (options: {
            runOnly: string[]
          }) => Promise<{ violations: Array<{ id: string; impact: string }> }>
        }
      }
    ).axe
    return (await axe.run({ runOnly: ['heading-order'] })).violations.map(({ id, impact }) => ({
      id,
      impact,
    }))
  })
}

test('SP-12J actual published heading finding leads to the native editor and resolves on re-audit', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(360_000)
  if (!baseURL || process.env.LOCAL_E2E_TEST_MODE !== 'true')
    throw new Error('Local fixture required.')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const path = '/quality-' + suffix
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: 'Quality ' + suffix,
      slug: 'quality-' + suffix,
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
      name: 'Quality ' + suffix,
      slug: 'quality-pub-' + suffix,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)
  const operator = await payload.create({
    collection: 'users',
    data: { email: 'quality-' + suffix + '@example.test', role: 'owner', isGlobalOwner: true },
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
          props: { ...common, title: 'Local diagnostic', headingLevel: 'h1', variant: 'contained' },
        },
        {
          id: 'skip',
          component: 'publisher.contact-info',
          componentVersion: 1,
          props: { ...common, title: 'Contact our shop', headingLevel: 'h3', phone: '555-0100' },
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
  const audit = async () => {
    const response = await page.request.post('/api/admin/discovery/audit', {
      data: { siteId: String(site.id), concurrency: 1 },
      timeout: 120_000,
    })
    expect(response.status()).toBe(200)
    return (await response.json()) as { issues: RenderedAuditIssue[] }
  }
  try {
    // Keep at most one complex rendered page open on the low-memory fixture rig.
    await visit(async (visitor) => {
      expect((await visitor.goto(baseURL + path))?.status()).toBe(404)
    })
    expect((await audit()).issues.some((issue) => new URL(issue.url).pathname === path)).toBe(false)
    await page.goto('/builder/' + layout.id)
    await expect(page.getByLabel('Selected block')).toBeVisible({ timeout: 120_000 })
    await publish()
    await page.goto('about:blank')
    await visit(async (visitor) => {
      expect((await visitor.goto(baseURL + path))?.status()).toBe(200)
      await expect(
        visitor.getByRole('heading', { level: 3, name: 'Contact our shop' }),
      ).toBeVisible()
      expect((await axeHeading(visitor)).map((v) => v.id)).toContain('heading-order')
    })
    const broken = (await audit()).issues.find(
      (issue) =>
        new URL(issue.url).pathname === path && issue.ruleId === 'DISC-05-HEADING-HIERARCHY',
    )
    expect(broken?.repairUrl).toBe('/builder/' + layout.id)
    if (!broken?.repairUrl) throw new Error('No editor repair')
    await page.goto(broken.repairUrl)
    await page.getByLabel('Selected block').selectOption('1', { timeout: 120_000 })
    await page.getByRole('combobox', { name: 'Heading level', exact: true }).selectOption('h2')
    await page.getByRole('button', { name: 'Save Draft', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible({
      timeout: 120_000,
    })
    await publish()
    await page.goto('about:blank')
    await visit(async (visitor) => {
      expect((await visitor.goto(baseURL + path))?.status()).toBe(200)
      await expect(
        visitor.getByRole('heading', { level: 2, name: 'Contact our shop' }),
      ).toBeVisible()
      expect(await axeHeading(visitor)).toEqual([])
    })
    expect(
      (await audit()).issues.some(
        (issue) =>
          issue.ruleId === 'DISC-05-HEADING-HIERARCHY' && new URL(issue.url).pathname === path,
      ),
    ).toBe(false)
    const rows = await payload.find({
      collection: 'quality-issues',
      where: {
        and: [
          { site: { equals: site.id } },
          { targetId: { equals: broken.url } },
          { dedupeKey: { like: 'DISC-05-HEADING-HIERARCHY' } },
        ],
      },
      overrideAccess: true,
    })
    expect(rows.docs).toHaveLength(1)
    expect(rows.docs[0].status).toBe('resolved')
    expect(external).toEqual([])
  } finally {
    await restore()
  }
})
