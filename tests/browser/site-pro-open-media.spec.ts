import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'
import sharp from 'sharp'

import { loadConfig } from '@/modules/core/config'
import { importOpenMedia } from '@/modules/media/open-media'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

test('an imported image can be picked in Puck and served from the published page', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(360_000)
  if (!baseURL || new URL(baseURL).hostname !== 'localhost')
    throw new Error('This fixture requires the isolated localhost harness.')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const title = `Site-pro image ${suffix}`
  const path = `/site-pro-media-${suffix}`
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: title,
      slug: `site-pro-media-${suffix}`,
      lifecycle: 'active',
    },
    overrideAccess: true,
  } as never)
  await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: title,
      slug: `site-pro-media-pub-${suffix}`,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)
  const user = await payload.create({
    collection: 'users',
    data: {
      email: `site-pro-media-${suffix}@renegade.test`,
      role: 'owner',
      isGlobalOwner: true,
    },
    depth: 0,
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

  const png = await sharp({
    create: { width: 64, height: 48, channels: 3, background: '#1d61b3' },
  })
    .png()
    .toBuffer()
  const image = await importOpenMedia(
    payload,
    loadConfig(),
    {
      user: { ...user },
      scope: { kind: 'site', siteId: String(site.id) },
      result: {
        provider: 'openverse',
        providerId: `fixture-${suffix}`,
        title,
        creator: 'Fixture artist',
        license: 'by 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        sourcePageUrl: `https://example.test/media/${suffix}`,
        directUrl: 'https://example.test/media.png',
        thumbnailUrl: '',
      },
    },
    {
      fetchImpl: async () =>
        new Response(new Uint8Array(png), {
          headers: {
            'Content-Type': 'image/png',
            'Content-Length': String(png.byteLength),
          },
        }),
      resolve: async () => [{ address: '93.184.216.34' }],
    },
  )
  expect(image.creatorCredit).toBe('Fixture artist')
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
      unknownBlocks: [],
      revision: 1,
      revisionHistory: [],
      blocks: [
        {
          id: 'fixture-image',
          component: 'publisher.image',
          componentVersion: 1,
          props: {
            title: 'Imported image',
            alignment: 'left',
            spacing: 'normal',
            variant: 'default',
          },
        },
      ],
    },
    overrideAccess: true,
  } as never)
  const undo = await bindPresentationSite(payload, String(site.id), baseURL)
  const anonymous = await browser.newContext({ baseURL })
  try {
    const mediaPath = `/media/${String(image.id)}`
    expect((await anonymous.request.get(path)).status()).toBe(404)
    expect((await anonymous.request.get(mediaPath)).status()).toBe(404)
    await page.goto(`/builder/${layout.id}`)
    await expect(page.getByText('Renegade visual editor')).toBeVisible({
      timeout: 60_000,
    })
    await page.getByLabel('Selected block').selectOption('0')
    const option = `option[value="${String(image.id)}"]`
    const chooser = page
      .locator('select[aria-label="Choose media from library"]:visible')
      .filter({ has: page.locator(option) })
      .first()
    await expect(chooser.locator(option)).toHaveText(title, {
      timeout: 30_000,
    })
    await chooser.selectOption(String(image.id))
    // The credit is not alt text. A distinct authored description must survive
    // selection and appear on the published image.
    const altText = 'A blue test rectangle'
    await payload.update({
      collection: 'media-assets',
      id: String(image.id),
      data: { altText },
      overrideAccess: true,
    })
    await page.getByRole('button', { name: 'Save Draft', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible({
      timeout: 30_000,
    })
    await page.getByRole('button', { name: 'Publish Live', exact: true }).click()
    await page.getByRole('button', { name: 'Confirm publish', exact: true }).click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Published successfully' }),
    ).toBeVisible({ timeout: 30_000 })
    const reader = await anonymous.newPage()
    const publicPage = await reader.goto(path)
    expect(publicPage?.status()).toBe(200)
    const rendered = reader.locator(`img[src*="${mediaPath}"]`)
    await expect(rendered).toHaveCount(1)
    await expect
      .poll(() => rendered.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(64)
    await expect(rendered).toHaveAttribute('alt', altText)
    const credit = reader.locator('[data-imported-image-credit]')
    await expect(credit).toContainText('Fixture artist')
    await expect(credit.getByRole('link', { name: title })).toHaveAttribute(
      'href',
      `https://example.test/media/${suffix}`,
    )
    await expect(credit.getByRole('link', { name: 'by 4.0', exact: true })).toHaveAttribute(
      'href',
      'https://creativecommons.org/licenses/by/4.0/',
    )
    const bytes = await anonymous.request.get(mediaPath)
    expect(bytes.status()).toBe(200)
    expect(await bytes.body()).toEqual(png)
  } finally {
    await anonymous.close()
    await undo()
  }
})
