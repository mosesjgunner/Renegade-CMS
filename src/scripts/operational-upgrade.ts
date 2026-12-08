import { runOperationalProcess, runOperationalScript } from './operational-process'
import { verifyOperationalBackupWithFormatReaders } from '../modules/operations/backup'
import {
  assertDestructiveOperationAuthorized,
  createUpgradePlan,
  type UpgradeBackup,
} from '../modules/operations/lifecycle'
import {
  assertOptionalWritersPaused,
  captureDocker,
  has,
  imageSourceSha,
  migrationState,
  runDocker,
  value,
  verifyReadiness,
  type ComposeTarget,
} from './operational-compose'

const targetImageTag = value('--target-image-tag')
const targetVersion = value('--target-version', targetImageTag)
const backupArchive = value('--backup')
const backupOutput = value('--backup-output')
if (!targetImageTag || !targetVersion || Boolean(backupArchive) === Boolean(backupOutput))
  throw new Error(
    'Usage: upgrade:operational -- --target-image-tag <tag> [--target-version <semver>] (--backup <archive>|--backup-output <directory>) [--preflight] --maintenance-window-confirmed',
  )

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
 */
async function verifyUpgradeBackupArchive(archive: string) {
  const images = (await captureDocker(target, ['config', '--images']))
    .split(/\r?\n/)
    .filter(Boolean)
  const appImage = images.find((image) => !image.startsWith('postgres:'))
  if (!appImage) throw new Error('Upgrade could not determine the application image.')
  await verifyOperationalBackupWithFormatReaders(archive, {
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

await runDocker(target, ['config', '--quiet'])
if (backup.kind === 'existing') await verifyUpgradeBackupArchive(backup.archive)
const currentMigrations = await migrationState(target)
const currentServices = await captureDocker(target, ['ps', '--format', 'json'])
if (has('--preflight')) {
  console.log(
    JSON.stringify(
      {
        status: 'preflight-ready',
        targetImageTag,
        targetVersion,
        backup: backup.kind,
        currentMigrationState: currentMigrations,
        currentServices: currentServices ? currentServices.split(/\r?\n/) : [],
        plan,
      },
      null,
      2,
    ),
  )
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

let phase: 'before-maintenance' | 'stopping' | 'migrating' | 'starting' = 'before-maintenance'
try {
  await runDocker(upgradedTarget, ['pull', 'migrate', 'renegade-web', 'renegade-worker'])
  // Derive the new runtime identity only after the old installation's backup.
  // The operator's existing env file still describes the predecessor image.
  upgradedTarget.buildSha = await imageSourceSha(upgradedTarget)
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
  console.log(
    JSON.stringify(
      {
        status: 'upgraded',
        targetImageTag,
        targetVersion,
        targetSourceSha: upgradedTarget.buildSha,
        migrationsBeforeUpgrade: currentMigrations,
      },
      null,
      2,
    ),
  )
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  let recovery = 'The upgrade did not reach the step that stops application services.'
  if (phase === 'stopping') {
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
}
