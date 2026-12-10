import { defineConfig, devices } from '@playwright/test'

/**
 * PERF-09 visual-regression harness — deliberately OUTSIDE the release
 * gate. The gate config (playwright.config.ts) has testDir
 * './tests/browser', so nothing in this directory runs in CI today.
 *
 * Run it explicitly on a host that can produce the production build:
 *   npm run build
 *   npx playwright test --config playwright.visual.config.ts --update-snapshots   # first run: baselines
 *   npx playwright test --config playwright.visual.config.ts                     # later runs: compare
 *
 * See tests/visual/README.md for the baseline procedure and the
 * criteria for promoting this harness into the gate.
 */
export default defineConfig({
  testDir: './tests/visual',
  globalSetup: './tests/browser/global-setup.ts',
  timeout: 60_000,
  workers: 1,
  expect: {
    toHaveScreenshot: {
      // Documented tolerance: sub-pixel anti-aliasing and font-raster
      // differences between hosts may move up to 1% of pixels; anything
      // structural (layout, color blocks, missing regions) exceeds it.
      maxDiffPixelRatio: 0.01,
      animations: 'disabled',
    },
  },
  use: {
    baseURL: 'http://localhost:3110',
    browserName: 'chromium',
    ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
  },
  webServer: {
    command: 'node .next/standalone/server.js',
    url: 'http://localhost:3110/health/ready',
    reuseExistingServer: false,
    timeout: 120_000,
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'tablet',
      use: { ...devices['Desktop Chrome'], viewport: { width: 768, height: 1024 } },
    },
    {
      name: 'mobile',
      use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 667 } },
    },
  ],
})
