import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
assert.match(process.env.BUILD_SHA || '', /^[a-f0-9]{40}$/)

const media = 'rc413-backup-ci-marker.txt'
const marker = 'verified-from-production-worker'
const mediaPath = path.join(MEDIA_DIR, media)
const directory = await mkdtemp('/app/backups/rc413-backup-ci-')
const restoredMedia = await mkdtemp(path.join(directory, 'restored-media-'))
const source = new Client({ connectionString: sourceUrl.href })
const targetUrl = new URL(sourceUrl)
targetUrl.pathname = '/rc413_restore_ci'
let connected = false
let tableCreated = false
let databaseCreated = false
let mediaCreated = false
const fixtureSlug = `rc5-ci-restore-${randomUUID()}`

// Each command initializes the exact in-image app against one database only.
// The fixture uses Payload's own collection lifecycle, not raw site-table writes.
const runSiteJourney = (mode, databaseUrl, mediaDir) =>
  execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `
        import assert from 'node:assert/strict'
        import { getPayload } from 'payload'
        import config from './src/payload.config.ts'
        const [mode, slug] = process.argv.slice(1)
        const original = 'Original recovery fixture'
        const updated = 'Saved in isolated recovery'
        const payload = await getPayload({ config })
        try {
          if (mode === 'create') {
            await payload.create({
              collection: 'sites',
              data: { slug, name: original, lifecycle: 'active' },
            })
          } else {
            const { docs } = await payload.find({
              collection: 'sites', depth: 0, limit: 2, where: { slug: { equals: slug } },
            })
            assert.equal(docs.length, 1)
            const site = docs[0]
            assert.equal(site.name, original)
            if (mode === 'edit') {
              await payload.update({ collection: 'sites', id: site.id, data: { name: updated } })
              const reopened = await payload.findByID({ collection: 'sites', id: site.id, depth: 0 })
              assert.equal(reopened.name, updated)
            } else {
              assert.equal(mode, 'read')
            }
          }
        } finally {
          await payload.db.destroy()
        }
        process.exit(0)
      `,
      mode,
      fixtureSlug,
    ],
    {
      env: { ...process.env, DATABASE_URL: databaseUrl.href, MEDIA_DIR: mediaDir },
      stdio: ['ignore', 'ignore', 'inherit'],
      timeout: 120_000,
    },
  )
try {
  await source.connect()
  connected = true
  runSiteJourney('create', sourceUrl, MEDIA_DIR)
  await source.query('CREATE TABLE rc413_backup_ci_marker (value text NOT NULL)')
  tableCreated = true
  await source.query('INSERT INTO rc413_backup_ci_marker VALUES ($1)', [marker])
  await writeFile(mediaPath, marker, { flag: 'wx' })
  mediaCreated = true

  const { backupRoot, manifest } = await runHostNativeOperationalBackup({
    databaseUrl: sourceUrl.href,
    mediaDir: MEDIA_DIR,
    outputParent: directory,
    destination: { kind: 'local-disk' },
    version: process.env.APP_VERSION || '0.1.0',
    buildSha: process.env.BUILD_SHA || null,
  })
  assert.equal(manifest.renegade.buildSha, process.env.BUILD_SHA)
  assert.ok(manifest.migrationState.length > 0, 'must back up the migrated application database')
  execFileSync('tar', ['-xzf', path.join(backupRoot, 'media.tar.gz'), '-C', restoredMedia])
  assert.equal(await readFile(path.join(restoredMedia, media), 'utf8'), marker)

  await source.query('CREATE DATABASE rc413_restore_ci')
  databaseCreated = true
  // Restore the entire archive, not just the probe table. The isolated
  // database and media target are both freshly created on this invocation.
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
    const migrations = await target.query('SELECT name FROM payload_migrations ORDER BY name')
    assert.deepEqual(
      migrations.rows.map(({ name }) => name),
      manifest.migrationState,
    )
  } finally {
    await target.end()
  }
  runSiteJourney('edit', targetUrl, restoredMedia)
  // Source must not see the renamed record from the isolated target. It
  // has auto-created publications: leave the fixture for Compose teardown.
  runSiteJourney('read', sourceUrl, MEDIA_DIR)
  console.log(
    'BACKUP PROOF OK: full PostgreSQL and media restore, application read/write, source unchanged',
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
