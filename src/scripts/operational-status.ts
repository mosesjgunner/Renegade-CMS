import {
  captureDocker,
  composeArgs,
  migrationState,
  value,
  verifyReadiness,
} from './operational-compose'
import { assertOperationalEnv } from './operational-env'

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
      services,
      environment,
      probeErrors,
    },
    null,
    2,
  ),
)
