/**
 * Production migration entrypoint (`npm run db:migrate`).
 *
 * Why not the bare Payload CLI: under stock PostgreSQL settings
 * (lock_timeout = 0) a migration that needs a lock held by a live
 * transaction waits forever — an upgrade hangs silently instead of
 * failing with a diagnostic. HARD-08 measured this against the real
 * runner (F8-1): a contended ALTER TABLE was still queued on the
 * lock after 10 s and would have queued indefinitely.
 *
 * This entrypoint appends a bounded lock_timeout to the connection
 * startup options before Payload builds its pool, so a contended
 * migration fails with SQLSTATE 55P03 ("canceling statement due to
 * lock timeout") after the bound. The one-shot migrate service then
 * exits non-zero, web/worker do not start against a half-upgraded
 * schema, and the operator clears the blocking transaction and
 * re-runs — safe, because each migration is transactional and the
 * runner records it only on commit (proven by HARD-08's interrupt
 * and restart exercises).
 *
 * Only the lock WAIT is bounded. Statement execution is deliberately
 * not time-boxed: legitimate migrations run long statements (large
 * index builds, the second-pass schema migration), and aborting one
 * mid-statement would only force a re-run of the whole migration.
 *
 * RENEGADE_MIGRATE_LOCK_TIMEOUT_MS: default 60000, range
 * 1000..600000; a malformed value refuses the run. A DATABASE_URL
 * that already carries an `options` parameter is respected
 * untouched — an explicit operator override wins over this default.
 */

const DEFAULT_LOCK_TIMEOUT_MS = 60_000
const MIN_LOCK_TIMEOUT_MS = 1_000
const MAX_LOCK_TIMEOUT_MS = 600_000

export function boundedMigrationDatabaseUrl(
  rawUrl: string,
  lockTimeoutMs: number,
): { url: string; bounded: boolean } {
  if (/[?&]options=/.test(rawUrl)) return { url: rawUrl, bounded: false }
  const separator = rawUrl.includes('?') ? '&' : '?'
  const options = encodeURIComponent(`-c lock_timeout=${lockTimeoutMs}`)
  return { url: `${rawUrl}${separator}options=${options}`, bounded: true }
}

export function parseLockTimeoutMs(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_LOCK_TIMEOUT_MS
  if (!/^\d+$/.test(raw))
    throw new Error(
      `RENEGADE_MIGRATE_LOCK_TIMEOUT_MS must be an integer number of milliseconds (got "${raw}").`,
    )
  const value = Number(raw)
  if (value < MIN_LOCK_TIMEOUT_MS || value > MAX_LOCK_TIMEOUT_MS)
    throw new Error(
      `RENEGADE_MIGRATE_LOCK_TIMEOUT_MS must be between ${MIN_LOCK_TIMEOUT_MS} and ${MAX_LOCK_TIMEOUT_MS} ms (got ${value}).`,
    )
  return value
}

async function main() {
  if (process.argv.length > 2)
    throw new Error(
      `db:migrate takes no arguments (got: ${process.argv.slice(2).join(' ')}). Use db:status for inspection.`,
    )
  const rawUrl = process.env.DATABASE_URL
  if (!rawUrl) throw new Error('DATABASE_URL is not set.')
  const lockTimeoutMs = parseLockTimeoutMs(process.env.RENEGADE_MIGRATE_LOCK_TIMEOUT_MS)
  const { url, bounded } = boundedMigrationDatabaseUrl(rawUrl, lockTimeoutMs)
  process.env.DATABASE_URL = url
  console.log(
    bounded
      ? `db:migrate: lock_timeout bounded at ${lockTimeoutMs}ms for this run (stock server settings unchanged).`
      : 'db:migrate: DATABASE_URL already carries connection options; respecting them untouched.',
  )

  const { getPayload } = await import('payload')
  const { default: config } = await import('../payload.config')
  const { migrations } = await import('../migrations')
  const payload = await getPayload({ config })
  try {
    const db = payload.db as typeof payload.db & {
      migrate: (args: { migrations: typeof migrations }) => Promise<void>
      pool: { query: (sql: string) => Promise<{ rows: Array<Record<string, unknown>> }> }
    }
    await db.migrate({ migrations })
    const applied = await db.pool.query('SELECT count(*)::int AS n FROM payload_migrations')
    console.log(
      `db:migrate: complete; ${applied.rows[0]?.n ?? 0}/${migrations.length} migrations applied.`,
    )
  } finally {
    await payload.db.destroy?.().catch(() => undefined)
  }
}

if (process.argv[1] && /run-migrations(\.[cm]?[jt]s)?$/i.test(process.argv[1])) {
  main()
    .then(() => process.exit(0))
    .catch((error) => {
      console.error('db:migrate FAILED:', error)
      process.exit(1)
    })
}
