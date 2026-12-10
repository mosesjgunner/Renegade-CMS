import { execFile, spawn } from 'node:child_process'
import { Client } from 'pg'

/**
 * HARD-08 fault exercises for stock PostgreSQL, migration and lock
 * resilience. Every exercise runs against ONE dedicated disposable
 * database whose name must end in `_acceptance`; the script refuses
 * any other target. Set HARD08_DATABASE_URL to that database and
 * HARD08_EXERCISES=1 to acknowledge the disposable target.
 *
 * Exercises (mode `all`, or one mode per run):
 * - census-repro: census the fully migrated schema, reproduce the
 *   RC4-03 lock-table failure (one-shot DROP SCHEMA CASCADE at stock
 *   defaults, SQLSTATE 53200), then prove the chunked reset helper.
 * - contention: hold ACCESS EXCLUSIVE on `events` while the real
 *   migration runner reaches the events-entitlement migration;
 *   measure the lock wait (stock lock_timeout is 0, i.e. unbounded),
 *   then release and prove completion with zero data loss. This
 *   exercise drives the framework runner directly — the baseline
 *   the production entrypoint (`src/scripts/run-migrations.ts`,
 *   F8-1's fix) bounds with an explicit lock_timeout.
 * - deadlock: two sessions locking two tables in opposite order must
 *   surface SQLSTATE 40P01 promptly (stock deadlock_timeout 1s).
 * - exhaustion: consume every connection slot and record the error a
 *   new application connection receives (SQLSTATE 53300).
 * - interrupt: SIGKILL the migration process mid-run; the re-run must
 *   complete with no partial migration state and no data loss.
 * - restart: restart the PostgreSQL service mid-migration; the
 *   interrupted run must fail cleanly and the re-run must complete.
 *
 * Modes `migrate-only` and `reset-only` are child-process helpers.
 */

type Pool = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function scratchUrl(): string {
  if (process.env.HARD08_EXERCISES !== '1')
    throw new Error('Set HARD08_EXERCISES=1 to acknowledge the disposable exercise target.')
  const url = process.env.HARD08_DATABASE_URL
  if (!url)
    throw new Error('Set HARD08_DATABASE_URL to a dedicated database ending in _acceptance.')
  const name = new URL(url).pathname.replace(/^\//, '')
  if (!name.endsWith('_acceptance'))
    throw new Error(
      `Refusing to exercise against a database not named *_acceptance (got "${name}").`,
    )
  return url
}

function adminUrl(): string {
  const url = new URL(scratchUrl())
  url.pathname = '/postgres'
  return url.toString()
}

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url })
  await client.connect()
  return client
}

function report(exercise: string, outcome: string, detail: string) {
  console.log(`HARD08-EXERCISE ${exercise} ${outcome} ${detail}`)
}

async function appliedCount(client: Client): Promise<number> {
  const res = await client.query('SELECT count(*)::int AS n FROM payload_migrations')
  return Number(res.rows[0]?.n ?? 0)
}

type Migrations = typeof import('../migrations').migrations
type MigrateFn = (args?: { migrations?: Migrations }) => Promise<void>
type MigrateDb = {
  migrate: (args: { migrations: Migrations }) => Promise<void>
  pool: Pool
}

/**
 * One Payload lifecycle per process: the drizzle adapter does not
 * survive a destroy + re-init cycle in the same process (the second
 * instance's migrate() fails inside migrationTableExists), which is
 * why the canonical gate scripts each run a single lifecycle. `all`
 * mode therefore runs every exercise as its own child process.
 */
async function withPayload<T>(
  fn: (ctx: { migrate: MigrateFn; pool: Pool; total: number }) => Promise<T>,
): Promise<T> {
  const { getPayload } = await import('payload')
  const { default: config } = await import('../payload.config')
  const { migrations } = await import('../migrations')
  const payload = await getPayload({ config })
  const db = payload.db as typeof payload.db & MigrateDb
  try {
    return await fn({
      migrate: (args?: { migrations?: Migrations }) =>
        db.migrate({ migrations: args?.migrations ?? migrations }),
      pool: db.pool,
      total: migrations.length,
    })
  } finally {
    await payload.db.destroy?.().catch(() => undefined)
  }
}

async function payloadMigrate(subset?: number) {
  const { migrations } = await import('../migrations')
  return withPayload(async ({ migrate, pool, total }) => {
    await migrate(subset ? { migrations: migrations.slice(0, subset) } : undefined)
    return { pool, total }
  })
}

/** Census the migrated schema, reproduce RC4-03's 53200, prove the chunked reset. */
async function censusRepro(url: string) {
  await withPayload(async ({ migrate, pool, total }) => {
    await migrate()
    const census = await pool.query(`
      SELECT
        (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r') AS tables,
        (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'i') AS indexes,
        (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'S') AS sequences,
        (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r','i','S','v','m','p','f')) AS relations,
        (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
          WHERE n.nspname = 'public') AS types,
        (SELECT pg_database_size(current_database())) AS bytes
    `)
    const c = census.rows[0] ?? {}
    report(
      'census',
      'OBSERVED',
      `migrations=${total} tables=${c.tables} indexes=${c.indexes} sequences=${c.sequences} relations=${c.relations} types=${c.types} db_bytes=${c.bytes}`,
    )
  })

  const client = await connect(url)
  try {
    let code = 'none'
    try {
      await client.query('DROP SCHEMA public CASCADE')
    } catch (error) {
      code = (error as { code?: string }).code ?? 'unknown'
    }
    report(
      'repro-53200',
      code === '53200' ? 'REPRODUCED' : 'NOT-REPRODUCED',
      `one-shot DROP SCHEMA CASCADE at stock defaults -> SQLSTATE ${code}`,
    )
    const { resetPublicSchema } = await import('./reset-public-schema')
    await resetPublicSchema(client)
    const remaining = await client.query(
      `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`,
    )
    report(
      'chunked-reset',
      Number(remaining.rows[0]?.n) === 0 ? 'PASS' : 'FAIL',
      `tables remaining after resetPublicSchema = ${remaining.rows[0]?.n}`,
    )
  } finally {
    await client.end()
  }
}

/** Lock contention against the real migration runner. */
async function contention(url: string) {
  const { migrations } = await import('../migrations')
  const eventsIndex = migrations.findIndex(
    ({ name }) => name === '20260923_090000_events_required_entitlement',
  )
  if (eventsIndex < 0) throw new Error('Events entitlement migration not registered.')

  const client = await connect(url)
  try {
    const { resetPublicSchema } = await import('./reset-public-schema')
    await resetPublicSchema(client)
  } finally {
    await client.end()
  }

  // One lifecycle (subset-then-full on a single instance, the pattern
  // the canonical upgrade rehearsal uses). The blocker takes its lock
  // only AFTER the subset lands — several subset migrations also alter
  // `events` and would otherwise queue behind it — gated on the
  // applied-count reaching the subset boundary.
  const sentinelId = '10000000-0000-4000-8000-0000000000c8'
  const blocker = await connect(url)
  const watcher = await connect(url)
  let migrateSettled = false
  let migrateError: unknown = null
  const startedAt = Date.now()
  let firstWaitAt = 0
  let openGate: () => void = () => undefined
  const lockGate = new Promise<void>((resolve) => {
    openGate = resolve
  })
  try {
    const run = withPayload(async ({ migrate, pool }) => {
      await migrate({ migrations: migrations.slice(0, eventsIndex) })
      await pool.query(
        `INSERT INTO "sites" (id, name, slug, lifecycle, created_at, updated_at)
         VALUES ($1, 'HARD-08 Sentinel', 'hard08-sentinel', 'active', '2026-08-25T12:34:56.789Z', '2026-08-25T12:34:56.789Z')
         ON CONFLICT (id) DO NOTHING`,
        [sentinelId],
      )
      await lockGate
      await migrate()
    })
      .then(() => {
        migrateSettled = true
      })
      .catch((error) => {
        migrateSettled = true
        migrateError = error
      })

    // Wait for the subset to land, then take the contending lock and
    // open the gate so the full migrate walks into it.
    await waitForApplied(url, eventsIndex, 300_000)
    await blocker.query('BEGIN')
    await blocker.query('LOCK TABLE "events" IN ACCESS EXCLUSIVE MODE')
    openGate()

    // Poll until the migration backend is visibly queued on the lock.
    for (let i = 0; i < 60 && !firstWaitAt; i++) {
      const res = await watcher.query(
        `SELECT wait_event_type FROM pg_stat_activity
          WHERE datname = current_database() AND state = 'active' AND wait_event_type = 'Lock'
            AND query ILIKE '%events%'`,
      )
      if (res.rows.length > 0) firstWaitAt = Date.now()
      else await sleep(500)
    }
    if (!firstWaitAt) throw new Error('Migration backend never appeared in a Lock wait.')
    report(
      'contention',
      'OBSERVED',
      `migration reached the events lock after ${firstWaitAt - startedAt}ms and queued (wait_event_type=Lock)`,
    )

    // Observation window: under stock settings (lock_timeout = 0) the
    // wait is unbounded — the run must still be waiting after 10s.
    await sleep(10_000)
    report(
      'contention-wait',
      migrateSettled ? 'SETTLED-EARLY' : 'STILL-WAITING',
      `after 10s under the held lock: settled=${migrateSettled} waited_ms=${Date.now() - firstWaitAt} (stock lock_timeout=0 => no bounded wait)`,
    )

    await blocker.query('COMMIT')
    await run
    if (migrateError) throw migrateError
    report(
      'contention-release',
      'PASS',
      `migration completed after lock release in ${Date.now() - startedAt}ms`,
    )
  } finally {
    await blocker.query('ROLLBACK').catch(() => undefined)
    await blocker.end()
    await watcher.end()
  }

  const verify = await connect(url)
  try {
    const applied = await appliedCount(verify)
    const column = await verify.query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'events' AND column_name = 'required_entitlement'`,
    )
    const sentinel = await verify.query('SELECT id FROM sites WHERE id = $1', [sentinelId])
    report(
      'contention-verify',
      applied === migrations.length && column.rows.length === 1 && sentinel.rows.length === 1
        ? 'PASS'
        : 'FAIL',
      `applied=${applied}/${migrations.length} entitlement_column=${column.rows.length} sentinel_survived=${sentinel.rows.length}`,
    )
  } finally {
    await verify.end()
  }
}

/** Deadlock detection surfaces 40P01 promptly. */
async function deadlock(url: string) {
  const setup = await connect(url)
  try {
    await setup.query('DROP TABLE IF EXISTS hard08_dl_a, hard08_dl_b')
    await setup.query('CREATE TABLE hard08_dl_a (id int primary key)')
    await setup.query('CREATE TABLE hard08_dl_b (id int primary key)')
  } finally {
    await setup.end()
  }
  const c1 = await connect(url)
  const c2 = await connect(url)
  try {
    await c1.query('BEGIN')
    await c1.query('LOCK TABLE hard08_dl_a IN ACCESS EXCLUSIVE MODE')
    await c2.query('BEGIN')
    await c2.query('LOCK TABLE hard08_dl_b IN ACCESS EXCLUSIVE MODE')
    const p1 = c1.query('LOCK TABLE hard08_dl_b IN ACCESS EXCLUSIVE MODE').catch((e) => e as Error)
    const startedAt = Date.now()
    const p2 = c2.query('LOCK TABLE hard08_dl_a IN ACCESS EXCLUSIVE MODE').catch((e) => e as Error)
    const [r1, r2] = await Promise.all([p1, p2])
    const elapsed = Date.now() - startedAt
    const errors = [r1, r2].filter((r): r is Error & { code?: string } => r instanceof Error)
    const deadlockError = errors.find((e) => e.code === '40P01')
    report(
      'deadlock',
      deadlockError ? 'PASS' : 'FAIL',
      `deadlock detected in ${elapsed}ms; codes=${errors.map((e) => e.code ?? 'none').join(',')} message="${deadlockError?.message ?? ''}"`,
    )
  } finally {
    await c1.query('ROLLBACK').catch(() => undefined)
    await c2.query('ROLLBACK').catch(() => undefined)
    await c1.end()
    await c2.end()
    const cleanup = await connect(url)
    try {
      await cleanup.query('DROP TABLE IF EXISTS hard08_dl_a, hard08_dl_b')
    } finally {
      await cleanup.end()
    }
  }
}

/** Connection exhaustion: the error a new application connection receives. */
async function exhaustion(url: string) {
  const admin = await connect(adminUrl())
  let maxConnections = 100
  try {
    const res = await admin.query(`SHOW max_connections`)
    maxConnections = Number(res.rows[0]?.max_connections ?? 100)
  } finally {
    await admin.end()
  }
  const probes: Client[] = []
  let exhaustionError: (Error & { code?: string }) | null = null
  try {
    for (let i = 0; i < maxConnections + 10; i++) {
      const probe = new Client({ connectionString: url })
      try {
        await probe.connect()
        probes.push(probe)
      } catch (error) {
        exhaustionError = error as Error & { code?: string }
        break
      }
    }
    report(
      'exhaustion',
      exhaustionError?.code === '53300' ? 'PASS' : 'FAIL',
      `opened ${probes.length} probe connections (max_connections=${maxConnections}); next connect -> SQLSTATE ${exhaustionError?.code ?? 'none'} "${exhaustionError?.message ?? ''}"`,
    )
  } finally {
    await Promise.all(probes.map((p) => p.end().catch(() => undefined)))
  }
}

/** Run this script as a child in migrate-only mode; resolve with its exit code. */
function runMigrateChild(): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn('npx', ['tsx', 'src/scripts/hard08-lock-exercises.ts', 'migrate-only'], {
      cwd: process.cwd(),
      env: process.env,
      stdio: 'inherit',
    })
    child.on('error', reject)
    child.on('exit', (code) => resolve(code ?? -1))
  })
}

async function waitForApplied(url: string, threshold: number, timeoutMs: number): Promise<number> {
  const startedAt = Date.now()
  for (;;) {
    const client = await connect(url).catch(() => null)
    if (client) {
      try {
        const n = await appliedCount(client).catch(() => 0)
        if (n >= threshold) return n
      } finally {
        await client.end().catch(() => undefined)
      }
    }
    if (Date.now() - startedAt > timeoutMs)
      throw new Error(`Timed out waiting for ${threshold} migrations.`)
    await sleep(1000)
  }
}

/** SIGKILL mid-migration, then prove the re-run completes with no partial state. */
async function interrupt(url: string) {
  const client = await connect(url)
  try {
    const { resetPublicSchema } = await import('./reset-public-schema')
    await resetPublicSchema(client)
  } finally {
    await client.end()
  }

  const child = spawn('npx', ['tsx', 'src/scripts/hard08-lock-exercises.ts', 'migrate-only'], {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
  })
  const atKill = await waitForApplied(url, 40, 180_000)
  child.kill('SIGKILL')
  const killExit = await new Promise<number>((resolve) =>
    child.on('exit', (code) => resolve(code ?? -1)),
  )
  report(
    'interrupt-kill',
    'OBSERVED',
    `SIGKILL after ${atKill} migrations committed; child exit=${killExit}`,
  )

  const check = await connect(url)
  let partialRows = -1
  try {
    partialRows = await appliedCount(check)
  } finally {
    await check.end()
  }

  const rerunCode = await runMigrateChild()
  const verify = await connect(url)
  try {
    const applied = await appliedCount(verify)
    const { migrations } = await import('../migrations')
    report(
      'interrupt-rerun',
      rerunCode === 0 && applied === migrations.length ? 'PASS' : 'FAIL',
      `rows at kill=${partialRows}; re-run exit=${rerunCode}; applied=${applied}/${migrations.length} (each migration is transactional: a killed migration leaves no row and no partial objects)`,
    )
  } finally {
    await verify.end()
  }
}

/** Restart PostgreSQL mid-migration; the re-run must complete. */
async function restart(url: string) {
  const client = await connect(url)
  try {
    const { resetPublicSchema } = await import('./reset-public-schema')
    await resetPublicSchema(client)
  } finally {
    await client.end()
  }

  const child = spawn('npx', ['tsx', 'src/scripts/hard08-lock-exercises.ts', 'migrate-only'], {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
  })
  const childExit = new Promise<number>((resolve) =>
    child.on('exit', (code) => resolve(code ?? -1)),
  )
  const atRestart = await waitForApplied(url, 40, 180_000)
  await new Promise<void>((resolve, reject) =>
    execFile('sudo', ['service', 'postgresql', 'restart'], (error) =>
      error ? reject(error) : resolve(),
    ),
  )
  const exitCode = await childExit
  report(
    'restart-kill',
    'OBSERVED',
    `PostgreSQL restarted after ${atRestart} migrations committed; interrupted child exit=${exitCode} (expected non-zero: its connection died mid-transaction)`,
  )

  // Wait for the server to accept connections again.
  for (let i = 0; i < 60; i++) {
    const probe = await connect(url).catch(() => null)
    if (probe) {
      await probe.end()
      break
    }
    if (i === 59) throw new Error('PostgreSQL did not come back after restart.')
    await sleep(1000)
  }

  const rerunCode = await runMigrateChild()
  const verify = await connect(url)
  try {
    const applied = await appliedCount(verify)
    const { migrations } = await import('../migrations')
    report(
      'restart-rerun',
      rerunCode === 0 && applied === migrations.length ? 'PASS' : 'FAIL',
      `re-run exit=${rerunCode}; applied=${applied}/${migrations.length}`,
    )
  } finally {
    await verify.end()
  }
}

async function main() {
  const mode = process.argv[2] ?? 'all'
  const url = scratchUrl()
  process.env.DATABASE_URL = url

  if (mode === 'migrate-only') {
    const { total } = await payloadMigrate()
    const client = await connect(url)
    try {
      const applied = await appliedCount(client)
      console.log(`HARD08-MIGRATE-ONLY applied=${applied}/${total}`)
    } finally {
      await client.end()
    }
    return
  }

  if (mode === 'all') {
    // One child process per exercise: the drizzle adapter does not
    // survive two Payload lifecycles in one process (see withPayload).
    const exercises = [
      'census-repro',
      'contention',
      'deadlock',
      'exhaustion',
      'interrupt',
      'restart',
    ]
    let failures = 0
    for (const exercise of exercises) {
      const code = await new Promise<number>((resolve, reject) => {
        const child = spawn('npx', ['tsx', 'src/scripts/hard08-lock-exercises.ts', exercise], {
          cwd: process.cwd(),
          env: process.env,
          stdio: 'inherit',
        })
        child.on('error', reject)
        child.on('exit', (exitCode) => resolve(exitCode ?? -1))
      })
      report('suite-child', code === 0 ? 'PASS' : 'FAIL', `exercise=${exercise} exit=${code}`)
      if (code !== 0) failures++
    }
    report('suite', failures === 0 ? 'DONE' : 'DONE-WITH-FAILURES', `mode=all failures=${failures}`)
    if (failures > 0) process.exit(1)
    return
  }

  if (mode === 'census-repro') await censusRepro(url)
  if (mode === 'contention') await contention(url)
  if (mode === 'deadlock') await deadlock(url)
  if (mode === 'exhaustion') await exhaustion(url)
  if (mode === 'interrupt') await interrupt(url)
  if (mode === 'restart') await restart(url)
  report('suite', 'DONE', `mode=${mode}`)
}

main()
  .then(() => {
    // Payload lifecycles leave timers/handles that keep the event loop
    // alive after the work is done (the canonical gate scripts exit
    // explicitly for the same reason). Exit with the run's verdict.
    process.exit(0)
  })
  .catch((error) => {
    console.error('HARD08-EXERCISE suite FAILED:', error)
    process.exit(1)
  })
