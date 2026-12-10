import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { updateMediaMetadata, uploadMedia } from '@/modules/media/workflow'
import { createPasskeySession } from '@/modules/operations/passkey-auth'

// 16x16 valid PNG image (solid RGBA, generated with sharp). The
// hand-rolled bytes this spec originally carried were NOT a valid PNG:
// their IDAT chunk failed its CRC and the zlib stream never decompressed,
// so any strict pixel decode (the render's sharp failOn:'error') refused
// them and the render step could never produce output.
const TEST_IMAGE_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x10, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0xf3, 0xff,
  0x61, 0x00, 0x00, 0x00, 0x09, 0x70, 0x48, 0x59, 0x73, 0x00, 0x00, 0x03, 0xe8, 0x00, 0x00, 0x03,
  0xe8, 0x01, 0xb5, 0x7b, 0x52, 0x6b, 0x00, 0x00, 0x00, 0x1d, 0x49, 0x44, 0x41, 0x54, 0x38, 0x8d,
  0x63, 0x50, 0x91, 0x11, 0xfb, 0x4f, 0x09, 0x66, 0x18, 0x35, 0xe0, 0xff, 0x68, 0x18, 0x88, 0x8d,
  0x86, 0x81, 0xcc, 0xb0, 0x08, 0x03, 0x00, 0x8f, 0x0d, 0x55, 0x10, 0x0b, 0xf1, 0x6c, 0x81, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])

test('MED-EXT-02: Graphics Studio create → edit layers → save → reopen → render → approve → export', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000)
  const payload = await getPayload({ config })
  const appConfig = loadConfig()
  const suffix = randomUUID().slice(0, 8)

  // 1. Dedicated site + publication.
  const site = await payload.create({
    collection: 'sites',
    data: { name: `Graphics Site ${suffix}`, slug: `graphics-site-${suffix}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)

  await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: `Graphics Pub ${suffix}`,
      slug: `graphics-pub-${suffix}`,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)

  // 2. Owner user with a site grant (same pattern as med-ext-01).
  const user = (await payload.create({
    collection: 'users',
    data: { email: `graphics-studio-${suffix}@renegade.test`, role: 'owner' },
    overrideAccess: true,
  } as never)) as unknown as { id: string | number; email?: string }
  const member = (
    await payload.find({
      collection: 'members',
      where: { email: { equals: String(user.email) } },
      limit: 1,
      overrideAccess: true,
    } as never)
  ).docs[0] as unknown as { id: string } | undefined
  if (!member) throw new Error('MED-EXT-02 fixture requires the graphics member record.')
  await payload.create({
    collection: 'member-site-roles',
    data: { member: member.id, site: site.id, role: 'community-manager' },
    overrideAccess: true,
  } as never)

  const actor = { role: 'owner', member: member.id, site: { id: site.id } } as never
  const scope = { kind: 'site' as const, siteId: String(site.id) }

  // 3. Rights-approved source asset through the real upload path.
  const source = (await uploadMedia(payload, appConfig, {
    user: actor,
    scope,
    title: `Graphics Source ${suffix}`,
    originalFilename: `graphics-source-${suffix}.png`,
    bytes: new Uint8Array(TEST_IMAGE_BYTES),
  })) as unknown as { id: string }
  await updateMediaMetadata(payload, actor, {
    scope,
    mediaId: String(source.id),
    rightsStatus: 'approved',
  })

  // 4. Passkey session cookie.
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

  // 5. Create a graphic through the real UI.
  await page.goto('/graphics-studio')
  await expect(page.getByRole('heading', { name: 'Graphics Studio' })).toBeVisible({
    timeout: 15_000,
  })
  await page.getByTestId('graphics-site-id').fill(String(site.id))
  await page.getByTestId('graphics-source-id').fill(String(source.id))
  await page.getByTestId('graphics-title').fill(`Studio Graphic ${suffix}`)
  await page.getByTestId('graphics-template').selectOption('og')
  await page.getByTestId('graphics-text').fill('Original studio headline')
  await page.getByRole('button', { name: 'Create graphic' }).click()

  await expect(page.getByTestId('graphics-layers')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('graphics-layer-text')).toHaveValue('Original studio headline')

  // 6. Edit the text layer, save, and reopen — the reopened value must be
  // the saved one (persistence proof, not local state).
  await page.getByTestId('graphics-layer-text').fill('Edited studio headline')
  await page.getByRole('button', { name: 'Save layers' }).click()
  await expect(page.getByRole('status', { name: 'Graphics Studio status' })).toContainText(
    'Layers saved',
    {
      timeout: 15_000,
    },
  )
  await page.getByRole('button', { name: 'Reopen' }).click()
  await expect(page.getByTestId('graphics-layer-text')).toHaveValue('Edited studio headline', {
    timeout: 15_000,
  })

  // 7. Render and verify the export surface: dimensions + checksum + link.
  await page.getByRole('button', { name: 'Render' }).click()
  const output = page.getByTestId('graphics-output')
  await expect(output).toBeVisible({ timeout: 30_000 })
  await expect(output).toContainText('1200 × 630')
  await expect(output).toContainText(/Checksum: sha256:[0-9a-f]{64}/)
  const exportHref = await page.getByTestId('graphics-export').getAttribute('href')
  expect(exportHref).toMatch(/^\/media\//)

  // 8. Approve and confirm the status reads back as approved.
  await page.getByRole('button', { name: 'Approve' }).click()
  await expect(page.getByTestId('graphics-derivative-status')).toContainText('approved', {
    timeout: 15_000,
  })

  // 9. The rendered asset exists server-side with the expected shape.
  const assetId = exportHref!.split('/').pop()!
  const asset = (await payload.findByID({
    collection: 'media-assets',
    id: assetId,
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as { kind: string; width: number; height: number; checksum: string }
  expect(asset).toMatchObject({ kind: 'graphic', width: 1200, height: 630 })
  expect(asset.checksum).toMatch(/^sha256:/)
})
