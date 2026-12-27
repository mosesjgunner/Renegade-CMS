import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { getPayload } from 'payload'
import config from '@payload-config'
import { bindPresentationSite } from './support/presentation-site'

// An opt-in, bounded developer harness, never a server-side crawl of owner URLs.
// The browser is anonymous and every external request is refused. A warm
// measurement means repeat navigation in the same browser context, with the
// same local server; Playwright routing disables HTTP cache in both legs.
// This is lab evidence, not field (CrUX) INP or accessibility certification.
const industries = [
  'local-services',
  'restaurant-cafe',
  'creator-portfolio',
  'professional-practice',
] as const
const axeSource = readFileSync('node_modules/axe-core/axe.min.js', 'utf8')

async function measurements(page: Page) {
  return page.evaluate(async () => {
    const state = (
      window as unknown as {
        diagnostic: {
          lcp: number | null
          cls: number
          current: number
          started: number
          previous: number
          shifts: unknown[]
        }
      }
    ).diagnostic
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
    const before = performance.now()
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
    return {
      lcpMs: state.lcp,
      cls: state.cls,
      shifts: state.shifts,
      navigationMs: nav?.loadEventEnd ?? null,
      ttfbMs: nav?.responseStart ?? null,
      twoFrameProxyMs: performance.now() - before,
      resources: resources.length,
      transferredBytes: resources.reduce((sum, resource) => sum + resource.transferSize, 0),
      scriptBytes: resources
        .filter(
          (resource) => resource.initiatorType === 'script' || /\.js(?:\?|$)/.test(resource.name),
        )
        .reduce((sum, resource) => sum + resource.transferSize, 0),
    }
  })
}

async function setupMetrics(page: Page) {
  await page.addInitScript(() => {
    const diagnostic = {
      lcp: null as number | null,
      cls: 0,
      current: 0,
      started: 0,
      previous: 0,
      shifts: [] as unknown[],
    }
    Object.assign(window, { diagnostic })
    if (PerformanceObserver.supportedEntryTypes.includes('largest-contentful-paint')) {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) diagnostic.lcp = entry.startTime
      }).observe({ type: 'largest-contentful-paint', buffered: true })
    }
    if (PerformanceObserver.supportedEntryTypes.includes('layout-shift')) {
      new PerformanceObserver((list) => {
        for (const raw of list.getEntries()) {
          const entry = raw as PerformanceEntry & {
            value: number
            hadRecentInput: boolean
            sources?: {
              node?: Element
              previousRect: DOMRectReadOnly
              currentRect: DOMRectReadOnly
            }[]
          }
          if (entry.hadRecentInput) continue
          if (diagnostic.shifts.length < 20)
            diagnostic.shifts.push({
              ts: entry.startTime,
              value: entry.value,
              sources: entry.sources?.map((source) => ({
                selector:
                  source.node?.tagName +
                  '#' +
                  source.node?.id +
                  ':' +
                  source.node?.getAttribute?.('data-block'),
                prev: [
                  source.previousRect.x,
                  source.previousRect.y,
                  source.previousRect.width,
                  source.previousRect.height,
                ],
                next: [
                  source.currentRect.x,
                  source.currentRect.y,
                  source.currentRect.width,
                  source.currentRect.height,
                ],
              })),
            })
          if (
            entry.startTime - diagnostic.previous > 1_000 ||
            entry.startTime - diagnostic.started > 5_000
          ) {
            diagnostic.started = entry.startTime
            diagnostic.current = 0
          }
          diagnostic.previous = entry.startTime
          diagnostic.current += entry.value
          diagnostic.cls = Math.max(diagnostic.cls, diagnostic.current)
        }
      }).observe({ type: 'layout-shift', buffered: true })
    }
  })
}

async function axeSummary(page: Page) {
  await page.addScriptTag({ content: axeSource })
  return page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: {
          run: (
            document: Document,
            options: { runOnly: { type: string; values: string[] } },
          ) => Promise<{
            violations: Array<{ id: string; impact: string | null; nodes: unknown[] }>
            incomplete: Array<{ id: string; nodes: unknown[] }>
          }>
        }
      }
    ).axe
    const { violations, incomplete } = await axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    })
    return {
      violations: violations.map(({ id, impact, nodes }) => ({ id, impact, count: nodes.length })),
      incomplete: incomplete.map(({ id, nodes }) => ({ id, count: nodes.length })),
    }
  })
}
for (const industry of industries) {
  test(`SP-12J local starter benchmark: ${industry}`, async ({ browser, baseURL }, info) => {
    test.skip(process.env.SP12J_BENCHMARK !== '1', 'Opt-in local diagnostic benchmark.')
    test.setTimeout(360_000)
    if (baseURL !== 'http://localhost:3110' || process.env.LOCAL_E2E_TEST_MODE !== 'true') {
      throw new Error('Requires the fixed loopback fixture rig.')
    }
    const payload = await getPayload({ config })
    const suffix = randomUUID().slice(0, 8)
    const site = await payload.create({
      collection: 'sites',
      data: {
        name: `Diagnostic ${industry} ${suffix}`,
        slug: `diagnostic-${industry}-${suffix}`,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: ['thumbs_up'],
      },
      overrideAccess: true,
    })
    const siteId = String(site.id)
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        `import config from './src/payload.config.ts';
       import { getPayload } from 'payload';
       import { installStarter } from './src/modules/starters/service.ts';
       if (process.env.LOCAL_E2E_TEST_MODE !== 'true') throw new Error('Local browser fixtures only');
       const payload = await getPayload({ config });
       try {
         const result = await installStarter(payload, { siteId: process.argv[1], starterId: process.argv[2] });
         if (!result.success || !result.verification?.verified) throw new Error('Starter install not verified');
       } finally { await payload.destroy(); } process.exit(0);`,
        siteId,
        industry,
      ],
      { stdio: 'inherit', timeout: 90_000 },
    )
    const restore = await bindPresentationSite(payload, siteId, baseURL)
    const cold = []
    const warm = []
    let accessibility: Awaited<ReturnType<typeof axeSummary>> | null = null
    let keyboard: { focused: boolean; visible: boolean } | null = null
    let overflow: boolean | null = null
    const externalOrigins = new Set<string>()
    try {
      for (let i = 0; i < 5; i++) {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          hasTouch: true,
          isMobile: true,
          reducedMotion: 'reduce',
          serviceWorkers: 'block',
        })
        await context.route('http**', async (route) => {
          const origin = new URL(route.request().url()).origin
          if (origin === baseURL) await route.continue()
          else {
            externalOrigins.add(origin)
            await route.abort()
          }
        })
        try {
          const page = await context.newPage()
          await setupMetrics(page)
          expect((await page.goto(baseURL, { waitUntil: 'load', timeout: 90_000 }))?.status()).toBe(
            200,
          )
          await expect(page.locator('main')).toBeVisible()
          await page.waitForTimeout(600)
          cold.push(await measurements(page))
          expect((await page.reload({ waitUntil: 'load', timeout: 90_000 }))?.status()).toBe(200)
          await page.waitForTimeout(600)
          warm.push(await measurements(page))
          if (i === 4) {
            const hero = page.locator('[data-block="Hero"] img').first()
            await expect(hero).toBeVisible()
            const dimensions = await hero.evaluate((element: HTMLImageElement) => ({
              width: Number(element.getAttribute('width')),
              height: Number(element.getAttribute('height')),
              naturalWidth: element.naturalWidth,
              naturalHeight: element.naturalHeight,
            }))
            expect(dimensions.naturalWidth).toBeGreaterThan(0)
            expect(dimensions.naturalHeight).toBeGreaterThan(0)
            expect(dimensions.width / dimensions.height).toBeCloseTo(
              dimensions.naturalWidth / dimensions.naturalHeight,
              4,
            )
            accessibility = await axeSummary(page)
            overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
            await page.keyboard.press('Tab')
            keyboard = await page.evaluate(() => ({
              focused: !!document.activeElement && document.activeElement !== document.body,
              visible: document.activeElement?.matches(':focus-visible') ?? false,
            }))
            await page.screenshot({ path: info.outputPath('mobile.png') })
          }
        } finally {
          await context.close()
        }
      }
      // Native mobile navigation must stay closed on initial paint and still
      // expose its real links when JavaScript is disabled.
      if (industry === 'local-services') {
        const noScript = await browser.newContext({
          viewport: { width: 390, height: 844 },
          javaScriptEnabled: false,
          serviceWorkers: 'block',
        })
        try {
          await noScript.route('http**', async (route) => {
            const origin = new URL(route.request().url()).origin
            if (origin === baseURL) await route.continue()
            else {
              externalOrigins.add(origin)
              await route.abort()
            }
          })
          const page = await noScript.newPage()
          expect((await page.goto(baseURL, { waitUntil: 'load' }))?.status()).toBe(200)
          const menu = page.locator('.rg-nav-mobile').first()
          await expect(menu.locator('.rg-nav-panel')).not.toBeVisible()
          await menu.locator('summary').press('Enter')
          await expect(menu.locator('.rg-nav-panel a').first()).toBeVisible()
        } finally {
          await noScript.close()
        }
      }
      // Lighthouse is optional dev tooling, pinned in the reproduction guide, never
      // installed on production servers. Run only against the same local synthetic
      // site. A dead proxy plus the loopback allowlist prevents network egress.
      let lighthouse: Record<string, number | null> | null = null
      const lighthouseBin = process.env.SP12J_LIGHTHOUSE_BIN
      if (lighthouseBin) {
        const version = execFileSync(lighthouseBin, ['--version'], {
          encoding: 'utf8',
          timeout: 15_000,
        }).trim()
        expect(version).toBe('13.9.1')
        const output = info.outputPath('lighthouse.json')
        execFileSync(
          lighthouseBin,
          [
            baseURL,
            '--quiet',
            '--output=json',
            `--output-path=${output}`,
            '--only-categories=performance,accessibility',
            '--chrome-flags=--headless --no-sandbox --disable-dev-shm-usage --disable-background-networking --proxy-server=http://127.0.0.1:1 --proxy-bypass-list=localhost',
            '--blocked-url-patterns=https://*',
            '--throttling-method=simulate',
          ],
          { stdio: 'inherit', timeout: 120_000 },
        )
        const result = JSON.parse(readFileSync(output, 'utf8')) as {
          runtimeError?: { message: string }
          categories: Record<string, { score: number | null }>
          audits: Record<
            string,
            { numericValue?: number; details?: { items?: Array<{ url?: string }> } }
          >
        }
        expect(result.runtimeError).toBeUndefined()
        const network = result.audits['network-requests']?.details?.items ?? []
        for (const row of network) {
          if (row.url && !row.url.startsWith('data:') && !row.url.startsWith('blob:')) {
            expect(new URL(row.url).origin).toBe(baseURL)
          }
        }
        lighthouse = {
          performance: result.categories.performance.score,
          accessibility: result.categories.accessibility.score,
          lcpMs: result.audits['largest-contentful-paint']?.numericValue ?? null,
          cls: result.audits['cumulative-layout-shift']?.numericValue ?? null,
          totalBlockingTimeMs: result.audits['total-blocking-time']?.numericValue ?? null,
        }
      }
      const report = {
        industry,
        viewport: [390, 844],
        network: 'local loopback; HTTP cache disabled by request routing',
        cold,
        warm,
        accessibility,
        keyboard,
        overflow,
        lighthouse,
        blockedExternalOrigins: [...externalOrigins],
      }
      writeFileSync(info.outputPath('diagnostics.json'), JSON.stringify(report, null, 2))
      // Report actual metrics before failing a budget, so regressions are actionable.
      console.log(JSON.stringify(report))
      expect(externalOrigins.size).toBe(0)
      expect(overflow).toBe(false)
      for (const observation of [...cold, ...warm]) expect(observation.cls).toBeLessThanOrEqual(0.1)
      if (lighthouse?.cls !== null && lighthouse?.cls !== undefined)
        expect(lighthouse.cls).toBeLessThanOrEqual(0.1)
      expect(keyboard?.focused).toBe(true)
      expect(
        accessibility?.violations.filter((finding) =>
          ['serious', 'critical'].includes(finding.impact ?? ''),
        ),
      ).toEqual([])
    } finally {
      await restore()
    }
  })
}
