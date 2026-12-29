import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'
import config from '@payload-config'
import sharp from 'sharp'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { uploadMedia } from '@/modules/media/workflow'
import { AppSpecSchema, canonicalAppJSON } from '@/modules/app-builder/contracts'
import { AppBuildIntents } from '@/modules/app-builder/build-intents'
import {
  AppBuildArtifacts,
  privateBuildArtifactStorage,
} from '@/modules/app-builder/build-artifacts'
import { authorizeBuildScope, buildScopeForSession } from '@/modules/app-builder/build-authority'
import type { AppSettingsPool } from '@/modules/app-builder/settings'
import staffFixture from '../fixtures/app-pro-v1/staff-b.json'

test('APP-01A owner saves and reopens settings, preserves offline edits and switches scoped apps', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(360_000)
  page.setDefaultTimeout(45_000)
  page.on('response', async (response) => {
    if (response.url().includes('/api/admin/app-builder'))
      console.log(
        'APP SETTINGS HTTP',
        response.status(),
        response.status() >= 400 ? (await response.json().catch(() => ({}))).error : '',
      )
  })
  if (!baseURL || process.env.LOCAL_E2E_TEST_MODE !== 'true') throw Error('Local E2E required.')
  const tag = randomUUID().slice(0, 8),
    payload = await getPayload({ config, key: 'app01a-browser-' + tag })
  const prior = await payload.findGlobal({ slug: 'site-settings', depth: 0, overrideAccess: true })
  try {
    const site = await payload.create({
      collection: 'sites',
      data: {
        name: 'App site ' + tag,
        slug: 'app-site-' + tag,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: ['thumbs_up'],
      },
      overrideAccess: true,
    })
    const other = await payload.create({
      collection: 'sites',
      data: {
        name: 'Other app site ' + tag,
        slug: 'other-app-site-' + tag,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: ['thumbs_up'],
      },
      overrideAccess: true,
    })
    const owner = await payload.create({
      collection: 'users',
      data: { email: 'app-owner-' + tag + '@example.test', role: 'owner', isGlobalOwner: true },
      overrideAccess: true,
    })
    const appConfig = loadConfig()
    const session = await createPasskeySession(
      { id: String(owner.id), email: owner.email },
      appConfig.payloadSecret,
      async (sessionId, expiresAt) => {
        await payload.db.pool.query(
          'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
          [sessionId, owner.id, expiresAt],
        )
      },
    )
    await context.addCookies([{ name: 'renegade-passkey', value: session.token, url: baseURL }])
    const bytes = await sharp({
      create: { width: 1024, height: 1024, channels: 3, background: '#123456' },
    })
      .png()
      .toBuffer()
    const asset = await uploadMedia(payload, appConfig, {
      user: owner as never,
      scope: { kind: 'site', siteId: String(site.id) },
      title: 'App brand ' + tag,
      originalFilename: 'app-brand.png',
      bytes,
    })
    await payload.updateGlobal({
      slug: 'site-settings',
      data: {
        canonicalOriginsBySite: {
          ...((prior.canonicalOriginsBySite as Record<string, string>) ?? {}),
          [String(site.id)]: 'https://app-' + tag + '.example.test',
          [String(other.id)]: 'https://other-' + tag + '.example.test',
        },
      },
      overrideAccess: true,
    })
    await page.setViewportSize({ width: 390, height: 844 })
    console.log('APP SETTINGS OPEN')
    await page.goto('/admin/app-builder', { timeout: 120_000 })
    await expect(page.getByRole('heading', { name: 'App Builder settings' })).toBeVisible()
    await page
      .getByRole('region', { name: 'App scope' })
      .getByRole('combobox', { name: 'Site', exact: true })
      .selectOption(String(site.id))
    await expect(
      page.getByText('Canonical domain: https://app-' + tag + '.example.test'),
    ).toBeVisible()
    const communityTerms = page.getByRole('region', { name: 'Community terms' })
    await expect(communityTerms).toContainText('Not configured')
    const publishTerms = communityTerms.getByRole('button', { name: 'Publish community terms' })
    await expect(publishTerms).toBeDisabled()
    await communityTerms
      .getByRole('textbox', { name: 'Community terms text' })
      .fill('Synthetic site rules: respect the other fixture members.')
    await expect(publishTerms).toBeDisabled()
    await communityTerms.getByRole('checkbox', { name: /I reviewed the text/ }).check()
    await publishTerms.click()
    await expect(communityTerms).toContainText('Published version 1', { timeout: 90000 })
    await expect(
      page.getByRole('status').filter({ hasText: 'Community terms saved.' }),
    ).toBeVisible()
    await page.getByLabel('App name', { exact: true }).fill('Reader ' + tag)
    await page.getByLabel('Short name', { exact: true }).fill('Reader')
    await page.getByLabel('Android application ID', { exact: true }).fill('com.example.app' + tag)
    await page.getByLabel('iOS bundle ID', { exact: true }).fill('com.example.ios' + tag)
    console.log('APP SETTINGS SELECT ASSET', String(asset.id))
    await page
      .getByRole('combobox', { name: 'Launcher icon (square)', exact: true })
      .selectOption(String(asset.id))
    await page
      .getByRole('combobox', { name: 'Splash image', exact: true })
      .selectOption(String(asset.id))
    await page.getByRole('button', { name: 'Move podcasts up' }).click()
    await page.getByRole('button', { name: 'Review and save' }).click()
    await expect(page.getByRole('region', { name: 'Review draft changes' })).toBeVisible()
    await page.getByRole('button', { name: 'Confirm save draft' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible({
      timeout: 60_000,
    })
    const saved = await payload.db.pool.query(
      'SELECT a.app_id,r.spec FROM app_builder_apps a JOIN app_builder_revisions r ON r.site_id=a.site_id AND r.app_id=a.app_id AND r.revision=a.latest_revision WHERE a.site_id=$1 AND a.audience=$2',
      [site.id, 'reader'],
    )
    expect(saved.rows[0].spec.navigation).toEqual(['podcasts', 'articles'])
    expect(saved.rows[0].spec.icon.mediaId).toBe(String(asset.id))
    await page.reload()
    await page
      .getByRole('region', { name: 'App scope' })
      .getByRole('combobox', { name: 'Site', exact: true })
      .selectOption(String(site.id))
    await expect(page.getByLabel('App name', { exact: true })).toHaveValue('Reader ' + tag)
    await expect(communityTerms.getByRole('textbox', { name: 'Community terms text' })).toHaveValue(
      'Synthetic site rules: respect the other fixture members.',
    )
    await expect(page.getByLabel('Android application ID', { exact: true })).toBeDisabled()
    await expect(page.getByText('Simulation only. Not an installed app.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Export validated settings' })).toBeDisabled()
    await expect(
      page.getByRole('button', { name: 'Download Android source kit (not APK)' }),
    ).toBeDisabled()
    await page.getByRole('button', { name: 'Create one-use preview code' }).click()
    const pair = await page.getByLabel('Preview code', { exact: true }).inputValue()
    await page.getByLabel('Redeem preview code').fill(pair)
    await page.getByRole('button', { name: 'Open paired simulation' }).click()
    await expect(page.getByRole('region', { name: 'Paired app simulation' })).toContainText(
      'Reader ' + tag,
    )
    await page.getByRole('button', { name: 'Close paired simulation' }).click()
    await page.getByLabel('Redeem preview code').fill(pair)
    await page.getByRole('button', { name: 'Open paired simulation' }).click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Preview code is expired' }),
    ).toBeVisible()

    await page.getByLabel('App name', { exact: true }).fill('Unsaved offline name')
    await context.setOffline(true)
    await expect(
      page.getByText('Offline. Your unsaved edits stay here. Reconnect to save.'),
    ).toBeVisible()
    await expect(page.getByLabel('App name', { exact: true })).toHaveValue('Unsaved offline name')
    await context.setOffline(false)
    await page
      .getByRole('region', { name: 'App scope' })
      .getByRole('combobox', { name: 'Site', exact: true })
      .selectOption(String(other.id))
    await page.getByRole('button', { name: 'Keep editing' }).click()
    await expect(page.getByLabel('App name', { exact: true })).toHaveValue('Unsaved offline name')
    await page
      .getByRole('region', { name: 'App scope' })
      .getByRole('combobox', { name: 'Site', exact: true })
      .selectOption(String(other.id))
    await page.getByRole('button', { name: 'Discard and switch' }).click()
    await expect(
      page.getByText('Canonical domain: https://other-' + tag + '.example.test'),
    ).toBeVisible()
    await expect(communityTerms).toContainText('Not configured')
    await expect(communityTerms.getByRole('textbox', { name: 'Community terms text' })).toHaveValue(
      '',
    )
    await expect(page.getByLabel('App name', { exact: true })).not.toHaveValue(
      'Unsaved offline name',
    )
    expect(
      await page
        .getByRole('combobox', { name: 'Launcher icon (square)', exact: true })
        .locator('option')
        .count(),
    ).toBe(1)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
    const staff = AppSpecSchema.parse({
      ...staffFixture,
      features: [...staffFixture.features, 'publishing', 'moderation', 'job-actions'],
      siteId: String(site.id),
      appId: randomUUID(),
      origin: 'https://app-' + tag + '.example.test',
      androidId: 'com.example.staff' + tag,
      iosId: 'com.example.staff' + tag,
      name: 'Staff ' + tag,
      icon: { ...staffFixture.icon, mediaId: String(asset.id) },
      splash: { ...staffFixture.splash, mediaId: String(asset.id) },
    })
    const hash = createHash('sha256').update(canonicalAppJSON(staff)).digest('hex')
    await payload.db.pool.query(
      "INSERT INTO app_builder_apps(site_id,app_id,audience,latest_revision,android_id,version_code) VALUES($1,$2,'staff',1,$3,1)",
      [site.id, staff.appId, staff.androidId],
    )
    await payload.db.pool.query(
      'INSERT INTO app_builder_revisions(site_id,app_id,revision,spec,spec_digest,request_digest,idempotency_key,actor_id) VALUES($1,$2,1,$3,$4,$4,$5,$6)',
      [site.id, staff.appId, JSON.stringify(staff), hash, randomUUID(), owner.id],
    )
    await payload.db.pool.query(
      'INSERT INTO app_builder_domain_proofs(site_id,origin,challenge_hash,challenge_expires,verified_until) VALUES($1,$2,$3,$4,$4)',
      [site.id, staff.origin, 'a'.repeat(64), new Date(Date.now() + 3600_000)],
    )
    await page
      .getByRole('region', { name: 'App scope' })
      .getByRole('combobox', { name: 'Site', exact: true })
      .selectOption(String(site.id))
    await expect(page.getByLabel('App name', { exact: true })).toHaveValue('Reader ' + tag)
    await page.setViewportSize({ width: 320, height: 860 })
    const reviewBuild = page.getByRole('button', { name: 'Review Android APK build' })
    await expect(reviewBuild).toBeEnabled()
    const reviewResponse = page.waitForResponse(
      (r) =>
        r.url().includes('/api/admin/app-builder') &&
        r.request().method() === 'POST' &&
        (r.request().postData() ?? '').includes('build-review'),
    )
    await reviewBuild.focus()
    await page.keyboard.press('Enter')
    const buildReview = page.getByRole('region', { name: 'Android build review' })
    await expect(buildReview).toContainText(
      'APK runner is not configured. No APK will be generated.',
    )
    await expect(buildReview.getByRole('button', { name: 'Confirm APK build' })).toBeDisabled()
    const privacy = page.getByRole('region', { name: 'Privacy choices' })
    if (await privacy.isVisible())
      await privacy.getByRole('button', { name: 'Reject non-essential' }).click()
    // Real browser/owner download boundary with a synthetic executor contract receipt.
    // Native binary compilation and signer acceptance are separately proven by APP-02.
    const reviewed = await (await reviewResponse).json()
    const readerSpec = AppSpecSchema.parse(saved.rows[0].spec)
    const buildScope = (await buildScopeForSession(payload, readerSpec, {
      actorId: String(owner.id),
      sessionId: session.sessionId,
    }))!
    expect(buildScope).toBeTruthy()
    const appPool = (payload.db as unknown as { pool: AppSettingsPool }).pool
    const builds = new AppBuildIntents(
      appPool,
      (s) => authorizeBuildScope(payload, s),
      () => true,
    )
    const run = await builds.executeReviewed(buildScope, reviewed.id, reviewed.digest, randomUUID())
    const claim = (await builds.claim('browser-download-fixture', 60, run.id))!
    expect(
      await builds.recordPreparedSource(
        run.id,
        'browser-download-fixture',
        claim.epoch,
        'f'.repeat(64),
        100,
      ),
    ).toBe(true)
    const binary = Buffer.from('synthetic browser artifact receipt ' + tag),
      binaryDigest = createHash('sha256').update(binary).digest('hex')
    const artifacts = new AppBuildArtifacts(
      appPool,
      privateBuildArtifactStorage(appConfig),
      (s) => authorizeBuildScope(payload, s),
      () => true,
      async (b, a) => Buffer.from(b).equals(binary) && a.signerFingerprint === 'a'.repeat(64),
    )
    await artifacts.promote(run.id, 'browser-download-fixture', claim.epoch, binary, {
      protocol: readerSpec.protocol,
      siteId: readerSpec.siteId,
      appId: readerSpec.appId,
      origin: readerSpec.origin,
      audience: readerSpec.audience,
      jobId: run.id,
      intentDigest: claim.intentDigest,
      specDigest: claim.intent.specDigest,
      target: 'android',
      output: 'apk',
      artifactDigest: binaryDigest,
      artifactBytes: binary.length,
      builderVersion: 'browser-contract-fixture',
      signerFingerprint: 'a'.repeat(64),
      completedAt: new Date().toISOString(),
    })
    await page.reload()
    const buildStatus = page.getByRole('region', { name: 'Android build status' })
    await expect(buildStatus).toContainText('Build: succeeded (100%)')
    await expect(buildStatus).toContainText(binaryDigest)
    const artifactDownload = page.waitForEvent('download')
    const verified = buildStatus.getByRole('button', { name: 'Download verified APK' })
    await verified.focus()
    await page.keyboard.press('Enter')
    const artifactFile = await artifactDownload
    expect(artifactFile.suggestedFilename()).toBe('renegade-app.apk')
    expect(await readFile((await artifactFile.path())!)).toEqual(binary)
    await expect(
      page.getByRole('status').filter({ hasText: 'Verified APK downloaded.' }),
    ).toBeFocused()

    const signing = page.getByRole('region', { name: 'Signing references' })
    await signing.getByRole('button', { name: 'Load signing references' }).click()
    await expect(signing).toContainText('Public signing references loaded')
    await signing.getByLabel('Distribution channel').selectOption('android-direct')
    await signing.getByLabel('Public certificate SHA-256').fill('c'.repeat(64))
    const signingSave = signing.getByRole('button', { name: 'Save public signing reference' })
    await expect(signingSave).toBeDisabled()
    await signing.getByRole('checkbox', { name: /I reviewed the exact app identity/ }).check()
    await signingSave.focus()
    await page.keyboard.press('Enter')
    await expect(signing).toContainText(
      'Public signing reference saved. Unverified; signing remains disabled.',
    )
    await signing.getByRole('checkbox', { name: /I reviewed the exact app identity/ }).check()
    await signing.getByRole('button', { name: 'Disable signing reference' }).click()
    await expect(signing).toContainText(
      'Public signing reference disabled. Fingerprint history retained.',
    )
    const submission = page.getByRole('region', { name: 'Submission preparation' })
    await submission.getByRole('button', { name: 'Prepare submission review packet' }).focus()
    await page.keyboard.press('Enter')
    await expect(submission).toContainText('Review packet saved. Not submitted')
    await expect(submission).toContainText('Readiness: blocked. Submission: not submitted.')
    await submission.getByRole('button', { name: 'Reopen saved packet' }).focus()
    await page.keyboard.press('Enter')
    await expect(submission).toContainText('Saved preparation packet reopened')
    const submissionDownload = page.waitForEvent('download')
    await submission.getByRole('button', { name: 'Download review packet (not submitted)' }).focus()
    await page.keyboard.press('Enter')
    const submissionFile = await submissionDownload
    const submissionJSON = JSON.parse((await readFile((await submissionFile.path())!)).toString())
    expect(submissionJSON.packet.submission.state).toBe('not-submitted')
    expect(submissionJSON.packet.artifact).toBeNull()
    const appleDownload = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download Apple source kit (not IPA)' }).focus()
    await page.keyboard.press('Enter')
    const appleFile = await appleDownload
    expect(appleFile.suggestedFilename()).toBe('renegade-apple-source.zip')
    expect(
      (await readFile((await appleFile.path())!)).includes(
        Buffer.from('Renegade.xcodeproj/project.pbxproj'),
      ),
    ).toBe(true)
    const sourceButton = page.getByRole('button', { name: 'Download Android source kit (not APK)' })
    await expect(sourceButton).toBeEnabled()
    await sourceButton.focus()
    const sourceDownload = page.waitForEvent('download')
    await page.keyboard.press('Enter')
    const downloaded = await sourceDownload
    expect(downloaded.suggestedFilename()).toBe('renegade-android-source.zip')
    const zip = await readFile((await downloaded.path())!)
    expect(zip.readUInt32LE(0)).toBe(0x04034b50)
    expect(zip.includes(Buffer.from('README-source-kit.txt'))).toBe(true)
    expect(zip.includes(Buffer.from('NOT an APK'))).toBe(true)
    await expect(
      page.getByRole('status').filter({ hasText: 'Android project source exported.' }),
    ).toBeFocused()
    await page.getByRole('combobox', { name: 'App audience' }).selectOption('staff')
    await expect(page.getByRole('button', { name: 'Download verified APK' })).toHaveCount(0)
    await page.setViewportSize({ width: 320, height: 860 })
    const grants = page.getByRole('region', { name: 'Staff mobile dashboard access' })
    await expect(grants).toBeVisible()
    const field = grants.getByRole('textbox', { name: /Operator user ID/ })
    await field.fill(String(owner.id))
    await grants.getByRole('button', { name: 'Load current access' }).focus()
    await page.keyboard.press('Enter')
    await expect(grants).toContainText('Dashboard denied.')
    const saveGrant = grants.getByRole('button', { name: 'Save mobile access' })
    await expect(saveGrant).toBeDisabled()
    await grants.getByRole('checkbox', { name: 'Allow dashboard draft counts' }).check()
    await grants.getByRole('checkbox', { name: 'Read draft revisions' }).check()
    await grants.getByRole('checkbox', { name: 'Submit revisions for review' }).check()
    await grants.getByRole('checkbox', { name: 'Review change proposal diffs' }).check()
    await grants.getByRole('checkbox', { name: 'Accept or reject reviewed proposals' }).check()
    await grants
      .getByRole('checkbox', {
        name: 'Publish approved revisions after verified passkey confirmation',
      })
      .check()
    await grants.getByRole('checkbox', { name: /Moderate only rooms/ }).check()
    await grants.getByRole('checkbox', { name: /Upload and resume media/ }).check()
    await grants.getByRole('checkbox', { name: /Review allowed local media jobs/ }).check()
    await grants.getByRole('checkbox', { name: /Retry failed allowed jobs/ }).check()
    await grants.getByRole('checkbox', { name: /Cancel queued allowed jobs/ }).check()
    await grants.getByRole('checkbox', { name: /I reviewed this operator/ }).check()
    await context.setOffline(true)
    await expect(saveGrant).toBeDisabled()
    await context.setOffline(false)
    await expect(saveGrant).toBeEnabled()
    await saveGrant.focus()
    await page.keyboard.press('Enter')
    await expect(grants).toContainText('Permission revision: 1. Dashboard allowed.', {
      timeout: 30000,
    })
    await expect(grants.getByRole('status')).toBeFocused()
    await grants.getByRole('checkbox', { name: 'Allow dashboard draft counts' }).uncheck()
    await grants.getByRole('checkbox', { name: 'Read draft revisions' }).uncheck()
    await grants.getByRole('checkbox', { name: 'Submit revisions for review' }).uncheck()
    await grants.getByRole('checkbox', { name: 'Review change proposal diffs' }).uncheck()
    await grants.getByRole('checkbox', { name: 'Accept or reject reviewed proposals' }).uncheck()
    await grants
      .getByRole('checkbox', {
        name: 'Publish approved revisions after verified passkey confirmation',
      })
      .uncheck()
    await grants.getByRole('checkbox', { name: /Moderate only rooms/ }).uncheck()
    await grants.getByRole('checkbox', { name: /Upload and resume media/ }).uncheck()
    await grants.getByRole('checkbox', { name: /Review allowed local media jobs/ }).uncheck()
    await grants.getByRole('checkbox', { name: /Retry failed allowed jobs/ }).uncheck()
    await grants.getByRole('checkbox', { name: /Cancel queued allowed jobs/ }).uncheck()
    await grants.getByRole('checkbox', { name: /I reviewed this operator/ }).check()
    await saveGrant.click()
    await expect(grants).toContainText('Permission revision: 2. Dashboard denied.', {
      timeout: 30000,
    })
    expect(await grants.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(
      (
        await payload.db.pool.query(
          'SELECT dashboard,moderation,media_upload,job_actions,editorial_actions FROM app_builder_staff_grants WHERE site_id=$1 AND app_id=$2 ORDER BY revision',
          [site.id, staff.appId],
        )
      ).rows,
    ).toEqual([
      {
        dashboard: true,
        moderation: true,
        media_upload: true,
        job_actions: ['cancel', 'read', 'retry'],
        editorial_actions: ['proposal-decide', 'proposal-read', 'publish', 'read', 'submit'],
      },
      {
        dashboard: false,
        moderation: false,
        media_upload: false,
        job_actions: [],
        editorial_actions: [],
      },
    ])
  } finally {
    await context.setOffline(false)
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: prior.canonicalOriginsBySite ?? {} },
      overrideAccess: true,
    })
    await payload.destroy()
  }
})
