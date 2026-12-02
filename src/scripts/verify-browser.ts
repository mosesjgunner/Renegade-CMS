import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { Client } from 'pg'

import { releaseVerificationEnvironment } from './verification-contract'

/**
 * RC4-03 — browser journeys as a canonical release-gate stage
 * (closes audit A06: the Playwright suite existed but no gate ran it).
 *
 * The stage is deliberately self-preparing so the SAME command passes
 * from a clean clone locally and in CI, with no workflow-file changes:
 *
 * 1. A dedicated browser acceptance database (derived from the gate's
 *    DATABASE_URL, name-swapped to renegade_browser_release_acceptance)
 *    is created if missing. The gate credentials own the acceptance
 *    databases in both environments (CI's postgres service superuser;
 *    the local acceptance role), so creation needs no extra setup.
 * 2. The database is prepared with the gate's own machinery: the fresh
 *    migration acceptance (reset + migrate + schema assertions) and
 *    the fixture seed, each as a child process pointed at the browser
 *    database — the same preparation the release database gets.
 * 3. The pinned Playwright Chromium is installed if absent (the
 *    browser revision is pinned by the locked @playwright/test
 *    version), and a headless launch probe runs; if the launch fails
 *    for missing system libraries, the dependency install is attempted
 *    once and the probe retried.
 * 4. `npm run test:browser` runs the suite (playwright.config.ts boots
 *    the standalone production build against the browser database).
 *
 * Requires the production build to exist (the gate's build stage runs
 * before this one) and the release verification environment.
 */
const BROWSER_DATABASE_NAME = 'renegade_browser_release_acceptance'

function browserDatabaseUrl(releaseUrl: string): string {
  const url = new URL(releaseUrl)
  url.pathname = `/${BROWSER_DATABASE_NAME}`
  return url.toString()
}

async function ensureBrowserDatabase(releaseUrl: string): Promise<string> {
  const target = browserDatabaseUrl(releaseUrl)
  const admin = new URL(releaseUrl)
  admin.pathname = '/postgres'
  const client = new Client({ connectionString: admin.toString() })
  await client.connect()
  try {
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      BROWSER_DATABASE_NAME,
    ])
    if (existing.rows.length === 0) {
      // The name is a validated constant ([a-z0-9_], *_acceptance), so
      // interpolating it as an identifier is safe.
      await client.query(`CREATE DATABASE "${BROWSER_DATABASE_NAME}"`)
      console.log(`Created browser acceptance database ${BROWSER_DATABASE_NAME}.`)
    }
  } finally {
    await client.end()
  }
  return target
}

function runChild(command: string, args: string[], env: NodeJS.ProcessEnv, label: string): void {
  const result = spawnSync(command, args, { env, stdio: 'inherit' })
  if (result.status !== 0) {
    throw new Error(`${label} failed (${result.status ?? 'signal'}).`)
  }
}

const GATE_RESULTS_PATH = path.resolve('test-results/browser-gate-results.json')

function stripAnsi(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/\u001b\[[0-9;]*m/g, '')
}

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord | null {
  return typeof value === 'object' && value !== null ? (value as JsonRecord) : null
}

type FailedTestDigest = { file: string; title: string; error: string; stdout: string }

function collectFailedTests(node: unknown, trail: string[], out: FailedTestDigest[]): void {
  const record = asRecord(node)
  if (!record) return
  const specs = Array.isArray(record.specs) ? record.specs : []
  for (const specValue of specs) {
    const spec = asRecord(specValue)
    if (!spec) continue
    const tests = Array.isArray(spec.tests) ? spec.tests : []
    for (const testValue of tests) {
      const test = asRecord(testValue)
      if (!test || test.status !== 'unexpected') continue
      const results = Array.isArray(test.results) ? test.results : []
      const last = asRecord(results[results.length - 1])
      const errorRecord = asRecord(last?.error)
      const message =
        typeof errorRecord?.message === 'string'
          ? stripAnsi(errorRecord.message)
          : '(no error message recorded)'
      const stdoutParts: string[] = []
      const stdout = Array.isArray(last?.stdout) ? last.stdout : []
      for (const entry of stdout) {
        const entryRecord = asRecord(entry)
        const text =
          typeof entry === 'string'
            ? entry
            : typeof entryRecord?.text === 'string'
              ? entryRecord.text
              : ''
        if (text) stdoutParts.push(stripAnsi(text))
      }
      out.push({
        file: typeof spec.file === 'string' ? spec.file : '',
        title: [...trail, typeof spec.title === 'string' ? spec.title : '(untitled)'].join(' › '),
        error: message.slice(0, 1600),
        stdout: stdoutParts.join('').slice(0, 800),
      })
    }
  }
  const suites = Array.isArray(record.suites) ? record.suites : []
  const title = typeof record.title === 'string' && record.title ? record.title : null
  for (const suite of suites) {
    collectFailedTests(suite, title ? [...trail, title] : trail, out)
  }
}

function printUxi12Reports(): void {
  const dir = path.resolve('test-results/uxi12')
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir).sort()) {
    if (!name.startsWith('page-') || !name.endsWith('.json')) continue
    try {
      const entry = asRecord(JSON.parse(readFileSync(path.join(dir, name), 'utf8')))
      if (!entry) continue
      const violations = (Array.isArray(entry.violations) ? entry.violations : [])
        .map((value) => asRecord(value))
        .filter((value): value is JsonRecord => value !== null)
        .map(
          (value) =>
            `${String(value.id)}(${String(value.impact)},${String(value.nodes)} nodes,sample: ${String(value.sample ?? '').slice(0, 120)})`,
        )
      const reflow = asRecord(entry.reflow) ?? {}
      const reflowSummary = Object.entries(reflow)
        .map(([width, value]) => {
          const record = asRecord(value)
          return `${width}px overflow=${String(record?.overflow ?? '?')}`
        })
        .join(' ')
      console.log(
        `UXI12-REPORT ${String(entry.path)} status=${String(entry.status)} h1=${String(entry.h1Count)} main=${String(entry.hasMain)} focusMissing=${String(entry.focusIndicatorMissing)} smallTargets=${(Array.isArray(entry.smallTargets) ? entry.smallTargets : []).length} reflow[${reflowSummary}] violations=[${violations.join('; ')}]`,
      )
    } catch {
      // A malformed part file must not mask the run's own verdict.
    }
  }
}

function printErrorContexts(): void {
  const root = path.resolve('test-results')
  if (!existsSync(root)) return
  const found: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name === 'error-context.md') found.push(full)
    }
  }
  walk(root)
  for (const file of found.sort()) {
    console.log(`--- error-context: ${path.relative(root, file)} (first 40 lines) ---`)
    console.log(readFileSync(file, 'utf8').split('\n').slice(0, 40).join('\n'))
  }
}

const COMPACT_SUMMARY_MAX_FAILURES = 40

/**
 * The verbose digest above runs to thousands of lines when many
 * journeys fail, and the channels that carry the stage log back to a
 * human (a saved CI page renders only the log's last ~200 lines) cut
 * its head off — the failure roster and counts scroll away. This
 * compact block repeats the roster in <= 45 lines at the very end of
 * the stage log: one line per failed test (spec file, test title,
 * first error line), then the counts line. The verbose detail stays
 * earlier in the log for anyone with the full text.
 */
function printCompactSummary(failures: FailedTestDigest[], stats: JsonRecord | null): void {
  console.log('\n===== Browser gate compact summary =====')
  for (const failure of failures.slice(0, COMPACT_SUMMARY_MAX_FAILURES)) {
    const firstErrorLine =
      failure.error
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line.length > 0) ?? '(no error message recorded)'
    console.log(
      `FAILED [${failure.file || '?'}] ${failure.title} :: ${firstErrorLine.slice(0, 200)}`,
    )
  }
  if (failures.length > COMPACT_SUMMARY_MAX_FAILURES) {
    console.log(
      `... and ${failures.length - COMPACT_SUMMARY_MAX_FAILURES} more failed tests (see the digest above)`,
    )
  }
  console.log(
    `COUNTS expected=${String(stats?.expected ?? '?')} unexpected=${String(stats?.unexpected ?? '?')} flaky=${String(stats?.flaky ?? '?')} skipped=${String(stats?.skipped ?? '?')} failed-listed=${failures.length}`,
  )
  console.log('===== End of browser gate compact summary =====')
}

/**
 * CI uploads no test-results artifacts, so when the journeys fail, the
 * per-test errors, the uxi12 per-page axe reports (rule ids included),
 * and the Playwright error-context snapshots would die with the runner.
 * Print them at the end of the stage log, where they survive.
 */
function printFailureDigest(): void {
  console.log('\n===== Browser gate failure digest =====')
  const failures: FailedTestDigest[] = []
  let stats: JsonRecord | null = null
  if (existsSync(GATE_RESULTS_PATH)) {
    try {
      const report: unknown = JSON.parse(readFileSync(GATE_RESULTS_PATH, 'utf8'))
      collectFailedTests(report, [], failures)
      stats = asRecord(asRecord(report)?.stats) ?? {}
      console.log(
        `Playwright stats: expected=${String(stats.expected ?? '?')} unexpected=${String(stats.unexpected ?? '?')} flaky=${String(stats.flaky ?? '?')} skipped=${String(stats.skipped ?? '?')}`,
      )
      console.log(`Failed tests in digest: ${failures.length}`)
      for (const failure of failures) {
        console.log(`\n--- FAILED: ${failure.title}${failure.file ? ` [${failure.file}]` : ''}`)
        console.log(failure.error)
        if (failure.stdout.trim()) console.log(`[test stdout]\n${failure.stdout}`)
      }
    } catch (error) {
      console.log(`Could not parse the JSON report: ${String(error)}`)
    }
  } else {
    console.log('No JSON report was produced by the Playwright run.')
  }
  printUxi12Reports()
  printErrorContexts()
  console.log('===== End of browser gate failure digest =====')
  printCompactSummary(failures, stats)
}

async function ensureChromium(): Promise<void> {
  const { chromium } = await import('@playwright/test')
  // The launch probe is the ground truth: Playwright's headless mode
  // uses a separate headless-shell binary, so checking any single
  // executable path would certify the wrong file. Probe first (the
  // common case once installed), install on failure, then fall back
  // to the system-dependency install exactly once.
  const probe = async (): Promise<boolean> => {
    try {
      const browser = await chromium.launch({ headless: true })
      await browser.close()
      return true
    } catch {
      return false
    }
  }
  if (await probe()) return
  const playwrightBin = path.resolve('node_modules/.bin/playwright')
  console.log('Installing the pinned Playwright Chromium…')
  execFileSync(playwrightBin, ['install', 'chromium'], { stdio: 'inherit' })
  if (await probe()) return
  console.log('Chromium launch still failing; attempting the system dependency install once…')
  execFileSync(playwrightBin, ['install', '--with-deps', 'chromium'], { stdio: 'inherit' })
  if (!(await probe())) {
    throw new Error('Chromium could not be launched after install and dependency install.')
  }
}

export async function verifyBrowser(): Promise<void> {
  const { databaseUrl } = releaseVerificationEnvironment()
  if (!existsSync(path.resolve('.next/standalone/server.js'))) {
    throw new Error(
      'Browser journeys need the production build (.next/standalone/server.js). Run the build stage first.',
    )
  }
  const npmCli = process.env.npm_execpath
  if (!npmCli) throw new Error('Run the browser stage through npm so npm_execpath is available.')
  const runNpm = (script: string, env: NodeJS.ProcessEnv, label: string) =>
    runChild(process.execPath, [npmCli, 'run', script], env, label)

  const e2eUrl = await ensureBrowserDatabase(databaseUrl)
  const prepEnv = { ...process.env, DATABASE_URL: e2eUrl }
  console.log('Preparing the browser acceptance database (fresh migrations)…')
  runNpm('test:migrations:fresh', prepEnv, 'Browser database fresh migration preparation')
  console.log('Seeding the browser acceptance database (fixture seed)…')
  runNpm('db:seed', { ...prepEnv, ALLOW_FIXTURE_SEED: 'true' }, 'Browser database fixture seed')

  await ensureChromium()

  console.log('Running the browser journeys…')
  const journeyResult = spawnSync(process.execPath, [npmCli, 'run', 'test:browser'], {
    env: { ...process.env, E2E_DATABASE_URL: e2eUrl, RENEGADE_BROWSER_GATE_JSON: '1' },
    stdio: 'inherit',
  })
  // The digest prints on success and failure alike. On failure it is the
  // only surviving record of the per-test errors and the uxi12 per-page
  // axe reports, because CI uploads no test-results artifacts.
  printFailureDigest()
  if (journeyResult.status !== 0) {
    throw new Error(`Browser journeys failed (${journeyResult.status ?? 'signal'}).`)
  }
  console.log('Browser journeys passed.')
}

if (process.argv[1]?.endsWith('verify-browser.ts')) {
  verifyBrowser().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
