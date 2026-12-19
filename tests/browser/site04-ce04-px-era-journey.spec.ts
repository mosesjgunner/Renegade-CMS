import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import type { PageLayout } from '@/modules/public/page-builder'
import { bindPresentationSite } from './support/presentation-site'

/**
 * SITE-04 CE-04 — the PX-era builder save-to-publish browser journey.
 *
 * PRE-03 proved this journey on the pre-PX surfaces; no browser test
 * drove the PX-02..09 surfaces end to end before this spec (SITE
 * release-blocker #1, CX-00 ledger §4). One sequential journey:
 * builder edit on PX-era blocks (tabs, dynamic query list, popup,
 * motion) -> save -> the D02+D03+D04 recovery combination in a real
 * browser (conflicting remote save, severed save request, refresh
 * mid-edit) -> publish -> public render verified, plus reduced-motion
 * and JavaScript-off fallback legs on the published page.
 */
test('CE-04 PX-era journey: edit, recover, publish, public fallbacks', async ({
  page,
  context,
  playwright,
  baseURL,
}) => {
  test.setTimeout(600_000)
  // The journey runs against the dev-server target (see RESULT.md):
  // first-hit route compilation is slow on this rig, so navigation
  // and assertion budgets are widened without weakening any check.
  page.setDefaultNavigationTimeout(180_000)
  page.setDefaultTimeout(60_000)
  if (!baseURL) throw new Error('Presentation test requires the Playwright base URL.')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const path = `/ce04-journey-${suffix}`
  const site = await payload.create({
    collection: 'sites',
    data: { name: `CE-04 Journey ${suffix}`, slug: `ce04-journey-${suffix}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)
  await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: `CE-04 Journey ${suffix}`,
      slug: `ce04-journey-pub-${suffix}`,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)
  const user = await payload.create({
    collection: 'users',
    data: { email: `ce04-journey-${suffix}@renegade.test`, role: 'owner', isGlobalOwner: true },
    depth: 0,
    overrideAccess: true,
  })
  const memberId = typeof user.member === 'object' ? user.member?.id : user.member

  // Two discoverable stories for the PX-08 dynamic query list.
  const storyTitles = [`Journey Story One ${suffix}`, `Journey Story Two ${suffix}`]
  const storyIds: string[] = []
  for (const [index, title] of storyTitles.entries()) {
    const story: { id: string } = await payload.create({
      collection: 'content',
      data: {
        site: site.id,
        title,
        slug: `journey-story-${index}-${suffix}`,
        canonicalPath: `/journey-story-${index}-${suffix}`,
        contentType: 'article',
        status: 'published',
        visibility: 'public',
        publishedAt: new Date(Date.now() - (index + 1) * 60_000).toISOString(),
        body: {
          root: {
            type: 'root',
            children: [
              {
                type: 'paragraph',
                children: [
                  {
                    type: 'text',
                    text: `Body of ${title}.`,
                    format: 0,
                    detail: 0,
                    mode: 'normal',
                    style: '',
                    version: 1,
                  },
                ],
                direction: 'ltr',
                format: '',
                indent: 0,
                version: 1,
              },
            ],
            direction: 'ltr',
            format: '',
            indent: 0,
            version: 1,
          },
        },
      },
      overrideAccess: true,
    } as never)
    storyIds.push(String(story.id))
  }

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

  // No `variant` in the shared props: publisher.popup and
  // publisher.section do not define a variant field, and the layout
  // validator rejects unknown properties (found by this battery's
  // first journey run — a fixture-shape fix, not a product defect).
  const common = {
    alignment: 'left',
    spacing: 'normal',
    width: 'standard',
    background: 'canvas',
    emphasis: 'normal',
  }
  const blocks = [
    {
      id: 'journey-hero',
      component: 'publisher.hero',
      componentVersion: 1,
      props: { ...common, title: 'CE04 JOURNEY HERO' },
      interactions: [{ trigger: 'load', action: 'animate', target: 'self', recipe: 'reveal' }],
    },
    {
      id: 'journey-tabs',
      component: 'publisher.tabs',
      componentVersion: 1,
      props: {
        ...common,
        title: 'Journey tabs',
        tab1Label: 'Alpha',
        tab1Body: 'ALPHA PANEL BODY',
        tab2Label: 'Beta',
        tab2Body: 'BETA PANEL BODY',
        tab3Label: 'Gamma',
        tab3Body: 'GAMMA PANEL BODY',
      },
    },
    {
      id: 'journey-query',
      component: 'publisher.query-list',
      componentVersion: 1,
      props: {
        ...common,
        title: 'Latest stories',
        query: { collection: 'content', limit: 6, sort: 'newest' },
      },
    },
    {
      id: 'journey-popup',
      component: 'publisher.popup',
      componentVersion: 1,
      props: {
        ...common,
        title: 'Get the guide',
        presentation: 'modal',
        frequency: 'session',
        children: [
          {
            id: 'journey-popup-body',
            component: 'publisher.rich-content',
            componentVersion: 1,
            props: { ...common, title: 'Guide', body: 'GUIDE BODY TEXT' },
          },
        ],
      },
    },
    {
      id: 'journey-trigger',
      component: 'publisher.rich-content',
      componentVersion: 1,
      props: { ...common, title: 'OPEN THE GUIDE', body: 'Tap to open the guide.' },
      interactions: [{ trigger: 'click', action: 'open-overlay', target: 'journey-popup' }],
    },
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
      blocks,
      unknownBlocks: [],
      revision: 1,
      revisionHistory: [],
    },
    overrideAccess: true,
  } as never)) as unknown as { id: string | number }

  const layoutWithTitle = async (revision: number, title: string): Promise<PageLayout> => {
    const stored = (await payload.findByID({
      collection: 'page-layouts',
      id: created.id,
      depth: 0,
      overrideAccess: true,
    })) as unknown as { blocks: PageLayout['blocks'] }
    return {
      version: 1,
      id: String(created.id),
      siteId: String(site.id),
      path,
      status: 'draft',
      themeId: 'neutral-starter',
      surface: 'page',
      slot: 'main',
      blocks: stored.blocks.map((block, index) =>
        index === 0 ? { ...block, props: { ...block.props, title } } : block,
      ),
      unknownBlocks: [],
      revision,
    } as PageLayout
  }
  const storedDoc = () =>
    payload.findByID({ collection: 'page-layouts', id: created.id, depth: 0, overrideAccess: true })

  const restoreOrigin = await bindPresentationSite(payload, String(site.id), baseURL)
  try {
    // --- Builder opens on the PX-era layout; PX surfaces are present.
    await page.goto(`/builder/${created.id}`)
    await expect(page.getByText('Renegade visual editor')).toBeVisible({ timeout: 120_000 })
    await expect(page.getByTestId('drawer-item:publisher.hero')).toBeVisible()

    // --- Edit the hero title through the inspector and save.
    await page.getByLabel('Selected block').selectOption('0')
    await page.locator('input[id$="_text_title"]:visible').fill('CE04 JOURNEY EDITED')
    await page.getByRole('button', { name: 'Save Draft', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible({
      timeout: 120_000,
    })
    let doc = (await storedDoc()) as unknown as { revision: number; blocks: unknown }
    expect(JSON.stringify(doc.blocks)).toContain('CE04 JOURNEY EDITED')

    // --- D04 leg: type without saving, refresh, and prove the
    // keystrokes are not silently lost (autosaved into the draft, or
    // still held by the editor's recovery state after reload).
    await page.getByLabel('Selected block').selectOption('0')
    await page.locator('input[id$="_text_title"]:visible').fill('CE04 UNSAVED KEYSTROKES')
    await page.waitForTimeout(2_500)
    await page.reload()
    await expect(page.getByText('Renegade visual editor')).toBeVisible({ timeout: 120_000 })
    doc = (await storedDoc()) as unknown as { revision: number; blocks: unknown }
    const inDraft = JSON.stringify(doc.blocks).includes('CE04 UNSAVED KEYSTROKES')
    let inEditor = false
    if (!inDraft) {
      await page.getByLabel('Selected block').selectOption('0')
      inEditor =
        ((await page.locator('input[id$="_text_title"]:visible').inputValue()) ?? '') ===
        'CE04 UNSAVED KEYSTROKES'
    }
    expect(inDraft || inEditor).toBe(true)

    // --- D03 leg: sever the save request mid-flight; durable state
    // must not move, and the retry must land once the network returns.
    const revisionBeforeSever = doc.revision
    await page.route('**/api/layouts/**', (route) => {
      if (route.request().method() === 'PATCH') return route.abort()
      return route.continue()
    })
    await page.getByLabel('Selected block').selectOption('0')
    await page.locator('input[id$="_text_title"]:visible').fill('CE04 SEVERED SAVE')
    await page.getByRole('button', { name: 'Save Draft', exact: true }).click()
    await page.waitForTimeout(3_000)
    doc = (await storedDoc()) as unknown as { revision: number; blocks: unknown }
    expect(doc.revision).toBe(revisionBeforeSever)
    expect(JSON.stringify(doc.blocks)).not.toContain('CE04 SEVERED SAVE')
    await page.unroute('**/api/layouts/**')
    await page.getByRole('button', { name: 'Save Draft', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible({
      timeout: 120_000,
    })
    doc = (await storedDoc()) as unknown as { revision: number; blocks: unknown }
    expect(JSON.stringify(doc.blocks)).toContain('CE04 SEVERED SAVE')

    // --- D02 leg (assembled re-run of the PRE-03 conflict flow on the
    // PX-era layout): a remote save lands first; the local editor's
    // next save conflicts, keeps the local text, and recovers by an
    // explicit save.
    const remote = await page.request.patch(`/api/layouts/${created.id}`, {
      data: {
        layout: await layoutWithTitle(doc.revision, 'REMOTE UNSAVED DRAFT'),
        publish: false,
        expectedRevision: doc.revision,
      },
    })
    expect(remote.status()).toBe(200)
    await page.getByLabel('Selected block').selectOption('0')
    await page.locator('input[id$="_text_title"]:visible').fill('MY RECOVERED DRAFT')
    await expect(page.getByRole('alert').filter({ hasText: 'Save conflict' })).toBeVisible({
      timeout: 120_000,
    })
    await expect(page.locator('input[id$="_text_title"]:visible')).toHaveValue('MY RECOVERED DRAFT')
    await page.getByRole('button', { name: 'Keep my edits for an explicit save' }).click()
    await page.getByRole('button', { name: 'Save Draft', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible({
      timeout: 120_000,
    })
    doc = (await storedDoc()) as unknown as { revision: number; blocks: unknown }
    expect(JSON.stringify(doc.blocks)).toContain('MY RECOVERED DRAFT')

    // --- Publish through the review flow and verify the public page.
    const publishTrigger = page.getByRole('button', { name: 'Publish Live', exact: true })
    const review = page.getByRole('region', { name: 'Review publication' })
    const beforeCancel = await storedDoc()
    await publishTrigger.click()
    await expect(review).toContainText(`Path: ${path}`)
    await review.getByRole('button', { name: 'Cancel publication', exact: true }).click()
    await expect(review).toBeHidden()
    await expect(publishTrigger).toBeFocused()
    expect(await storedDoc()).toEqual(beforeCancel)
    const stillDraft = await playwright.request.newContext({ baseURL })
    try {
      const response = await stillDraft.get(path)
      expect(response.status()).toBeLessThan(500)
      const html = await response.text()
      expect(html).toContain('This published page was not found.')
      expect(html).not.toContain('MY RECOVERED DRAFT')
    } finally {
      await stillDraft.dispose()
    }
    await publishTrigger.click()
    await expect(review).toContainText(`Path: ${path}`)
    await review.getByRole('button', { name: 'Confirm publish', exact: true }).click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Published successfully' }),
    ).toBeVisible({ timeout: 120_000 })

    const anonymous = await playwright.request.newContext({ baseURL })
    const publicHtml = await (await anonymous.get(path)).text()
    expect(publicHtml).toContain('MY RECOVERED DRAFT')
    expect(publicHtml).toContain('ALPHA PANEL BODY')
    expect(publicHtml).toContain(storyTitles[0])
    expect(publicHtml).toContain(storyTitles[1])
    expect(publicHtml).not.toContain('data-query-state="sample"')
    await anonymous.dispose()

    // --- Interactive public legs: tabs switch, the popup opens via
    // its PX-06 interaction, focus lands inside, Esc returns focus.
    const publicPage = await context.newPage()
    await publicPage.goto(path)
    await expect(publicPage.getByText('MY RECOVERED DRAFT')).toBeVisible()
    // This journey starts with a fresh visitor privacy choice. Close the
    // banner through its real control before testing the popup beneath it.
    await publicPage.getByRole('button', { name: 'Reject non-essential' }).click()
    await expect(publicPage.getByRole('region', { name: 'Privacy choices' })).toBeHidden()
    await publicPage.getByRole('tab', { name: 'Beta' }).click()
    await expect(publicPage.getByText('BETA PANEL BODY')).toBeVisible()
    // Heading role, not bare text: the block's own body copy
    // ("Tap to open the guide.") contains the same words, and
    // getByText substring-matching resolves to both (found by run11).
    await publicPage.getByRole('heading', { name: 'OPEN THE GUIDE' }).click()
    const dialog = publicPage.locator('dialog')
    await expect(dialog).toBeVisible({ timeout: 10_000 })
    await expect(publicPage.getByText('GUIDE BODY TEXT')).toBeVisible()
    await publicPage.keyboard.press('Escape')
    await expect(dialog).toBeHidden({ timeout: 10_000 })
    await publicPage.close()

    // --- Reduced-motion leg: content is visible, never stuck hidden
    // behind a motion gate.
    const reduced = await playwright.request.newContext({ baseURL })
    void reduced
    const rmContext = await page.context().browser()!.newContext({
      baseURL,
      reducedMotion: 'reduce',
    })
    const rmPage = await rmContext.newPage()
    await rmPage.goto(path)
    await expect(rmPage.getByText('MY RECOVERED DRAFT')).toBeVisible()
    await expect(rmPage.getByText('ALPHA PANEL BODY')).toBeVisible()
    await rmContext.close()

    // --- JavaScript-off leg: the server render carries the content —
    // hero, every tab panel, and the query results — with no island
    // hydration at all.
    const noJsContext = await page.context().browser()!.newContext({
      baseURL,
      javaScriptEnabled: false,
    })
    const noJsPage = await noJsContext.newPage()
    await noJsPage.goto(path)
    const noJsHtml = await noJsPage.content()
    expect(noJsHtml).toContain('MY RECOVERED DRAFT')
    expect(noJsHtml).toContain('ALPHA PANEL BODY')
    expect(noJsHtml).toContain('BETA PANEL BODY')
    expect(noJsHtml).toContain(storyTitles[0])
    await noJsContext.close()
  } finally {
    await restoreOrigin()
    await payload.delete({ collection: 'page-layouts', id: created.id, overrideAccess: true })
    for (const id of storyIds) {
      // Content deletion through the API is refused once revision
      // history exists, and archived records still block site
      // deletion under the hierarchy guard — so teardown removes the
      // rows directly (disposable test database only), in dependency
      // order: audits/revisions and the other article-keyed rows,
      // then the article-family projection (its content_id is
      // NOT NULL with ON DELETE SET NULL, which makes a bare content
      // delete fail on any published story), then the content row.
      try {
        const projection = 'SELECT id FROM article_family_content WHERE content_id=$1'
        await payload.db.pool.query(
          `DELETE FROM calendar_entry_audits WHERE article_id IN (${projection})`,
          [id],
        )
        await payload.db.pool.query(
          `UPDATE revision_records SET parent_revision_id=NULL, restored_from_revision_id=NULL WHERE article_id IN (${projection})`,
          [id],
        )
        for (const table of [
          'revision_records',
          'markdown_conversion_reports',
          'preview_tokens',
          'scheduled_publish_jobs',
          'content_releases',
        ]) {
          await payload.db.pool.query(`DELETE FROM ${table} WHERE article_id IN (${projection})`, [
            id,
          ])
        }
        await payload.db.pool.query('DELETE FROM article_family_content WHERE content_id=$1', [id])
        await payload.db.pool.query('DELETE FROM content WHERE id=$1', [id])
      } catch {
        // Teardown best effort; the database is disposable.
      }
    }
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
    await payload.delete({
      collection: 'analytics-consent-records',
      where: { site: { equals: site.id } },
      overrideAccess: true,
    })
    await payload.delete({ collection: 'sites', id: site.id, overrideAccess: true })
  }
})
