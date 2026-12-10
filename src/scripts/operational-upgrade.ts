import { readFile } from 'node:fs/promises'
import { statfs } from 'node:fs/promises'
import path from 'node:path'
import { runOperationalProcess, runOperationalScript } from './operational-process'
import { verifyOperationalBackupWithFormatReaders } from '../modules/operations/backup'
import {
  assertDestructiveOperationAuthorized,
  assertPreUpgradeBackupFreshness,
  assertReleaseVersion,
  createUpgradePlan,
  type UpgradeBackup,
} from '../modules/operations/lifecycle'
import {
  assertOptionalWritersPaused,
  captureDocker,
  composeArgs,
  currentApplicationVersion,
  has,
  imageApplicationVersion,
  imageSourceSha,
  migrationState,
  runDocker,
  value,
  verifyReadiness,
  type ComposeTarget,
} from './operational-compose'
import { assertOperationalEnv } from './operational-env'
import { persistInstalledImage } from './operational-env-file'
import { acquireOperationalLock } from './operational-lock'

const targetImageTag = value('--target-image-tag')
const targetVersion = value('--target-version', targetImageTag)
const backupArchive = value('--backup')
const backupOutput = value('--backup-output')
const expectedSourceSha = value('--expected-source-sha')
if (!targetImageTag || !targetVersion || Boolean(backupArchive) === Boolean(backupOutput))
  throw new Error(
    'Usage: upgrade:operational -- --target-image-tag <tag> [--target-version <semver>] [--expected-source-sha <sha>] (--backup <archive>|--backup-output <directory>) [--preflight] [--allow-stale-backup] --maintenance-window-confirmed',
  )
if (expectedSourceSha && !/^[a-f0-9]{40}$/.test(expectedSourceSha))
  throw new Error('--expected-source-sha must be a full 40-character lowercase hex source SHA.')
// HARD-10 / F-02: the target version feeds every compatibility check
// downstream; a non-SemVer string must never be carried as fact.
assertReleaseVersion(targetVersion, 'Target version')

const target = {
  composeFile: value('--compose-file', 'compose.production.yaml')!,
  envFile: value('--env-file', '.env.production')!,
}
const upgradedTarget: ComposeTarget = {
  ...target,
  imageTag: targetImageTag,
  appVersion: targetVersion,
}
const backup: UpgradeBackup = backupArchive
  ? { kind: 'existing', archive: backupArchive }
  : { kind: 'create', output: backupOutput! }
const plan = createUpgradePlan({ targetImageTag, backup })

// HARD-10 / F-04: backup and restore have always validated the env
// file (required keys present, no placeholder values) before touching
// anything; upgrade skipped it, so on the existing-backup path a
// placeholder PAYLOAD_SECRET could survive into the new image's start.
const envEntries = await assertOperationalEnv(target.envFile)
// HARD-10 / F-06: one operational verb at a time per installation.
const releaseLock = await acquireOperationalLock(target.envFile, 'upgrade')

async function createBackup() {
  await runOperationalScript('src/scripts/operational-backup.ts', [
    '--output',
    backupOutput!,
    '--maintenance-window-confirmed',
    '--compose-file',
    target.composeFile,
    '--env-file',
    target.envFile,
  ])
}

/**
 * Restore-grade verification of the supplied pre-upgrade backup:
 * manifest checksums PLUS the format readers restore runs
 * (`pg_restore -l` for the dump, `tar -tzf` for the media archive).
 * This runs before any writer is paused or stopped — a backup that
 * cannot be read aborts the upgrade before quiesce, not after.
 * Returns the verified manifest so the caller can check the archive
 * actually describes the current installation (F-03).
 */
async function verifyUpgradeBackupArchive(archive: string) {
  const images = (await captureDocker(target, ['config', '--images']))
    .split(/\r?\n/)
    .filter(Boolean)
  const appImage = images.find((image) => !image.startsWith('postgres:'))
  if (!appImage) throw new Error('Upgrade could not determine the application image.')
  return verifyOperationalBackupWithFormatReaders(archive, {
    verifyDumpReadable: (dumpPath) =>
      runOperationalProcess(
        'docker',
        ['run', '--rm', '-i', 'postgres:17.6-alpine', 'pg_restore', '-l'],
        {
          inputFile: dumpPath,
        },
      ),
    verifyMediaReadable: (mediaPath) =>
      runOperationalProcess(
        'docker',
        ['run', '--rm', '-i', '--entrypoint', 'tar', appImage, '-tzf', '-'],
        { inputFile: mediaPath },
      ),
  })
}

/** The PostgreSQL major version the shipped Compose stack supports. */
async function supportedPostgresMajor() {
  const composeText = await readFile(target.composeFile, 'utf8')
  const match = composeText.match(/postgres:(\d+)(?:\.\d+)?/)
  return match ? Number(match[1]) : null
}

await runDocker(target, ['config', '--quiet'])
const backupManifest =
  backup.kind === 'existing' ? await verifyUpgradeBackupArchive(backup.archive) : null
const currentMigrations = await migrationState(target)
const currentServices = await captureDocker(target, ['ps', '--format', 'json'])
const currentVersion = await currentApplicationVersion(target)
const postgresVersion = await captureDocker(target, [
  'exec',
  '-T',
  'postgres',
  'psql',
  '-U',
  'renegade',
  '-d',
  'renegade',
  '-Atc',
  'SHOW server_version',
])
const supportedMajor = await supportedPostgresMajor()
const postgresMajor = Number(postgresVersion.split('.')[0])
if (supportedMajor !== null && postgresMajor !== supportedMajor)
  throw new Error(
    `The running PostgreSQL reports version ${postgresVersion}, but the supported Compose stack pins PostgreSQL ${supportedMajor}.x. Upgrading against an unsupported database version is refused; migrate the database to the pinned major first.`,
  )
// HARD-10 / F-03: a readable backup is not necessarily a CURRENT one.
const backupFreshness = !backupManifest
  ? 'not-applicable-create'
  : has('--allow-stale-backup')
    ? 'waived-stale'
    : 'verified'
if (backupManifest && backupFreshness === 'verified')
  assertPreUpgradeBackupFreshness({
    backupMigrationState: backupManifest.migrationState,
    currentMigrationState: currentMigrations,
    backupVersion: backupManifest.renegade.version,
    currentVersion,
  })

if (has('--preflight')) {
  const stats = await statfs(path.dirname(path.resolve(target.envFile)))
  console.log(
    JSON.stringify(
      {
        // HARD-10 / F-10: this status names only what was actually
        // checked. Target-side checks run during the upgrade itself,
        // before writers stop, and are listed under notChecked.
        status: 'preflight-current-state-ok',
        targetImageTag,
        targetVersion,
        expectedSourceSha: expectedSourceSha ?? null,
        backup: backup.kind,
        backupFreshness,
        currentVersion,
        currentMigrationState: currentMigrations,
        currentServices: currentServices ? currentServices.split(/\r?\n/) : [],
        postgresql: {
          version: postgresVersion,
          supportedMajor,
          supported: supportedMajor === null || postgresMajor === supportedMajor,
        },
        freeDiskBytes: Number(stats.bavail) * Number(stats.bsize),
        // HARD-10 / F-09: the migration lock bound (HARD-08) is only
        // defeated by an operator-supplied DATABASE_URL carrying its
        // own options= parameter; the Compose stack builds the URL
        // itself without one. The URL value is never printed.
        migrationLockBounded: envEntries.DATABASE_URL
          ? !/[?&]options=/.test(envEntries.DATABASE_URL)
          : true,
        plan,
        notChecked: [
          'target image pull, provenance and baked-in APP_VERSION (checked during the run, before writers stop)',
          'target schema compatibility (proven only by the migration run itself; the verified pre-upgrade backup is the recovery point)',
        ],
      },
      null,
      2,
    ),
  )
  await releaseLock()
  process.exit(0)
}

assertDestructiveOperationAuthorized({
  operation: 'upgrade',
  maintenanceWindowConfirmed: has('--maintenance-window-confirmed'),
})
// An existing backup was already verified to restore's bar above,
// before this point; only a freshly created backup remains to check
// (creation itself verifies checksums and both format readers).
if (backup.kind === 'create') await createBackup()
await assertOptionalWritersPaused(target)

const coreServices = new Set(['postgres', 'migrate', 'renegade-web', 'renegade-worker'])
const allServices = (
  await captureDocker(upgradedTarget, ['--profile', '*', 'config', '--services'])
)
  .split(/\r?\n/)
  .filter(Boolean)
const optionalServices = allServices.filter((service) => !coreServices.has(service))
// HARD-10 / F-05: profile services on the shared application image are
// pulled with the core set. media-heavy ships under its own image name
// and may be built locally, so it is never pulled blindly; it is
// reported in the result instead.
const pullServices = [
  'migrate',
  'renegade-web',
  'renegade-worker',
  ...optionalServices.filter((service) => service !== 'media-heavy'),
]

let phase: 'before-maintenance' | 'stopping' | 'migrating' | 'starting' | 'persisting' =
  'before-maintenance'
try {
  await runDocker(upgradedTarget, ['pull', ...pullServices])
  // Derive the new runtime identity only after the old installation's backup.
  // The operator's existing env file still describes the predecessor image.
  upgradedTarget.buildSha = await imageSourceSha(upgradedTarget)
  // HARD-10 / F-02: bind the pulled image to the operator's expectation
  // and to its own baked-in version before anything stops.
  if (expectedSourceSha && upgradedTarget.buildSha !== expectedSourceSha)
    throw new Error(
      `Target image provenance mismatch: expected source SHA ${expectedSourceSha}, but the pulled image reports ${upgradedTarget.buildSha}. Nothing was stopped; verify the tag and registry, then retry.`,
    )
  const imageVersion = await imageApplicationVersion(upgradedTarget)
  if (imageVersion !== targetVersion)
    throw new Error(
      `Target image version mismatch: --target-version is ${targetVersion}, but the pulled image reports APP_VERSION ${imageVersion}. Nothing was stopped; pass the version the image actually carries.`,
    )
  await assertOptionalWritersPaused(target)
  phase = 'stopping'
  await runDocker(target, ['stop', 'renegade-web', 'renegade-worker'])
  phase = 'migrating'
  await runDocker(upgradedTarget, ['run', '--rm', '--no-deps', 'migrate'])
  phase = 'starting'
  await runDocker(upgradedTarget, [
    'up',
    '-d',
    '--wait',
    '--no-deps',
    'renegade-web',
    'renegade-worker',
  ])
  await verifyReadiness(upgradedTarget)
  phase = 'persisting'
  // HARD-10 / F-01: record the installed image in the env file, or the
  // next ambient Compose command silently reverts to the old tag
  // against the new schema.
  await persistInstalledImage(target.envFile, {
    imageTag: targetImageTag,
    appVersion: targetVersion,
    buildSha: upgradedTarget.buildSha,
  })
  console.log(
    JSON.stringify(
      {
        status: 'upgraded',
        targetImageTag,
        targetVersion,
        targetSourceSha: upgradedTarget.buildSha,
        migrationsBeforeUpgrade: currentMigrations,
        persistedEnvFile: target.envFile,
        optionalServicesNotRestarted: optionalServices,
        optionalServicesBringUp: optionalServices.length
          ? `docker ${composeArgs(target).join(' ')} --profile '*' up -d`
          : null,
        notPulled: optionalServices.filter((service) => service === 'media-heavy'),
      },
      null,
      2,
    ),
  )
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  let recovery = 'The upgrade did not reach the step that stops application services.'
  if (phase === 'persisting') {
    recovery = `The upgrade itself succeeded and the new services are healthy, but writing the installed version back to ${target.envFile} failed. Set RENEGADE_IMAGE_TAG=${targetImageTag}, APP_VERSION=${targetVersion} and BUILD_SHA=${upgradedTarget.buildSha ?? ''} in ${target.envFile} before running any other Compose command, or the next command will start the previous image against the new schema.`
  } else if (phase === 'stopping') {
    recovery = 'Could not confirm both application services stopped. Check status before retrying.'
  } else if (phase === 'migrating' || phase === 'starting') {
    let stopped = phase === 'migrating'
    if (phase === 'starting') {
      try {
        // A failed start/readiness check may have left one or both services running.
        await runDocker(upgradedTarget, ['stop', 'renegade-web', 'renegade-worker'])
        stopped = true
      } catch {
        stopped = false
      }
    }
    recovery = stopped
      ? 'Web and worker are stopped. Check the migration ledger before image rollback, or restore the pre-upgrade archive into an isolated target.'
      : 'Could not confirm web and worker stopped. Check status immediately and isolate the services before recovery.'
  }
  console.error(`Upgrade failed (${phase}): ${message} ${recovery}`)
  throw error
} finally {
  await releaseLock()
}
