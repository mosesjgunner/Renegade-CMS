/**
 * HARD-11 fault exercises for the infrastructure-resilience surface.
 * Every exercise drives a shipped seam: the worker healthcheck as a
 * child process against fabricated heartbeat files, a real pg Pool
 * against the scratch database, and the watch policy through scripted
 * `docker compose ps` snapshots. Nothing touches a live installation:
 * the database exercise refuses to run unless HARD11_FAULT_DB_URL
 * names a scratch database (marker `hard11` or `_release_acceptance`).
 *
 * Exercises (plan §HARD-11, the subset this rig can execute; the
 * whole-appliance matrix is PERF-12 scope per the plan):
 *   1  heartbeat staleness — fresh heartbeat passes the shipped
 *      healthcheck; stale, missing and malformed heartbeats fail it
 *   2  pool acquisition bound — with the pool saturated by a held
 *      connection, a second acquisition fails within the configured
 *      connection timeout instead of waiting forever (the pre-HARD-11
 *      library-default behaviour this pass removes)
 *   3  watcher restart discipline — an unhealthy worker is restarted
 *      only after a full grace, at most once per grace, and the
 *      budget exhaustion raises a latched alarm that recovery clears
 *   4  watcher dependency awareness — while PostgreSQL is unhealthy,
 *      dependent services are never restarted; the watcher acts on
 *      PostgreSQL itself
 *   5  queue depth assessment — fabricated depths are judged against
 *      the admission caps, and the psql row parser round-trips
 *
 * Env: HARD11_FAULT_DB_URL (scratch database for exercise 2).
 * Exit code 0 only when every exercise's expectation holds; each
 * exercise prints one verdict line.
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { Pool } from 'pg'

import { assessQueueDepths, parseQueueDepthRows } from '../modules/operations/job-admission'
import {
  evaluateWatch,
  emptyWatchState,
  parseComposePs,
  type WatchState,
} from './operational-watch-policy'

const faultDbUrl = process.env.HARD11_FAULT_DB_URL ?? ''
if (!faultDbUrl) throw new Error('Set HARD11_FAULT_DB_URL (a scratch database URL).')
const dbName = new URL(faultDbUrl).pathname.replace(/^\//, '')
if (!/hard11|_release_acceptance/.test(dbName))
  throw new Error(`Refusing to run against database "${dbName}": no scratch marker.`)

let failures = 0
function verdict(exercise: string, ok: boolean, detail: string) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${exercise} — ${detail}`)
  if (!ok) failures += 1
}

function runHealthcheck(heartbeatFile: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn('node', ['docker/worker-healthcheck.mjs'], {
      env: {
        ...process.env,
        WORKER_HEARTBEAT_FILE: heartbeatFile,
        WORKER_HEARTBEAT_MAX_AGE_MS: '45000',
      },
      stdio: 'ignore',
    })
    child.on('error', reject)
    child.on('close', (code) => resolve(code ?? 1))
  })
}

// --- Exercise 1: heartbeat staleness -------------------------------------
{
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hard11-heartbeat-'))
  try {
    const file = path.join(dir, 'heartbeat.json')
    await writeFile(file, JSON.stringify({ observedAt: new Date().toISOString(), pid: 1 }))
    const fresh = await runHealthcheck(file)
    await writeFile(
      file,
      JSON.stringify({ observedAt: new Date(Date.now() - 120_000).toISOString(), pid: 1 }),
    )
    const stale = await runHealthcheck(file)
    const missing = await runHealthcheck(path.join(dir, 'absent.json'))
    await writeFile(file, 'not json')
    const malformed = await runHealthcheck(file)
    verdict(
      '1 heartbeat staleness',
      fresh === 0 && stale === 1 && missing === 1 && malformed === 1,
      `fresh=${fresh} stale=${stale} missing=${missing} malformed=${malformed} (want 0/1/1/1)`,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// --- Exercise 2: pool acquisition bound ----------------------------------
{
  const pool = new Pool({ connectionString: faultDbUrl, max: 1, connectionTimeoutMillis: 500 })
  const holder = await pool.connect()
  // Fire the sleep WITHOUT awaiting it: the holder keeps the pool's
  // only connection busy while the second acquisition is attempted.
  const sleep = holder.query('SELECT pg_sleep(3)').catch(() => undefined)
  const started = Date.now()
  let rejected = false
  const attempt = pool
    .connect()
    .then((client) => client.release())
    .catch(() => {
      rejected = true
    })
  // Do not wait for the 3s sleep: the acquisition must fail on the
  // 500ms timeout, long before the holder frees the only connection.
  await Promise.race([attempt, new Promise((resolve) => setTimeout(resolve, 2_500))])
  const elapsed = Date.now() - started
  await sleep
  holder.release()
  await pool.end()
  verdict(
    '2 pool acquisition bound',
    rejected && elapsed < 2_500,
    `second acquisition rejected=${rejected} after ${elapsed}ms with a 500ms timeout and a saturated pool`,
  )
}

// --- Exercises 3-4: watcher policy timelines ------------------------------
const t0 = Date.parse('2026-12-10T00:00:00.000Z')
const at = (ms: number) => new Date(t0 + ms)
const snapshot = (rows: [string, string, string][]) =>
  parseComposePs(
    rows.map(([Service, State, Health]) => JSON.stringify({ Service, State, Health })).join('\n'),
  )
const options = {
  graceMs: 120_000,
  maxRestarts: 2,
  windowMs: 3_600_000,
  dependencyBlockers: { 'renegade-worker': ['postgres'] } as const,
}

{
  let state: WatchState = emptyWatchState()
  const healthy = snapshot([
    ['postgres', 'running', 'healthy'],
    ['renegade-worker', 'running', 'healthy'],
  ])
  const sick = snapshot([
    ['postgres', 'running', 'healthy'],
    ['renegade-worker', 'running', 'unhealthy'],
  ])
  const step = (snap: ReturnType<typeof snapshot>, ms: number) => {
    const result = evaluateWatch(snap, state, at(ms), options)
    state = result.state
    return result.decisions
  }
  const first = step(sick, 0)
  const duringGrace = step(sick, 60_000)
  const afterGrace = step(sick, 121_000)
  const secondGrace = step(sick, 200_000)
  const secondRestart = step(sick, 321_000)
  const thirdGrace = step(sick, 400_000)
  const exhausted = step(sick, 521_000)
  const stillAlarmed = step(sick, 600_000)
  const recovered = step(healthy, 700_000)
  const restarts = [afterGrace, secondRestart].flat().filter((d) => d.action === 'restart').length
  const alarms = [exhausted].flat().filter((d) => d.action === 'alarm').length
  const ok =
    first.every((d) => d.action !== 'restart') &&
    duringGrace.every((d) => d.action !== 'restart') &&
    restarts === 2 &&
    secondGrace.every((d) => d.action !== 'restart') &&
    thirdGrace.every((d) => d.action !== 'restart') &&
    alarms === 1 &&
    stillAlarmed.every((d) => d.action !== 'alarm') &&
    state.services['renegade-worker']?.alarmed === undefined &&
    recovered.some((d) => d.reason.includes('recovered'))
  verdict(
    '3 watcher restart discipline',
    ok,
    `restarts=${restarts} (want 2, one per full grace), alarms=${alarms} (want 1, latched), alarm cleared on recovery=${state.services['renegade-worker']?.alarmed === undefined}`,
  )
}

{
  let state: WatchState = emptyWatchState()
  const dbDown = snapshot([
    ['postgres', 'running', 'unhealthy'],
    ['renegade-worker', 'running', 'unhealthy'],
  ])
  let workerRestarts = 0
  let suppressed = 0
  let postgresRestarts = 0
  for (const ms of [0, 60_000, 121_000, 200_000, 242_000]) {
    const result = evaluateWatch(dbDown, state, at(ms), options)
    state = result.state
    for (const d of result.decisions) {
      if (d.service === 'renegade-worker' && d.action === 'restart') workerRestarts += 1
      if (d.service === 'renegade-worker' && d.action === 'suppressed') suppressed += 1
      if (d.service === 'postgres' && d.action === 'restart') postgresRestarts += 1
    }
  }
  verdict(
    '4 watcher dependency awareness',
    workerRestarts === 0 && suppressed >= 3 && postgresRestarts >= 1,
    `worker restarts=${workerRestarts} (want 0), suppressions=${suppressed}, postgres restarts=${postgresRestarts} (want >=1)`,
  )
}

// --- Exercise 5: queue depth assessment -----------------------------------
{
  const rows = parseQueueDepthRows('media|4000\noperations|100\nbogus line\nanalytics|800\n')
  const assessed = assessQueueDepths(rows, {})
  const media = assessed.find((row) => row.queue === 'media')
  const analytics = assessed.find((row) => row.queue === 'analytics')
  const operations = assessed.find((row) => row.queue === 'operations')
  const ok =
    rows.length === 3 &&
    media?.cap === 5_000 &&
    media?.nearCap === true &&
    analytics?.cap === 1_000 &&
    analytics?.nearCap === true &&
    operations?.nearCap === false
  verdict(
    '5 queue depth assessment',
    ok,
    `media=${media?.pending}/${media?.cap} nearCap=${media?.nearCap}, analytics=${analytics?.pending}/${analytics?.cap} nearCap=${analytics?.nearCap}, operations nearCap=${operations?.nearCap}`,
  )
}

console.log(
  failures === 0
    ? 'HARD-11 FAULT EXERCISES: ALL PASS'
    : `HARD-11 FAULT EXERCISES: ${failures} FAILED`,
)
process.exit(failures === 0 ? 0 : 1)
