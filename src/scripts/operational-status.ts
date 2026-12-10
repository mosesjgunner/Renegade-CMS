import {
  captureDocker,
  composeArgs,
  migrationState,
  value,
  verifyReadiness,
} from './operational-compose'
import { assertOperationalEnv } from './operational-env'
import { assessQueueDepths, parseQueueDepthRows } from '../modules/operations/job-admission'

const target = {
  composeFile: value('--compose-file', 'compose.production.yaml')!,
  envFile: value('--env-file', '.env.production')!,
}

// HARD-10 / F-11: status is the command an operator runs precisely
// when something is already broken. Every probe is therefore captured
// independently: a dead database (or a missing Docker daemon) degrades
// the report instead of throwing away the whole picture.
const probeErrors: Record<string, string> = {}
async function probe<T>(name: string, run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run()
  } catch (error) {
    probeErrors[name] = error instanceof Error ? error.message : String(error)
    return fallback
  }
}

const services = await probe(
  'services',
  async () => {
    const text = await captureDocker(target, ['ps', '--format', 'json'])
    return text ? text.split(/\r?\n/).map((service) => JSON.parse(service) as unknown) : []
  },
  [] as unknown[],
)
const postgresVersion = await probe(
  'postgresqlVersion',
  () =>
    captureDocker(target, [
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
  null,
)
const migrations = await probe('migrationState', () => migrationState(target), [] as string[])
// HARD-11 / HC-103: queue occupancy against the admission caps. The
// pending definition matches the admission hook exactly (no
// completed_at, not has_error), so the depth an operator sees is the
// depth the cap will judge.
const queueDepths = await probe(
  'queueDepths',
  async () => {
    const text = await captureDocker(target, [
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'renegade',
      '-d',
      'renegade',
      '-Atc',
      'SELECT queue, count(*) FROM payload_jobs WHERE completed_at IS NULL AND has_error = false GROUP BY queue ORDER BY queue',
    ])
    return assessQueueDepths(parseQueueDepthRows(text ?? ''))
  },
  [] as ReturnType<typeof assessQueueDepths>,
)
let applicationVersion: string | null = null
let ready = false
try {
  applicationVersion = await captureDocker(target, [
    'exec',
    '-T',
    'renegade-web',
    'printenv',
    'APP_VERSION',
  ])
  await verifyReadiness(target)
  ready = true
} catch {
  // Status remains useful while the application is intentionally in maintenance mode.
}
// HARD-10 / F-04: env readiness is reported as a field (key names only,
// never values), never thrown and never silently skipped.
const environment = await probe(
  'environment',
  async () => {
    await assertOperationalEnv(target.envFile)
    return { ready: true }
  },
  { ready: false },
)

console.log(
  JSON.stringify(
    {
      status: ready ? 'ready' : 'not-ready',
      compose: (() => {
        try {
          return composeArgs(target).join(' ')
        } catch {
          return null
        }
      })(),
      applicationVersion,
      postgresqlVersion: postgresVersion,
      migrationState: migrations,
      queueDepths,
      services,
      environment,
      probeErrors,
    },
    null,
    2,
  ),
)
