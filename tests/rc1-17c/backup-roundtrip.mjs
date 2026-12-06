import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Client } from 'pg'

import { runHostNativeOperationalBackup } from './src/modules/operations/backup-job.ts'

// Run via stdin from /app in the actual production worker, against the
// disposable 17C Compose stack only. Never run against a deployed site.
const { APP_URL, DATABASE_URL, MEDIA_DIR } = process.env
assert.equal(APP_URL, 'https://rc117c.example.test')
const sourceUrl = new URL(DATABASE_URL)
assert.equal(sourceUrl.hostname, 'postgres')
assert.equal(sourceUrl.pathname, '/renegade')
assert.equal(MEDIA_DIR, '/app/media')

const media = 'rc413-backup-ci-marker.txt'
const marker = 'verified-from-production-worker'
const mediaPath = path.join(MEDIA_DIR, media)
const directory = await mkdtemp('/app/backups/rc413-backup-ci-')
const source = new Client({ connectionString: sourceUrl.href })
const targetUrl = new URL(sourceUrl)
targetUrl.pathname = '/rc413_restore_ci'
let connected = false
let tableCreated = false
let databaseCreated = false
let mediaCreated = false
try {
  await source.connect()
  connected = true
  await source.query('CREATE TABLE rc413_backup_ci_marker (value text NOT NULL)')
  tableCreated = true
  await source.query('INSERT INTO rc413_backup_ci_marker VALUES ($1)', [marker])
  await writeFile(mediaPath, marker, { flag: 'wx' })
  mediaCreated = true

  const { backupRoot } = await runHostNativeOperationalBackup({
    databaseUrl: sourceUrl.href,
    mediaDir: MEDIA_DIR,
    outputParent: directory,
    destination: { kind: 'local-disk' },
    version: process.env.APP_VERSION || '0.1.0',
    buildSha: process.env.BUILD_SHA || null,
  })
  assert.equal(
    execFileSync('tar', ['-xOzf', path.join(backupRoot, 'media.tar.gz'), `./${media}`], {
      encoding: 'utf8',
    }),
    marker,
  )

  await source.query('CREATE DATABASE rc413_restore_ci')
  databaseCreated = true
  // Restore only our marker table; do not start workers on the restored data.
  // This verifies actual row recovery, not just pg_restore's listing mode.
  const env = {
    ...process.env,
    PGHOST: targetUrl.hostname,
    PGPORT: targetUrl.port || '5432',
    PGUSER: decodeURIComponent(targetUrl.username),
    PGPASSWORD: decodeURIComponent(targetUrl.password),
  }
  execFileSync(
    'pg_restore',
    [
      '--exit-on-error',
      '--no-owner',
      '--no-privileges',
      '--dbname=rc413_restore_ci',
      '--table=rc413_backup_ci_marker',
      path.join(backupRoot, 'database.dump'),
    ],
    { env, stdio: ['ignore', 'ignore', 'inherit'] },
  )

  const target = new Client({ connectionString: targetUrl.href })
  try {
    await target.connect()
    assert.equal(
      (await target.query('SELECT value FROM rc413_backup_ci_marker')).rows[0].value,
      marker,
    )
  } finally {
    await target.end()
  }
  console.log(
    'BACKUP PROOF OK: production worker archive restored the PostgreSQL row and media bytes',
  )
} finally {
  try {
    if (databaseCreated) await source.query('DROP DATABASE rc413_restore_ci')
    if (tableCreated) await source.query('DROP TABLE rc413_backup_ci_marker')
  } finally {
    if (connected) await source.end()
    if (mediaCreated) await rm(mediaPath, { force: true })
    await rm(directory, { recursive: true, force: true })
  }
}
