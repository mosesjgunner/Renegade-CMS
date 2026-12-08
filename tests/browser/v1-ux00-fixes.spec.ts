import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'

// V1-UX-00 — regression coverage for the fixes landed inside the UX-00
// delivery (owner directive Dec 7 2026: fix what can be fixed soundly,
// keep the finding + before/after evidence in the backlog). Each test
// names the finding it guards. "Before" evidence is the UX-00 baseline
// measurement in docs/v1/ux/evidence/UX-00/raw/measurements/; this spec
// is the "after" proof and the standing regression guard.
//
// Vehicle: same dev-server + gate-prepared browser database method as
// the baseline harness (RC4-07/RC4-14 pattern).

const AXE_SOURCE = readFileSync(
  path.resolve(process.cwd(), 'node_modules/axe-core/axe.min.js'),
  'utf8',
)

async function axeViolations(page: Page, ids: string[]) {
  await page.addScriptTag({ content: AXE_SOURCE })
  return page.evaluate(async (wanted) => {
    const axe = (
      window as unknown as {
        axe: {
          run: (
            context: Document,
            options: { runOnly: { type: string; values: string[] } },
          ) => Promise<{
            violations: Array<{
              id: string
              nodes: Array<{ target: unknown; failureSummary?: string }>
            }>
          }>
        }
      }
    ).axe
    const results = await axe.run(document, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
      },
    })
    return results.violations
      .filter((v) => wanted.includes(v.id))
      .map((v) => ({
        id: v.id,
        nodes: v.nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
      }))
  }, ids)
}

// UXF-027 — 13 surfaces rendered with no document <title> (WCAG 2.4.2).
const TITLED_PAGES = [
  '/browse',
  '/calendar',
  '/checkout',
  '/graphics-studio',
  '/guided-setup',
  '/network',
  '/rooms',
  '/social-studio',
  '/studio',
  '/subscribe',
  '/unsubscribe',
  '/subscribe/preferences',
] as const

test.describe('V1-UX-00 fix regression', () => {
  test.describe.configure({ mode: 'serial' })

  for (const route of TITLED_PAGES) {
    test(`UXF-027 document title present on ${route}`, async ({ page }) => {
      test.setTimeout(300_000)
      await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 240_000 })
      await page.waitForTimeout(500)
      const title = await page.title()
      expect(title.trim().length, `${route} must render a document title`).toBeGreaterThan(0)
      const violations = await axeViolations(page, ['document-title'])
      expect(violations).toEqual([])
    })
  }

  test('UXF-027 document title present on the 404 page', async ({ page }) => {
    test.setTimeout(300_000)
    await page.goto('/podcasts', { waitUntil: 'domcontentloaded', timeout: 240_000 })
    await expect(
      page.getByRole('heading', { name: 'This published page was not found.' }),
    ).toBeVisible()
    await expect(page).toHaveTitle('Page not found')
  })

  test('UXF-028 guided-setup exposes exactly one h1', async ({ page }) => {
    test.setTimeout(300_000)
    await page.goto('/guided-setup', { waitUntil: 'domcontentloaded', timeout: 240_000 })
    await page.waitForTimeout(500)
    expect(await page.locator('h1').count()).toBe(1)
  })

  // UXF-029 — muted stone-500 text failed color-contrast on the measured
  // surfaces; the measured instances were darkened one shade.
  for (const route of ['/community', '/messages', '/notifications', '/search']) {
    test(`UXF-029 no color-contrast violations on ${route}`, async ({ page }) => {
      test.setTimeout(300_000)
      await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 240_000 })
      if (route === '/community') {
        await expect(page.getByRole('heading', { name: 'Community', exact: true })).toBeVisible()
        // Audit the rendered feed, not the loading placeholder.
        await expect(
          page.getByTestId('feed-empty').or(page.getByTestId('community-feed')),
        ).toBeVisible({ timeout: 30_000 })
      } else {
        await page.waitForTimeout(500)
      }
      const violations = await axeViolations(page, ['color-contrast'])
      expect(violations).toEqual([])
    })
  }

  test('UXF-030 social-studio schedule input has an accessible label', async ({ page }) => {
    test.setTimeout(300_000)
    await page.goto('/social-studio', { waitUntil: 'domcontentloaded', timeout: 240_000 })
    await page.waitForTimeout(500)
    const violations = await axeViolations(page, ['label'])
    expect(violations).toEqual([])
  })

  test('UXF-031 community page does not overflow horizontally at 320px', async ({ page }) => {
    test.setTimeout(300_000)
    await page.goto('/community', { waitUntil: 'domcontentloaded', timeout: 240_000 })
    await page.setViewportSize({ width: 320, height: 800 })
    await page.waitForTimeout(500)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    )
    expect(overflow).toBe(false)
  })
})
