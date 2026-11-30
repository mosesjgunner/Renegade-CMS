import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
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
  runNpm('test:browser', { ...process.env, E2E_DATABASE_URL: e2eUrl }, 'Browser journeys')
  console.log('Browser journeys passed.')
}

if (process.argv[1]?.endsWith('verify-browser.ts')) {
  verifyBrowser().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
