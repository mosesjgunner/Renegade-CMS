/**
 * HARD-14 / HC-134: the mixed-workload soak harness.
 *
 * The plan (§HARD-14, with PERF-14) calls for a 72-hour soak on the
 * standard profile: durable-job mix, queue backlog, scheduled
 * backup/restore verification, resource trends, errors, provider
 * sinks. This harness is that soak, parameterized by duration so
 * the same code runs a minutes-long smoke and the 72-hour RC
 * receipt (`docs/v1/hard/hardening-gates.json` classifies it
 * RC-only and mandatory; a short run is never 72-hour proof).
 *
 * Each cycle:
 * - queues a representative durable-job mix (operations heartbeat +
 *   execution outbox dispatch) and drains both queues through the
 *   shipped `runQueueOnce` seam;
 * - samples queue depths through the shipped HC-111 sampler (which
 *   also exercises the HC-139 alert path — with no alert recipient
 *   configured the sink is the envelope, never a provider);
 * - every BACKUP_EVERY_CYCLES cycles, produces a backup set with
 *   the shipped host-native flow and verifies its manifest totals
 *   (restore verification at soak scale is the DR proof's receipt,
 *   run alongside the soak by the RC, not re-implemented here);
 * - appends one JSONL trend record: RSS/heap, per-queue pending,
 *   cumulative job outcomes from payload_jobs, disk headroom, and
 *   any leg error (errors are findings: recorded, counted, and the
 *   final summary exits non-zero if any occurred).
 *
 * Guards: refuses any database whose name lacks a scratch marker
 * (_release_acceptance / soak / scratch). Nothing here touches a
 * live installation.
 *
 * Env: DATABASE_URL (scratch), HARD14_SOAK_MINUTES (default 10),
 * HARD14_SOAK_CYCLE_SECONDS (default 30), HARD14_SOAK_REPORT
 * (default scratch/hard14-soak/trend.jsonl),
 * HARD14_SOAK_BACKUP_EVERY_CYCLES (default 10; 0 disables).
 */
import { appendFileSync, mkdirSync, statfsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import process from 'node:process'

import { getPayload } from 'payload'

import config from '../payload.config'
import { loadConfig } from '../modules/core/config'
import { EXECUTION_QUEUE } from '../modules/execution/contracts'
import { runHostNativeOperationalBackup } from '../modules/operations/backup-job'
import { runQueueOnce } from '../modules/operations/job-runner'
import { OPERATIONS_QUEUE } from '../modules/operations/tasks'
import { recordQueueDepthSamples } from '../modules/operations/queue-history'

const databaseUrl = process.env.HARD14_SOAK_DB_URL ?? process.env.DATABASE_URL ?? ''
if (!databaseUrl) throw new Error('Set DATABASE_URL (a scratch database URL).')
const dbName = new URL(databaseUrl).pathname.replace(/^\//, '')
if (!/_release_acceptance$|soak|scratch/.test(dbName)) {
  throw new Error(`Refusing to soak against database "${dbName}": no scratch marker.`)
}
process.env.DATABASE_URL = databaseUrl

const minutes = Number(process.env.HARD14_SOAK_MINUTES ?? '10')
const cycleSeconds = Number(process.env.HARD14_SOAK_CYCLE_SECONDS ?? '30')
const backupEveryCycles = Number(process.env.HARD14_SOAK_BACKUP_EVERY_CYCLES ?? '10')
const reportPath = resolve(process.env.HARD14_SOAK_REPORT ?? 'scratch/hard14-soak/trend.jsonl')
const backupParent = resolve('scratch/hard14-soak/backups')
mkdirSync(dirname(reportPath), { recursive: true })
mkdirSync(backupParent, { recursive: true })

const payload = await getPayload({ config })
const pool = (
  payload.db as unknown as {
    pool: {
      query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>
    }
  }
).pool
const appConfig = loadConfig()

type Trend = {
  at: string
  cycle: number
  rssMB: number
  heapMB: number
  queues: Record<string, number>
  jobsCompleted: number
  jobsErrored: number
  diskFreeMB: number
  backupVerified: boolean | null
  error: string | null
}

async function jobOutcomes(): Promise<{ completed: number; errored: number }> {
  const result = await pool.query(
    `SELECT
       count(*) FILTER (WHERE completed_at IS NOT NULL)::int AS completed,
       count(*) FILTER (WHERE has_error = true)::int AS errored
     FROM payload_jobs`,
  )
  return {
    completed: Number(result.rows[0]?.completed ?? 0),
    errored: Number(result.rows[0]?.errored ?? 0),
  }
}

const deadline = Date.now() + minutes * 60_000
let cycle = 0
let errors = 0
let backupsVerified = 0
const rssSeries: number[] = []

console.log(
  `SOAK: ${minutes} minute(s), cycle ${cycleSeconds}s, database "${dbName}", report ${reportPath}`,
)
while (Date.now() < deadline) {
  cycle++
  const trend: Trend = {
    at: new Date().toISOString(),
    cycle,
    rssMB: 0,
    heapMB: 0,
    queues: {},
    jobsCompleted: 0,
    jobsErrored: 0,
    diskFreeMB: 0,
    backupVerified: null,
    error: null,
  }
  try {
    for (let i = 0; i < 3; i++) {
      await payload.jobs.queue({
        task: 'operations-heartbeat',
        input: {},
        queue: OPERATIONS_QUEUE,
      } as never)
    }
    await payload.jobs.queue({
      task: 'execution-outbox-dispatch',
      input: {},
      queue: EXECUTION_QUEUE,
    } as never)
    await runQueueOnce(payload, { queue: OPERATIONS_QUEUE, limit: 50 })
    await runQueueOnce(payload, { queue: EXECUTION_QUEUE, limit: 50 })
    const sampled = await recordQueueDepthSamples(payload as never)
    for (const sample of sampled.sampled) trend.queues[sample.queue] = sample.pending
    if (backupEveryCycles > 0 && cycle % backupEveryCycles === 0) {
      const { manifest } = await runHostNativeOperationalBackup({
        databaseUrl,
        mediaDir: appConfig.storage.mediaDir,
        outputParent: backupParent,
        destination: { kind: 'local-disk' },
        version: appConfig.version,
        buildSha: appConfig.buildSha ?? null,
      })
      trend.backupVerified = manifest.totals.bytes > 0
      if (trend.backupVerified) backupsVerified++
    }
  } catch (error) {
    trend.error = error instanceof Error ? error.message : String(error)
    errors++
  }
  const outcomes = await jobOutcomes().catch(() => ({ completed: -1, errored: -1 }))
  const memory = process.memoryUsage()
  trend.rssMB = Math.round(memory.rss / 1_048_576)
  trend.heapMB = Math.round(memory.heapUsed / 1_048_576)
  trend.jobsCompleted = outcomes.completed
  trend.jobsErrored = outcomes.errored
  const fsStats = statfsSync('.')
  trend.diskFreeMB = Math.round((Number(fsStats.bavail) * Number(fsStats.bsize)) / 1_048_576)
  rssSeries.push(trend.rssMB)
  appendFileSync(reportPath, `${JSON.stringify(trend)}\n`)
  console.log(
    `SOAK cycle ${cycle}: rss ${trend.rssMB}MB, jobs completed ${trend.jobsCompleted}, errored ${trend.jobsErrored}, queues ${JSON.stringify(trend.queues)}${trend.error ? `, ERROR ${trend.error}` : ''}`,
  )
  const remaining = deadline - Date.now()
  if (remaining <= 0) break
  await new Promise((resolveSleep) =>
    setTimeout(resolveSleep, Math.min(cycleSeconds * 1000, remaining)),
  )
}

const firstThird = rssSeries.slice(0, Math.max(1, Math.floor(rssSeries.length / 3)))
const lastThird = rssSeries.slice(-Math.max(1, Math.floor(rssSeries.length / 3)))
const mean = (values: number[]) =>
  values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : 0
console.log(
  `SOAK SUMMARY: cycles ${cycle}, errors ${errors}, backups verified ${backupsVerified}, ` +
    `rss first-third mean ${mean(firstThird)}MB, last-third mean ${mean(lastThird)}MB, peak ${Math.max(...rssSeries, 0)}MB`,
)
console.log(
  'NOTE: this run is evidence for its own duration only. The 72-hour RC receipt remains NOT RUN until the RC executes it.',
)
if (errors > 0) process.exitCode = 1
// The pg pool and Payload's handles would otherwise keep the event
// loop alive after the summary; a soak that cannot exit cannot be
// scheduled, so exit explicitly with the recorded verdict.
process.exit(process.exitCode ?? 0)
