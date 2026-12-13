import { randomUUID } from 'node:crypto'

import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { issueMagicLink } from '@/modules/identity/member-identity'
import { saveCreatorDraft } from '@/modules/creator-studio/workspace'
import { bindPresentationSite } from './support/presentation-site'

// UX2-03 / TP-A05 — the UX2F-004 (P0) acceptance regression: unsaved
// writing in the Studio editor must never be silently destroyed.
//
// Against the unmodified CreatorWorkspace this spec FAILS: typing
// unsaved text and clicking "New draft" (or opening another draft)
// wiped the editor with no dirty indicator, no confirmation, no
// beforeunload guard and no local recovery — the loss recorded as the
// fail-before half of TP-A05. Against the repaired component every
// step passes: a visible save state, a confirmation before any
// destructive switch (dismissing it keeps the words), a beforeunload
// guard while dirty, and a local recovery stash that is offered back
// when the writer returns to the draft.
//
// Vehicle: dev server (E2E_WEB_SERVER_COMMAND) on port 3110 against a
// dedicated browser database, the UX-00/UX-01 pattern. Seeding reuses
// the existing fixtures and services (bindPresentationSite,
// issueMagicLink, saveCreatorDraft) — nothing is forked.

test('UX2-03 studio editor never silently loses unsaved work (TP-A05)', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000)
  if (!baseURL) throw new Error('The browser fixture origin is required.')
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const email = `ux203-${suffix}@example.test`
  const handle = `ux203-${suffix}`
  const created: Array<{ collection: string; id: string }> = []
  const track = (collection: string, id: unknown) => created.push({ collection, id: String(id) })
  let restoreOrigin: (() => Promise<void>) | undefined

  const dialogs: string[] = []
  let dialogAction: 'accept' | 'dismiss' = 'dismiss'
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.type())
    if (dialogAction === 'accept') await dialog.accept()
    else await dialog.dismiss()
  })

  try {
    // --- Seed a creator site, member, space and one saved draft. ---
    const site = await payload.create({
      collection: 'sites',
      data: { name: `UX203 Studio ${suffix}`, slug: `ux203-${suffix}`, lifecycle: 'active' },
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

    const member = await payload.create({
      collection: 'members',
      data: { displayName: 'UX203 Writer', email, site: siteId, status: 'active' },
      overrideAccess: true,
    } as never)
    track('members', (member as { id: string }).id)
    const memberId = String((member as { id: string }).id)

    const profile = await payload.create({
      collection: 'profiles',
      data: { member: memberId, displayName: 'UX203 Writer', handle, visibility: 'public' },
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

    restoreOrigin = await bindPresentationSite(payload, siteId, baseURL)

    // Warm the magic-link completion route before issuing the token:
    // on a cold dev server its first compile can outlast the fetch,
    // and the verify page reports that as 'Sign-in unavailable.'
    // A bogus token compiles the route and changes nothing.
    await page.request
      .post(baseURL + '/api/member-auth/magic-link/complete', { data: { token: 'warmup' } })
      .catch(() => undefined)

    // --- Sign in as the member through the real magic-link flow. ---
    const issued = await issueMagicLink(payload as never, email)
    expect(issued.token).toBeTruthy()
    await page.goto('/member-auth/verify?token=' + String(issued.token))
    await expect(page.getByRole('status')).toHaveText('Signed in.', { timeout: 30_000 })

    await page.goto('/studio')
    await expect(page.getByRole('heading', { name: 'My Studio' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Existing Draft B' })).toBeVisible({
      timeout: 60_000,
    })

    // Role/textbox locators, not getByLabel: the wrapping <label>'s text
    // content absorbs the textarea's current value, so a label match for
    // 'Draft' stops resolving as soon as the draft has words in it.
    const titleInput = page.getByRole('textbox', { name: 'Title', exact: true })
    const draftText = page.getByRole('textbox', { name: 'Draft', exact: true })
    const saveState = (text: string) => page.locator('p[role="status"]').filter({ hasText: text })

    // --- Step 1: New draft must not silently destroy unsaved work. ---
    await titleInput.fill('Unsaved New Title')
    await draftText.fill('Words that must not vanish.')
    await expect(saveState('Unsaved changes')).toBeVisible()

    dialogs.length = 0
    dialogAction = 'dismiss'
    await page.getByRole('button', { name: 'New draft' }).click()
    expect(dialogs).toContain('confirm')
    await expect(draftText).toHaveValue('Words that must not vanish.')
    await expect(titleInput).toHaveValue('Unsaved New Title')

    dialogAction = 'accept'
    await page.getByRole('button', { name: 'New draft' }).click()
    await expect(titleInput).toHaveValue('')
    await expect(draftText).toHaveValue('')
    // The set-aside words are offered straight back from local recovery.
    await expect(page.getByRole('button', { name: 'Restore unsaved work' })).toBeVisible()
    await page.getByRole('button', { name: 'Restore unsaved work' }).click()
    await expect(draftText).toHaveValue('Words that must not vanish.')
    await expect(saveState('Unsaved changes')).toBeVisible()

    // --- Step 2: saving clears the dirty state and the stash. ---
    await page.getByRole('button', { name: 'Save draft' }).click()
    await expect(saveState('Draft saved.')).toBeVisible()
    await expect(saveState('All changes saved')).toBeVisible()
    const stashKeys = await page.evaluate(() =>
      Object.keys(window.localStorage).filter((key) => key.startsWith('renegade-studio-recovery:')),
    )
    expect(stashKeys).toEqual([])
    await expect(page.getByRole('button', { name: 'Unsaved New Title' })).toBeVisible()

    // --- Step 3: opening another draft is guarded the same way. ---
    await page.getByRole('button', { name: 'Existing Draft B' }).click()
    await expect(titleInput).toHaveValue('Existing Draft B')
    await expect(draftText).toHaveValue('Body of draft B.')
    await draftText.fill('Body of draft B. Plus unsaved additions.')

    dialogs.length = 0
    dialogAction = 'dismiss'
    await page.getByRole('button', { name: 'Unsaved New Title' }).click()
    expect(dialogs).toContain('confirm')
    await expect(draftText).toHaveValue('Body of draft B. Plus unsaved additions.')

    dialogAction = 'accept'
    await page.getByRole('button', { name: 'Unsaved New Title' }).click()
    await expect(titleInput).toHaveValue('Unsaved New Title')
    await page.getByRole('button', { name: 'Existing Draft B' }).click()
    await expect(titleInput).toHaveValue('Existing Draft B')
    await expect(draftText).toHaveValue('Body of draft B.')
    await expect(page.getByRole('button', { name: 'Restore unsaved work' })).toBeVisible()
    await page.getByRole('button', { name: 'Restore unsaved work' }).click()
    await expect(draftText).toHaveValue('Body of draft B. Plus unsaved additions.')

    // --- Step 4: beforeunload is armed while dirty; the stash survives
    // a reload and is offered when the writer returns to the draft. ---
    dialogs.length = 0
    dialogAction = 'accept'
    await page.reload()
    expect(dialogs).toContain('beforeunload')
    await expect(page.getByRole('button', { name: 'Existing Draft B' })).toBeVisible()
    await page.getByRole('button', { name: 'Existing Draft B' }).click()
    await expect(page.getByRole('button', { name: 'Restore unsaved work' })).toBeVisible()
    await page.getByRole('button', { name: 'Restore unsaved work' }).click()
    await expect(draftText).toHaveValue('Body of draft B. Plus unsaved additions.')
  } finally {
    if (restoreOrigin) await restoreOrigin().catch(() => undefined)
    for (const entry of [...created].reverse()) {
      await payload
        .delete({
          collection: entry.collection as never,
          id: entry.id,
          overrideAccess: true,
        } as never)
        .catch(() => undefined)
    }
  }
})
