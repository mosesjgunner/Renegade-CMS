import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  verifyOperationalBackupWithFormatReaders,
  createOperationalBackupManifest,
} from '../../src/modules/operations/backup'
import { tryWithExecutionLock } from '../../src/modules/operations/execution-lock'
import {
  OPERATIONAL_BACKUP_REFUSAL_MESSAGE,
  assertBackupCapacity,
  deriveBackupJobStatus,
  runHostNativeOperationalBackup,
  runOperationalBackupJob,
} from '../../src/modules/operations/backup-job'
import { buildRestoreRehearsalReceipt } from '../../src/modules/operations/restore-rehearsal'

const roots: string[] = []
async function fixtureBackup() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'renegade-backup-job-'))
  roots.push(root)
  await writeFile(path.join(root, 'database.dump'), 'native-postgres-custom-dump')
  await writeFile(path.join(root, 'media.tar.gz'), 'media-and-derivatives')
  const manifest = await createOperationalBackupManifest(root, {
    createdAt: '2026-08-29T00:00:00.000Z',
    renegade: { version: '1.0.0', buildSha: null },
    postgresql: { version: '17.6' },
    consistency: { mode: 'maintenance-window', confirmedAt: '2026-08-29T00:00:00.000Z' },
    includedComponents: [
      'postgresql-data',
      'media-and-local-generated-assets',
      'db-extension-and-capability-state',
      'non-secret-installation-metadata',
    ],
    migrationState: ['m1'],
    installation: { storageDriver: 'local', mediaDir: '/app/media', imageTag: null },
  })
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify(manifest))
  return root
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// In-memory Payload double: no db pool, so the lock falls back to the
// process-local guard — the same path contract tests exercise.
const fakePayload = {} as never

describe('execution lock single-flight (tryWithExecutionLock)', () => {
  it('refuses a second concurrent run while the first holds the lock, then admits a later run', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const first = tryWithExecutionLock(fakePayload, 'test.single-flight', async () => {
      await gate
      return 'first'
    })
    const second = await tryWithExecutionLock(
      fakePayload,
      'test.single-flight',
      async () => 'second',
    )
    expect(second).toEqual({ acquired: false })
    release()
    await expect(first).resolves.toEqual({ acquired: true, value: 'first' })
    await expect(
      tryWithExecutionLock(fakePayload, 'test.single-flight', async () => 'third'),
    ).resolves.toEqual({ acquired: true, value: 'third' })
  })

  it('refuses when the database try-lock reports the lock is held', async () => {
    const client = {
      query: vi.fn(async () => ({ rows: [{ locked: false }] })),
      release: vi.fn(),
    }
    const payload = { db: { pool: { connect: async () => client } } } as never
    const execute = vi.fn(async () => 'ran')
    await expect(tryWithExecutionLock(payload, 'test.db-lock', execute)).resolves.toEqual({
      acquired: false,
    })
    expect(execute).not.toHaveBeenCalled()
    expect(client.release).toHaveBeenCalledOnce()
  })
})

describe('operational backup job single-flight', () => {
  it('coalesces a concurrent request into a refusal and never runs two backups at once', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const runner = vi.fn(async () => {
      await gate
      return { backupRoot: '/backups/one', totalBytes: 42 }
    })
    const first = runOperationalBackupJob(fakePayload, runner)
    const second = await runOperationalBackupJob(fakePayload, runner)
    expect(second).toEqual({ status: 'refused', message: OPERATIONAL_BACKUP_REFUSAL_MESSAGE })
    expect(runner).toHaveBeenCalledOnce()
    release()
    await expect(first).resolves.toEqual({
      status: 'completed',
      backupRoot: '/backups/one',
      totalBytes: 42,
    })
  })
})

describe('backup job status transitions (deriveBackupJobStatus)', () => {
  const base = { id: '7', createdAt: '2026-12-06T00:00:00.000Z' }
  it('maps the jobs-store lifecycle honestly', () => {
    expect(deriveBackupJobStatus(null).state).toBe('never-run')
    expect(deriveBackupJobStatus({ ...base }).state).toBe('queued')
    expect(deriveBackupJobStatus({ ...base, processing: true }).state).toBe('running')
    expect(
      deriveBackupJobStatus({
        ...base,
        completedAt: '2026-12-06T00:01:00.000Z',
        output: { status: 'completed', backupRoot: '/backups/one' },
      }),
    ).toMatchObject({ state: 'completed', backupRoot: '/backups/one', jobId: '7' })
    expect(
      deriveBackupJobStatus({
        ...base,
        completedAt: '2026-12-06T00:01:00.000Z',
        output: { status: 'refused', message: OPERATIONAL_BACKUP_REFUSAL_MESSAGE },
      }).state,
    ).toBe('refused')
    expect(deriveBackupJobStatus({ ...base, hasError: true }).state).toBe('failed')
  })

  it('reads the output from the job LOG — the shape the real jobs store returns', () => {
    // Payload persists handler output on payload_jobs_log entries,
    // not as a top-level field on the job document (verified against
    // the live store in RC4-15): a doc read through the local API has
    // no `output` key, only `log[].output`.
    expect(
      deriveBackupJobStatus({
        ...base,
        completedAt: '2026-12-06T00:01:00.000Z',
        log: [{ output: { status: 'completed', backupRoot: '/backups/two' } }],
      }),
    ).toMatchObject({ state: 'completed', backupRoot: '/backups/two' })
    expect(
      deriveBackupJobStatus({
        ...base,
        completedAt: '2026-12-06T00:01:00.000Z',
        log: [{ output: { status: 'refused', message: OPERATIONAL_BACKUP_REFUSAL_MESSAGE } }],
      }).state,
    ).toBe('refused')
  })
})

describe('restore-grade archive verification (upgrade parity bar)', () => {
  it('runs both format readers after checksums pass', async () => {
    const root = await fixtureBackup()
    const verifyDumpReadable = vi.fn(async () => undefined)
    const verifyMediaReadable = vi.fn(async () => undefined)
    const manifest = await verifyOperationalBackupWithFormatReaders(root, {
      verifyDumpReadable,
      verifyMediaReadable,
    })
    expect(manifest.files).toHaveLength(2)
    expect(verifyDumpReadable).toHaveBeenCalledWith(path.join(root, 'database.dump'))
    expect(verifyMediaReadable).toHaveBeenCalledWith(path.join(root, 'media.tar.gz'))
  })

  it('rejects when a format reader fails even though checksums pass', async () => {
    const root = await fixtureBackup()
    await expect(
      verifyOperationalBackupWithFormatReaders(root, {
        verifyDumpReadable: async () => {
          throw new Error('pg_restore: error: input file does not appear to be a valid archive')
        },
        verifyMediaReadable: async () => undefined,
      }),
    ).rejects.toThrow('valid archive')
  })

  it('is wired into the upgrade script before any writer stop', async () => {
    const source = await readFile(
      path.resolve(__dirname, '../../src/scripts/operational-upgrade.ts'),
      'utf8',
    )
    const verification = source.indexOf('await verifyUpgradeBackupArchive(backup.archive)')
    const writerStop = source.indexOf("['stop', 'renegade-web', 'renegade-worker']")
    const writersPaused = source.indexOf('await assertOptionalWritersPaused(target)')
    expect(verification).toBeGreaterThan(-1)
    expect(writerStop).toBeGreaterThan(verification)
    expect(writersPaused).toBeGreaterThan(verification)
    // The format readers restore runs are the ones upgrade now runs.
    expect(source).toContain("'pg_restore', '-l'")
    expect(source).toContain("'-tzf', '-'")
  })
})

describe('host-native backup flow (injected transport)', () => {
  it('produces a verified online-snapshot archive and records healthy status', async () => {
    const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'renegade-media-'))
    const outputParent = await mkdtemp(path.join(os.tmpdir(), 'renegade-backups-'))
    roots.push(mediaDir, outputParent)
    await writeFile(path.join(mediaDir, 'sentinel.txt'), 'media-bytes')
    const commands: string[] = []
    const { backupRoot, manifest } = await runHostNativeOperationalBackup({
      databaseUrl: 'postgresql://user:password@localhost:5432/renegade',
      mediaDir,
      outputParent,
      destination: { kind: 'local-disk' },
      version: '1.0.0',
      buildSha: null,
      queryDatabase: async () => ({ postgresVersion: '17.6', migrationState: ['m1'] }),
      measureDatabaseBytes: async () => 2048,
      measureMediaBytes: async () => 1024,
      availableBytes: async () => 1 << 30,
      run: async (command, args) => {
        commands.push(`${command} ${args.join(' ')}`)
        if (command === 'pg_dump') {
          const target = args[args.indexOf('-f') + 1]
          await writeFile(target, 'native-postgres-custom-dump')
        }
        if (command === 'tar' && args.includes('-czf')) {
          const target = args[args.indexOf('-czf') + 1]
          await writeFile(target, 'media-and-derivatives')
        }
      },
    })
    // HARD-09: the archive is created owner-only with pinned
    // component modes, independent of the worker's umask.
    const modeOf = async (target: string) => (await stat(target)).mode & 0o777
    expect(await modeOf(backupRoot)).toBe(0o700)
    expect(await modeOf(path.join(backupRoot, 'database.dump'))).toBe(0o600)
    expect(await modeOf(path.join(backupRoot, 'media.tar.gz'))).toBe(0o600)
    expect(await modeOf(path.join(backupRoot, 'manifest.json'))).toBe(0o600)
    expect(manifest.consistency.mode).toBe('online-snapshot')
    expect(
      commands.some((line) =>
        line.includes('--exclude-table-data=public.live_destination_credentials'),
      ),
    ).toBe(true)
    expect(commands.some((line) => line.startsWith('pg_restore -l'))).toBe(true)
    expect(commands.some((line) => line.startsWith('tar -tzf'))).toBe(true)
    const status = JSON.parse(
      await readFile(path.join(mediaDir, '.renegade', 'backup-status.json'), 'utf8'),
    )
    expect(status).toMatchObject({ status: 'healthy', verified: true })
    expect(backupRoot.startsWith(outputParent)).toBe(true)
  })
})

describe('backup capacity preflight (HARD-09)', () => {
  it('refuses before any component is written when the destination cannot hold the archive', async () => {
    const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'renegade-media-'))
    const outputParent = await mkdtemp(path.join(os.tmpdir(), 'renegade-backups-'))
    roots.push(mediaDir, outputParent)
    let transportRan = false
    await expect(
      runHostNativeOperationalBackup({
        databaseUrl: 'postgresql://user:password@localhost:5432/renegade',
        mediaDir,
        outputParent,
        destination: { kind: 'local-disk' },
        version: '1.0.0',
        buildSha: null,
        queryDatabase: async () => ({ postgresVersion: '17.6', migrationState: ['m1'] }),
        measureDatabaseBytes: async () => 500_000_000,
        measureMediaBytes: async () => 400_000_000,
        availableBytes: async () => 100_000_000,
        run: async () => {
          transportRan = true
        },
      }),
    ).rejects.toThrow(/insufficient disk capacity/)
    expect(transportRan).toBe(false)
    expect(await readdir(outputParent)).toEqual([])
    const status = JSON.parse(
      await readFile(path.join(mediaDir, '.renegade', 'backup-status.json'), 'utf8'),
    )
    expect(status).toMatchObject({ status: 'failed' })
  })

  it('estimates with the raw database + media sizes and reports the components', async () => {
    const estimate = await assertBackupCapacity({
      databaseUrl: 'postgresql://user:password@localhost:5432/renegade',
      mediaDir: '/nonexistent-media',
      outputParent: '/nonexistent-backups',
      measureDatabaseBytes: async () => 1000,
      measureMediaBytes: async () => 500,
      availableBytes: async () => 2000,
    })
    expect(estimate).toEqual({
      databaseBytes: 1000,
      mediaBytes: 500,
      requiredBytes: 1500,
      availableBytes: 2000,
    })
  })
})

describe('restore rehearsal receipt (RPO/RTO measurement)', () => {
  const boundary = { id: 'write-boundary', writtenAt: '2026-12-06T00:00:00.000Z' }
  const postBackup = { id: 'post-backup', writtenAt: '2026-12-06T00:02:00.000Z' }
  it('computes the measured loss window and recovery time', () => {
    const receipt = buildRestoreRehearsalReceipt({
      writeBoundary: boundary,
      postBackupWrite: postBackup,
      recoveredMarkers: [boundary],
      restoreStartedAt: '2026-12-06T00:03:00.000Z',
      verifiedReadyAt: '2026-12-06T00:05:30.000Z',
      readinessUrl: 'http://localhost:3300/health/ready',
    })
    expect(receipt.measuredRpoMs).toBe(120_000)
    expect(receipt.measuredRtoMs).toBe(150_000)
    expect(receipt.lastRecoveredCommittedWrite).toEqual(boundary)
  })

  it('refuses a receipt when the boundary write was lost or the post-backup write survived', () => {
    expect(() =>
      buildRestoreRehearsalReceipt({
        writeBoundary: boundary,
        postBackupWrite: postBackup,
        recoveredMarkers: [],
        restoreStartedAt: '2026-12-06T00:03:00.000Z',
        verifiedReadyAt: '2026-12-06T00:05:30.000Z',
        readinessUrl: 'http://localhost:3300/health/ready',
      }),
    ).toThrow('write-boundary marker')
    expect(() =>
      buildRestoreRehearsalReceipt({
        writeBoundary: boundary,
        postBackupWrite: postBackup,
        recoveredMarkers: [boundary, postBackup],
        restoreStartedAt: '2026-12-06T00:03:00.000Z',
        verifiedReadyAt: '2026-12-06T00:05:30.000Z',
        readinessUrl: 'http://localhost:3300/health/ready',
      }),
    ).toThrow('post-backup marker')
  })
})
