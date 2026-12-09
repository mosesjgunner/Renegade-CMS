import { randomUUID } from 'node:crypto'
import { expect, test, type Route } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
])

test('MED-01: publisher media library, chunk upload, media picker selection, and metadata management', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 390, height: 844 })
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)

  // 1. Create a dedicated test site and publication
  const site = await payload.create({
    collection: 'sites',
    data: { name: `Media Site ${suffix}`, slug: `med-site-${suffix}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)

  await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: `Media Pub ${suffix}`,
      slug: `med-pub-${suffix}`,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)

  // 2. Authenticate as administrative user
  const user = (
    await payload.find({ collection: 'users', limit: 1, overrideAccess: true } as never)
  ).docs[0] as unknown as { id: string | number; email?: string }
  expect(user).toBeTruthy()

  // The media APIs enforce operator site scope through member-site-roles,
  // and this spec's freshly created site is not in the grabbed operator's
  // existing grants — uploads and the command-center read would 403.
  // Grant the operator's member a role on this spec's own site (the same
  // pattern tests/helpers/renegadeparty-demo.ts uses).
  const operatorMember = (
    await payload.find({
      collection: 'members',
      where: { email: { equals: String(user.email) } },
      limit: 1,
      overrideAccess: true,
    } as never)
  ).docs[0] as unknown as { id: string } | undefined
  if (!operatorMember) throw new Error('MED-01 fixture requires the operator member record.')
  await payload.create({
    collection: 'member-site-roles',
    data: { member: operatorMember.id, site: site.id, role: 'community-manager' },
    overrideAccess: true,
  } as never)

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

  await context.addCookies([
    { name: 'renegade-passkey', value: session.token, url: 'http://localhost:3110' },
  ])

  // 3. Navigate to Media Library with site scoping
  await page.goto(`/admin/media-library?siteId=${site.id}`)

  await expect(page.getByRole('heading', { name: 'Media Library' })).toBeVisible()
  await expect(
    page.getByText(
      'Upload, organize, and select canonical media assets. Storage locations are never displayed.',
    ),
  ).toBeVisible()

  // 4. Lose a real chunk acknowledgement, resume without re-sending it, and
  // distinguish persisted bytes from a saved asset while finalization is pending.
  const uploader = page.getByRole('region', { name: 'Media uploader' })
  const fileInput = uploader.locator('input[type="file"]')
  const filename = `hero-${suffix}.png`
  const sessionURL = /\/api\/media\/sessions\/[^/?]+$/
  let chunkPath = ''
  let patchCount = 0
  let releaseFinalization = () => {}
  const waitForFinalization = new Promise<void>((resolve) => {
    releaseFinalization = resolve
  })
  const interrupt = async (route: Route) => {
    if (route.request().method() === 'PATCH') {
      patchCount++
      chunkPath = new URL(route.request().url()).pathname
      const uploaded = await route.fetch()
      expect(uploaded.ok()).toBeTruthy()
      return route.abort('failed')
    }
    if (route.request().method() === 'POST') await waitForFinalization
    return route.continue()
  }
  await page.route(sessionURL, interrupt)
  await expect(
    uploader.getByText(`Upload target: Media Site ${suffix} Media Library.`, { exact: false }),
  ).toBeVisible()
  await fileInput.setInputFiles({ name: filename, mimeType: 'image/png', buffer: PNG_BYTES })
  await expect(uploader.getByRole('alert')).toContainText('Saved chunks are reused', {
    timeout: 30_000,
  })
  expect(chunkPath).toMatch(sessionURL)
  await uploader.getByRole('button', { name: `Retry upload of ${filename}` }).click()
  try {
    await expect(
      uploader.getByText('Verifying and saving to the library', { exact: false }),
    ).toBeVisible({ timeout: 30_000 })
    await expect(uploader.getByText('Saved to the library.', { exact: false })).toHaveCount(0)
    expect(patchCount).toBe(1)
  } finally {
    releaseFinalization()
  }
  await expect(page.getByText('Upload complete.')).toBeVisible({ timeout: 30_000 })
  await page.unroute(sessionURL, interrupt)
  const savedSession = await page.request.get(chunkPath)
  expect((await savedSession.json()).session.state).toBe('completed')

  // Cancel while the chunk is in flight; the UI must wait for server confirmation.
  let releaseChunk = () => {}
  const waitForChunk = new Promise<void>((resolve) => {
    releaseChunk = resolve
  })
  let cancelledPath = ''
  const pauseChunk = async (route: Route) => {
    if (route.request().method() === 'PATCH') {
      cancelledPath = new URL(route.request().url()).pathname
      await waitForChunk
    }
    return route.continue()
  }
  await page.route(sessionURL, pauseChunk)
  const cancelName = `cancel-${suffix}.png`
  await fileInput.setInputFiles({ name: cancelName, mimeType: 'image/png', buffer: PNG_BYTES })
  try {
    await expect.poll(() => cancelledPath, { timeout: 30_000 }).toMatch(sessionURL)
    await uploader.getByRole('button', { name: `Cancel upload of ${cancelName}` }).click()
    await expect(uploader.getByText('Cancelling upload…', { exact: false })).toBeVisible()
  } finally {
    releaseChunk()
  }
  await expect(uploader.getByText('Upload cancelled.', { exact: false })).toBeVisible({
    timeout: 30_000,
  })
  expect((await (await page.request.get(cancelledPath)).json()).session.state).toBe('cancelled')
  await page.unroute(sessionURL, pauseChunk)

  await fileInput.setInputFiles({
    name: 'unsupported.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('text'),
  })
  await expect(uploader.getByRole('alert')).toContainText('Unsupported media file type', {
    timeout: 30_000,
  })
  await fileInput.setInputFiles({
    name: 'empty.png',
    mimeType: 'image/png',
    buffer: Buffer.alloc(0),
  })
  await expect(uploader.getByRole('alert').filter({ hasText: 'This file is empty' })).toBeVisible()

  // 5. Verify asset appears in MediaPicker
  const assetItemButton = page.getByRole('button', { name: new RegExp(filename, 'i') })
  await expect(assetItemButton).toBeVisible()
  const search = page.getByRole('searchbox', { name: 'Search media picker' })
  await search.fill('not-an-asset-for-this-site')
  await expect(page.getByText('No media matches these filters.')).toBeVisible()
  await search.fill(filename)
  await expect(assetItemButton).toBeVisible()

  // 6. Select asset via MediaPicker
  await assetItemButton.click()
  await expect(assetItemButton).toHaveAttribute('aria-pressed', 'true')

  // 7. Verify Selected Media Management section appears
  const managementSection = page.getByRole('region', { name: 'Selected media management' })
  await expect(managementSection).toBeVisible()

  // Verify delivery URL is canonical and internal storage path is NOT displayed
  const urlLocator = managementSection.locator('p').first()
  await expect(urlLocator).toBeVisible()
  const displayedUrl = await urlLocator.innerText()
  expect(displayedUrl).toMatch(/^\/media\/[a-f0-9-]+$/)
  expect(displayedUrl).not.toContain('/app/media')
  expect(displayedUrl).not.toContain('.upload-sessions')
  expect(displayedUrl).not.toContain('s3://')
  const original = await page.request.get(displayedUrl)
  expect(original.ok()).toBeTruthy()
  expect(await original.body()).toEqual(PNG_BYTES)

  // 8. Update asset metadata
  const updatedTitle = `Updated Hero ${suffix}`
  const updatedAltText = `Accessible description for ${suffix}`
  const updatedCaption = `Captured by Renegade Test Suite ${suffix}`

  await managementSection.getByLabel('Title').fill(updatedTitle)
  await managementSection.getByLabel('Alt text').fill(updatedAltText)
  await managementSection.getByLabel('Caption').fill(updatedCaption)

  await managementSection.getByRole('button', { name: 'Save metadata' }).click()
  await expect(page.getByText('Metadata saved.')).toBeVisible()

  // 9. Confirm MediaPicker and Heading reflect updated metadata
  await expect(page.getByRole('button', { name: new RegExp(updatedTitle, 'i') })).toBeVisible()
  await expect(managementSection.getByRole('heading', { name: updatedTitle })).toBeVisible()

  // 10. Exercise Delete Orphaned Media (inline ConfirmDestructive flow:
  // cancelling the inline confirmation keeps the asset; confirming runs
  // the deletion)
  await managementSection.getByRole('button', { name: 'Delete orphaned media' }).click()
  await managementSection.getByRole('button', { name: 'Cancel' }).click()
  await expect(managementSection.getByRole('heading', { name: updatedTitle })).toBeVisible()
  await managementSection.getByRole('button', { name: 'Delete orphaned media' }).click()
  await managementSection.getByRole('button', { name: 'Delete permanently' }).click()
  await expect(page.getByText('Media deleted.')).toBeVisible()

  // Verify asset is removed from the picker list
  await expect(page.getByRole('button', { name: new RegExp(updatedTitle, 'i') })).not.toBeVisible()
})
