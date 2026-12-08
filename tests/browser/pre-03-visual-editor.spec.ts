import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import type { PageLayout } from '@/modules/public/page-builder'
import { bindPresentationSite } from './support/presentation-site'

test('PRE-03: controlled editor preview, publish, conflict recovery, theme switch and draft isolation', async ({
  page,
  context,
  playwright,
  baseURL,
}) => {
  test.setTimeout(240_000)
  if (!baseURL) throw new Error('Presentation test requires the Playwright base URL.')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const path = `/pre-03-${suffix}`
  const site = await payload.create({
    collection: 'sites',
    data: { name: `PRE-03 ${suffix}`, slug: `pre-03-${suffix}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)
  await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: `PRE-03 ${suffix}`,
      slug: `pre-03-pub-${suffix}`,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)
  // The seed's first user is scoped to the demo site, not this fixture.
  const user = await payload.create({
    collection: 'users',
    data: { email: `pre-03-owner-${suffix}@renegade.test`, role: 'owner', isGlobalOwner: true },
    depth: 0,
    overrideAccess: true,
  })
  const memberId = typeof user.member === 'object' ? user.member?.id : user.member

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
  const components = [
    'publisher.hero',
    'publisher.rich-content',
    'publisher.image',
    'publisher.feature-grid',
    'publisher.cta',
    'publisher.article-list',
  ]
  const created = (await payload.create({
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
      blocks: components.map((component, index) => ({
        id: `section-${index}`,
        component,
        componentVersion: 1,
        props: {
          title: ['Welcome', 'Our story', 'Selected image', 'Features', 'Join us', 'Latest'][index],
          alignment: 'left',
          spacing: 'normal',
          variant: 'default',
          ...(component.includes('list') || component.includes('grid')
            ? { query: { collection: 'content', limit: 6, sort: 'newest' } }
            : {}),
        },
      })),
      unknownBlocks: [],
      revision: 1,
      revisionHistory: [],
    },
    overrideAccess: true,
  } as never)) as unknown as { id: string | number; blocks: PageLayout['blocks'] }

  const layout = (
    revision: number,
    title = 'Welcome',
    themeId = 'neutral-starter',
  ): PageLayout => ({
    version: 1,
    id: String(created.id),
    siteId: String(site.id),
    path,
    status: revision > 1 ? 'published' : 'draft',
    themeId,
    surface: 'page',
    slot: 'main',
    blocks: (created.blocks as PageLayout['blocks']).map((block, index) =>
      index === 0 ? { ...block, props: { ...block.props, title } } : block,
    ),
    unknownBlocks: [],
    revision,
  })

  const restoreOrigin = await bindPresentationSite(payload, String(site.id), baseURL)
  try {
    await page.goto(`/builder/${created.id}`)
    // The editor mounts only after its page-layout fetch resolves and Puck
    // initializes; on the shared gate box that exceeds the 5s default
    // visibility window (same budget pre-06's copy of this assertion uses).
    await expect(page.getByText('Renegade visual editor')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('drawer-item:publisher.hero')).toBeVisible()
    await page.getByRole('button', { name: 'Content', exact: true }).click()
    await expect(page.getByTestId('drawer-item:publisher.feature-grid')).toBeVisible()
    await expect(page.getByRole('button', { name: /undo/i })).toBeVisible()
    await expect(page.getByRole('button', { name: /redo/i })).toBeVisible()

    await page.goto(`/builder/${created.id}/preview`)
    await expect(page.locator('[data-authenticated-draft-preview]')).toContainText('Welcome')

    await page.goto(`/builder/${created.id}`)
    await page.getByRole('button', { name: 'Publish Live', exact: true }).click()
    const review = page.getByRole('region', { name: 'Review publication' })
    await expect(review).toContainText(`Site: PRE-03 ${suffix}`)
    await expect(review).toContainText(`Path: ${path}`)
    await expect(review).toContainText('Page visibility: public')
    const beforeConfirmation = await payload.findByID({
      collection: 'page-layouts',
      id: created.id,
      overrideAccess: true,
    })
    expect(beforeConfirmation.status).toBe('draft')
    await review.getByRole('button', { name: 'Cancel publication', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Publish Live', exact: true })).toBeFocused()
    await page.getByRole('button', { name: 'Publish Live', exact: true }).click()
    await review.getByRole('button', { name: 'Confirm publish', exact: true }).click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Published successfully' }),
    ).toBeVisible({ timeout: 30_000 })
    const anonymous = await playwright.request.newContext({ baseURL })
    await expect((await anonymous.get(path)).text()).resolves.toContain('Welcome')

    const draft = await page.request.patch(`/api/layouts/${created.id}`, {
      data: { layout: layout(2, 'PRIVATE NEWER DRAFT'), publish: false, expectedRevision: 2 },
    })
    expect(draft.status()).toBe(200)
    await expect((await anonymous.get(path)).text()).resolves.not.toContain('PRIVATE NEWER DRAFT')
    expect((await anonymous.get(`/builder/${created.id}/preview`)).status()).toBe(404)

    const switched = await page.request.patch(`/api/layouts/${created.id}`, {
      data: {
        layout: layout(3, 'PRIVATE NEWER DRAFT', 'renegade-party'),
        publish: false,
        expectedRevision: 3,
      },
    })
    expect(switched.status()).toBe(200)
    await page.goto(`/builder/${created.id}`)
    await expect(page.getByLabel('Compatible theme')).toHaveValue('renegade-party')

    const stale = await page.request.patch(`/api/layouts/${created.id}`, {
      data: { layout: layout(2, 'STALE WRITE'), publish: false, expectedRevision: 2 },
    })
    expect(stale.status()).toBe(409)
    expect((await stale.json()).current.revision).toBe(4)
    const remote = await page.request.patch(`/api/layouts/${created.id}`, {
      data: {
        layout: layout(4, 'REMOTE UNSAVED DRAFT', 'renegade-party'),
        publish: false,
        expectedRevision: 4,
      },
    })
    expect(remote.status()).toBe(200)
    await page.getByLabel('Search blocks').fill('no-such-block')
    await expect(page.getByRole('button', { name: 'Add block', exact: true })).toBeDisabled()
    await page.getByLabel('Search blocks').clear()
    await page.getByLabel('Selected block').selectOption('0')
    await page.locator('input[id$="_text_title"]:visible').fill('MY RECOVERED DRAFT')
    await expect(page.getByRole('alert').filter({ hasText: 'Save conflict' })).toBeVisible({
      timeout: 30_000,
    })
    await expect(page.locator('input[id$="_text_title"]:visible')).toHaveValue('MY RECOVERED DRAFT')
    expect(
      await page.evaluate(
        (id) => sessionStorage.getItem(`renegade-layout-recovery:${id}`),
        created.id,
      ),
    ).toBeNull()
    await page.getByRole('button', { name: 'Keep my edits for an explicit save' }).click()
    await expect(page.getByRole('button', { name: 'Publish Live', exact: true })).toBeDisabled()
    await page.getByRole('button', { name: 'Save Draft', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible({
      timeout: 30_000,
    })
    const recovered = await payload.findByID({
      collection: 'page-layouts',
      id: created.id,
      overrideAccess: true,
    })
    expect(JSON.stringify(recovered.blocks)).toContain('MY RECOVERED DRAFT')
    await expect((await anonymous.get(path)).text()).resolves.not.toContain('MY RECOVERED DRAFT')
    await page.getByText('Revision history and rollback', { exact: true }).click()
    await page.getByLabel('Target revision number').fill('2')
    await page.getByRole('button', { name: 'Rollback Revision', exact: true }).click()
    await page.getByRole('button', { name: 'Confirm draft restore', exact: true }).click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Rolled back to revision 2' }),
    ).toBeVisible({ timeout: 30_000 })
    await expect((await anonymous.get(path)).text()).resolves.toContain('Welcome')

    await page.getByRole('button', { name: /^Templates/ }).click()
    const blankPath = `${path}-blank`
    await page.getByLabel('New page title').fill('A new blank draft')
    await page.getByLabel('New page path').fill(blankPath)
    await expect(page.getByLabel('Starting point for new page')).toHaveValue('')
    await page.getByRole('button', { name: 'Create Page', exact: true }).click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Draft page "A new blank draft" created' }),
    ).toBeVisible({ timeout: 30_000 })
    const blank = await payload.find({
      collection: 'page-layouts',
      where: { and: [{ site: { equals: site.id } }, { path: { equals: blankPath } }] },
      limit: 1,
      overrideAccess: true,
    })
    expect(blank.docs[0]).toMatchObject({ status: 'draft', blocks: [] })
    expect((await anonymous.get(blankPath)).status()).toBe(404)
    await payload.delete({ collection: 'page-layouts', id: blank.docs[0].id, overrideAccess: true })
    await anonymous.dispose()
  } finally {
    await restoreOrigin()
    await payload.delete({ collection: 'page-layouts', id: created.id, overrideAccess: true })
    // Site creation also provisions a default publication. Remove both through
    // Payload before deleting this test's site; preserve the hierarchy guard.
    const publications = await payload.find({
      collection: 'publications',
      where: { site: { equals: site.id } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const { id } of publications.docs) {
      await payload.delete({ collection: 'publications', id, overrideAccess: true })
    }
    await payload.db.pool.query('DELETE FROM admin_sessions WHERE id=$1', [session.sessionId])
    await payload.delete({ collection: 'users', id: user.id, overrideAccess: true })
    if (memberId) {
      await payload.delete({ collection: 'members', id: memberId, overrideAccess: true })
    }
    await payload.delete({ collection: 'sites', id: site.id, overrideAccess: true })
  }
})
