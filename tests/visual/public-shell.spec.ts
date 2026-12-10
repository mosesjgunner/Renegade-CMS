import { expect, test } from '@playwright/test'

/**
 * PERF-09 visual regression — public shell.
 *
 * Captures the public surfaces whose styling this program owns (the
 * starter theme shell + [data-block] rendering) at the three editor
 * device widths the responsive system is built around (375 / 768 /
 * 1280, matching starter.css's .rg-visibility breakpoints). Data is
 * the browser gate's deterministic fixture set (same global setup),
 * so captures are reproducible across runs on the same build.
 *
 * STATUS: baselines are NOT committed yet — the first run on a
 * build-capable host generates them (see tests/visual/README.md).
 * Until then this spec is scaffolding, not evidence.
 */
const ROUTES: Array<{ path: string; name: string }> = [
  { path: '/', name: 'home' },
  { path: '/articles', name: 'article-index' },
  { path: '/search', name: 'search' },
]

for (const route of ROUTES) {
  test(`visual: ${route.name}`, async ({ page }) => {
    const response = await page.goto(route.path, { waitUntil: 'load' })
    expect(response?.status(), route.path).toBe(200)
    // Settle late-loading fonts/images before the capture; animations
    // are disabled by the config's screenshot defaults.
    await page.waitForLoadState('networkidle')
    await expect(page).toHaveScreenshot(`${route.name}.png`, { fullPage: true })
  })
}
