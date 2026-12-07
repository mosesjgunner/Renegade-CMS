import { expect, test, type Page } from '@playwright/test'
import { writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import config from '@payload-config'
import { getPayload } from 'payload'

import { ensureBootstrap } from '@/modules/operations/installation'
import { loadConfig } from '@/modules/core/config'

// V1-UX-00 — first-run / pump-out journey walk (priority path, owner
// directive Dec 7 2026). Walks the exact path a new operator walks
// tomorrow: install → /setup → owner enrollment + recovery codes →
// guided setup → first draft → edit → save → publish → public view.
// At every step it records the visible state language (headings,
// status text, buttons), screenshots, and the friction journal that
// feeds docs/v1/ux/evidence/UX-00/first-run-journal.json. Assertions
// are limited to "the step rendered"; every judgement lives in the
// journal and the UX-00 RESULT, not in this file.

const OUT_DIR = path.resolve(process.cwd(), 'docs/v1/ux/evidence/UX-00/raw/measurements')
const SHOT_DIR = path.join(OUT_DIR, 'firstrun')
mkdirSync(SHOT_DIR, { recursive: true })

type JournalEntry = {
  step: string
  route: string
  headings: string[]
  buttons: string[]
  statusTexts: string[]
  note: string
}

const journal: JournalEntry[] = []

async function snapshot(page: Page, step: string, note: string) {
  const headings = await page
    .locator('h1, h2')
    .allTextContents()
    .catch(() => [] as string[])
  const buttons = await page
    .getByRole('button')
    .allTextContents()
    .catch(() => [] as string[])
  const statusTexts = await page
    .locator('[role="status"], [role="alert"], [aria-live]')
    .allTextContents()
    .catch(() => [] as string[])
  journal.push({
    step,
    route: page.url(),
    headings: headings
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 6),
    buttons: buttons
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 20),
    statusTexts: statusTexts
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 8),
    note,
  })
  await page.screenshot({ path: path.join(SHOT_DIR, `${step}-desktop.png`) })
}

async function shotWidths(page: Page, step: string) {
  for (const viewport of [
    { name: 'mobile', width: 360, height: 740 },
    { name: 'tablet', width: 768, height: 1024 },
  ] as const) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOT_DIR, `${step}-${viewport.name}.png`) })
  }
  await page.setViewportSize({ width: 1280, height: 800 })
}

test('V1-UX-00 first-run journey walk', async ({ page, context }) => {
  test.setTimeout(900_000)
  await page.setViewportSize({ width: 1280, height: 800 })

  // --- Reset installation to the true first-run state -----------------
  const payload = await getPayload({ config })
  const settings = await payload.findGlobal({
    slug: 'site-settings',
    depth: 0,
    overrideAccess: true,
  })
  const original = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
  const otherOrigins = Object.fromEntries(
    Object.entries(original).filter(([, value]) => {
      try {
        return new URL(value).hostname !== 'localhost'
      } catch {
        return true
      }
    }),
  )
  await payload.updateGlobal({
    slug: 'site-settings',
    data: { canonicalOriginsBySite: otherOrigins },
    overrideAccess: true,
  })
  await payload.db.pool.query('DELETE FROM installation_state')
  const warnings: string[] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(String(args[0] ?? ''))
  }
  let token = ''
  try {
    const status = await ensureBootstrap(payload, loadConfig())
    expect(status.state).toBe('incomplete')
    const claimToken = status.claimUrl?.split('#claim=')[1]
    token = claimToken
      ? decodeURIComponent(claimToken)
      : (warnings
          .map((line) => line.match(/setup token \(expires[^)]*\): ([A-Za-z0-9_-]+)/)?.[1] ?? '')
          .find(Boolean) ?? '')
  } finally {
    console.warn = originalWarn
  }
  expect(token).toHaveLength(43)

  const client = await context.newCDPSession(page)
  await client.send('WebAuthn.enable')
  await client.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })

  // --- Step 1: /setup landing -----------------------------------------
  const slug = `firstrun-ux00-${randomUUID().slice(0, 6)}`
  await page.goto('/setup', { waitUntil: 'domcontentloaded', timeout: 240_000 })
  await expect(page.getByRole('heading', { name: 'Make this site yours.' })).toBeVisible({
    timeout: 30_000,
  })
  await snapshot(
    page,
    '01-setup-secure-owner',
    'First screen a new operator sees: bootstrap token + owner email.',
  )
  await shotWidths(page, '01-setup-secure-owner')

  const continueButton = page.getByRole('button', { name: 'Continue' })
  await page.getByLabel('Bootstrap token').click()
  await page.getByLabel('Bootstrap token').fill(token)
  await page.getByLabel('Owner email').click()
  await page.getByLabel('Owner email').fill(`${slug}@owner.test`)
  await expect(continueButton).toBeEnabled({ timeout: 15_000 })
  await continueButton.click()

  // --- Step 2: site identity ------------------------------------------
  await snapshot(page, '02-setup-identity', 'Site name, slug, primary URL step.')
  await page.getByLabel('Site or publication name').fill('My First Renegade Site')
  await page.getByLabel('Site slug').fill(slug)
  await page.getByLabel('Primary URL').fill('http://localhost:3110')
  await page.getByRole('button', { name: 'Continue' }).click()

  // --- Step 3: brand & starter ----------------------------------------
  await snapshot(page, '03-setup-starter', 'Brand & starter (theme) selection step, defaults.')
  await shotWidths(page, '03-setup-starter')
  await page.getByRole('button', { name: 'Continue' }).click()

  // --- Step 4: features ------------------------------------------------
  await snapshot(page, '04-setup-features', 'Feature selection step, defaults.')
  await page.getByRole('button', { name: 'Continue' }).click()

  // --- Step 5: enroll & create -----------------------------------------
  await snapshot(page, '05-setup-finish', 'Final step before passkey enrollment.')
  await page.getByRole('button', { name: 'Enroll passkey & create site' }).click()
  await expect(page.getByRole('heading', { name: 'Your site is ready to shape.' })).toBeVisible({
    timeout: 180_000,
  })
  await snapshot(
    page,
    '06-setup-complete-recovery',
    'Completion screen: emergency recovery codes shown once.',
  )
  await shotWidths(page, '06-setup-complete-recovery')

  // --- Guided setup ------------------------------------------------------
  await page.goto('/guided-setup', { waitUntil: 'domcontentloaded', timeout: 240_000 })
  await page.waitForTimeout(750)
  await snapshot(page, '07-guided-setup', 'Guided setup as the new owner sees it.')
  await shotWidths(page, '07-guided-setup')

  // --- First draft: open the starter draft in the editor -----------------
  const site = (
    await payload.find({
      collection: 'sites',
      where: { slug: { equals: slug } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0]
  expect(site?.id).toBeTruthy()
  const draft = (
    await payload.find({
      collection: 'content',
      where: { site: { equals: site.id }, slug: { equals: 'welcome-draft' } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0]
  expect(draft?.id).toBeTruthy()

  await page.goto('/admin/posts', { waitUntil: 'domcontentloaded', timeout: 240_000 })
  await page.waitForTimeout(750)
  await snapshot(page, '08-posts-list', 'Posts list with the starter draft, as the owner finds it.')

  await page.goto(`/admin/collections/content/${draft.id}`, {
    waitUntil: 'domcontentloaded',
    timeout: 90_000,
  })
  const editor = page.locator('[contenteditable="true"]').first()
  await expect(editor).toBeVisible({ timeout: 120_000 })
  await page.waitForTimeout(750)
  await snapshot(page, '09-editor-draft', 'The starter draft open in the editor, before editing.')
  await shotWidths(page, '09-editor-draft')

  // --- Edit + save: watch the save-state language -------------------------
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await editor.pressSequentially('A first real sentence from the new owner.')
  const savedResponse = page.waitForResponse(
    (response) =>
      response.url().includes('/api/content/') && response.request().method() === 'PATCH',
    { timeout: 30_000 },
  )
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  expect((await savedResponse).status()).toBe(200)
  await page.waitForTimeout(750)
  await snapshot(page, '10-editor-saved', 'Editor immediately after Save: what confirms the save?')

  // --- Publish: the editor has no Publish button; publishing is the
  // Status select in the right rail (observed in the UX-00 walk — the
  // first /publish/i-labelled control in the DOM is the admin nav's
  // Publishing group toggle, not a document action). Set Status to
  // Published and save, the way an owner must discover it. ------------
  const statusSelect = page
    .locator('div')
    .filter({ has: page.getByText('Status', { exact: true }) })
    .locator('.react-select__control, [class*="rs__control"], select')
    .first()
  let publishAttempted = false
  try {
    await statusSelect.click({ timeout: 15_000 })
    const publishedOption = page.getByRole('option', { name: /published/i }).first()
    await publishedOption.click({ timeout: 15_000 })
    publishAttempted = true
  } catch {
    publishAttempted = false
  }
  journal.push({
    step: '11-publish-control',
    route: page.url(),
    headings: [],
    buttons: [],
    statusTexts: [],
    note: publishAttempted
      ? 'Published via the Status select in the editor rail (no Publish button exists in the editor).'
      : 'Could not drive the Status select in the walk — recorded as a friction point; publish state read back below.',
  })
  if (publishAttempted) {
    const savedAgain = page.waitForResponse(
      (response) =>
        response.url().includes('/api/content/') && response.request().method() === 'PATCH',
      { timeout: 30_000 },
    )
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await savedAgain.catch(() => null)
    await page.waitForTimeout(1_000)
    await snapshot(
      page,
      '11-editor-published',
      'Editor immediately after setting Status = Published + Save.',
    )
  }
  const after = (await payload.findByID({
    collection: 'content',
    id: draft.id,
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as {
    _status?: string
    status?: string
    slug?: string
    canonicalPath?: string
  }
  journal.push({
    step: '11b-publish-state',
    route: page.url(),
    headings: [],
    buttons: [],
    statusTexts: [`status after publish attempt: ${after?.status ?? after?._status ?? 'unknown'}`],
    note: 'Persisted status read back through Payload after the UI publish attempt.',
  })
  const canonicalPath =
    (after as { canonicalPath?: string })?.canonicalPath ?? `/articles/${after?.slug ?? ''}`

  // --- Public view ---------------------------------------------------------
  await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 240_000 })
  await page.waitForTimeout(750)
  await snapshot(page, '12-public-home', 'The public home page of the just-created site.')
  await shotWidths(page, '12-public-home')
  if (canonicalPath) {
    await page
      .goto(canonicalPath, { waitUntil: 'domcontentloaded', timeout: 240_000 })
      .catch(() => null)
    await page.waitForTimeout(750)
    await snapshot(page, '13-public-article', `The published piece at ${canonicalPath}.`)
    await shotWidths(page, '13-public-article')
  }

  writeFileSync(path.join(OUT_DIR, 'first-run-journal.json'), JSON.stringify(journal, null, 2))
})
