import { defineConfig, devices } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

// A .env file is a local convenience, not a requirement: the canonical
// gate (RC4-03) injects the environment directly, and a clean clone
// has no .env. Fall back to the process environment alone.
const runtimeEnv = Object.fromEntries(
  (existsSync('.env') ? readFileSync('.env', 'utf8') : '')
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const separator = line.indexOf('=')
      return [line.slice(0, separator), line.slice(separator + 1)]
    }),
)
const e2eEnv = {
  ...runtimeEnv,
  // Allows destructive browser fixtures to run against a dedicated disposable database.
  DATABASE_URL: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? runtimeEnv.DATABASE_URL,
  // Use `localhost` (not the 127.0.0.1 literal) so browser WebAuthn accepts the
  // origin: an IP address is an invalid RP ID, but `localhost` is allowed. It
  // resolves to the same loopback address, so non-passkey specs are unaffected.
  APP_URL: 'http://localhost:3110',
  PORT: '3110',
  HOSTNAME: 'localhost',
  LOCAL_E2E_TEST_MODE: 'true',
  NEXT_PUBLIC_LOCAL_E2E_TEST_MODE: 'true',
  RENEGADE_MODULES: 'all',
  RENEGADE_ALLOW_UNSAFE_COLLECTION_COUNT: 'true',
  MEDIA_DIR: process.env.E2E_MEDIA_DIR ?? path.resolve('media'),
  EXTENSION_CREDENTIAL_KEY_BASE64URL: Buffer.alloc(32, 11).toString('base64url'),
  AI_CREDENTIAL_KEY_BASE64URL:
    process.env.AI_CREDENTIAL_KEY_BASE64URL ?? Buffer.alloc(32, 9).toString('base64url'),
}

Object.assign(process.env, e2eEnv)

// The standalone server under test is the production artifact and must
// run with a pristine environment. In particular it must NOT inherit
// the test runner's tsx loader (NODE_OPTIONS=--import=tsx, set by the
// test:browser script so Playwright's ESM loader resolves the app
// graph's extensionless package subpaths, e.g. next/link): tsx is not
// part of the standalone tree, and the flag would kill the server at
// startup with ERR_MODULE_NOT_FOUND.
const webServerEnv = { ...process.env, ...e2eEnv }
delete (webServerEnv as NodeJS.ProcessEnv).NODE_OPTIONS

export default defineConfig({
  testDir: './tests/browser',
  globalSetup: './tests/browser/global-setup.ts',
  timeout: 30_000,
  workers: 1,
  // The release gate (src/scripts/verify-browser.ts) sets
  // RENEGADE_BROWSER_GATE_JSON so it can print a per-failure digest from
  // the JSON report at the end of the stage — CI uploads no test-results
  // artifacts, so the stage log is the only surviving evidence channel.
  // Local runs without the flag keep the default reporter.
  reporter: process.env.RENEGADE_BROWSER_GATE_JSON
    ? [['list'], ['json', { outputFile: 'test-results/browser-gate-results.json' }]]
    : undefined,
  use: {
    baseURL: 'http://localhost:3110',
    browserName: 'chromium',
    ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
  },
  webServer: {
    command: process.env.E2E_WEB_SERVER_COMMAND ?? 'node .next/standalone/server.js',
    url: 'http://localhost:3110/health/ready',
    reuseExistingServer: false,
    timeout: 120_000,
    env: webServerEnv,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
