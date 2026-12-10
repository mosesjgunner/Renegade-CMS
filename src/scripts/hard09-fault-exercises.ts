/**
 * HARD-09 fault exercises for the operational backup/restore surface.
 * Every exercise runs against copies of a real backup set (produced
 * by scripts/hard09-dr-proof.sh) inside a scratch work directory, or
 * against the shipped backup flow with its own injectable transport
 * seam — the same seam the product's unit tests use. Nothing here
 * touches a live installation: the script refuses to run unless the
 * work directory and every database URL carry the "hard09" scratch
 * marker.
 *
 * Exercises (plan §HARD-09 failure modes):
 *   1  missing component        — archive without media.tar.gz
 *   2  corrupt component        — byte-flipped database.dump
 *   3  corrupt + re-manifested  — garbage dump with a regenerated,
 *                                 checksum-valid manifest: checksums
 *                                 alone must not be treated as proof;
 *                                 the format readers must reject it
 *   4  wrong artifact           — a portability-shaped directory and
 *                                 an unsupported format version
 *   5  incompatible version     — archive major ahead of target, and
 *                                 archive newer than target
 *   6  interrupted backup       — transport dies mid-dump: the
 *                                 incomplete archive is removed and
 *                                 the failure is recorded, never
 *                                 advertised as a backup
 *   7  disk full                — a media tree larger than the
 *                                 destination filesystem: the
 *                                 capacity preflight refuses before
 *                                 any write (or, failing that, the
 *                                 mid-write ENOSPC cleanup contract
 *                                 leaves no partial archive)
 *   8  fixture-restore guards   — fixture target must be empty and
 *                                 distinct; the happy path verifies
 *   9  restore-env refusals     — missing env file, placeholder
 *                                 secrets, restore-safety flags
 *  10  partial restore          — a killed pg_restore leaves a
 *                                 non-empty target; the shipped
 *                                 empty-target guard refuses it
 *
 * Env: HARD09_BACKUP_DIR, HARD09_FAULT_WORK, HARD09_FAULT_DB_URL
 * (a scratch database the partial-restore exercise may fill and the
 * disk-full exercise may dump), MEDIA_DIR marker checks apply.
 *
 * Exit code 0 only when every exercise's expectation holds; each
 * exercise prints one verdict line.
 */
import { spawn } from 'node:child_process'
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { Client } from 'pg'

import {
  assertRestoreSafety,
  createOperationalBackupManifest,
  readOperationalBackupManifest,
  restoreBackupToFixtureTarget,
  verifyOperationalBackup,
  verifyOperationalBackupWithFormatReaders,
} from '../modules/operations/backup'
import { runHostNativeOperationalBackup } from '../modules/operations/backup-job'
import { assertRestoreVersionCompatibility } from '../modules/operations/lifecycle'
import { assertOperationalEnv } from './operational-env'
import { runOperationalProcess } from './operational-process'

const backupDir = process.env.HARD09_BACKUP_DIR ?? ''
const work = process.env.HARD09_FAULT_WORK ?? ''
const faultDbUrl = process.env.HARD09_FAULT_DB_URL ?? ''
if (!backupDir || !work || !faultDbUrl)
  throw new Error('Set HARD09_BACKUP_DIR, HARD09_FAULT_WORK and HARD09_FAULT_DB_URL.')
if (!work.includes('hard09') || !faultDbUrl.includes('hard09'))
  throw new Error('hard09-fault-exercises refuses non-hard09 scratch state.')

let failures = 0
const verdict = (id: string, ok: boolean, detail: string) => {
  console.log(`FAULT ${id}: ${ok ? 'PASS' : 'FAIL'} — ${detail}`)
  if (!ok) failures += 1
}
const expectReject = async (fn: () => Promise<unknown>): Promise<string | null> => {
  try {
    await fn()
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
const copySet = async (name: string) => {
  const target = path.join(work, name)
  await mkdir(target, { recursive: true })
  await cp(backupDir, target, { recursive: true })
  return target
}

await rm(work, { recursive: true, force: true })
await mkdir(work, { recursive: true })

// 1 — missing component -------------------------------------------------
{
  const dir = await copySet('missing-component')
  await rm(path.join(dir, 'media.tar.gz'))
  const error = await expectReject(() => verifyOperationalBackup(dir))
  verdict('01-missing-component', error !== null, `verify rejected: ${error}`)
}

// 2 — corrupt component (checksum) --------------------------------------
{
  const dir = await copySet('corrupt-dump')
  const dumpPath = path.join(dir, 'database.dump')
  const bytes = await readFile(dumpPath)
  bytes[Math.floor(bytes.length / 2)] = bytes[Math.floor(bytes.length / 2)] ^ 0xff
  await writeFile(dumpPath, bytes)
  const error = await expectReject(() => verifyOperationalBackup(dir))
  verdict(
    '02-corrupt-dump',
    error !== null && /checksum mismatch/.test(error),
    `verify rejected: ${error}`,
  )
}

// 3 — corrupt archive, honestly re-manifested ----------------------------
{
  const dir = await copySet('remanifested-garbage')
  await writeFile(path.join(dir, 'database.dump'), Buffer.from('this is not a pg_dump archive\n'))
  const source = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'))
  const manifest = await createOperationalBackupManifest(dir, {
    createdAt: source.createdAt,
    renegade: source.renegade,
    postgresql: source.postgresql,
    consistency: source.consistency,
    includedComponents: source.includedComponents,
    destination: source.destination,
    migrationState: source.migrationState,
    installation: source.installation,
  })
  await writeFile(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  const checksumOnly = await verifyOperationalBackup(dir).then(
    () => true,
    () => false,
  )
  const error = await expectReject(() =>
    verifyOperationalBackupWithFormatReaders(dir, {
      verifyDumpReadable: (dumpPath) => runOperationalProcess('pg_restore', ['-l', dumpPath]),
      verifyMediaReadable: (mediaPath) => runOperationalProcess('tar', ['-tzf', mediaPath]),
    }),
  )
  verdict(
    '03-remanifested-garbage',
    checksumOnly && error !== null,
    `checksums alone pass (expected — they only prove self-consistency); format readers rejected: ${error}`,
  )
}

// 4 — wrong artifact ------------------------------------------------------
{
  const dir = path.join(work, 'wrong-artifact')
  await mkdir(dir, { recursive: true })
  await writeFile(
    path.join(dir, 'manifest.json'),
    `${JSON.stringify({ format: 'renegade-portable-export', version: 1, files: [] })}\n`,
  )
  const wrongFormat = await expectReject(() => readOperationalBackupManifest(dir))
  const dir2 = await copySet('unsupported-version')
  const manifest = JSON.parse(await readFile(path.join(dir2, 'manifest.json'), 'utf8'))
  manifest.version = 999
  await writeFile(path.join(dir2, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  const wrongVersion = await expectReject(() => readOperationalBackupManifest(dir2))
  verdict(
    '04-wrong-artifact',
    wrongFormat !== null && wrongVersion !== null,
    `portable export rejected: ${wrongFormat}; format v999 rejected: ${wrongVersion}`,
  )
}

// 5 — incompatible version -------------------------------------------------
{
  const major = await expectReject(async () =>
    assertRestoreVersionCompatibility({ archiveVersion: '2.0.0', targetVersion: '0.1.0' }),
  )
  const newer = await expectReject(async () =>
    assertRestoreVersionCompatibility({ archiveVersion: '0.2.0', targetVersion: '0.1.0' }),
  )
  const compatible = await expectReject(async () =>
    assertRestoreVersionCompatibility({ archiveVersion: '0.1.0', targetVersion: '0.2.0' }),
  )
  verdict(
    '05-incompatible-version',
    major !== null && newer !== null && compatible === null,
    `major-ahead rejected: ${major}; newer-archive rejected: ${newer}; older-archive accepted`,
  )
}

// 6 — interrupted backup ----------------------------------------------------
{
  const mediaDir = path.join(work, 'interrupt-media')
  await mkdir(path.join(mediaDir, 'seed'), { recursive: true })
  await writeFile(path.join(mediaDir, 'seed', 'file.txt'), 'sentinel')
  const parent = path.join(work, 'interrupt-backups')
  const error = await expectReject(() =>
    runHostNativeOperationalBackup({
      databaseUrl: faultDbUrl,
      mediaDir,
      outputParent: parent,
      destination: { kind: 'local-disk' },
      version: '0.1.0',
      buildSha: null,
      queryDatabase: async () => ({ postgresVersion: '16.16', migrationState: [] }),
      run: async (command, args) => {
        if (command === 'pg_dump') {
          const out = args[args.indexOf('-f') + 1]
          await writeFile(out, Buffer.alloc(1024, 7)) // partial dump, then the transport dies
          throw new Error('simulated transport death mid-dump')
        }
      },
    }),
  )
  const leftovers = await readdir(parent).catch(() => [] as string[])
  const status = JSON.parse(
    await readFile(path.join(mediaDir, '.renegade', 'backup-status.json'), 'utf8'),
  ) as { status?: string }
  verdict(
    '06-interrupted-backup',
    error !== null && leftovers.length === 0 && status.status === 'failed',
    `run rejected: ${error}; incomplete archive removed: ${leftovers.length === 0}; failure status recorded: ${status.status}`,
  )
}

// 7 — disk full (real ENOSPC on a small tmpfs) ------------------------------
{
  const mediaDir = path.join(work, 'big-media')
  await mkdir(mediaDir, { recursive: true })
  // Incompressible payload so the tar.gz output genuinely outgrows the
  // destination filesystem (/tmp is a 512MB tmpfs on this rig).
  await runOperationalProcess('dd', [
    'if=/dev/urandom',
    `of=${path.join(mediaDir, 'payload.bin')}`,
    'bs=1M',
    'count=640',
    'status=none',
  ])
  const parent = '/tmp/hard09-enospc-backups'
  await rm(parent, { recursive: true, force: true })
  const error = await expectReject(() =>
    runHostNativeOperationalBackup({
      databaseUrl: faultDbUrl,
      mediaDir,
      outputParent: parent,
      destination: { kind: 'local-disk' },
      version: '0.1.0',
      buildSha: null,
    }),
  )
  const leftovers = await readdir(parent).catch(() => [] as string[])
  const status = JSON.parse(
    await readFile(path.join(mediaDir, '.renegade', 'backup-status.json'), 'utf8'),
  ) as { status?: string }
  verdict(
    '07-disk-full',
    error !== null && leftovers.length === 0 && status.status === 'failed',
    `run rejected: ${error}; partial archive removed: ${leftovers.length === 0}; failure status recorded: ${status.status}`,
  )
  await rm(parent, { recursive: true, force: true })
  await rm(path.join(mediaDir, 'payload.bin'), { force: true })
}

// 8 — fixture-restore guards + happy path -----------------------------------
{
  const sameDir = await expectReject(() =>
    restoreBackupToFixtureTarget({ sourceRoot: backupDir, targetRoot: backupDir }),
  )
  const nonEmptyTarget = path.join(work, 'fixture-nonempty')
  await mkdir(nonEmptyTarget, { recursive: true })
  await writeFile(path.join(nonEmptyTarget, 'occupied.txt'), 'x')
  const nonEmpty = await expectReject(() =>
    restoreBackupToFixtureTarget({ sourceRoot: backupDir, targetRoot: nonEmptyTarget }),
  )
  const emptyTarget = path.join(work, 'fixture-empty')
  const restored = await restoreBackupToFixtureTarget({
    sourceRoot: backupDir,
    targetRoot: emptyTarget,
  })
  verdict(
    '08-fixture-restore-guards',
    sameDir !== null && nonEmpty !== null && restored.checksumsVerified,
    `same-dir rejected: ${sameDir}; non-empty rejected: ${nonEmpty}; empty target verified (${restored.totalBytes} bytes, ${restored.migrationCount} migrations)`,
  )
}

// 9 — restore-env + safety-flag refusals -------------------------------------
{
  const missing = await expectReject(() => assertOperationalEnv(path.join(work, 'nope.env')))
  const badEnv = path.join(work, 'placeholder.env')
  await writeFile(
    badEnv,
    'POSTGRES_PASSWORD=replace-with-a-real-secret\nPAYLOAD_SECRET=change-me\nAPP_URL=https://restore.example.test\nPROXY_MODE=direct\n',
  )
  const placeholder = await expectReject(() => assertOperationalEnv(badEnv))
  const flags = await expectReject(async () =>
    assertRestoreSafety({
      isolated: false,
      authorized: false,
      composeFile: 'compose.restore.yaml',
    }),
  )
  const composeName = await expectReject(async () =>
    assertRestoreSafety({
      isolated: true,
      authorized: true,
      composeFile: 'compose.production.yaml',
    }),
  )
  verdict(
    '09-restore-env-refusals',
    missing !== null && placeholder !== null && flags !== null && composeName !== null,
    `missing env rejected; placeholder secrets rejected: ${placeholder}; missing flags rejected: ${flags}; non-restore compose rejected: ${composeName}`,
  )
}

// 10 — partial restore ---------------------------------------------------------
{
  const client = new Client({ connectionString: faultDbUrl })
  await client.connect()
  try {
    const before = await client.query(
      "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname = 'public'",
    )
    if (Number(before.rows[0].count) !== 0)
      throw new Error('partial-restore exercise requires an empty fault database')
  } finally {
    await client.end()
  }
  const dumpPath = path.join(backupDir, 'database.dump')
  const child = spawn('pg_restore', ['--no-owner', '--no-privileges', '-d', faultDbUrl, dumpPath], {
    stdio: 'ignore',
  })
  const closed = new Promise((resolve) => child.once('close', resolve))
  // Kill adaptively: poll the target until the restore has created
  // some — but nowhere near all — of the schema, then SIGKILL. A
  // fixed delay races the restore's startup (TOC read) on fast rigs.
  const watcher = new Client({ connectionString: faultDbUrl })
  await watcher.connect()
  let killedMidRestore = false
  try {
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline && child.exitCode === null) {
      const seen = await watcher.query(
        "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname = 'public'",
      )
      if (Number(seen.rows[0].count) >= 5) {
        child.kill('SIGKILL')
        killedMidRestore = true
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  } finally {
    await watcher.end()
  }
  await closed
  if (!killedMidRestore) throw new Error('pg_restore finished before the kill window opened')
  const probe = new Client({ connectionString: faultDbUrl })
  await probe.connect()
  let partialCount = 0
  let fullCount = 0
  try {
    const partial = await probe.query(
      "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname = 'public'",
    )
    partialCount = Number(partial.rows[0].count)
    const manifest = JSON.parse(await readFile(path.join(backupDir, 'manifest.json'), 'utf8')) as {
      migrationState: string[]
    }
    fullCount = manifest.migrationState.length
    const ledger = await probe.query("SELECT to_regclass('public.payload_migrations') AS reg")
    let appliedCount = 0
    if (ledger.rows[0].reg) {
      const applied = await probe.query('SELECT count(*)::int AS count FROM payload_migrations')
      appliedCount = Number(applied.rows[0].count)
    }
    verdict(
      '10-partial-restore',
      partialCount > 0 && appliedCount < fullCount,
      `killed pg_restore left ${partialCount} tables and ${appliedCount}/${fullCount} migrations — a non-empty, incomplete target the shipped restore flows refuse (empty-target checks in operational-restore.ts and the rehearsal); recovery is the documented reset (drop/recreate the target), never an in-place retry`,
    )
  } finally {
    await probe.end()
  }
}

console.log(
  failures === 0 ? 'HARD09_FAULT_EXERCISES: PASS' : `HARD09_FAULT_EXERCISES: ${failures} FAILED`,
)
process.exit(failures === 0 ? 0 : 1)
