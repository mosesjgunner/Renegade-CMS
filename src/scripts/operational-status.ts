import { readFile, statfs } from 'node:fs/promises'
import path from 'node:path'

import {
  captureDocker,
  composeArgs,
  migrationState,
  value,
  verifyReadiness,
} from './operational-compose'
import { assertOperationalEnv } from './operational-env'
import { parseEnvFileText } from './operational-env-file'
import {
  containerTmpCommand,
  parseContainerTmpOutput,
  type ContainerTmpAccount,
} from '../modules/operations/container-tmp'
import { assessQueueDepths, parseQueueDepthRows } from '../modules/operations/job-admission'
import { assessQueueHistory, parseQueueSampleRows } from '../modules/operations/queue-history'
import { accountPipelineTmp, type TmpAccounting } from '../modules/operations/tmp-accounting'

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
// HARD-12 / HC-111 + HC-113: the remaining diagnostics the plan names
// for the host-side tool — the one an operator runs when the app
// itself is down. Each stays inside the same per-probe degradation
// wrapper: a missing samples table (pre-upgrade), a dead database or
// an unreadable env file degrades its own section only.
const psql = (sql: string) =>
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
    sql,
  ])
const queueHistory = await probe(
  'queueHistory',
  async () => {
    const text = await psql(
      `SELECT to_char(sampled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), queue, pending, cap FROM operations_queue_samples WHERE sampled_at > now() - interval '24 hours' ORDER BY sampled_at`,
    )
    return assessQueueHistory(parseQueueSampleRows(text ?? ''), new Date())
  },
  [] as ReturnType<typeof assessQueueHistory>,
)
const ageHours = (iso: string | null): number | null =>
  iso == null ? null : Math.round(((Date.now() - Date.parse(iso)) / 3_600_000) * 10) / 10
const parseTimestampPair = (
  text: string | null,
): { first: string | null; second: string | null } => {
  const [first, second] = (text ?? '').trim().split('|')
  const parse = (raw?: string): string | null => {
    if (!raw) return null
    const parsed = new Date(raw.replace(' ', 'T'))
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
  }
  return { first: parse(first), second: parse(second) }
}
const backup = await probe(
  'backup',
  async () => {
    const text = await psql(
      `SELECT (SELECT max(completed_at) FROM payload_jobs WHERE task_slug = 'operations-backup' AND completed_at IS NOT NULL AND has_error = false), (SELECT max(updated_at) FROM payload_jobs WHERE task_slug = 'operations-backup' AND has_error = true)`,
    )
    const { first: lastSuccessfulAt, second: lastFailureAt } = parseTimestampPair(text)
    return { lastSuccessfulAt, lastFailureAt, lastSuccessAgeHours: ageHours(lastSuccessfulAt) }
  },
  { lastSuccessfulAt: null, lastFailureAt: null, lastSuccessAgeHours: null },
)
const failedJobs = await probe(
  'failedJobs',
  async () => {
    const text = await psql(
      `SELECT (SELECT count(*) FROM payload_jobs WHERE has_error = true AND completed_at IS NULL), (SELECT count(*) FROM payload_jobs WHERE has_error = true AND updated_at > now() - interval '24 hours')`,
    )
    const [pending, last24h] = (text ?? '')
      .trim()
      .split('|')
      .map((part) => Number(part) || 0)
    return { erroredPending: pending ?? 0, erroredLast24h: last24h ?? 0 }
  },
  { erroredPending: 0, erroredLast24h: 0 },
)
const worker = await probe(
  'worker',
  async () => {
    const text = await psql(
      `SELECT max(completed_at) FROM payload_jobs WHERE task_slug = 'operations-heartbeat' AND completed_at IS NOT NULL`,
    )
    const lastHeartbeatAt = parseTimestampPair(text).first
    return {
      lastHeartbeatAt,
      lastHeartbeatAgeSeconds:
        lastHeartbeatAt == null
          ? null
          : Math.max(0, Math.round((Date.now() - Date.parse(lastHeartbeatAt)) / 1000)),
    }
  },
  { lastHeartbeatAt: null, lastHeartbeatAgeSeconds: null },
)
type DiskReport = {
  path: string | null
  totalBytes: number | null
  availableBytes: number | null
  freeFraction: number | null
}
const disk = await probe(
  'disk',
  async (): Promise<DiskReport> => {
    const directory = path.dirname(path.resolve(target.envFile))
    const stats = await statfs(directory)
    const totalBytes = Number(stats.blocks) * Number(stats.bsize)
    const availableBytes = Number(stats.bavail) * Number(stats.bsize)
    return {
      path: directory,
      totalBytes,
      availableBytes,
      freeFraction: totalBytes > 0 ? Math.round((availableBytes / totalBytes) * 1000) / 1000 : null,
    }
  },
  { path: null, totalBytes: null, availableBytes: null, freeFraction: null },
)
// PERF-12 / F-B11: pipeline temp intermediates are part of storage
// accounting. The disk probe above says how much room is left; this
// probe says how much of the used space is staged pipeline temp (and
// how old the oldest piece is), so a temp leak no longer looks like
// media growth. The probe accounts the temp root of the host running
// this command (the same root the app processes use when they run
// outside a container, and the root operator tooling stages in).
const tmp = await probe('tmp', async (): Promise<TmpAccounting> => accountPipelineTmp(), {
  root: '',
  totalEntries: 0,
  totalBytes: 0,
  oldestEntryAgeMs: null,
  byPrefix: [],
  truncated: false,
  unreadable: 0,
} satisfies TmpAccounting)
// Provider *mode* only: the four named mode keys are operator-set
// enums/switches, never credentials. Values are token-sanitized
// before printing so a mis-pasted secret in a mode key can never
// ride this report out.
const modeToken = (raw: string | undefined): string | null => {
  if (raw == null || raw.trim() === '') return null
  return /^[a-z][a-z0-9_-]{0,31}$/i.test(raw.trim()) ? raw.trim() : 'set'
}
type ProvidersReport = {
  messagingHalt: boolean | null
  emailMode: string | null
  telecomMode: string | null
  telecomAllowOutbound: boolean | null
}
const providers = await probe(
  'providers',
  async (): Promise<ProvidersReport> => {
    const entries = parseEnvFileText(await readFile(target.envFile, 'utf8'))
    return {
      messagingHalt: entries.MESSAGING_HALT === 'true',
      emailMode: modeToken(entries.EMAIL_MODE),
      telecomMode: modeToken(entries.TELECOM_MODE),
      telecomAllowOutbound: entries.TELECOM_ALLOW_OUTBOUND === 'true',
    }
  },
  { messagingHalt: null, emailMode: null, telecomMode: null, telecomAllowOutbound: null },
)
// PERF-14 (PERF-12 filing): pipeline tmp accounting, host + containers.
// PERF-12 accounted the temp root of whatever process ran the probe —
// on the host that misses the worker containers, which stage their
// intermediates in their own /tmp. The host read stays exact; each
// running compose service additionally gets a bounded in-container
// enumeration (du-based, flagged approximate). The whole section sits
// inside the standard probe wrapper: no Docker degrades the container
// half to probeErrors while the host half still reports.
type TmpReport = { host: TmpAccounting | null; containers: ContainerTmpAccount[] }
const tmp = await probe(
  'tmp',
  async (): Promise<TmpReport> => {
    const host = await accountPipelineTmp()
    const containers: ContainerTmpAccount[] = []
    const serviceNames = (services as Array<Record<string, unknown>>)
      .map((service) => (typeof service.Service === 'string' ? service.Service : null))
      .filter((name): name is string => name !== null)
    for (const service of serviceNames) {
      const text = await captureDocker(target, [
        'exec',
        '-T',
        service,
        'sh',
        '-c',
        containerTmpCommand(),
      ])
      containers.push(parseContainerTmpOutput(service, text ?? ''))
    }
    return { host, containers }
  },
  { host: null, containers: [] } as TmpReport,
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
      queueHistory,
      backup,
      failedJobs,
      worker,
      disk,
      tmp,
      providers,
      services,
      environment,
      probeErrors,
    },
    null,
    2,
  ),
)
