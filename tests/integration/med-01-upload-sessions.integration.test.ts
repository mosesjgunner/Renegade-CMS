/* eslint-disable @typescript-eslint/no-explicit-any */
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import {
  cancelUploadSession,
  cleanupExpiredUploadSessions,
  createUploadSession,
  finalizeUploadSession,
  readUploadSession,
  writeUploadChunk,
} from '../../src/modules/media/upload-sessions'
import { attachMediaToContent, publicMedia } from '../../src/modules/media/workflow'
import { seed } from '../../src/scripts/seed'

let payload: Payload
let testMediaDir: string

const png = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0,
  0, 0, 1,
])

beforeAll(async () => {
  payload = await getPayload({ config })
  await seed(payload)
  testMediaDir = await mkdtemp(path.join(os.tmpdir(), 'renegade-med01-pg-'))
})

afterAll(async () => {
  if (testMediaDir) {
    await rm(testMediaDir, { recursive: true, force: true }).catch(() => undefined)
  }
  await payload?.db.destroy?.()
})

describe('MED-01 durable upload sessions PostgreSQL integration', () => {
  it('exercises complete session lifecycle: creation, chunking, idempotency, finalization, recovery, cancel, cleanup, and attachment', async () => {
    const siteResult = await payload.find({
      collection: 'sites',
      where: { slug: { equals: 'demo-publication' } },
      limit: 1,
      overrideAccess: true,
    })
    const site = siteResult.docs[0] as any
    expect(site).toBeTruthy()

    const membersResult = await payload.find({
      collection: 'members',
      where: { email: { equals: 'river@example.test' } },
      limit: 1,
      overrideAccess: true,
    })
    const member = membersResult.docs[0] as any
    expect(member).toBeTruthy()

    // Staff user context
    const user = {
      role: 'owner',
      member: member.id,
      site: { id: site.id },
    }

    const appConfig = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL:
        process.env.DATABASE_URL || 'postgresql://renegade:renegade@127.0.0.1:5432/renegade',
      PAYLOAD_SECRET: 'a'.repeat(48),
      APP_URL: 'http://localhost:3000',
      MEDIA_DIR: testMediaDir,
    })

    // 1. CREATE SESSION
    const session = await createUploadSession(payload, appConfig, {
      user,
      scope: { kind: 'site', siteId: site.id },
      filename: 'hero-banner.png',
      title: 'Hero Banner Image',
      size: png.length,
    })

    expect(session).toBeTruthy()
    expect(session.id).toMatch(/^[a-f0-9-]{36}$/)
    expect(session.state).toBe('open')
    expect(Number(session.expectedSize)).toBe(png.length)
    expect(Number(session.receivedBytes)).toBe(0)
    expect(session.filename).toBe('hero-banner.png')

    // Read session metadata (excludes internal storage paths)
    const readSession = await readUploadSession(payload, user, session.id)
    expect(readSession.id).toBe(session.id)
    expect(readSession.state).toBe('open')
    expect(readSession.expectedSize).toBe(png.length)
    expect(readSession.receivedBytes).toBe(0)
    expect(readSession.receivedChunks).toEqual([])

    // 2. WRITE CHUNK
    const chunkResult1 = await writeUploadChunk(
      payload,
      appConfig,
      user,
      session.id,
      0,
      0,
      png.length,
      png,
    )
    expect(chunkResult1.received).toBe(png.length)
    expect(chunkResult1.receivedBytes).toBe(png.length)
    expect(chunkResult1.complete).toBe(true)

    // Staging part file exists on disk in private staging area
    const partFile = path.join(testMediaDir, '.upload-sessions', session.id, '0.part')
    expect(existsSync(partFile)).toBe(true)

    // 3. IDEMPOTENT CHUNK RETRY
    const chunkResult2 = await writeUploadChunk(
      payload,
      appConfig,
      user,
      session.id,
      0,
      0,
      png.length,
      png,
    )
    expect(chunkResult2.received).toBe(0) // No new bytes added
    expect(chunkResult2.receivedBytes).toBe(png.length)

    // 4. CHUNK INTEGRITY MISMATCH
    const badBytes = new Uint8Array([0x00, 0x01, 0x02])
    await expect(
      writeUploadChunk(payload, appConfig, user, session.id, 0, 0, png.length, badBytes),
    ).rejects.toMatchObject({ status: 409 })

    // 5. FINALIZE SESSION INTO CANONICAL ASSET
    const asset = await finalizeUploadSession(payload, appConfig, user, session.id)
    expect(asset).toBeTruthy()
    expect(asset.id).toBeTruthy()
    expect(asset.title).toBe('Hero Banner Image')
    expect(asset.mimeType).toBe('image/png')
    expect(asset.sizeBytes).toBe(png.length)
    expect(asset.originalBlob).toBeTruthy()

    // Staging directory must be cleaned up immediately upon completion
    const stagingDir = path.join(testMediaDir, '.upload-sessions', session.id)
    expect(existsSync(stagingDir)).toBe(false)

    // Session in DB is marked completed with asset link
    const completedSession = (await payload.findByID({
      collection: 'media-upload-sessions',
      id: session.id,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(completedSession.state).toBe('completed')
    expect(completedSession.asset).toBe(asset.id)

    // Re-finalizing is idempotent and safe
    const refinalized = await finalizeUploadSession(payload, appConfig, user, session.id)
    expect(refinalized.id).toBe(asset.id)

    // 6. PROCESS-RESTART RECOVERY FOR FINALIZING SESSIONS
    const retrySession = await createUploadSession(payload, appConfig, {
      user,
      scope: { kind: 'site', siteId: site.id },
      filename: 'retry-image.png',
      title: 'Retry Image',
      size: png.length,
    })
    await writeUploadChunk(payload, appConfig, user, retrySession.id, 0, 0, png.length, png)

    // Simulate process death after state transition to 'finalizing'
    await payload.update({
      collection: 'media-upload-sessions',
      id: retrySession.id,
      overrideAccess: true,
      data: { state: 'finalizing' },
    })

    // Recovery succeeds cleanly
    const recoveredAsset = await finalizeUploadSession(payload, appConfig, user, retrySession.id)
    expect(recoveredAsset.id).toBeTruthy()
    expect(recoveredAsset.id).not.toBe(asset.id)
    const blobId = (value: unknown) =>
      typeof value === 'string' ? value : String((value as { id: string }).id)
    expect(blobId(recoveredAsset.originalBlob)).toBe(blobId(asset.originalBlob))
    const recoveredDbSession = (await payload.findByID({
      collection: 'media-upload-sessions',
      id: retrySession.id,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(recoveredDbSession.state).toBe('completed')
    expect(recoveredDbSession.asset).toBe(recoveredAsset.id)

    // A final-offset chunk arriving first is not a finished upload.
    const outOfOrderBytes = new Uint8Array(300_000)
    const outOfOrder = await createUploadSession(payload, appConfig, {
      user,
      scope: { kind: 'site', siteId: site.id },
      filename: 'out-of-order.png',
      size: outOfOrderBytes.length,
    })
    const split = Number(outOfOrder.chunkSize)
    expect(split).toBeLessThan(outOfOrderBytes.length)
    const finalFirst = await writeUploadChunk(
      payload,
      appConfig,
      user,
      outOfOrder.id,
      1,
      split,
      outOfOrderBytes.length,
      outOfOrderBytes.subarray(split),
    )
    expect.soft(finalFirst.complete).toBe(false)
    const finalSecond = await writeUploadChunk(
      payload,
      appConfig,
      user,
      outOfOrder.id,
      0,
      0,
      outOfOrderBytes.length,
      outOfOrderBytes.subarray(0, split),
    )
    expect.soft(finalSecond.complete).toBe(true)
    await cancelUploadSession(payload, appConfig, user, outOfOrder.id)

    // A process failure after the editorial asset insert but before the
    // upload-completion receipt must not create a second editorial identity.
    const crashTitle = 'Fixture recovery ' + randomUUID()
    const crash = await createUploadSession(payload, appConfig, {
      user,
      scope: { kind: 'site', siteId: site.id },
      filename: 'crash-image.png',
      title: crashTitle,
      size: png.length,
    })
    await writeUploadChunk(payload, appConfig, user, crash.id, 0, 0, png.length, png)
    const pool = payload.db.pool
    const fn = 'upload_receipt_' + randomUUID().replaceAll('-', '')
    await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.id='${crash.id}'::uuid AND NEW.state='completed' THEN RAISE EXCEPTION 'fixture upload receipt failure'; END IF; RETURN NEW; END $$`)
    await pool.query(
      `CREATE TRIGGER ${fn} BEFORE UPDATE ON media_upload_sessions FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
    )
    try {
      await expect(finalizeUploadSession(payload, appConfig, user, crash.id)).rejects.toThrow()
    } finally {
      await pool.query(`DROP TRIGGER ${fn} ON media_upload_sessions`)
      await pool.query(`DROP FUNCTION ${fn}()`)
    }
    const findCrashAssets = () =>
      payload.find({
        collection: 'media-assets',
        where: { and: [{ site: { equals: site.id } }, { title: { equals: crashTitle } }] },
        depth: 0,
        overrideAccess: true,
      })
    const prior = await findCrashAssets()
    // A transactional fix may roll back an asset entirely; a durable source
    // identity fix may leave precisely one recoverable asset.
    expect(prior.totalDocs).toBeLessThanOrEqual(1)
    expect(prior.totalDocs).toBe(1)
    expect(prior.docs[0].sourceUploadSessionId).toBe(crash.id)
    await expect(cancelUploadSession(payload, appConfig, user, crash.id)).rejects.toMatchObject({
      status: 409,
    })
    const resumed = await finalizeUploadSession(payload, appConfig, user, crash.id)
    const afterCrash = await findCrashAssets()
    expect.soft(afterCrash.totalDocs).toBe(1)
    if (prior.docs[0]) expect.soft(resumed.id).toBe(prior.docs[0].id)

    expect(resumed.sourceUploadSessionId).toBe(crash.id)
    await expect(
      payload.update({
        collection: 'media-assets',
        id: resumed.id,
        overrideAccess: true,
        data: { sourceUploadSessionId: randomUUID() },
      }),
    ).rejects.toThrow('Upload session identity is immutable.')
    await expect(
      payload.create({
        collection: 'media-assets',
        overrideAccess: true,
        data: {
          site: site.id,
          owner: member.id,
          title: 'Forged upload',
          kind: 'image',
          storageProvider: 'local',
          sourceUploadSessionId: randomUUID(),
        },
      } as never),
    ).rejects.toThrow('Upload session identity is internal.')
    const expiringCrash = await createUploadSession(payload, appConfig, {
      user,
      scope: { kind: 'site', siteId: site.id },
      filename: 'expiry-crash.png',
      title: 'Expiry crash ' + randomUUID(),
      size: png.length,
    })
    await writeUploadChunk(payload, appConfig, user, expiringCrash.id, 0, 0, png.length, png)
    const expiryFn = 'expiry_receipt_' + randomUUID().replaceAll('-', '')
    await pool.query(`CREATE FUNCTION ${expiryFn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.id='${expiringCrash.id}'::uuid AND NEW.state='completed' THEN RAISE EXCEPTION 'fixture expiry receipt failure'; END IF; RETURN NEW; END $$`)
    await pool.query(
      `CREATE TRIGGER ${expiryFn} BEFORE UPDATE ON media_upload_sessions FOR EACH ROW EXECUTE FUNCTION ${expiryFn}()`,
    )
    try {
      await expect(
        finalizeUploadSession(payload, appConfig, user, expiringCrash.id),
      ).rejects.toThrow()
    } finally {
      await pool.query(`DROP TRIGGER ${expiryFn} ON media_upload_sessions`)
      await pool.query(`DROP FUNCTION ${expiryFn}()`)
    }
    const pendingSource = await payload.find({
      collection: 'media-assets',
      where: { sourceUploadSessionId: { equals: expiringCrash.id } },
      depth: 0,
      overrideAccess: true,
    })
    expect(pendingSource.totalDocs).toBe(1)
    await payload.update({
      collection: 'media-upload-sessions',
      id: expiringCrash.id,
      overrideAccess: true,
      data: { expiresAt: new Date(Date.now() - 3600_000).toISOString() },
    })
    await cleanupExpiredUploadSessions(payload, appConfig)
    const recoveredExpiry = await readUploadSession(payload, user, expiringCrash.id)
    expect(recoveredExpiry).toMatchObject({ state: 'completed', assetId: pendingSource.docs[0].id })
    expect(existsSync(path.join(testMediaDir, '.upload-sessions', expiringCrash.id))).toBe(false)

    // 7. CANCELLATION
    const cancelSession = await createUploadSession(payload, appConfig, {
      user,
      scope: { kind: 'site', siteId: site.id },
      filename: 'cancel-image.png',
      size: png.length,
    })
    await writeUploadChunk(payload, appConfig, user, cancelSession.id, 0, 0, png.length, png)
    const cancelStagingDir = path.join(testMediaDir, '.upload-sessions', cancelSession.id)
    expect(existsSync(cancelStagingDir)).toBe(true)

    const cancelFn = 'cancel_state_' + randomUUID().replaceAll('-', '')
    await pool.query(`CREATE FUNCTION ${cancelFn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.id='${cancelSession.id}'::uuid AND NEW.state='cancelled' THEN RAISE EXCEPTION 'fixture cancellation state failure'; END IF; RETURN NEW; END $$`)
    await pool.query(
      `CREATE TRIGGER ${cancelFn} BEFORE UPDATE ON media_upload_sessions FOR EACH ROW EXECUTE FUNCTION ${cancelFn}()`,
    )
    try {
      await expect(
        cancelUploadSession(payload, appConfig, user, cancelSession.id),
      ).rejects.toThrow()
      expect(existsSync(cancelStagingDir)).toBe(true)
    } finally {
      await pool.query(`DROP TRIGGER ${cancelFn} ON media_upload_sessions`)
      await pool.query(`DROP FUNCTION ${cancelFn}()`)
    }
    await cancelUploadSession(payload, appConfig, user, cancelSession.id)
    expect(existsSync(cancelStagingDir)).toBe(false)
    const cancelledDb = (await payload.findByID({
      collection: 'media-upload-sessions',
      id: cancelSession.id,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(cancelledDb.state).toBe('cancelled')

    // 8. WORKER CLEANUP OF EXPIRED SESSIONS
    const expiredSession = await createUploadSession(payload, appConfig, {
      user,
      scope: { kind: 'site', siteId: site.id },
      filename: 'expired-image.png',
      size: png.length,
    })
    await writeUploadChunk(payload, appConfig, user, expiredSession.id, 0, 0, png.length, png)
    const expiredStagingDir = path.join(testMediaDir, '.upload-sessions', expiredSession.id)
    expect(existsSync(expiredStagingDir)).toBe(true)

    // Manually set expiry in the past
    await payload.update({
      collection: 'media-upload-sessions',
      id: expiredSession.id,
      overrideAccess: true,
      data: { expiresAt: new Date(Date.now() - 3600_000).toISOString() },
    })

    const cleanedCount = await cleanupExpiredUploadSessions(payload, appConfig)
    expect(cleanedCount).toBeGreaterThanOrEqual(1)
    expect(existsSync(expiredStagingDir)).toBe(false)
    const cleanedDb = (await payload.findByID({
      collection: 'media-upload-sessions',
      id: expiredSession.id,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(cleanedDb.state).toBe('expired')

    // 9. ATTACH TO CONTENT & VERIFY PUBLIC ACCESS
    const articles = await payload.find({
      collection: 'content',
      where: { and: [{ site: { equals: site.id } }, { slug: { equals: 'demo-field-report' } }] },
      limit: 1,
      overrideAccess: true,
    })
    expect(articles.docs).toHaveLength(1)
    const article = articles.docs[0] as any
    await attachMediaToContent(payload, user, {
      scope: { kind: 'site', siteId: site.id },
      mediaId: asset.id,
      contentId: article.id,
    })

    const resolved = await publicMedia(payload, asset.id)
    expect(resolved).toBeTruthy()
    expect(resolved?.id).toBe(asset.id)
  }, 45_000)
})
