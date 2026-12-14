import { randomUUID } from 'node:crypto'

import { expect, test, type Page } from '@playwright/test'
import config from '@payload-config'
import { getPayload, type Payload } from 'payload'

import { issueMagicLink } from '@/modules/identity/member-identity'
import { saveCreatorDraft } from '@/modules/creator-studio/workspace'
import { bindPresentationSite } from './support/presentation-site'

// UX2-FOLLOWUP / TP-A06 — CreatorWorkspace failure drills (finding
// UX2F-005, with the UXF-055 studio sign-in gate instance).
//
// Against the pre-repair CreatorWorkspace these drills FAIL: a failed
// initial read — including the signed-out 401 — rendered one bare
// role="status" line ("Please sign in to open your studio.") with no
// sign-in link and no retry, and a failed save offered no dedicated
// recovery control. Against the repaired component every drill
// passes: load failures render the shared SurfaceStatePanel (401 →
// sign-in link to the studio pattern's /login?reason=signin-required,
// 403 → the truthful no-action explanation), and a save whose session
// died mid-edit renders the shared save-state error with a working
// Retry save, a sign-in path, and the writer's input untouched.
//
// Vehicle: dev server (E2E_WEB_SERVER_COMMAND) on port 3110 against a
// dedicated browser database, the TP-A05 pattern. Seeding reuses the
// existing fixtures and services (bindPresentationSite,
// issueMagicLink, saveCreatorDraft) — nothing is forked.

type Seeded = {
  restoreOrigin: () => Promise<void>
  cleanup: () => Promise<void>
}

async function seedSite(payload: Payload, prefix: string): Promise<Seeded & { siteId: string }> {
  const suffix = randomUUID().slice(0, 8)
  const created: Array<{ collection: string; id: string }> = []
  const track = (collection: string, id: unknown) => created.push({ collection, id: String(id) })
  const site = await payload.create({
    collection: 'sites',
    data: { name: `${prefix} Studio ${suffix}`, slug: `${prefix}-${suffix}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)
  track('sites', (site as { id: string }).id)
  const siteId = String((site as { id: string }).id)
  await payload.update({
    collection: 'sites',
    id: siteId,
    data: { creatorPolicy: { enabled: true, selfServiceSpaces: true } },
    overrideAccess: true,
  } as never)
  return {
    siteId,
    restoreOrigin: async () => undefined,
    cleanup: async () => {
      for (const entry of [...created].reverse()) {
        await payload
          .delete({
            collection: entry.collection as never,
            id: entry.id,
            overrideAccess: true,
          } as never)
          .catch(() => undefined)
      }
    },
  }
}

async function seedSignedInCreator(
  payload: Payload,
  page: Page,
  baseURL: string,
  prefix: string,
): Promise<Seeded> {
  const suffix = randomUUID().slice(0, 8)
  const email = `${prefix}-${suffix}@example.test`
  const handle = `${prefix}-${suffix}`
  const created: Array<{ collection: string; id: string }> = []
  const track = (collection: string, id: unknown) => created.push({ collection, id: String(id) })

  const { siteId } = await seedSite(payload, prefix)
  // seedSite tracked its own cleanup internally; re-track the site here
  // so this helper's cleanup removes everything it created.
  track('sites', siteId)

  const member = await payload.create({
    collection: 'members',
    data: { displayName: 'TP-A06 Writer', email, site: siteId, status: 'active' },
    overrideAccess: true,
  } as never)
  track('members', (member as { id: string }).id)
  const memberId = String((member as { id: string }).id)

  const profile = await payload.create({
    collection: 'profiles',
    data: { member: memberId, displayName: 'TP-A06 Writer', handle, visibility: 'public' },
    overrideAccess: true,
  } as never)
  track('profiles', (profile as { id: string }).id)
  const profileId = String((profile as { id: string }).id)

  const existingRoles = await payload.find({
    collection: 'member-site-roles',
    where: { and: [{ site: { equals: siteId } }, { member: { equals: memberId } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  const roleData = {
    member: memberId,
    site: siteId,
    role: 'member',
    creatorCapabilities: ['space.manage-own', 'content.draft-own'],
  }
  const role = existingRoles.docs[0]
    ? await payload.update({
        collection: 'member-site-roles',
        id: (existingRoles.docs[0] as { id: string }).id,
        data: roleData,
        overrideAccess: true,
      } as never)
    : await payload.create({
        collection: 'member-site-roles',
        data: roleData,
        overrideAccess: true,
      } as never)
  track('member-site-roles', (role as { id: string }).id)

  const space = await payload.create({
    collection: 'spaces',
    data: {
      site: siteId,
      profile: profileId,
      canonicalPath: `/members/${handle}`,
      moderationState: 'clear',
    },
    overrideAccess: true,
  } as never)
  track('spaces', (space as { id: string }).id)
  const spaceId = String((space as { id: string }).id)

  const draftB = await saveCreatorDraft(payload as never, {
    siteId,
    memberId,
    spaceId,
    title: 'Existing Draft B',
    text: 'Body of draft B.',
  })
  track('content', draftB.id)

  const restoreOrigin = await bindPresentationSite(payload, siteId, baseURL)

  // Warm the magic-link completion route before issuing the token
  // (TP-A05's cold-compile lesson; the link is single-use).
  await page.request
    .post(baseURL + '/api/member-auth/magic-link/complete', { data: { token: 'warmup' } })
    .catch(() => undefined)

  const issued = await issueMagicLink(payload as never, email)
  expect(issued.token).toBeTruthy()
  await page.goto('/member-auth/verify?token=' + String(issued.token))
  await expect(page.getByRole('status')).toHaveText('Signed in.', { timeout: 30_000 })

  return {
    restoreOrigin,
    cleanup: async () => {
      await restoreOrigin().catch(() => undefined)
      for (const entry of [...created].reverse()) {
        await payload
          .delete({
            collection: entry.collection as never,
            id: entry.id,
            overrideAccess: true,
          } as never)
          .catch(() => undefined)
      }
    },
  }
}

test('TP-A06 drill 1: signed-out 401 initial read offers a sign-in path, not a dead end', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000)
  if (!baseURL) throw new Error('The browser fixture origin is required.')
  const payload = await getPayload({ config })
  const seeded = await seedSite(payload, 'ux2fu401')
  const restoreOrigin = await bindPresentationSite(payload, seeded.siteId, baseURL)
  try {
    // No sign-in: the real API answers 401, exactly the UXF-055 gate.
    await page.goto('/studio')
    const panel = page.locator('[data-surface-state="access-denied"]')
    await expect(panel).toBeVisible({ timeout: 60_000 })
    await expect(panel).toContainText('Please sign in to open your studio.')
    await expect(panel.locator('a[href="/login?reason=signin-required"]')).toBeVisible()
  } finally {
    await restoreOrigin().catch(() => undefined)
    await seeded.cleanup()
  }
})

test('TP-A06 drill 2: 403 initial read explains truthfully, with no sign-in dead end', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000)
  if (!baseURL) throw new Error('The browser fixture origin is required.')
  const payload = await getPayload({ config })
  const seeded = await seedSignedInCreator(payload, page, baseURL, 'ux2fu403')
  try {
    await page.route('**/api/creator-studio**', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Studio unavailable.' }),
        })
        return
      }
      await route.continue()
    })
    await page.goto('/studio')
    const panel = page.locator('[data-surface-state="access-denied"]')
    await expect(panel).toBeVisible({ timeout: 60_000 })
    await expect(panel).toContainText('Studio access is not available')
    // Signing in again cannot fix a 403, so the panel must not offer a
    // sign-in link; it explains that truthfully instead.
    await expect(panel.locator('a')).toHaveCount(0)
    await expect(panel).toContainText('Signing in again will not change this')
  } finally {
    await seeded.cleanup()
  }
})

test('TP-A06 drill 3: save failure with the session revoked mid-edit recovers and preserves input', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000)
  if (!baseURL) throw new Error('The browser fixture origin is required.')
  const payload = await getPayload({ config })
  const seeded = await seedSignedInCreator(payload, page, baseURL, 'ux2fu-save')
  try {
    await page.goto('/studio')
    await expect(page.getByRole('heading', { name: 'My Studio' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Existing Draft B' })).toBeVisible({
      timeout: 60_000,
    })
    const titleInput = page.getByRole('textbox', { name: 'Title', exact: true })
    const draftText = page.getByRole('textbox', { name: 'Draft', exact: true })
    await titleInput.fill('TP-A06 Draft')
    await draftText.fill('Words typed before the session died.')

    // The session dies: the next save POST is answered 401, exactly as
    // the real route answers when the member session is gone.
    let failSave = true
    await page.route('**/api/creator-studio**', async (route) => {
      if (failSave && route.request().method() === 'POST') {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Sign in required.' }),
        })
        return
      }
      await route.continue()
    })
    await page.getByRole('button', { name: 'Save draft' }).click()

    // Dedicated recovery: the shared save-state error, a real Retry
    // save control, and a sign-in path for the dead session.
    const saveError = page.locator('[data-save-state="error"]')
    await expect(saveError).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('button', { name: 'Retry save' })).toBeVisible()
    await expect(
      page
        .locator('[data-testid="creator-workspace-save-recovery"]')
        .locator('a[href="/login?reason=signin-required"]'),
    ).toBeVisible()

    // Input preservation: nothing the writer typed was lost.
    await expect(titleInput).toHaveValue('TP-A06 Draft')
    await expect(draftText).toHaveValue('Words typed before the session died.')

    // The retry is real: with the API answering again it saves.
    failSave = false
    await page.getByRole('button', { name: 'Retry save' }).click()
    const saveState = (text: string) => page.locator('p[role="status"]').filter({ hasText: text })
    await expect(saveState('Draft saved.')).toBeVisible({ timeout: 30_000 })
    await expect(saveState('All changes saved')).toBeVisible()
    await expect(saveError).toHaveCount(0)
  } finally {
    await seeded.cleanup()
  }
})
