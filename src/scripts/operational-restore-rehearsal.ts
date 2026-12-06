import { createHash } from 'node:crypto'
import { runOperationalProcess, runOperationalScript } from './operational-process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Client } from 'pg'
import { projectNameFromEnvFile } from './operational-compose'
import { directoryIsEmpty } from '../modules/operations/backup'
import { runHostNativeOperationalBackup } from '../modules/operations/backup-job'
import { buildRestoreRehearsalReceipt } from '../modules/operations/restore-rehearsal'

const args = process.argv.slice(2)
const value = (name: string, fallback?: string) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : fallback
const archive = value('--archive')
const targetVersion = value('--target-version')
const envFile = value('--env-file', '.env.restore')!
const restoreProject = projectNameFromEnvFile(
  envFile,
  'RENEGADE_RESTORE_INSTANCE',
  'renegade-cms-restore',
)
const sourceUrl = value('--source-url')
const restoredUrl = value('--restored-url')
const publicPath = value('--public-path')
const mediaPath = value('--media-path')

// ---------------------------------------------------------------------------
// RC4-13 measured mode (--host-native): RPO/RTO evidence without Docker,
// following the RC4-02 host-native transport pattern. Writes a
// timestamped marker row at T0, backs up with the in-product backup
// flow, writes a post-backup marker (the first lost write), restores
// into an empty target database + empty media directory, then records
// the last recovered committed write and the elapsed time until the
// restored app answers verified-ready. Emits the JSON receipt.
// ---------------------------------------------------------------------------
if (args.includes('--host-native')) {
  const sourceDatabaseUrl = value('--source-database-url')
  const restoreDatabaseUrl = value('--restore-database-url')
  const mediaDir = value('--media-dir')
  const restoreMediaDir = value('--restore-media-dir')
  const receiptOut = value('--receipt-out')
  if (
    !sourceDatabaseUrl ||
    !restoreDatabaseUrl ||
    !mediaDir ||
    !restoreMediaDir ||
    !restoredUrl ||
    !targetVersion
  )
    throw new Error(
      'Usage (measured, host-native): tsx src/scripts/operational-restore-rehearsal.ts --host-native --source-database-url <url> --restore-database-url <url> --media-dir <dir> --restore-media-dir <dir> --restored-url <url> --target-version <semver> [--backup-parent <dir>] [--receipt-out <file>]',
    )
  const readinessUrl = `${restoredUrl.replace(/\/$/, '')}/health/ready`
  const backupParent = value(
    '--backup-parent',
    path.join(process.cwd(), 'scratch', 'rehearsal-backups'),
  )!
  const source = new Client({ connectionString: sourceDatabaseUrl })
  await source.connect()
  try {
    await source.query(
      'CREATE TABLE IF NOT EXISTS renegade_restore_rehearsal_markers (id text PRIMARY KEY, written_at timestamptz NOT NULL)',
    )
    await source.query('DELETE FROM renegade_restore_rehearsal_markers')
    const boundaryAt = new Date()
    await source.query(
      'INSERT INTO renegade_restore_rehearsal_markers (id, written_at) VALUES ($1, $2)',
      ['write-boundary', boundaryAt.toISOString()],
    )
    const { backupRoot } = await runHostNativeOperationalBackup({
      databaseUrl: sourceDatabaseUrl,
      mediaDir,
      outputParent: backupParent,
      destination: { kind: 'local-disk' },
      version: targetVersion,
      buildSha: null,
    })
    const postBackupAt = new Date()
    await source.query(
      'INSERT INTO renegade_restore_rehearsal_markers (id, written_at) VALUES ($1, $2)',
      ['post-backup', postBackupAt.toISOString()],
    )

    const restoreStartedAt = new Date()
    const target = new Client({ connectionString: restoreDatabaseUrl })
    await target.connect()
    try {
      const tables = await target.query(
        "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname = 'public'",
      )
      if (Number(tables.rows[0].count) !== 0)
        throw new Error('Measured rehearsal refuses a restore database that is not empty.')
    } finally {
      await target.end()
    }
    if (!(await directoryIsEmpty(restoreMediaDir)))
      throw new Error('Measured rehearsal refuses a restore media directory that is not empty.')
    await runOperationalProcess('pg_restore', [
      '--no-owner',
      '--no-privileges',
      '-d',
      restoreDatabaseUrl,
      path.join(backupRoot, 'database.dump'),
    ])
    await mkdir(restoreMediaDir, { recursive: true })
    await runOperationalProcess('tar', [
      '-xzf',
      path.join(backupRoot, 'media.tar.gz'),
      '-C',
      restoreMediaDir,
    ])
    const restored = new Client({ connectionString: restoreDatabaseUrl })
    await restored.connect()
    let recoveredMarkers: Array<{ id: string; writtenAt: string }>
    try {
      const markers = await restored.query(
        'SELECT id, written_at FROM renegade_restore_rehearsal_markers ORDER BY written_at',
      )
      recoveredMarkers = markers.rows.map((row: { id: unknown; written_at: unknown }) => ({
        id: String(row.id),
        writtenAt: new Date(row.written_at as string).toISOString(),
      }))
    } finally {
      await restored.end()
    }
    const deadline = Date.now() + 120_000
    let verifiedReadyAt: Date | null = null
    while (Date.now() < deadline) {
      try {
        const response = await fetch(readinessUrl)
        if (response.ok) {
          verifiedReadyAt = new Date()
          break
        }
      } catch {
        // Not up yet; keep polling until the deadline.
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    if (!verifiedReadyAt)
      throw new Error(`Restored application did not answer verified-ready at ${readinessUrl}.`)
    const receipt = buildRestoreRehearsalReceipt({
      writeBoundary: { id: 'write-boundary', writtenAt: boundaryAt.toISOString() },
      postBackupWrite: { id: 'post-backup', writtenAt: postBackupAt.toISOString() },
      recoveredMarkers,
      restoreStartedAt: restoreStartedAt.toISOString(),
      verifiedReadyAt: verifiedReadyAt.toISOString(),
      readinessUrl,
    })
    const text = `${JSON.stringify({ ...receipt, backupRoot }, null, 2)}\n`
    if (receiptOut) await writeFile(receiptOut, text)
    console.log(text)
  } finally {
    await source
      .query('DROP TABLE IF EXISTS renegade_restore_rehearsal_markers')
      .catch(() => undefined)
    await source.end()
  }
  process.exit(0)
}

if (!archive || !targetVersion || !sourceUrl || !restoredUrl || !publicPath || !mediaPath)
  throw new Error(
    'Usage: tsx src/scripts/operational-restore-rehearsal.ts --archive <directory> --target-version <semver> --source-url <url> --restored-url <url> --public-path </post> --media-path <media file path> [--env-file .env.restore]',
  )

function run(command: string, commandArgs: string[]) {
  return runOperationalProcess(command, commandArgs)
}
const sha256 = (value: Uint8Array) => createHash('sha256').update(value).digest('hex')
const get = async (origin: string, pathname: string) => {
  const response = await fetch(new URL(pathname, origin))
  if (!response.ok)
    throw new Error(`Anonymous fetch failed for ${new URL(pathname, origin)} (${response.status}).`)
  return new Uint8Array(await response.arrayBuffer())
}

// A disposable restore project is the only target accepted by restore. Down
// with --volumes makes every rehearsal begin from genuinely fresh DB/media.
await run('docker', [
  'compose',
  '--project-name',
  restoreProject,
  '--env-file',
  envFile,
  '-f',
  'compose.restore.yaml',
  'down',
  '--volumes',
  '--remove-orphans',
])
await runOperationalScript('src/scripts/operational-restore.ts', [
  '--archive',
  path.resolve(archive),
  '--target-version',
  targetVersion,
  '--isolated',
  '--authorize-restore',
  '--env-file',
  envFile,
])
const [sourceHtml, restoredHtml, sourceMedia, restoredMedia] = await Promise.all([
  get(sourceUrl, publicPath),
  get(restoredUrl, publicPath),
  get(sourceUrl, mediaPath),
  get(restoredUrl, mediaPath),
])
if (sha256(sourceHtml) !== sha256(restoredHtml))
  throw new Error('Restore rehearsal public HTML differs from source.')
if (sha256(sourceMedia) !== sha256(restoredMedia))
  throw new Error('Restore rehearsal media bytes differ from source.')
const manifest = JSON.parse(
  await readFile(path.join(path.resolve(archive), 'manifest.json'), 'utf8'),
) as {
  migrationState: string[]
}
console.log(
  JSON.stringify(
    {
      state: 'completed',
      verified: [
        'fresh-database',
        'fresh-media-volume',
        'readiness',
        'anonymous-html',
        'byte-identical-media',
      ],
      publicPath,
      mediaPath,
      migrationCount: manifest.migrationState.length,
      htmlSha256: sha256(sourceHtml),
      mediaSha256: sha256(sourceMedia),
    },
    null,
    2,
  ),
)
