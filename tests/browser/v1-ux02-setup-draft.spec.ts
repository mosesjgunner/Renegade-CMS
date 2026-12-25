import { expect, test, type Page } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { ensureBootstrap } from '@/modules/operations/installation'
import { loadConfig } from '@/modules/core/config'

// V1-UX-02 — UXF-033 regression coverage for the setup draft protocol.
//
// The server protocol (src/modules/operations/setup-draft.ts) is
// optimistic-concurrency by design: a save must present the stored
// version, and a stale save gets a 409 so a genuine second tab can
// never silently overwrite the first. UX-00 found the CLIENT breaking
// that contract from inside a single tab: step-transition saves were
// fire-and-forget and the local version ref advanced only when a
// response landed, so two saves issued back-to-back presented the
// same version — the server rightly accepted one and conflicted the
// other, and the owner saw a frightening (and false) "changed in
// another tab" warning while later checkpoints stopped persisting.
//
// Test 1 reproduces that cadence deterministically (draft-save
// responses are deliberately slowed; the walk clicks through at
// machine speed) and asserts the fixed behavior: no false warning,
// and every checkpoint persists in order.
// Test 2 proves the protection still works: a genuinely stale second
// tab DOES get the warning and cannot overwrite the first tab's draft.

async function resetInstallation(): Promise<string> {
  const payload = await getPayload({ config })
  await payload.db.pool.query('DELETE FROM installation_state')
  const status = await ensureBootstrap(payload, loadConfig())
  expect(status.state).toBe('incomplete')
  const claimToken = status.claimUrl?.split('#claim=')[1]
  const token = claimToken ? decodeURIComponent(claimToken) : ''
  expect(token).toHaveLength(43)
  return token
}

async function readServerDraft(page: Page) {
  return page.evaluate(async () => {
    const response = await fetch('/api/setup/draft', { credentials: 'same-origin' })
    const body = (await response.json()) as {
      draft?: {
        version?: number
        currentStep?: number
        answers?: { name?: string }
        operationId?: string
      } | null
    }
    return body.draft ?? null
  })
}

test('setup waits for hydration and draft restore before accepting answers', async ({ page }) => {
  test.setTimeout(240_000)
  const token = await resetInstallation()
  let releaseScripts!: () => void
  let releaseDraft!: () => void
  const scriptsGate = new Promise<void>((resolve) => {
    releaseScripts = resolve
  })
  const draftGate = new Promise<void>((resolve) => {
    releaseDraft = resolve
  })
  await page.route('**/_next/static/**/*.js*', async (route) => {
    await scriptsGate
    await route.continue()
  })
  await page.route('**/api/setup/draft', async (route) => {
    if (route.request().method() === 'GET') await draftGate
    await route.continue()
  })
  try {
    await page.goto('/setup', { waitUntil: 'commit', timeout: 180_000 })
    const tokenField = page.getByLabel('Bootstrap token')
    const emailField = page.getByLabel('Owner email')
    const continueButton = page.getByRole('button', { name: 'Continue' })
    await expect(tokenField).toBeVisible({ timeout: 60_000 })
    await expect(tokenField).toBeDisabled()
    await expect(emailField).toBeDisabled()
    await expect(page.getByText('Loading setup and checking for saved progress')).toBeVisible()

    const draftRequested = page.waitForRequest(
      (request) => request.url().includes('/api/setup/draft') && request.method() === 'GET',
    )
    releaseScripts()
    await draftRequested
    await expect(tokenField).toBeDisabled()
    await expect(emailField).toBeDisabled()
    await expect(continueButton).toBeDisabled()
    releaseDraft()

    await expect(tokenField).toBeEnabled({ timeout: 60_000 })
    await tokenField.fill(token)
    await emailField.fill('hydration-test@owner.test')
    await expect(continueButton).toBeEnabled()
    await continueButton.click()
    await expect(
      page.getByRole('heading', { name: 'Site identity, domain & locale' }),
    ).toBeVisible()
    await expect.poll(async () => (await readServerDraft(page))?.currentStep).toBe(1)
  } finally {
    releaseScripts()
    releaseDraft()
  }
})

test('UXF-033 single tab: rapid step-through never false-conflicts and every checkpoint persists', async ({
  page,
}) => {
  test.setTimeout(600_000)
  const token = await resetInstallation()

  // Slow every draft-save RESPONSE by 1.5s. The requests still reach
  // the server immediately and in order; what is delayed is the
  // client's knowledge of the new version — exactly the window in
  // which the old client issued its next save with a stale version.
  await page.route('**/api/setup/draft', async (route) => {
    if (route.request().method() === 'PUT') {
      const response = await route.fetch()
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await route.fulfill({ response })
    } else {
      await route.continue()
    }
  })

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/setup', { waitUntil: 'domcontentloaded', timeout: 240_000 })
  await expect(page.getByRole('heading', { name: 'Make this site yours.' })).toBeVisible({
    timeout: 30_000,
  })

  const continueButton = page.getByRole('button', { name: 'Continue' })
  await page.getByLabel('Bootstrap token').fill(token)
  await page.getByLabel('Owner email').fill('ux02-owner@owner.test')
  await expect(continueButton).toBeEnabled({ timeout: 15_000 })
  await continueButton.click()

  await page.getByLabel('Site or publication name').fill('UX02 Checkpoint Site')
  await page.getByLabel('Site slug').fill('ux02-checkpoint-site')
  await page.getByLabel('Primary URL').fill('http://localhost:3110')
  await page.getByRole('button', { name: 'Continue' }).click()
  // Brand step: defaults are fine; keep moving at walk cadence.
  await page.getByRole('button', { name: 'Continue' }).click()
  // Features step: defaults again.
  await page.getByRole('button', { name: 'Continue' }).click()

  // We are on the Finish step (index 4). Four saves were issued
  // (steps 1..4). With serialized saves they land in order: the
  // server draft must end at step 4, version 4, with the site name.
  await expect
    .poll(async () => (await readServerDraft(page))?.currentStep, { timeout: 60_000 })
    .toBe(4)
  const draft = await readServerDraft(page)
  expect(draft?.version).toBe(4)
  expect(draft?.answers?.name).toBe('UX02 Checkpoint Site')

  // And the false warning never appeared.
  await expect(page.getByText('changed in another tab')).toHaveCount(0)
})

test('UXF-033 two tabs: a genuinely stale tab still warns and cannot overwrite', async ({
  context,
}) => {
  test.setTimeout(600_000)
  const token = await resetInstallation()
  const tabA = await context.newPage()
  const tabB = await context.newPage()

  // Tab A starts setup and reaches the identity step (draft v1).
  await tabA.goto('/setup', { waitUntil: 'domcontentloaded', timeout: 240_000 })
  await expect(tabA.getByRole('heading', { name: 'Make this site yours.' })).toBeVisible({
    timeout: 30_000,
  })
  await tabA.getByLabel('Bootstrap token').fill(token)
  await tabA.getByLabel('Owner email').fill('ux02-taba@owner.test')
  const continueA = tabA.getByRole('button', { name: 'Continue' })
  await expect(continueA).toBeEnabled({ timeout: 15_000 })
  const saveA1 = tabA.waitForResponse(
    (response) =>
      response.url().includes('/api/setup/draft') && response.request().method() === 'PUT',
  )
  await continueA.click()
  expect((await saveA1).status()).toBe(200)

  // Tab B opens setup and restores the same draft (v1) — same browser
  // profile, so the draft claim is shared; the version is the guard.
  await tabB.goto('/setup', { waitUntil: 'domcontentloaded', timeout: 240_000 })
  await expect(tabB.getByRole('heading', { name: 'Site identity, domain & locale' })).toBeVisible({
    timeout: 30_000,
  })
  await tabB.getByLabel('Site or publication name').fill('Tab B Site')
  await tabB.getByLabel('Site slug').fill('tab-b-site')

  // Tab A fills its identity and advances: draft v2 with A's answers.
  await tabA.getByLabel('Site or publication name').fill('Tab A Site')
  await tabA.getByLabel('Site slug').fill('tab-a-site')
  await tabA.getByLabel('Primary URL').fill('http://localhost:3110')
  const saveA2 = tabA.waitForResponse(
    (response) =>
      response.url().includes('/api/setup/draft') && response.request().method() === 'PUT',
  )
  await tabA.getByRole('button', { name: 'Continue' }).click()
  expect((await saveA2).status()).toBe(200)

  // Tab B now tries to advance with its stale version: the server
  // must refuse, B must see the real warning, and A's draft must be
  // untouched.
  const saveB = tabB.waitForResponse(
    (response) =>
      response.url().includes('/api/setup/draft') && response.request().method() === 'PUT',
  )
  await tabB.getByRole('button', { name: 'Continue' }).click()
  expect((await saveB).status()).toBe(409)
  await expect(tabB.getByText('changed in another tab')).toBeVisible({ timeout: 15_000 })

  const draft = await readServerDraft(tabA)
  expect(draft?.version).toBe(2)
  expect(draft?.currentStep).toBe(2)
  expect(draft?.answers?.name).toBe('Tab A Site')

  await tabA.close()
  await tabB.close()
})
