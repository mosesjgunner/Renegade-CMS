import { expect, test, type Page } from '@playwright/test'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import config from '@payload-config'
import { getPayload } from 'payload'

import { ensureBootstrap } from '@/modules/operations/installation'
import { loadConfig } from '@/modules/core/config'

// V1-UX-00 — full-product experience baseline measurement harness.
//
// MEASUREMENT ONLY. This spec records the baseline for the V1-UX-01
// program's entry lane (UX-00): per-surface axe results (WCAG 2.x A/AA +
// 2.1/2.2 AA tag sets, the uxi12 method), document structure, reflow,
// keyboard focus samples, and screenshots at mobile / tablet / desktop
// widths. It asserts nothing about product quality beyond "the page
// rendered and the measurement was recorded" — verdicts live in
// docs/v1/ux/evidence/UX-00/, not in this file. Human usability testing
// is NOT RUN by this harness and is never inferred from it.
//
// Vehicle: the RC4-07/RC4-14 method — dev server (E2E_WEB_SERVER_COMMAND)
// against the gate-prepared browser database (fresh migrations + fixture
// seed). Dev-mode artifacts (e.g. the Next.js dev-overlay portal in tab
// walks) are named in the recorded data, as in RC4-14.

const AXE_SOURCE = readFileSync(
  path.resolve(process.cwd(), 'node_modules/axe-core/axe.min.js'),
  'utf8',
)

const OUT_DIR = path.resolve(process.cwd(), 'docs/v1/ux/evidence/UX-00/raw/measurements')
const SHOT_DIR = path.join(OUT_DIR, 'shots')
mkdirSync(SHOT_DIR, { recursive: true })

// Unauthenticated surface set: every public or auth-adjacent page route
// that renders without a session, plus member/staff routes whose
// unauthenticated behavior (redirect / gate) is itself baseline data.
const PUBLIC_PAGES = [
  '/',
  '/articles',
  '/videos',
  '/events',
  '/store',
  '/donate',
  '/cart',
  '/checkout',
  '/login',
  '/member-auth',
  '/setup',
  '/guided-setup',
  '/search',
  '/forums',
  '/podcasts',
  '/members',
  '/community',
  '/browse',
  '/calendar',
  '/market',
  '/subscribe',
  '/unsubscribe',
  '/rooms',
  '/enroll',
  '/connections',
  '/network',
  '/messages',
  '/notifications',
  '/moderation',
  '/preferences',
  '/social-studio',
  '/graphics-studio',
  '/studio',
  '/pos',
] as const

// Representative surfaces photographed at all three widths.
const SHOT_PAGES = [
  '/',
  '/articles',
  '/store',
  '/cart',
  '/donate',
  '/events',
  '/forums',
  '/search',
  '/calendar',
  '/login',
  '/member-auth',
  '/setup',
] as const

const VIEWPORTS = [
  { name: 'mobile', width: 360, height: 740 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1280, height: 800 },
] as const

// Owner-authenticated surfaces measured after the enrollment test.
const AUTH_PAGES = [
  '/admin',
  '/studio',
  '/graphics-studio',
  '/social-studio',
  '/moderation',
  '/messages',
  '/notifications',
  '/preferences',
  '/members/settings',
  '/calendar',
  '/admin/calendar',
  '/admin/operations',
  '/admin/audience',
  '/admin/commerce',
  '/admin/ai',
  '/admin/catalog',
  '/admin/email-composer',
  '/admin/social',
  '/admin/workflow',
  '/admin/migration',
] as const

type AxeSummary = {
  violations: Array<{
    id: string
    impact: string | null
    help: string
    nodes: number
    sample: string
  }>
  incomplete: Array<{ id: string; nodes: number }>
  passes: number
}

type PageReport = {
  path: string
  auth: 'public' | 'owner'
  finalUrl: string
  status: number
  title: string
  h1Count: number
  hasMain: boolean
  lang: string | null
  axe: AxeSummary | { error: string }
  reflow: Record<string, { scrollWidth: number; clientWidth: number; overflow: boolean }>
  focusIndicatorMissing: number
  tabStopsSampled: number
}

function slugify(route: string) {
  return route === '/' ? 'home' : route.replace(/^\//, '').replace(/\//g, '_')
}

function writePart(name: string, data: unknown) {
  mkdirSync(OUT_DIR, { recursive: true })
  writeFileSync(path.join(OUT_DIR, name), JSON.stringify(data, null, 2))
}

async function runAxe(page: Page): Promise<AxeSummary> {
  await page.addScriptTag({ content: AXE_SOURCE })
  return page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: {
          run: (
            context: Document,
            options: { runOnly: { type: string; values: string[] } },
          ) => Promise<{
            violations: Array<{
              id: string
              impact: string | null
              help: string
              nodes: Array<{ target: string[] }>
            }>
            incomplete: Array<{ id: string; nodes: Array<unknown> }>
            passes: Array<unknown>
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
    return {
      violations: results.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.length,
        sample: v.nodes[0]?.target?.join(' ') ?? '',
      })),
      incomplete: results.incomplete.map((i) => ({ id: i.id, nodes: i.nodes.length })),
      passes: results.passes.length,
    }
  })
}

async function measurePage(
  page: Page,
  route: string,
  auth: 'public' | 'owner',
): Promise<PageReport> {
  const response = await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 180_000 })
  await page.waitForTimeout(750)
  const structure = await page.evaluate(() => ({
    title: document.title,
    h1Count: document.querySelectorAll('h1').length,
    hasMain: Boolean(document.querySelector('main')),
    lang: document.documentElement.getAttribute('lang'),
  }))
  let axe: PageReport['axe']
  try {
    axe = await runAxe(page)
  } catch (error) {
    axe = { error: error instanceof Error ? error.message : String(error) }
  }
  const reflow: PageReport['reflow'] = {}
  for (const width of [640, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await page.waitForTimeout(250)
    reflow[String(width)] = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    }))
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  // Keyboard sample: walk the first 15 Tab stops, record missing visible
  // focus indicators (computed outline/box-shadow heuristic, as uxi12).
  let focusIndicatorMissing = 0
  let tabStopsSampled = 0
  await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    el?.blur?.()
  })
  for (let i = 0; i < 15; i++) {
    await page.keyboard.press('Tab')
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      if (!el || el === document.body) return null
      const style = window.getComputedStyle(el)
      const hasIndicator =
        (style.outlineStyle !== 'none' && style.outlineWidth !== '0px') ||
        style.boxShadow !== 'none'
      return { tag: el.tagName, hasIndicator }
    })
    if (!stop) break
    tabStopsSampled++
    if (!stop.hasIndicator) focusIndicatorMissing++
  }
  return {
    path: route,
    auth,
    finalUrl: page.url(),
    status: response?.status() ?? 0,
    ...structure,
    axe,
    reflow,
    focusIndicatorMissing,
    tabStopsSampled,
  }
}

test.describe('V1-UX-00 baseline', () => {
  test.describe.configure({ mode: 'serial' })

  for (const route of PUBLIC_PAGES) {
    test(`public surface ${route}`, async ({ page }) => {
      test.setTimeout(180_000)
      const report = await measurePage(page, route, 'public')
      writePart(`page-${slugify(route)}.json`, report)
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 240_000 }).catch(() => null)
      await page.waitForTimeout(500)
      await page.screenshot({
        path: path.join(SHOT_DIR, `${slugify(route)}-desktop.png`),
      })
    })
  }

  test('representative screenshots at mobile/tablet/desktop', async ({ page }) => {
    test.setTimeout(600_000)
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      for (const route of SHOT_PAGES) {
        await page
          .goto(route, { waitUntil: 'domcontentloaded', timeout: 240_000 })
          .catch(() => null)
        await page.waitForTimeout(500)
        await page.screenshot({
          path: path.join(SHOT_DIR, `${slugify(route)}-${viewport.name}.png`),
        })
      }
    }
  })

  test('owner enrollment, then authenticated surfaces', async ({ page, context }) => {
    test.setTimeout(600_000)
    // Reset the install gate and mint a fresh bootstrap token (the
    // first-run-setup.spec.ts pattern).
    const payload = await getPayload({ config })
    const settings = await payload.findGlobal({
      slug: 'site-settings',
      depth: 0,
      overrideAccess: true,
    })
    const original = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
    const otherOrigins = Object.fromEntries(
      Object.entries(original).filter(([, value]) => {
        try {
          return new URL(value).hostname !== 'localhost'
        } catch {
          return true
        }
      }),
    )
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: otherOrigins },
      overrideAccess: true,
    })
    await payload.db.pool.query('DELETE FROM installation_state')
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warnings.push(String(args[0] ?? ''))
    }
    let token = ''
    try {
      const status = await ensureBootstrap(payload, loadConfig())
      expect(status.state).toBe('incomplete')
      const claimToken = status.claimUrl?.split('#claim=')[1]
      token = claimToken
        ? decodeURIComponent(claimToken)
        : (warnings
            .map((line) => line.match(/setup token \(expires[^)]*\): ([A-Za-z0-9_-]+)/)?.[1] ?? '')
            .find(Boolean) ?? '')
    } finally {
      console.warn = originalWarn
    }
    expect(token).toHaveLength(43)

    const client = await context.newCDPSession(page)
    await client.send('WebAuthn.enable')
    await client.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    })

    const slug = `ux00-${randomUUID().slice(0, 8)}`
    await page.goto('/setup', { waitUntil: 'domcontentloaded', timeout: 240_000 })
    await expect(page.getByRole('heading', { name: 'Make this site yours.' })).toBeVisible({
      timeout: 30_000,
    })
    const continueButton = page.getByRole('button', { name: 'Continue' })
    await page.getByLabel('Bootstrap token').click()
    await page.getByLabel('Bootstrap token').fill(token)
    await page.getByLabel('Owner email').click()
    await page.getByLabel('Owner email').fill(`${slug}@owner.test`)
    await expect(continueButton).toBeEnabled({ timeout: 15_000 })
    await continueButton.click()
    await page.getByLabel('Site or publication name').fill('UX-00 Baseline Site')
    await page.getByLabel('Site slug').fill(slug)
    await page.getByLabel('Primary URL').fill('http://localhost:3110')
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.getByRole('button', { name: 'Enroll passkey & create site' }).click()
    await expect(page.getByRole('heading', { name: 'Your site is ready to shape.' })).toBeVisible({
      timeout: 180_000,
    })

    const reports: PageReport[] = []
    for (const route of AUTH_PAGES) {
      const report = await measurePage(page, route, 'owner')
      reports.push(report)
      writePart(`auth-${slugify(route)}.json`, report)
    }
    writePart('auth-summary.json', reports)
    for (const viewport of [
      { name: 'desktop', width: 1280, height: 800 },
      { name: 'mobile', width: 360, height: 740 },
    ] as const) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      for (const route of ['/admin', '/studio', '/admin/operations']) {
        await page
          .goto(route, { waitUntil: 'domcontentloaded', timeout: 240_000 })
          .catch(() => null)
        await page.waitForTimeout(500)
        await page.screenshot({
          path: path.join(SHOT_DIR, `auth-${slugify(route)}-${viewport.name}.png`),
        })
      }
    }
  })
})
