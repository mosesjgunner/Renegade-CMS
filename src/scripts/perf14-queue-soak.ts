/**
 * PERF-14 (PERF-11 filing) — queue-stability soak / backlog-recovery
 * measurement for the operations queue.
 *
 * PERF-11 shipped the bounded, instrumented job system but could not
 * run the soak: nothing had measured how the operations queue behaves
 * under a backlog — how fast it recovers, how old jobs get while they
 * wait, and whether terminally failing jobs obstruct healthy work.
 * This script is that measurement vehicle. It is a MEASUREMENT, not a
 * gate: timings are host-dependent and are reported with method and
 * repetition, never hard-asserted (PERF-10 discipline). The
 * deterministic facts it does assert are the recovery invariants:
 * every healthy job completes, every poison job reaches its terminal
 * error state, and the queue returns to empty.
 *
 * Shape (per comparative run): enqueue a backlog of
 * `operations-heartbeat` jobs plus a minority of
 * `operations-forced-failure` jobs (the shipped retry-proof task:
 * 2 attempts, exponential backoff, then terminal), then drain through
 * the sanctioned `runOperationsQueueOnce` entry point while sampling
 * pending depth every ~250 ms. Failure injection is therefore the
 * product's own failure path, and the fairness split (HARD-07 F7-7)
 * is exercised as shipped. Admission history: the Payload runHooks
 * admission hook was inert on the jobs.queue path (PERF-11 F7-8);
 * CARP-02 closed that path for production callsites with the atomic
 * wrapper (`queueJobGuarded`). This soak is an operator vehicle and
 * deliberately still enqueues through raw `payload.jobs.queue`
 * (group S in the CARP-02 census), so its backlog can exceed caps by
 * design; the soak records the HC-103 assessor's verdict on the
 * backlog, NOT a claim that admission was refused.
 *
 * Safety: refuses to run unless PERF14_SOAK_DB_URL (or DATABASE_URL)
 * names a scratch database (marker `perf14` or `_release_acceptance`),
 * following the hard12-drills guard pattern. All soak jobs carry a
 * per-run marker in their idempotency key / failure marker, and the
 * script deletes exactly its own job rows at the end of each run.
 *
 * Env: PERF14_SOAK_DB_URL (scratch database), PERF14_SOAK_RUNS
 * (default 3), PERF14_SOAK_JOBS (default 120 healthy per run),
 * PERF14_SOAK_FAILURES (default 12 per run), PERF14_SOAK_OUT
 * (metrics JSON path; also printed to stdout).
 */
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'

import { getPayload, type Payload } from 'payload'

import config from '../payload.config'
import { assessQueueDepths, JOBS_QUEUE_CAPS } from '../modules/operations/job-admission'
import { runOperationsQueueOnce } from '../modules/operations/job-runner'

const soakDbUrl = process.env.PERF14_SOAK_DB_URL ?? process.env.DATABASE_URL ?? ''
if (!soakDbUrl) throw new Error('Set PERF14_SOAK_DB_URL (a scratch database URL).')
const dbName = new URL(soakDbUrl).pathname.replace(/^\//, '')
if (!/perf14|_release_acceptance/.test(dbName))
  throw new Error(`Refusing to run against database "${dbName}": no scratch marker.`)

const RUNS = Math.max(1, Number(process.env.PERF14_SOAK_RUNS ?? 3))
const JOBS = Math.max(10, Number(process.env.PERF14_SOAK_JOBS ?? 120))
const FAILURES = Math.max(0, Number(process.env.PERF14_SOAK_FAILURES ?? 12))
const DRAIN_TIMEOUT_MS = 10 * 60_000
const SAMPLE_MS = 250

type Pool = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>
}

const pendingCount = async (pool: Pool, ids: string[]): Promise<number> => {
  if (ids.length === 0) return 0
  const { rows } = await pool.query(
    `SELECT count(*)::int AS pending FROM payload_jobs WHERE id = ANY($1) AND completed_at IS NULL AND has_error = false`,
    [ids],
  )
  return Number(rows[0]?.pending ?? 0)
}

const percentile = (values: number[], p: number): number => {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
}

type RunResult = {
  run: number
  marker: string
  enqueuedHealthy: number
  enqueuedFailures: number
  backlogAtDrainStart: number
  admissionAssessment: ReturnType<typeof assessQueueDepths>
  admissionAssessmentTightenedCap: ReturnType<typeof assessQueueDepths>
  drainWallMs: number
  drainCycles: number
  completedHealthy: number
  terminalFailures: number
  pendingAfter: number
  jobWaitMs: { p50: number; p95: number; max: number }
  throughputJobsPerSec: number
  depthSamples: Array<{ atMs: number; pending: number }>
}

const runOnce = async (payload: Payload, pool: Pool, run: number): Promise<RunResult> => {
  const marker = `perf14-soak-${run}-${randomUUID()}`
  // Enqueue the backlog. Heartbeat jobs share one concurrency key by
  // design (operations.heartbeat), so Payload serializes claims on
  // that key — the drain still has to chew the full backlog through
  // the sanctioned runner; forced-failure jobs carry per-run markers.
  // The created job ids are captured: every measurement below is
  // scoped to exactly these rows, because the sanctioned drain also
  // handles schedules (handleSchedules materializes due scheduled
  // jobs system-wide) and that ambient work is not the soak's signal.
  const healthyIds: string[] = []
  for (let i = 0; i < JOBS; i++) {
    const job = await payload.jobs.queue({
      task: 'operations-heartbeat',
      input: {},
      queue: 'operations',
    } as never)
    healthyIds.push(String((job as { id: string | number }).id))
  }
  const failureIds: string[] = []
  for (let i = 0; i < FAILURES; i++) {
    const job = await payload.jobs.queue({
      task: 'operations-forced-failure',
      input: { marker: `${marker}-${i}` },
      queue: 'operations',
    } as never)
    failureIds.push(String((job as { id: string | number }).id))
  }
  const soakIds = [...healthyIds, ...failureIds]
  const backlog = await pendingCount(pool, soakIds)
  const { rows: capRows } = await pool.query(
    `SELECT queue, count(*)::int AS pending FROM payload_jobs WHERE completed_at IS NULL AND has_error = false GROUP BY queue`,
  )
  const depthRows = capRows.map((row) => ({
    queue: String(row.queue),
    pending: Number(row.pending),
  }))
  const admissionAssessment = assessQueueDepths(depthRows)
  // The shipped operations cap (20,000) is far above any soak backlog,
  // so the assessor's near-cap flag is also recorded against a
  // tightened cap (the supported JOBS_QUEUE_CAP_* env override) to
  // prove the flag fires before the wall, not just at it.
  const admissionAssessmentTightenedCap = assessQueueDepths(depthRows, {
    JOBS_QUEUE_CAP_OPERATIONS: '100',
  })

  const startedAt = Date.now()
  const depthSamples: Array<{ atMs: number; pending: number }> = []
  let cycles = 0
  let pending = backlog
  while (pending > 0 && Date.now() - startedAt < DRAIN_TIMEOUT_MS) {
    await runOperationsQueueOnce(payload, {})
    cycles++
    pending = await pendingCount(pool, soakIds)
    depthSamples.push({ atMs: Date.now() - startedAt, pending })
    if (pending > 0) await new Promise((resolve) => setTimeout(resolve, SAMPLE_MS))
  }
  const drainWallMs = Date.now() - startedAt

  const { rows: healthyRows } = await pool.query(
    `SELECT created_at, completed_at FROM payload_jobs WHERE id = ANY($1) AND completed_at IS NOT NULL`,
    [healthyIds],
  )
  const waits = healthyRows
    .map(
      (row) =>
        Number(new Date(String(row.completed_at))) - Number(new Date(String(row.created_at))),
    )
    .filter((value) => Number.isFinite(value) && value >= 0)
  const { rows: failureRows } = await pool.query(
    `SELECT count(*)::int AS terminal FROM payload_jobs WHERE id = ANY($1) AND has_error = true AND completed_at IS NULL`,
    [failureIds],
  )
  const result: RunResult = {
    run,
    marker,
    enqueuedHealthy: JOBS,
    enqueuedFailures: FAILURES,
    backlogAtDrainStart: backlog,
    admissionAssessment,
    admissionAssessmentTightenedCap,
    drainWallMs,
    drainCycles: cycles,
    completedHealthy: healthyRows.length,
    terminalFailures: Number(failureRows[0]?.terminal ?? 0),
    pendingAfter: pending,
    jobWaitMs: {
      p50: Math.round(percentile(waits, 50)),
      p95: Math.round(percentile(waits, 95)),
      max: Math.round(Math.max(0, ...waits)),
    },
    throughputJobsPerSec: Math.round((JOBS / Math.max(1, drainWallMs)) * 1000 * 10) / 10,
    depthSamples,
  }
  // Clean up exactly this run's rows by id (ambient schedule-created
  // jobs on the scratch DB are not the soak's to delete).
  await pool.query(`DELETE FROM payload_jobs WHERE id = ANY($1)`, [soakIds])
  return result
}

const payload = await getPayload({ config })
const pool = (payload.db as unknown as { pool: Pool }).pool

const results: RunResult[] = []
for (let run = 1; run <= RUNS; run++) {
  results.push(await runOnce(payload, pool, run))
}

const drainWalls = results.map((result) => result.drainWallMs).sort((a, b) => a - b)
const summary = {
  vehicle: 'perf14-queue-soak',
  database: dbName,
  runs: RUNS,
  jobsPerRun: JOBS,
  failuresPerRun: FAILURES,
  operationsQueueCaps: JOBS_QUEUE_CAPS,
  drainWallMs: {
    median: drainWalls[Math.floor(drainWalls.length / 2)],
    min: drainWalls[0],
    max: drainWalls[drainWalls.length - 1],
  },
  invariants: {
    allHealthyCompleted: results.every(
      (result) => result.completedHealthy >= result.enqueuedHealthy,
    ),
    allFailuresTerminal: results.every(
      (result) => result.terminalFailures >= result.enqueuedFailures,
    ),
    queueReturnedToEmpty: results.every((result) => result.pendingAfter === 0),
  },
  results,
}
const serialized = JSON.stringify(summary, null, 2)
console.log(serialized)
if (process.env.PERF14_SOAK_OUT) await writeFile(process.env.PERF14_SOAK_OUT, serialized)
const invariantsHold = Object.values(summary.invariants).every(Boolean)
if (!invariantsHold) {
  console.error('FAIL: soak recovery invariants did not hold (see metrics above).')
  process.exitCode = 1
}
process.exit(process.exitCode ?? 0)
