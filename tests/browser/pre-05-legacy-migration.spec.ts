import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import {
  executeLegacyMigration,
  PayloadLegacyMigrationStore,
} from '@/modules/portability/legacy-migration'
import { rollbackLegacyMigration } from '@/modules/portability/legacy-migration/pipeline'

test('PRE-05: Legacy Site Migration & Presentation Reconstruction review UI, side-by-side reconciliation, quarantine viewer, verify, activation, and rollback', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000)
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)

  // 1. Setup admin passkey auth session. The migration review page is
  // gated on global ownership in a multi-site database by design
  // (canMigrateLegacySite: a per-site grant is insufficient while
  // foreign sites exist), so the session must be a genuine global
  // owner — the grabbed first user is only a scoped operator.
  const user = (await payload.create({
    collection: 'users',
    data: { email: `pre-05-owner-${suffix}@renegade.test`, role: 'owner', isGlobalOwner: true },
    overrideAccess: true,
  } as never)) as unknown as { id: string | number; email?: string }
  expect(user).toBeTruthy()

  const session = await createPasskeySession(
    { id: String(user.id), email: String(user.email) },
    loadConfig().payloadSecret,
    async (sessionId, expiresAt) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)',
        [sessionId, user.id, expiresAt],
      )
    },
  )

  await context.addCookies([
    { name: 'renegade-passkey', value: session.token, url: 'http://localhost:3110' },
  ])

  // 2. Load fixture and run migration pipeline up to execution stage
  const fixturePath = join(process.cwd(), 'tests/fixtures/legacy-migration/wordpress-fixture.xml')
  const themeMappingPath = join(process.cwd(), 'tests/fixtures/legacy-migration/theme-mapping.json')
  const wxrContent = readFileSync(fixturePath, 'utf8')
  const themeMapping = JSON.parse(readFileSync(themeMappingPath, 'utf8'))

  const store = new PayloadLegacyMigrationStore(payload)
  const executed = await executeLegacyMigration(
    {
      wxr: wxrContent,
      themeMapping,
    },
    store,
    {
      targetSiteMode: 'new-isolated-site',
      newSiteName: `Browser Review Site ${suffix}`,
      newSiteSlug: `browser-review-${suffix}`,
      remoteMediaDownloadAllowed: false,
    },
  )

  const runId = executed.runId
  const siteId = executed.createdEntityIds.siteId
  expect(runId).toBeDefined()
  expect(siteId).toBeTruthy()

  const importedCounts = async () => {
    const options = { where: { site: { equals: siteId } }, overrideAccess: true } as const
    const [content, redirects, layouts] = await Promise.all([
      payload.count({ collection: 'content', ...options }),
      payload.count({ collection: 'public-redirects', ...options }),
      payload.count({ collection: 'page-layouts', ...options }),
    ])
    return {
      content: content.totalDocs,
      redirects: redirects.totalDocs,
      layouts: layouts.totalDocs,
    }
  }
  let rolledBackThroughUi = false

  try {
    // A reviewed dry run must leave a path to import, but editing the source invalidates it.
    await page.goto('/admin/migration')
    const source = page.getByRole('textbox', { name: 'WordPress XML content' })
    await source.fill(wxrContent)
    const [preflight] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/migration/legacy/preflight',
      ),
      page.getByRole('button', { name: /dry-run preflight/i }).click(),
    ])
    expect(preflight.ok(), await preflight.text()).toBe(true)
    const reviewImport = page.getByRole('button', { name: 'Review import into an isolated site' })
    await expect(reviewImport).toBeVisible()
    await reviewImport.click()
    const importReview = page.getByRole('alertdialog', { name: 'A new isolated Renegade site' })
    await expect(importReview).toContainText('keep traffic away while reviewing.')
    await importReview.getByRole('button', { name: 'Cancel' }).click()
    await source.fill(wxrContent + '\n')
    await expect(reviewImport).toHaveCount(0)
    await expect(
      page.getByText('The source changed. Run a new dry run before importing.'),
    ).toBeVisible()

    // 3. Navigate to the Legacy Migration Review page
    await page.goto(`/admin/migration?runId=${runId}`)

    // 4. Verify Header, Run ID, and Initial Stage
    await expect(page.getByText('Legacy Site Migration Review')).toBeVisible()
    await expect(page.getByText(`Run ID: ${runId}`)).toBeVisible()
    await expect(page.getByText('executed', { exact: false })).toBeVisible()

    // 5. Verify Metrics Bar
    await expect(page.getByText('Posts & Pages')).toBeVisible()
    await expect(page.getByText('Taxonomy')).toBeVisible()
    await expect(page.getByText('Quarantined', { exact: true })).toBeVisible()

    // 6. Verify Acceptance Checklist section
    await expect(page.getByText('Acceptance Checklist')).toBeVisible()
    await expect(page.getByText('Content counts & checksums reconciled')).toBeVisible()
    await expect(page.getByText('URLs & redirects loop-free')).toBeVisible()
    await expect(page.getByText('Templates use registered components only')).toBeVisible()
    await expect(page.getByText('No arbitrary PHP / scripts / styles execution')).toBeVisible()

    // 7. Verify Side-by-Side Reconciliation Table
    await expect(page.getByText('Source & Renegade Reconciliation')).toBeVisible()
    await expect(page.getByText('Investigating Algorithmic Censorship').first()).toBeVisible()
    await expect(page.getByText('About Our Newsroom').first()).toBeVisible()

    // 8. Test Presentation Tab
    await page.getByRole('button', { name: /presentation/i }).click()
    await expect(page.getByText('Derived Design Tokens')).toBeVisible()
    await expect(page.getByText('Serif Editorial')).toBeVisible()
    await expect(page.getByText('Reconstructed Templates')).toBeVisible()
    await expect(page.getByText('Page Template')).toBeVisible()
    await expect(page.getByText('Post Template')).toBeVisible()

    // 9. Test Redirects Tab
    await page.getByRole('button', { name: /redirects/i }).click()
    await expect(page.getByText('Preserved URLs & Redirect Plan')).toBeVisible()
    await expect(page.getByText('/2026/08/investigating-algorithmic-censorship')).toBeVisible()
    await expect(page.getByText('/articles/investigating-algorithmic-censorship')).toBeVisible()
    await expect(page.getByText('308', { exact: false }).first()).toBeVisible()

    // 10. Test Quarantined Artifacts Tab
    await page.getByRole('button', { name: /quarantined/i }).click()
    await expect(page.getByText('Quarantined Artifacts Viewer')).toBeVisible()
    await expect(page.getByText('contact-form-7', { exact: false }).first()).toBeVisible()
    await expect(page.getByText('woocommerce', { exact: false }).first()).toBeVisible()
    await expect(
      page.getByText('Arbitrary PHP code execution is disabled', { exact: false }),
    ).toBeVisible()

    // 11. Trigger "Verify Reconciliation"
    const verifyBtn = page.getByRole('button', { name: /verify reconciliation/i })
    await expect(verifyBtn).toBeVisible()
    const [verification] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname ===
            `/api/migration/legacy/verify/${encodeURIComponent(runId)}`,
      ),
      verifyBtn.click(),
    ])
    expect(verification.ok()).toBe(true)

    // Wait for stage to update to 'verified'
    await expect(page.getByText('verified', { exact: false }).first()).toBeVisible()

    // 12. Trigger "Activate Migration" (Deliberate human activation)
    const activateBtn = page.getByRole('button', { name: /activate migration/i })
    await expect(activateBtn).toBeVisible()
    await activateBtn.press('Enter')
    const activateReview = page.getByRole('alertdialog', { name: /Browser Review Site/ })
    // UX2-11 (UXF-012) replaced the hard-coded "public redirect(s)"
    // copy with the run's real counts and the plain statement that
    // the run's redirects go public at activation; assert that
    // intended wording (CI-FIX-319 updated this stale expectation).
    await expect(activateReview).toContainText('created by this run go public')
    await expect(activateReview.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(activateReview).toHaveCount(0)
    await expect(activateBtn).toBeFocused()
    await activateBtn.click()
    const [activation] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname ===
            `/api/migration/legacy/activate/${encodeURIComponent(runId)}`,
      ),
      activateReview.getByRole('button', { name: 'Activate and make public' }).click(),
    ])
    expect(activation.ok()).toBe(true)

    // Wait for stage to update to 'activated'
    await expect(page.getByText('activated', { exact: false }).first()).toBeVisible()
    await expect(page.getByText('Migration activated')).toBeVisible()
    await page.getByRole('button', { name: 'Review migration rollback' }).click()
    const rollbackReview = page.getByRole('alertdialog', { name: /Browser Review Site/ })
    await expect(rollbackReview).toContainText('The site created by this run is also removed.')
    await expect(rollbackReview).toContainText('There is no automatic undo.')
    await rollbackReview.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByText('Migration activated')).toBeVisible()
    const beforeRollback = await importedCounts()
    expect(beforeRollback.content).toBeGreaterThan(0)
    expect(beforeRollback.redirects).toBeGreaterThan(0)
    expect(beforeRollback.layouts).toBeGreaterThan(0)

    // Exercise the actual operator action; a successful response alone isn't proof.
    await page.getByRole('button', { name: 'Review migration rollback' }).click()
    const [rollback] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname ===
            `/api/migration/legacy/rollback/${encodeURIComponent(runId)}`,
      ),
      rollbackReview.getByRole('button', { name: 'Remove this migration’s records' }).click(),
    ])
    expect(rollback.ok(), await rollback.text()).toBe(true)
    await expect(page.getByTestId('action-notification')).toContainText(
      'The site created by this run was removed.',
    )
    expect((await store.getMigrationRun(runId))?.stage).toBe('rolled-back')
    expect(await store.findSite(String(siteId))).toBeNull()
    expect(await importedCounts()).toEqual({ content: 0, redirects: 0, layouts: 0 })
    rolledBackThroughUi = true
  } finally {
    // Cleanup remains independent if the browser action wasn't reached or failed.
    if (!rolledBackThroughUi) {
      await rollbackLegacyMigration(runId, store, 'lead-editor@renegade.dev').catch(() => {})
    }
    await payload.db.pool
      .query('DELETE FROM admin_sessions WHERE id = $1', [session.sessionId])
      .catch(() => {})
  }
})
