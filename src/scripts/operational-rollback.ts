import {
  assertDestructiveOperationAuthorized,
  assertRestoreVersionCompatibility,
  assertRollbackSchemaCompatibility,
} from '../modules/operations/lifecycle'
import { verifyOperationalBackup } from '../modules/operations/backup'
import {
  assertOptionalWritersPaused,
  has,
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

const archive = value('--pre-upgrade-backup')
if (!archive || !has('--allow-image-rollback'))
  throw new Error(
    'Usage: rollback:operational -- --pre-upgrade-backup <archive> [--target-image-tag <tag>] [--target-version <semver>] [--allow-unrecorded-target] --allow-image-rollback --maintenance-window-confirmed',
  )

const target = {
  composeFile: value('--compose-file', 'compose.production.yaml')!,
  envFile: value('--env-file', '.env.production')!,
}
// HARD-10 / F-04: rollback validates the env file like backup and
// restore do, before anything is pulled or stopped.
await assertOperationalEnv(target.envFile)
// HARD-10 / F-06: one operational verb at a time per installation.
const releaseLock = await acquireOperationalLock(target.envFile, 'rollback')

try {
  const backup = await verifyOperationalBackup(archive)
  // HARD-10 / F-02: the pre-upgrade backup already records the image
  // the installation ran before the upgrade (installation.imageTag,
  // renegade.buildSha, renegade.version). Default the rollback target
  // from that record instead of the operator's memory, and bind the
  // pulled image to it below.
  const recordedTag = backup.installation.imageTag
  const targetImageTag = value('--target-image-tag') ?? recordedTag ?? undefined
  if (!targetImageTag)
    throw new Error(
      'No --target-image-tag was given and the pre-upgrade backup records no installation image tag. Pass --target-image-tag explicitly.',
    )
  const targetVersion =
    value('--target-version') ??
    (value('--target-image-tag') ? targetImageTag : backup.renegade.version)

  assertDestructiveOperationAuthorized({
    operation: 'rollback',
    maintenanceWindowConfirmed: has('--maintenance-window-confirmed'),
  })
  const rollbackTarget: ComposeTarget = {
    ...target,
    imageTag: targetImageTag,
    appVersion: targetVersion,
  }
  await assertOptionalWritersPaused(target)
  assertRestoreVersionCompatibility({ archiveVersion: backup.renegade.version, targetVersion })
  assertRollbackSchemaCompatibility({
    preUpgradeMigrationState: backup.migrationState,
    currentMigrationState: await migrationState(target),
  })

  let phase: 'before-stop' | 'stopping' | 'starting' | 'persisting' = 'before-stop'
  try {
    await runDocker(rollbackTarget, ['pull', 'renegade-web', 'renegade-worker'])
    rollbackTarget.buildSha = await imageSourceSha(rollbackTarget)
    // HARD-10 / F-02: the derived provenance SHA must equal the SHA the
    // backup recorded for the pre-upgrade image. A wrong-but-plausible
    // image with an unchanged ledger must not pass on assertion alone.
    if (!has('--allow-unrecorded-target')) {
      if (!backup.renegade.buildSha)
        throw new Error(
          'The pre-upgrade backup records no build SHA, so the rollback target cannot be bound to the recorded pre-upgrade image. Pass --allow-unrecorded-target to proceed on the tag alone.',
        )
      if (rollbackTarget.buildSha !== backup.renegade.buildSha)
        throw new Error(
          `Rollback target provenance mismatch: the backup records build SHA ${backup.renegade.buildSha} for the pre-upgrade image, but the pulled image reports ${rollbackTarget.buildSha}. Nothing was stopped; verify the tag, or pass --allow-unrecorded-target to proceed anyway.`,
        )
    }
    await assertOptionalWritersPaused(target)
    phase = 'stopping'
    await runDocker(target, ['stop', 'renegade-web', 'renegade-worker'])
    phase = 'starting'
    await runDocker(rollbackTarget, [
      'up',
      '-d',
      '--wait',
      '--no-deps',
      'renegade-web',
      'renegade-worker',
    ])
    await verifyReadiness(rollbackTarget)
    phase = 'persisting'
    // HARD-10 / F-01: record the rolled-back image in the env file, or
    // the next ambient Compose command resolves the upgraded tag the
    // operator just rolled back from.
    await persistInstalledImage(target.envFile, {
      imageTag: targetImageTag,
      appVersion: targetVersion,
      buildSha: rollbackTarget.buildSha,
    })
    console.log(
      `Image rollback to ${targetImageTag} verified. No migration was run because the migration ledger is unchanged. The installed image was recorded in ${target.envFile}.`,
    )
  } catch (error) {
    // HARD-10 / F-07: mirror upgrade's failure discipline — name the
    // phase, and on a start failure try to leave both services stopped
    // rather than possibly split across two images.
    const message = error instanceof Error ? error.message : String(error)
    let recovery =
      'Nothing was stopped. Restore the pre-upgrade operational backup if recovery is required.'
    if (phase === 'persisting') {
      recovery = `The rollback itself succeeded and the rolled-back services are healthy, but writing the installed version back to ${target.envFile} failed. Set RENEGADE_IMAGE_TAG=${targetImageTag}, APP_VERSION=${targetVersion} and BUILD_SHA=${rollbackTarget.buildSha ?? ''} in ${target.envFile} before running any other Compose command.`
    } else if (phase === 'stopping') {
      recovery =
        'Could not confirm both application services stopped. Check status before retrying.'
    } else if (phase === 'starting') {
      let stopped = false
      try {
        await runDocker(rollbackTarget, ['stop', 'renegade-web', 'renegade-worker'])
        stopped = true
      } catch {
        stopped = false
      }
      recovery = stopped
        ? 'Web and worker are stopped. Check status and the migration ledger before retrying, or restore the pre-upgrade operational backup into an isolated target.'
        : 'Could not confirm web and worker stopped. Check status immediately and isolate the services before recovery.'
    }
    console.error(`Image rollback failed (${phase}): ${message} ${recovery}`)
    throw error
  }
} finally {
  await releaseLock()
}
