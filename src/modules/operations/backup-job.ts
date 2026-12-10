/**
 * RC4-13 (areas #79/#82) — the owner-authorized, instance-bound,
 * single-flight operational backup job.
 *
 * Until now backup was CLI-only: the guided panel printed the command
 * and the advisory execution lock was never used by an operational
 * path. This module is the in-product runner the `operations-backup`
 * Payload task executes:
 *
 * - Transport is host-native, following the RC4-02 proof pattern: host
 *   `pg_dump`/`tar` produce the two components with the exact flags and
 *   excludes `src/scripts/operational-backup.ts` uses inside Compose
 *   (including `--exclude-table-data=public.live_destination_credentials`,
 *   so live destination credentials never enter an archive), and the
 *   manifest/checksum/format verification is `backup.ts`, unmodified.
 *   The logic is not forked — only the transport differs, exactly as in
 *   `tests/rc3-05/backup-bundle.ts`.
 * - Consistency is recorded honestly as `online-snapshot`: pg_dump is a
 *   transactionally consistent snapshot, but no writer is stopped (the
 *   job runs inside the worker it would have to stop), so the manifest
 *   never claims a maintenance window.
 * - Single-flight: the run executes under the advisory execution lock
 *   via `tryWithExecutionLock`. A second concurrent run is refused with
 *   an honest status — never two concurrent backups.
 */
import { spawn } from 'node:child_process'
import { chmod, mkdir, readdir, rm, stat, statfs, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Payload } from 'payload'
import { Client } from 'pg'

import {
  createOperationalBackupManifest,
  verifyOperationalBackupWithFormatReaders,
  type BackupDestination,
  type OperationalBackupManifest,
} from './backup'
import { tryWithExecutionLock } from './execution-lock'

export const OPERATIONAL_BACKUP_TASK_SLUG = 'operations-backup'
export const OPERATIONAL_BACKUP_LOCK_KEY = 'operations.backup.run'
export const OPERATIONAL_BACKUP_REFUSAL_MESSAGE =
  'Another operational backup is already running for this instance; this request was not started.'

export type BackupJobState = 'never-run' | 'queued' | 'running' | 'completed' | 'failed' | 'refused'

export type BackupJobStatus = {
  state: BackupJobState
  jobId: string | null
  queuedAt: string | null
  completedAt: string | null
  backupRoot: string | null
  message: string | null
}

type JobOutput = { status?: unknown; backupRoot?: unknown; message?: unknown } | null

type PayloadJobDoc = {
  id?: unknown
  createdAt?: unknown
  completedAt?: unknown
  processing?: unknown
  hasError?: unknown
  output?: JobOutput
  log?: Array<{ output?: JobOutput } | null> | null
}

/**
 * The jobs store does NOT carry a top-level `output` on the job
 * document: Payload persists the handler's returned output on the
 * job's LOG entries (payload_jobs_log.output). A doc read through
 * the local API therefore exposes the output only via `log` — the
 * effective output is the last log entry that carries one. (A
 * top-level `output`, when a caller supplies one, wins.)
 */
const effectiveJobOutput = (job: PayloadJobDoc): JobOutput => {
  if (job.output) return job.output
  const log = Array.isArray(job.log) ? job.log : []
  for (let i = log.length - 1; i >= 0; i--) {
    const output = log[i]?.output
    if (output) return output
  }
  return null
}

const isoOrNull = (value: unknown) =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null

/** Derive the honest job state from a payload-jobs document (the jobs store). */
export function deriveBackupJobStatus(job: PayloadJobDoc | null | undefined): BackupJobStatus {
  if (!job) {
    return {
      state: 'never-run',
      jobId: null,
      queuedAt: null,
      completedAt: null,
      backupRoot: null,
      message: null,
    }
  }
  const output = effectiveJobOutput(job)
  const base = {
    jobId: job.id != null ? String(job.id) : null,
    queuedAt: isoOrNull(job.createdAt),
    completedAt: isoOrNull(job.completedAt),
    backupRoot: typeof output?.backupRoot === 'string' ? output.backupRoot : null,
    message: typeof output?.message === 'string' ? output.message : null,
  }
  if (job.hasError === true) return { ...base, state: 'failed' }
  if (output?.status === 'refused')
    return {
      ...base,
      state: 'refused',
      message: base.message ?? OPERATIONAL_BACKUP_REFUSAL_MESSAGE,
    }
  if (job.completedAt) return { ...base, state: 'completed' }
  if (job.processing === true) return { ...base, state: 'running' }
  return { ...base, state: 'queued' }
}

/** The latest backup job's status, read from the real jobs store. */
export async function latestBackupJobStatus(
  payload: Pick<Payload, 'find'>,
): Promise<BackupJobStatus> {
  try {
    const result = (await payload.find({
      collection: 'payload-jobs',
      where: { taskSlug: { equals: OPERATIONAL_BACKUP_TASK_SLUG } },
      sort: '-createdAt',
      limit: 1,
      depth: 0,
    } as never)) as { docs?: PayloadJobDoc[] }
    return deriveBackupJobStatus(result.docs?.[0] ?? null)
  } catch {
    return deriveBackupJobStatus(null)
  }
}

export type OperationalBackupRunResult =
  | { status: 'completed'; backupRoot: string; totalBytes: number }
  | { status: 'refused'; message: string }

/**
 * Run `runner` under the instance advisory lock. A concurrent holder
 * turns this call into a refusal — the runner is never invoked twice
 * at once for the same instance.
 */
export async function runOperationalBackupJob(
  payload: Payload,
  runner: () => Promise<{ backupRoot: string; totalBytes: number }>,
): Promise<OperationalBackupRunResult> {
  const locked = await tryWithExecutionLock(payload, OPERATIONAL_BACKUP_LOCK_KEY, runner)
  if (!locked.acquired) return { status: 'refused', message: OPERATIONAL_BACKUP_REFUSAL_MESSAGE }
  return { status: 'completed', ...locked.value }
}

function runCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'] })
    child.once('error', reject)
    child.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')} failed (${code})`)),
    )
  })
}

export type HostNativeBackupInput = {
  databaseUrl: string
  mediaDir: string
  /** Parent directory the timestamped backup directory is created in. */
  outputParent: string
  destination: BackupDestination
  version: string
  buildSha: string | null
  /** Injectable for tests; defaults to querying the live database. */
  queryDatabase?: () => Promise<{ postgresVersion: string; migrationState: string[] }>
  /** Injectable for tests; defaults to the host pg_dump/tar/pg_restore binaries. */
  run?: (command: string, args: string[]) => Promise<void>
  now?: () => Date
  /** Injectable capacity seams for tests; defaults measure the live install. */
  measureDatabaseBytes?: () => Promise<number>
  measureMediaBytes?: (mediaDir: string) => Promise<number>
  availableBytes?: (target: string) => Promise<number>
  /** Multiplier on the raw size estimate; 1 (the default) is already
   * conservative because both components are stored compressed. */
  capacityHeadroomFactor?: number
}

export type BackupCapacityEstimate = {
  databaseBytes: number
  mediaBytes: number
  requiredBytes: number
  availableBytes: number
}

async function defaultMeasureDatabaseBytes(databaseUrl: string): Promise<number> {
  const client = new Client({ connectionString: databaseUrl })
  await client.connect()
  try {
    const result = await client.query(
      'SELECT pg_database_size(current_database())::bigint AS bytes',
    )
    return Number(result.rows[0].bytes)
  } finally {
    await client.end()
  }
}

async function defaultMeasureMediaBytes(mediaDir: string): Promise<number> {
  let total = 0
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        // Upload sessions are excluded from the archive itself.
        if (entry.name !== '.upload-sessions') await walk(full)
      } else if (entry.isFile()) {
        total += (await stat(full).catch(() => ({ size: 0 }))).size
      }
    }
  }
  await walk(mediaDir)
  return total
}

async function defaultAvailableBytes(target: string): Promise<number> {
  let current = path.resolve(target)
  for (;;) {
    try {
      const info = await statfs(current)
      return Number(info.bavail) * Number(info.bsize)
    } catch {
      const parent = path.dirname(current)
      if (parent === current) throw new Error(`Cannot stat a filesystem for ${target}.`)
      current = parent
    }
  }
}

/**
 * HARD-09 capacity preflight. A backup that starts against a nearly
 * full disk fails halfway through pg_dump/tar and leaves the operator
 * with no archive and a confusing transport error. Refuse BEFORE any
 * component is written when the destination filesystem cannot hold a
 * conservative estimate of the archive: the raw database size plus
 * the raw media bytes (both components are stored compressed, so the
 * raw sum overestimates the archive). The refusal is a failed run —
 * the caller records the failure status exactly like a transport
 * failure — because the owner asked for a backup and none exists.
 */
export async function assertBackupCapacity(input: {
  databaseUrl: string
  mediaDir: string
  outputParent: string
  measureDatabaseBytes?: () => Promise<number>
  measureMediaBytes?: (mediaDir: string) => Promise<number>
  availableBytes?: (target: string) => Promise<number>
  capacityHeadroomFactor?: number
}): Promise<BackupCapacityEstimate> {
  const databaseBytes = await (
    input.measureDatabaseBytes ?? (() => defaultMeasureDatabaseBytes(input.databaseUrl))
  )()
  const mediaBytes = await (input.measureMediaBytes ?? defaultMeasureMediaBytes)(input.mediaDir)
  const available = await (input.availableBytes ?? defaultAvailableBytes)(input.outputParent)
  const requiredBytes = Math.ceil(
    (databaseBytes + mediaBytes) * (input.capacityHeadroomFactor ?? 1),
  )
  if (available < requiredBytes) {
    throw new Error(
      `Operational backup refused before starting: insufficient disk capacity at ${input.outputParent} — the archive needs at least ~${requiredBytes} bytes free (database ~${databaseBytes} + media ~${mediaBytes}), but only ${available} bytes are available. Free space or choose a different backup destination.`,
    )
  }
  return { databaseBytes, mediaBytes, requiredBytes, availableBytes: available }
}

async function defaultQueryDatabase(databaseUrl: string) {
  const client = new Client({ connectionString: databaseUrl })
  await client.connect()
  try {
    const version = await client.query('SHOW server_version')
    const migrations = await client.query('SELECT name FROM payload_migrations ORDER BY name')
    return {
      postgresVersion: String(version.rows[0].server_version),
      migrationState: migrations.rows.map((row: { name: unknown }) => String(row.name)),
    }
  } finally {
    await client.end()
  }
}

async function writeBackupStatus(mediaDir: string, status: Record<string, unknown>) {
  await mkdir(path.join(mediaDir, '.renegade'), { recursive: true })
  await writeFile(
    path.join(mediaDir, '.renegade', 'backup-status.json'),
    JSON.stringify(status),
  ).catch(() => undefined)
}

/**
 * The host-native backup flow: same components, flags, exclusions,
 * manifest, and verification bar as the Compose CLI script. Throws on
 * any failure after removing the incomplete archive and recording a
 * non-sensitive failure status, mirroring the CLI's behaviour.
 */
export async function runHostNativeOperationalBackup(
  input: HostNativeBackupInput,
): Promise<{ backupRoot: string; manifest: OperationalBackupManifest }> {
  const run = input.run ?? runCommand
  const now = input.now ?? (() => new Date())
  const backupRoot = path.resolve(
    input.outputParent,
    `renegade-backup-${now().toISOString().replace(/[:.]/g, '-')}`,
  )
  try {
    await assertBackupCapacity({
      databaseUrl: input.databaseUrl,
      mediaDir: input.mediaDir,
      outputParent: input.outputParent,
      measureDatabaseBytes: input.measureDatabaseBytes,
      measureMediaBytes: input.measureMediaBytes,
      availableBytes: input.availableBytes,
      capacityHeadroomFactor: input.capacityHeadroomFactor,
    })
    await mkdir(path.resolve(input.outputParent), { recursive: true })
    // The archive holds the full content database and credential
    // hashes: create it owner-only and pin component modes after the
    // write instead of inheriting whatever umask the worker runs with.
    await mkdir(backupRoot, { recursive: false, mode: 0o700 })
    await run('pg_dump', [
      '-Fc',
      '--exclude-table-data=public.live_destination_credentials',
      '-d',
      input.databaseUrl,
      '-f',
      path.join(backupRoot, 'database.dump'),
    ])
    await run('tar', [
      '-C',
      input.mediaDir,
      '--exclude=./.upload-sessions',
      '--exclude=.upload-sessions',
      '--exclude=./.renegade/backup-status.json',
      '--exclude=.renegade/backup-status.json',
      '-czf',
      path.join(backupRoot, 'media.tar.gz'),
      '.',
    ])
    const database = await (
      input.queryDatabase ?? (() => defaultQueryDatabase(input.databaseUrl))
    )()
    const manifest = await createOperationalBackupManifest(backupRoot, {
      createdAt: now().toISOString(),
      renegade: { version: input.version, buildSha: input.buildSha },
      postgresql: { version: database.postgresVersion },
      consistency: { mode: 'online-snapshot', confirmedAt: now().toISOString() },
      includedComponents: [
        'postgresql-data',
        'media-and-local-generated-assets',
        'db-extension-and-capability-state',
        'non-secret-installation-metadata',
      ],
      destination: input.destination,
      migrationState: database.migrationState,
      installation: { storageDriver: 'local', mediaDir: input.mediaDir, imageTag: null },
    })
    await writeFile(
      path.join(backupRoot, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      {
        mode: 0o600,
      },
    )
    await chmod(path.join(backupRoot, 'database.dump'), 0o600)
    await chmod(path.join(backupRoot, 'media.tar.gz'), 0o600)
    await chmod(path.join(backupRoot, 'manifest.json'), 0o600)
    await chmod(backupRoot, 0o700)
    await verifyOperationalBackupWithFormatReaders(backupRoot, {
      verifyDumpReadable: (dumpPath) => run('pg_restore', ['-l', dumpPath]),
      verifyMediaReadable: (mediaPath) => run('tar', ['-tzf', mediaPath]),
    })
    await writeBackupStatus(input.mediaDir, {
      status: 'healthy',
      lastSuccessfulAt: now().toISOString(),
      backupFormat: 'renegade-operational-backup',
      verified: true,
      destinationKind: input.destination.kind,
      ...(input.destination.remoteType
        ? { destinationRemoteType: input.destination.remoteType }
        : {}),
      coverage: manifest.coverage ?? null,
    })
    return { backupRoot, manifest }
  } catch (error) {
    await rm(backupRoot, { recursive: true, force: true })
    await writeBackupStatus(input.mediaDir, {
      status: 'failed',
      lastFailureAt: now().toISOString(),
      backupFormat: 'renegade-operational-backup',
    })
    throw error
  }
}
