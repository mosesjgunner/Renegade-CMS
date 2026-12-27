import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'
import config from '@payload-config'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { credentialCipher } from '@/modules/ai/connections'
import { bindPresentationSite } from './support/presentation-site'

test('SP12K builder: reviewed local AI creates editable pages and improves a section without publishing', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000)
  page.setDefaultTimeout(30_000)
  if (!baseURL || process.env.LOCAL_E2E_TEST_MODE !== 'true') throw new Error('Local fixture only.')
  // Own this Payload instance: destroying the default cache poisons later browser specs.
  const payload = await getPayload({ config, key: 'sp12k-ai-design-' + randomUUID() })
  const suffix = randomUUID().slice(0, 8)
  let calls = 0
  let output: unknown = {
    version: 1,
    pages: [
      {
        path: '/',
        title: 'Fixture bicycle shop',
        sections: [{ kind: 'hero', heading: 'Welcome cyclists', body: 'Original fixture copy.' }],
      },
      {
        path: '/ai-about-' + suffix,
        title: 'About',
        sections: [{ kind: 'hero', heading: 'About the shop', body: 'Original fixture story.' }],
      },
    ],
  }
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json')
    if (request.url !== '/api/generate') {
      response.writeHead(404)
      response.end('{}')
      return
    }
    for await (const _ of request) {
      /* Drain the fixture request. */
    }
    calls++
    response.end(
      JSON.stringify({ response: JSON.stringify(output), prompt_eval_count: 40, eval_count: 12 }),
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const endpoint = 'http://127.0.0.1:' + (server.address() as { port: number }).port
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: 'AI design ' + suffix,
      slug: 'ai-design-' + suffix,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up'],
    },
    overrideAccess: true,
  })
  const user = await payload.create({
    collection: 'users',
    data: { email: 'ai-design-' + suffix + '@example.test', role: 'owner', isGlobalOwner: true },
    overrideAccess: true,
  })
  const session = await createPasskeySession(
    { id: String(user.id), email: user.email },
    loadConfig().payloadSecret,
    async (id, expires) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [id, user.id, expires],
      )
    },
  )
  await context.addCookies([{ name: 'renegade-passkey', value: session.token, url: baseURL }])
  await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: 'Fixture bicycle',
      slug: 'ai-fixture-' + suffix,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)
  const layout = await payload.create({
    collection: 'page-layouts',
    data: {
      site: site.id,
      path: '/',
      themeId: 'neutral-starter',
      surface: 'page',
      slot: 'main',
      layoutVersion: 1,
      status: 'draft',
      visibility: 'public',
      revision: 1,
      blocks: [],
      unknownBlocks: [],
    },
    overrideAccess: true,
  } as never)
  const connection = await payload.create({
    collection: 'ai-connections' as never,
    data: {
      site: site.id,
      label: 'Local design fixture',
      providerKey: 'ai.ollama',
      endpoint,
      model: 'fixture',
      models: ['fixture'],
      capabilities: ['ai.text.structured'],
      allowedTasks: ['site.design-draft', 'site.improve-section'],
      status: 'active',
      perTaskUsd: 1,
      monthlyUsd: 10,
      maxInputTokens: 10000,
      maxOutputTokens: 1500,
      requestsPerMinute: 60,
      inputUsdPer1k: 0,
      outputUsdPer1k: 0,
      createdBy: user.id,
    } as never,
    overrideAccess: true,
  })
  const connectionId = String((connection as unknown as { id: string }).id)
  await payload.create({
    collection: 'ai-credentials' as never,
    data: {
      connection: connectionId,
      envelope: credentialCipher().encrypt({ apiKey: 'fixture' }),
    } as never,
    overrideAccess: true,
  })
  const restore = await bindPresentationSite(payload, String(site.id), baseURL)
  const external: string[] = []
  await context.route('http**', async (route) => {
    const origin = new URL(route.request().url()).origin
    if (origin === baseURL) await route.continue()
    else {
      external.push(origin)
      await route.abort()
    }
  })
  try {
    console.log('SP12K OPEN BUILDER')
    await page.goto('/builder/' + layout.id)
    await expect(page.getByText('Design with optional AI', { exact: true })).toBeVisible({
      timeout: 120_000,
    })
    console.log('SP12K PANEL EXISTS')
    await page.getByText('Design with optional AI', { exact: true }).click()
    const panel = page
      .locator('details')
      .filter({ has: page.getByText('Design with optional AI', { exact: true }) })
      .first()
    await panel
      .getByLabel('Design brief or requested change')
      .fill('Create an original bicycle shop site for this fixture.')
    console.log('SP12K BRIEF ENTERED')
    await panel.getByRole('button', { name: 'Load AI connections' }).click()
    console.log('SP12K CONNECTIONS REQUESTED')
    await panel.getByLabel('AI connection', { exact: true }).selectOption(connectionId)
    console.log('SP12K CONNECTION PICKED')
    await panel.getByRole('button', { name: 'Preview source context' }).click()
    await expect(panel.getByText('Exact source context (nothing sent yet)')).toBeVisible()
    console.log('SP12K CONTEXT REVIEWED')
    expect(calls).toBe(0)
    await panel.getByRole('button', { name: 'Review provider and request design' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Send reviewed context' }).click()
    await expect(panel.getByRole('heading', { name: 'Review generated proposal' })).toBeVisible({
      timeout: 120_000,
    })
    console.log('SP12K PROPOSAL GENERATED')
    expect(calls).toBe(1)
    const beforeApply = await payload.findByID({
      collection: 'page-layouts',
      id: layout.id,
      overrideAccess: true,
    })
    expect(beforeApply.blocks).toEqual([])
    await panel.getByRole('button', { name: 'Save reviewed design as draft' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Save draft only' }).click()
    await expect(panel.getByRole('link', { name: 'Open saved draft: /', exact: true })).toBeVisible(
      {
        timeout: 120_000,
      },
    )
    console.log('SP12K FIRST APPLY RECEIPT')
    const saved = await payload.findByID({
      collection: 'page-layouts',
      id: layout.id,
      overrideAccess: true,
    })
    expect(saved.status).toBe('draft')
    expect(saved.publishedPresentation).toBeFalsy()
    const blocks = saved.blocks as unknown as { id: string; props: Record<string, unknown> }[]
    expect(blocks[0].props.title).toBe('Welcome cyclists')
    console.log('SP12K SECTION WORKFLOW')
    await panel.getByLabel('AI design task').selectOption('site.improve-section')
    await panel.getByLabel('Section to improve').selectOption(blocks[0].id)
    console.log('SP12K PANEL OPEN')
    await panel.getByLabel('Design brief or requested change').fill('Make the welcome more direct.')
    output = { kind: 'hero', heading: 'Welcome to our bicycle shop', body: 'Reviewed fresh copy.' }
    await panel.getByRole('button', { name: 'Preview source context' }).click()
    await panel.getByRole('button', { name: 'Review provider and request design' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Send reviewed context' }).click()
    await expect(panel.getByRole('heading', { name: 'Review generated proposal' })).toBeVisible({
      timeout: 120_000,
    })
    await panel.getByRole('button', { name: 'Save reviewed design as draft' }).click()
    const appliedSection = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' &&
        response.url().includes('/api/admin/ai/proposals/'),
      { timeout: 120_000 },
    )
    await page.getByRole('dialog').getByRole('button', { name: 'Save draft only' }).click()
    const savedSectionResponse = await appliedSection
    expect(savedSectionResponse.ok(), await savedSectionResponse.text()).toBe(true)
    // The history list also labels its current entry Rev #3. Assert the live builder header.
    const builderHeader = page.getByRole('link', { name: /Back to Page \(admin\)/ }).locator('..')
    await expect(builderHeader.getByText('Rev #3', { exact: true })).toBeVisible({
      timeout: 120_000,
    })
    await expect(
      page.getByRole('status').filter({ hasText: 'AI proposal saved as draft' }),
    ).toBeVisible({ timeout: 120_000 })
    console.log('SP12K SECTION APPLIED')
    expect(calls).toBe(2)
    const improved = await payload.findByID({
      collection: 'page-layouts',
      id: layout.id,
      overrideAccess: true,
    })
    expect((improved.blocks as unknown as typeof blocks)[0].props.title).toBe(
      'Welcome to our bicycle shop',
    )
    expect(improved.revision).toBe(3)
    expect(improved.publishedPresentation).toBeFalsy()
    console.log('SP12K PUBLISH PREVIEW')
    // Use the ordinary builder's explicit publication path, not AI.
    await page.getByRole('button', { name: 'Publish Live', exact: true }).click()
    await page
      .getByRole('region', { name: 'Review publication' })
      .getByRole('button', { name: 'Confirm publish', exact: true })
      .click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Published successfully' }),
    ).toBeVisible({ timeout: 120_000 })
    await page.goto('about:blank')
    const visitor = await browser.newContext()
    try {
      const publicPage = await visitor.newPage()
      await publicPage.goto(baseURL)
      await expect(
        publicPage.getByRole('heading', { name: 'Welcome to our bicycle shop' }),
      ).toBeVisible()
    } finally {
      await visitor.close()
    }
    expect(external).toEqual([])
  } finally {
    await restore()
    server.close()
    await payload.destroy()
  }
})
