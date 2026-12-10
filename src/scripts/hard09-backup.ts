/**
 * HARD-09 disaster-recovery proof: produce the backup set with the
 * SHIPPED host-native operational backup flow
 * (`runHostNativeOperationalBackup` — the exact runner the
 * owner-gated in-product `operations-backup` job executes), not a
 * test-only bundle. Records the produced components' on-disk file
 * modes into the timing JSON so the lane evidence can state the
 * archive's access-control posture from observation, not assumption.
 *
 * Refuses to run against any database whose name does not contain
 * "hard09" — scratch databases only.
 *
 * Env: DATABASE_URL, MEDIA_DIR, HARD09_BACKUP_PARENT,
 * HARD09_TIMING_OUT, APP_VERSION, BUILD_SHA.
 */
import { stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { runHostNativeOperationalBackup } from '../modules/operations/backup-job'

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL ?? ''
  if (!databaseUrl.includes('hard09')) {
    throw new Error(
      `hard09-backup refuses a non-hard09 database: ${databaseUrl.replace(/:[^:@/]+@/, ':***@')}`,
    )
  }
  const mediaDir = process.env.MEDIA_DIR
  const parent = process.env.HARD09_BACKUP_PARENT
  const timingOut = process.env.HARD09_TIMING_OUT
  if (!mediaDir || !parent || !timingOut)
    throw new Error('Set MEDIA_DIR, HARD09_BACKUP_PARENT and HARD09_TIMING_OUT.')

  const startedAt = Date.now()
  const { backupRoot, manifest } = await runHostNativeOperationalBackup({
    databaseUrl,
    mediaDir,
    outputParent: parent,
    destination: { kind: 'local-disk' },
    version: process.env.APP_VERSION ?? '0.1.0',
    buildSha: process.env.BUILD_SHA ?? null,
  })
  const elapsedMs = Date.now() - startedAt

  const modes: Record<string, string> = {}
  for (const name of ['.', 'database.dump', 'media.tar.gz', 'manifest.json']) {
    const info = await stat(path.join(backupRoot, name))
    modes[name === '.' ? 'backupRoot' : name] = (info.mode & 0o777).toString(8).padStart(3, '0')
  }

  await writeFile(
    timingOut,
    `${JSON.stringify(
      {
        backupRoot,
        elapsedMs,
        totalBytes: manifest.totals.bytes,
        migrationCount: manifest.migrationState.length,
        modes,
      },
      null,
      2,
    )}\n`,
  )
  console.log(`hard09-backup: verified backup at ${backupRoot} in ${elapsedMs}ms`)
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
