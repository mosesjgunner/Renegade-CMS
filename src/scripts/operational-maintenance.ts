import { assertDestructiveOperationAuthorized } from '../modules/operations/lifecycle'
import { assertOptionalWritersPaused, has, runDocker, value } from './operational-compose'
import { acquireOperationalLock } from './operational-lock'

const target = {
  composeFile: value('--compose-file', 'compose.production.yaml')!,
  envFile: value('--env-file', '.env.production')!,
}

if (has('--enable') === has('--disable'))
  throw new Error(
    'Usage: maintenance:operational -- --enable|--disable [--env-file .env.production]',
  )

// HARD-10 / F-06: maintenance stops and starts the same services the
// other operational verbs drive; it takes the same lock.
const releaseLock = await acquireOperationalLock(target.envFile, 'maintenance')
try {
  if (has('--enable')) {
    assertDestructiveOperationAuthorized({
      operation: 'upgrade',
      maintenanceWindowConfirmed: has('--maintenance-window-confirmed'),
    })
    await assertOptionalWritersPaused(target)
    await runDocker(target, ['stop', 'renegade-web', 'renegade-worker'])
    console.log('Maintenance mode enabled: web and worker are stopped; PostgreSQL remains running.')
  } else {
    await runDocker(target, ['up', '-d', '--wait', '--no-deps', 'renegade-web', 'renegade-worker'])
    console.log('Maintenance mode disabled: web and worker are healthy.')
  }
} finally {
  await releaseLock()
}
