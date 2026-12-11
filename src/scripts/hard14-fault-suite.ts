/**
 * HARD-14 / HC-132: the consolidated fault-injection suite.
 *
 * The fault and drill scripts built by HARD-08 (stock-PostgreSQL
 * lock exercises), HARD-11 (infrastructure fault exercises) and
 * HARD-12 (observability drills) each proved their pass and then
 * sat as standalone scripts a future regression could silently
 * break. This runner makes them one durable suite with a single
 * entry point (`npm run test:faults`, classified RC-only in
 * docs/v1/hard/hardening-gates.json):
 *
 * - Every leg keeps its own scratch-database marker guard; this
 *   suite adds a preflight that refuses to start at all unless
 *   DATABASE_URL names an acceptance/scratch database.
 * - Legs run sequentially, each with the env var its guard expects,
 *   all pointed at the same acceptance database (their fixtures are
 *   marker-scoped and disjoint).
 * - A leg's failure does not stop the suite: every leg runs, every
 *   verdict is printed, and the exit code is non-zero if any leg
 *   failed. Nothing retries.
 *
 * Env: DATABASE_URL (a *_release_acceptance or scratch database),
 * supplied the same way as the integration suite.
 */
import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const databaseUrl = process.env.DATABASE_URL ?? ''
if (!databaseUrl) throw new Error('Set DATABASE_URL (a scratch/acceptance database URL).')
const dbName = new URL(databaseUrl).pathname.replace(/^\//, '')
if (!/_release_acceptance$|_acceptance$|scratch/.test(dbName)) {
  throw new Error(
    `Refusing to run the fault suite against database "${dbName}": no scratch marker.`,
  )
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const tsx = resolve(repoRoot, 'node_modules/.bin/tsx')

type Leg = { id: string; script: string; env: Record<string, string>; args?: string[] }

const legs: Leg[] = [
  {
    id: 'hard08-lock-exercises',
    script: 'src/scripts/hard08-lock-exercises.ts',
    env: { HARD08_DATABASE_URL: databaseUrl, HARD08_EXERCISES: '1' },
    args: ['all'],
  },
  {
    id: 'hard11-fault-exercises',
    script: 'src/scripts/hard11-fault-exercises.ts',
    env: { HARD11_FAULT_DB_URL: databaseUrl },
  },
  {
    id: 'hard12-drills',
    script: 'src/scripts/hard12-drills.ts',
    env: { HARD12_DRILL_DB_URL: databaseUrl },
  },
]

let failures = 0
for (const leg of legs) {
  console.log(`\n==> fault-suite [${leg.id}]`)
  try {
    execFileSync(tsx, [resolve(repoRoot, leg.script), ...(leg.args ?? [])], {
      env: { ...process.env, ...leg.env },
      stdio: 'inherit',
    })
    console.log(`PASS  fault-suite [${leg.id}]`)
  } catch {
    failures++
    console.error(`FAIL  fault-suite [${leg.id}]`)
  }
}

if (failures > 0) {
  console.error(`\nFAULT SUITE: ${failures} of ${legs.length} legs FAILED`)
  process.exitCode = 1
} else {
  console.log(`\nFAULT SUITE: all ${legs.length} legs PASS`)
}
