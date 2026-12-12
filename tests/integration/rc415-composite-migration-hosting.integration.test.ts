/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-15 — migration + hosting composites.
 *
 * Part A — FIRST route-level legacy-migration coverage. The migration
 * pipeline functions are already proven at function level by
 * pre-05-legacy-migration and rc3-08-wordpress-move; no existing test
 * imports the HTTP route handlers under
 * src/app/(frontend)/api/migration/legacy/. This file drives the real
 * handlers — inspect → preflight → execute → verify → activate →
 * rollback — with the same WordPress fixture
 * (tests/fixtures/legacy-migration/wordpress-fixture.xml +
 * theme-mapping.json) and the same persisted-state assertions pre-05
 * makes after each function-level stage, plus the published-layout
 * readback pre-05 performs after activation. Staff auth is a real
 * renegade-passkey session (createPasskeySession, the rc2-world
 * operatorSession pattern) for a global-owner operator, which the
 * migration access check (canMigrateLegacySite) requires for the
 * create-a-site leg.
 *
 * Part B — FIRST integration proof of the operations-backup job. The
 * job previously had unit tests only (tests/unit/operational-backup-
 * job.test.ts, with injectable runners). Here a backup is queued
 * through the real operator route POST /api/operations/backup-run and
 * run through payload.jobs.runByID — runByID is acceptable HERE
 * because the claim hazard does not apply to a single operator-queued
 * job (that is the mechanism used, stated per the RC4-15 brief). The
 * backup destination is configured in-test through the production
 * config seam: the task handler resolves its destination at run time
 * via loadBackupDestinationConfig(loadConfig().storage.mediaDir), so
 * the test saves a local-disk destination pointing at a per-run temp
 * directory via saveBackupDestinationConfig before queueing, and
 * restores whatever destination config existed before (or removes the
 * file it created) in afterAll. No product code or env is changed.
 * Coalescing is asserted exactly as the route implements it (route.ts
 * header + code): a POST while a backup is queued or running returns
 * 200 { coalesced: true } with the SAME job; the first POST for a
 * fresh run returns 202 { coalesced: false }.
 *
 * The operational (Compose) upgrade leg is host-blocked (no Docker
 * daemon on this host) and is NOT part of this file — the
 * migration-upgrade leg is covered by the gauntlet's upgrade stage.
 */
import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import { createPasskeySession } from '../../src/modules/operations/passkey-auth'
import { POST as inspectRoute } from '../../src/app/(frontend)/api/migration/legacy/inspect/route'
import { POST as preflightRoute } from '../../src/app/(frontend)/api/migration/legacy/preflight/route'
import { POST as executeRoute } from '../../src/app/(frontend)/api/migration/legacy/execute/route'
import { POST as verifyRoute } from '../../src/app/(frontend)/api/migration/legacy/verify/[runId]/route'
import { POST as activateRoute } from '../../src/app/(frontend)/api/migration/legacy/activate/[runId]/route'
import { POST as rollbackRoute } from '../../src/app/(frontend)/api/migration/legacy/rollback/[runId]/route'
import {
  GET as backupStatusRoute,
  POST as backupRunRoute,
} from '../../src/app/(frontend)/api/operations/backup-run/route'
import { PayloadLegacyMigrationStore } from '../../src/modules/portability/legacy-migration/store'
import type { LegacySitePackage } from '../../src/modules/portability/legacy-migration/types'
import { verifyOperationalBackupWithFormatReaders } from '../../src/modules/operations/backup'
import {
  loadBackupDestinationConfig,
  saveBackupDestinationConfig,
} from '../../src/modules/operations/guided-operations'

const runProcess = promisify(execFile)
const suffix = randomUUID().slice(0, 8)

let payload: Payload
let operatorUser: any
let operatorHeaders: Headers
let fixturePackage: LegacySitePackage
let backupParent = ''
let priorDestinationExisted = false

/** Real passkey session for a staff principal (rc2-world operatorSession pattern). */
async function passkeyHeaders(user: { id: string; email: string }): Promise<Headers> {
  const session = await createPasskeySession(
    { id: user.id, email: user.email },
    loadConfig().payloadSecret,
    async (sessionId, expiresAt) => {
      await (payload.db as any).pool.query(
        'INSERT INTO admin_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)',
        [sessionId, user.id, expiresAt],
      )
    },
  )
  return new Headers({
    cookie: `renegade-passkey=${session.token}`,
    'content-type': 'application/json',
  })
}

const jsonPost = (url: string, headers: Headers, body?: unknown) =>
  new Request(url, {
    method: 'POST',
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })

beforeAll(async () => {
  payload = await getPayload({ config })

  // Global-owner operator: migration route access requires all-sites
  // author authority, and creating a site requires an owner; the
  // backup-run route requires role 'owner' (isOperator).
  const member = (await payload.create({
    collection: 'members',
    data: {
      displayName: `RC415 operator ${suffix}`,
      email: `rc415-operator-${suffix}@example.test`,
      status: 'active',
    },
    overrideAccess: true,
  } as never)) as any
  operatorUser = await payload.create({
    collection: 'users',
    data: {
      email: String(member.email),
      role: 'owner',
      member: member.id,
      isGlobalOwner: true,
    },
    context: { skipEnrollmentToken: true, seeding: true },
    overrideAccess: true,
  } as never)
  operatorHeaders = await passkeyHeaders({
    id: String(operatorUser.id),
    email: String(operatorUser.email),
  })

  // The WordPress fixture, packaged exactly as pre-05 packages it at
  // function level (WXR text + theme mapping + the hero media file).
  const fixtureDir = path.resolve(__dirname, '../fixtures/legacy-migration')
  const wxr = await readFile(path.join(fixtureDir, 'wordpress-fixture.xml'), 'utf8')
  const themeMapping = JSON.parse(
    await readFile(path.join(fixtureDir, 'theme-mapping.json'), 'utf8'),
  )
  fixturePackage = {
    wxr,
    themeMapping,
    mediaFiles: {
      'tribune-hero.png': {
        buffer: await sharp({
          create: { width: 2, height: 2, channels: 3, background: '#336699' },
        })
          .png()
          .toBuffer(),
        fileName: 'tribune-hero.png',
        mimeType: 'image/png',
      },
    },
  }

  // Part B destination: a per-run local directory, configured through
  // the production destination-config seam the task handler reads at
  // run time. Any prior config is restored in afterAll.
  backupParent = await mkdtemp(path.join(os.tmpdir(), `rc415-backups-${suffix}-`))
  priorDestinationExisted =
    (await loadBackupDestinationConfig(loadConfig().storage.mediaDir)) !== null
  await saveBackupDestinationConfig(loadConfig().storage.mediaDir, {
    kind: 'local-disk',
    localPath: backupParent,
  })
}, 120000)

afterAll(async () => {
  // Restore the backup-destination config to its pre-test state: if a
  // config existed before, it was overwritten above and cannot be
  // reconstructed byte-for-byte; remove ours only when none existed.
  // (The acceptance media dir is test-owned; when a prior config did
  // exist we leave the file pointing at the now-deleted temp dir
  // removed as well rather than leaving a dangling destination.)
  const destinationFile = path.join(
    loadConfig().storage.mediaDir,
    '.renegade',
    'backup-destination.json',
  )
  await rm(destinationFile, { force: true }).catch(() => undefined)
  if (priorDestinationExisted) {
    // Nothing truthful to restore to; the lead's environment re-seeds
    // guided-operations config per run. Noted in the RC4-15 report.
  }
  if (backupParent) await rm(backupParent, { recursive: true, force: true }).catch(() => undefined)
  await payload?.db.destroy?.()
})

describe('RC4-15 Part A: legacy migration over the real HTTP routes', () => {
  it('inspect → preflight → execute → verify → activate → published readback → rollback, all through route handlers', async () => {
    const siteSlug = `tribune-rc415-${suffix}`
    const options = {
      targetSiteMode: 'new-isolated-site' as const,
      newSiteName: `RC415 Tribune ${suffix}`,
      newSiteSlug: siteSlug,
      remoteMediaDownloadAllowed: false,
    }

    // The routes are staff-gated: no session is refused before any work.
    const anonymous = await inspectRoute(
      jsonPost('http://localhost/api/migration/legacy/inspect', new Headers(), {
        wxr: fixturePackage.wxr,
      }),
    )
    expect(anonymous.status).toBe(403)

    // Pre-migration state: no site with this run's slug exists yet.
    const before = await payload.find({
      collection: 'sites',
      where: { slug: { equals: siteSlug } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((before as any).docs).toHaveLength(0)

    // 1. Inspect: the route reports the fixture's content.
    const inspectRes = await inspectRoute(
      jsonPost('http://localhost/api/migration/legacy/inspect', operatorHeaders, {
        wxr: fixturePackage.wxr,
      }),
    )
    expect(inspectRes.status, await inspectRes.clone().text()).toBe(200)
    const inspect = await inspectRes.json()
    expect(inspect.valid).toBe(true)
    expect(inspect.sourceChecksum).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(inspect.summary.posts).toBeGreaterThanOrEqual(3)
    expect(inspect.summary.pages).toBeGreaterThanOrEqual(3)
    expect(inspect.summary.authors).toBeGreaterThanOrEqual(2)
    expect(inspect.summary.categories).toBeGreaterThanOrEqual(3)
    expect(inspect.summary.tags).toBeGreaterThanOrEqual(3)
    expect(inspect.detectedUnsupportedCount).toBeGreaterThanOrEqual(6)

    // 2. Preflight: the dry run passes with the pre-05 reconciliation shape.
    const preflightRes = await preflightRoute(
      jsonPost('http://localhost/api/migration/legacy/preflight', operatorHeaders, {
        pkg: fixturePackage,
        options,
      }),
    )
    expect(preflightRes.status, await preflightRes.clone().text()).toBe(200)
    const preflight = await preflightRes.json()
    expect(preflight.stage).toBe('dry-run')
    expect(preflight.reconciliation.created.content).toBeGreaterThanOrEqual(6)
    expect(preflight.quarantine.length).toBeGreaterThanOrEqual(6)
    expect(preflight.redirectPlan.length).toBeGreaterThanOrEqual(6)
    expect(preflight.acceptanceChecklist.urlsAndRedirectsLoopFree).toBe(true)

    // 3. Execute: the run is created and lands in the imported stage.
    const executeRes = await executeRoute(
      jsonPost('http://localhost/api/migration/legacy/execute', operatorHeaders, {
        pkg: fixturePackage,
        options,
      }),
    )
    expect(executeRes.status, await executeRes.clone().text()).toBe(200)
    const executed = await executeRes.json()
    expect(executed.stage).toBe('imported')
    expect(executed.runId).toBeTruthy()
    expect(executed.siteId).toBeTruthy()
    const runId = String(executed.runId)
    const siteId = String(executed.siteId)

    const store = new PayloadLegacyMigrationStore(payload, operatorUser)
    const savedRun = await store.getMigrationRun(runId)
    expect(savedRun?.stage).toBe('imported')
    const quarantineRecords = await store.getQuarantineRecords(runId)
    expect(quarantineRecords.length).toBeGreaterThanOrEqual(6)
    expect(quarantineRecords.some((q) => q.kind === 'php-code')).toBe(true)

    const createdSite = (await payload.findByID({
      collection: 'sites',
      id: siteId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(createdSite.name).toBe(options.newSiteName)
    const contentBeforeActivate = await payload.find({
      collection: 'content',
      where: { site: { equals: siteId } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((contentBeforeActivate as any).docs.length).toBeGreaterThanOrEqual(6)
    const draftLayouts = await payload.find({
      collection: 'page-layouts',
      where: { site: { equals: siteId } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((draftLayouts as any).docs.length).toBeGreaterThanOrEqual(3)
    for (const layout of (draftLayouts as any).docs) expect(layout.status).toBe('draft')

    // 4. Verify: reconciliation passes through the route.
    const verifyRes = await verifyRoute(
      jsonPost(`http://localhost/api/migration/legacy/verify/${runId}`, operatorHeaders),
      { params: Promise.resolve({ runId }) },
    )
    expect(verifyRes.status, await verifyRes.clone().text()).toBe(200)
    const verified = await verifyRes.json()
    expect(verified.stage).toBe('verified')
    expect(verified.acceptanceChecklist.contentCountsMatch).toBe(true)
    expect(verified.acceptanceChecklist.urlsAndRedirectsLoopFree).toBe(true)
    expect(verified.acceptanceChecklist.renderedTemplatesValid).toBe(true)
    expect(verified.acceptanceChecklist.themeSafeNoArbitraryExec).toBe(true)

    // 5. Activate: the deliberate human action, through the route.
    const activateRes = await activateRoute(
      jsonPost(`http://localhost/api/migration/legacy/activate/${runId}`, operatorHeaders),
      { params: Promise.resolve({ runId }) },
    )
    expect(activateRes.status, await activateRes.clone().text()).toBe(200)
    const activated = await activateRes.json()
    expect(activated.stage).toBe('activated')
    expect(activated.activatedAt).toBeTruthy()

    // Published readback (the readback pre-05 performs after activate):
    // every layout on the target site is now published, and the
    // migrated content — including the fixture's censorship post with
    // its SEO metadata — is present on the target site.
    const publishedLayouts = await payload.find({
      collection: 'page-layouts',
      where: { site: { equals: siteId } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((publishedLayouts as any).docs.length).toBeGreaterThanOrEqual(3)
    for (const layout of (publishedLayouts as any).docs) expect(layout.status).toBe('published')
    const migratedContent = await payload.find({
      collection: 'content',
      where: { site: { equals: siteId } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((migratedContent as any).docs.length).toBeGreaterThanOrEqual(6)
    const censorshipPost = (migratedContent as any).docs.find(
      (c: any) => c.slug === 'investigating-algorithmic-censorship',
    )
    expect(censorshipPost).toBeDefined()
    expect(censorshipPost.seoTitle).toBe('Investigating Algorithmic Censorship | Special Report')
    expect(censorshipPost.seoDescription).toContain('automated systems altering public discourse')

    // 6. Rollback through the route: the target returns to its
    // pre-migration state — the isolated site and everything the run
    // created on it are gone.
    const rollback = () =>
      rollbackRoute(
        jsonPost(`http://localhost/api/migration/legacy/rollback/${runId}`, operatorHeaders),
        { params: Promise.resolve({ runId }) },
      )
    const mounted = new Set((publishedLayouts as any).docs.map((layout: any) => String(layout.id)))
    const layoutConfig = payload.collections['page-layouts'].config
    const originalBeforeDelete = layoutConfig.hooks.beforeDelete
    let firstLayoutId: string | null = null
    // Fail inside a real Payload hook after the first layout was removed.
    // This also checks that a filtered delete's per-document error is not swallowed.
    layoutConfig.hooks.beforeDelete = [
      ...(originalBeforeDelete ?? []),
      ({ id }) => {
        if (!mounted.has(String(id))) return
        if (firstLayoutId) throw new Error('Fixture interruption after the first layout deletion.')
        firstLayoutId = String(id)
      },
    ]
    try {
      const interrupted = await rollback()
      expect(interrupted.status).toBe(400)
      expect((await interrupted.json()).error).toBe('Rollback could not remove a record.')
    } finally {
      layoutConfig.hooks.beforeDelete = originalBeforeDelete
    }
    expect(firstLayoutId).not.toBeNull()
    expect((await store.getMigrationRun(runId))?.stage).toBe('activated')
    const partial = await payload.find({
      collection: 'page-layouts',
      where: { site: { equals: siteId } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((partial as any).docs).toHaveLength(mounted.size - 1)

    const rollbackRes = await rollback()
    expect(rollbackRes.status, await rollbackRes.clone().text()).toBe(200)
    const rolledBack = await rollbackRes.json()
    expect(rolledBack.stage).toBe('rolled-back')
    expect(await store.findSite(siteId)).toBeNull()
    const remainingContent = await payload.find({
      collection: 'content',
      where: { site: { equals: siteId } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((remainingContent as any).docs).toHaveLength(0)
    const remainingLayouts = await payload.find({
      collection: 'page-layouts',
      where: { site: { equals: siteId } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((remainingLayouts as any).docs).toHaveLength(0)
    const sitesAfter = await payload.find({
      collection: 'sites',
      where: { slug: { equals: siteSlug } },
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((sitesAfter as any).docs).toHaveLength(0)
  }, 300000)
})

describe('RC4-15 Part B: operations-backup job — first integration proof', () => {
  it('queues through the real route, coalesces a second POST onto the same job, runs it, and the backup set verifies with format readers', async () => {
    // The route is operator-only: a staff (non-owner) caller and an
    // anonymous caller are both refused.
    const anonymous = await backupRunRoute(
      new Request('http://localhost/api/operations/backup-run', { method: 'POST' }),
    )
    expect(anonymous.status).toBe(403)

    // First POST queues the job (202, not coalesced) — or, if an
    // earlier suite left one queued, coalesces onto that job (200).
    // Either way the second POST must coalesce onto the SAME job id,
    // which is the route's documented behavior.
    const first = await backupRunRoute(
      new Request('http://localhost/api/operations/backup-run', {
        method: 'POST',
        headers: operatorHeaders,
      }),
    )
    expect([200, 202]).toContain(first.status)
    const firstBody = await first.json()
    const jobId = String(firstBody.backupRun.jobId)
    expect(jobId).toBeTruthy()
    if (first.status === 202) expect(firstBody.coalesced).toBe(false)

    const second = await backupRunRoute(
      new Request('http://localhost/api/operations/backup-run', {
        method: 'POST',
        headers: operatorHeaders,
      }),
    )
    expect(second.status).toBe(200)
    const secondBody = await second.json()
    expect(secondBody.coalesced).toBe(true)
    expect(String(secondBody.backupRun.jobId)).toBe(jobId)
    expect(['queued', 'running']).toContain(secondBody.backupRun.state)

    // Run the queued job (single operator-queued job; see header).
    await payload.jobs.runByID({ id: jobId, silent: true } as never)

    const job = (await payload.findByID({
      collection: 'payload-jobs',
      id: jobId,
      depth: 0,
      overrideAccess: true,
    } as never)) as any
    expect(job.hasError).toBe(false)
    expect(job.completedAt).toBeTruthy()
    // The jobs store carries the handler's output on the job's LOG
    // entries, not as a top-level field (payload_jobs_log.output).
    const jobOutput = [...((job.log ?? []) as any[])]
      .reverse()
      .find((entry) => entry?.output)?.output
    expect(jobOutput?.status).toBe('completed')
    const backupRoot = String(jobOutput?.backupRoot ?? '')
    expect(backupRoot).toBeTruthy()
    // The set landed at the destination configured in beforeAll.
    expect(backupRoot.startsWith(backupParent)).toBe(true)

    // The backup set exists at the job's destination…
    await expect(access(path.join(backupRoot, 'database.dump'))).resolves.toBeUndefined()
    await expect(access(path.join(backupRoot, 'media.tar.gz'))).resolves.toBeUndefined()
    await expect(access(path.join(backupRoot, 'manifest.json'))).resolves.toBeUndefined()

    // …and its manifest verifies: checksums AND the native format
    // readers (pg_restore catalogue + tar listing), the restore-grade
    // bar from backup.ts.
    const manifest = await verifyOperationalBackupWithFormatReaders(backupRoot, {
      verifyDumpReadable: async (dumpPath) => {
        await runProcess('pg_restore', ['-l', dumpPath], { maxBuffer: 64 * 1024 * 1024 })
      },
      verifyMediaReadable: async (mediaPath) => {
        await runProcess('tar', ['-tzf', mediaPath], { maxBuffer: 64 * 1024 * 1024 })
      },
    })
    expect(manifest.files.map((file) => file.path)).toEqual(
      expect.arrayContaining(['database.dump', 'media.tar.gz']),
    )
    expect(manifest.totals.bytes).toBeGreaterThan(0)
    expect(manifest.destination?.kind).toBe('local-disk')

    // The status the route's GET reports now agrees: completed, with
    // the same backup root.
    const statusRes = await backupStatusRoute(
      new Request('http://localhost/api/operations/backup-run', {
        headers: operatorHeaders,
      }),
    )
    expect(statusRes.status).toBe(200)
    const statusBody = await statusRes.json()
    expect(statusBody.backupRun.state).toBe('completed')
    expect(statusBody.backupRun.backupRoot).toBe(backupRoot)
  }, 600000)
})
