import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { runOperationalProcess } from './operational-process'
import {
  createOperationalBackupManifest,
  verifyOperationalBackup,
} from '../modules/operations/backup'
import { assertOperationalEnv } from './operational-env'
import { acquireOperationalLock } from './operational-lock'
import { projectNameFromEnvFile, runningBackupWriters } from './operational-compose'

const args = process.argv.slice(2)
const value = (name: string, fallback?: string) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : fallback
const has = (name: string) => args.includes(name)
const output = value('--output')
if (!output || !has('--maintenance-window-confirmed'))
  throw new Error(
    'Usage: backup:operational -- --output <directory> --maintenance-window-confirmed [--env-file .env.production]',
  )
const destinationKind =
  value('--destination-kind') === 'operator-configured-remote'
    ? 'operator-configured-remote'
    : 'local-disk'
const destinationRemoteType = value('--destination-remote-type')
const composeFiles = args.flatMap((arg, index) =>
  arg === '--compose-file' && args[index + 1] ? [args[index + 1]] : [],
)
const envFile = value('--env-file', '.env.production')!
const backupRoot = path.resolve(
  output,
  `renegade-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`,
)
const composeArgs = [
  'compose',
  '--project-name',
  projectNameFromEnvFile(envFile),
  '--env-file',
  envFile,
  ...(composeFiles.length ? composeFiles : ['compose.production.yaml']).flatMap((file) => [
    '-f',
    file,
  ]),
  '--profile',
  'media-heavy',
  '--profile',
  'media-worker',
  '--profile',
  'email-account',
]
await assertOperationalEnv(envFile)
// HARD-10 / F-06: one operational verb at a time per installation.
// When upgrade spawns this backup, the lock is inherited, not retaken.
const releaseLock = await acquireOperationalLock(envFile, 'backup')

function run(command: string, commandArgs: string[], outputFile?: string, inputFile?: string) {
  return runOperationalProcess(command, commandArgs, { outputFile, inputFile })
}
async function capture(commandArgs: string[]) {
  return await new Promise<string>((resolve, reject) => {
    let text = ''
    const child = spawn('docker', commandArgs, { stdio: ['ignore', 'pipe', 'inherit'] })
    child.stdout.on('data', (chunk) => {
      text += String(chunk)
    })
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0
        ? resolve(text.trim())
        : reject(new Error(`docker ${commandArgs.join(' ')} failed (${code})`)),
    )
  })
}

let writersToResume: string[] = []
try {
  await mkdir(path.resolve(output), { recursive: true })
  await mkdir(backupRoot, { recursive: false, mode: 0o700 })
  // This explicit quiesce window prevents writes between the native DB dump and media capture.
  writersToResume = runningBackupWriters(
    await capture([...composeArgs, 'ps', '--status', 'running', '--services']),
  )
  if (writersToResume.length) await run('docker', [...composeArgs, 'stop', ...writersToResume])
  await run(
    'docker',
    [
      ...composeArgs,
      'exec',
      '-T',
      'postgres',
      'pg_dump',
      '--exclude-table-data=public.live_destination_credentials',
      '-U',
      'renegade',
      '-Fc',
      '-d',
      'renegade',
    ],
    path.join(backupRoot, 'database.dump'),
  )
  await run(
    'docker',
    [
      ...composeArgs,
      'run',
      '--rm',
      '--no-deps',
      '--entrypoint',
      'tar',
      'renegade-web',
      '-C',
      '/app/media',
      '--exclude=./.upload-sessions',
      '--exclude=.upload-sessions',
      '--exclude=./.renegade/backup-status.json',
      '--exclude=.renegade/backup-status.json',
      '-czf',
      '-',
      '.',
    ],
    path.join(backupRoot, 'media.tar.gz'),
  )
  const [postgresVersion, migrationText, applicationVersion, buildSha, imageTag] =
    await Promise.all([
      capture([
        ...composeArgs,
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
      ]),
      capture([
        ...composeArgs,
        'exec',
        '-T',
        'postgres',
        'psql',
        '-U',
        'renegade',
        '-d',
        'renegade',
        '-Atc',
        'SELECT name FROM payload_migrations ORDER BY name',
      ]),
      capture([
        ...composeArgs,
        'run',
        '--rm',
        '--no-deps',
        '--entrypoint',
        'printenv',
        'renegade-web',
        'APP_VERSION',
      ]),
      capture([
        ...composeArgs,
        'run',
        '--rm',
        '--no-deps',
        '--entrypoint',
        'printenv',
        'renegade-web',
        'BUILD_SHA',
      ]),
      capture([
        ...composeArgs,
        'run',
        '--rm',
        '--no-deps',
        '--entrypoint',
        'printenv',
        'renegade-web',
        'RENEGADE_IMAGE_TAG',
      ]),
    ])
  const manifest = await createOperationalBackupManifest(backupRoot, {
    createdAt: new Date().toISOString(),
    renegade: {
      version: applicationVersion,
      buildSha: buildSha || null,
    },
    postgresql: { version: postgresVersion },
    consistency: { mode: 'maintenance-window', confirmedAt: new Date().toISOString() },
    includedComponents: [
      'postgresql-data',
      'media-and-local-generated-assets',
      'db-extension-and-capability-state',
      'non-secret-installation-metadata',
    ],
    destination: {
      kind: destinationKind,
      ...(destinationRemoteType ? { remoteType: destinationRemoteType } : {}),
    },
    migrationState: migrationText ? migrationText.split(/\r?\n/).filter(Boolean) : [],
    installation: {
      storageDriver: 'local',
      mediaDir: '/app/media',
      imageTag: imageTag || null,
    },
  })
  await writeFile(
    path.join(backupRoot, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    { mode: 0o600 },
  )
  // Pin component modes explicitly (HARD-09): the archive holds the
  // full content database, so its readability must not depend on the
  // operator shell's umask.
  await chmod(path.join(backupRoot, 'database.dump'), 0o600)
  await chmod(path.join(backupRoot, 'media.tar.gz'), 0o600)
  await chmod(path.join(backupRoot, 'manifest.json'), 0o600)
  await chmod(backupRoot, 0o700)
  await verifyOperationalBackup(backupRoot)
  await run(
    'docker',
    [...composeArgs, 'exec', '-T', 'postgres', 'pg_restore', '-l'],
    undefined,
    path.join(backupRoot, 'database.dump'),
  )
  await run(
    'docker',
    [
      ...composeArgs,
      'run',
      '--rm',
      '--no-deps',
      '--entrypoint',
      'tar',
      'renegade-web',
      '-tzf',
      '-',
    ],
    undefined,
    path.join(backupRoot, 'media.tar.gz'),
  )
  const status = JSON.stringify({
    status: 'healthy',
    lastSuccessfulAt: new Date().toISOString(),
    backupFormat: 'renegade-operational-backup',
    verified: true,
    destinationKind,
    ...(destinationRemoteType ? { destinationRemoteType } : {}),
    coverage: manifest.coverage ?? null,
  })
  await run('docker', [
    ...composeArgs,
    'run',
    '--rm',
    '--no-deps',
    '--entrypoint',
    'node',
    'renegade-web',
    '-e',
    `require('node:fs').mkdirSync('/app/media/.renegade',{recursive:true});require('node:fs').writeFileSync('/app/media/.renegade/backup-status.json',${JSON.stringify(status)})`,
  ])
  console.log(`Operational backup verified: ${backupRoot}`)
} catch (error) {
  await rm(backupRoot, { recursive: true, force: true })
  const failure = JSON.stringify({
    status: 'failed',
    lastFailureAt: new Date().toISOString(),
    backupFormat: 'renegade-operational-backup',
  })
  await run('docker', [
    ...composeArgs,
    'run',
    '--rm',
    '--no-deps',
    '--entrypoint',
    'node',
    'renegade-web',
    '-e',
    `require('node:fs').mkdirSync('/app/media/.renegade',{recursive:true});require('node:fs').writeFileSync('/app/media/.renegade/backup-status.json',${JSON.stringify(failure)})`,
  ]).catch(() => undefined)
  throw error
} finally {
  if (writersToResume.length) await run('docker', [...composeArgs, 'start', ...writersToResume])
  await releaseLock()
}
