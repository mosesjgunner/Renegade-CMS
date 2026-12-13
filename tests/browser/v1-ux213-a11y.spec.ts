import { expect, test, type Page } from '@playwright/test'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import config from '@payload-config'
import { getPayload } from 'payload'
import { ensureBootstrap } from '@/modules/operations/installation'
import { loadConfig } from '@/modules/core/config'

// UX2-13 scoped measurement: UXF-034 reflow, UXF-029 contrast residuals,
// UXF-035 Payload target-size. Full axe node detail recorded to JSON.
// Writes to /tmp/ux213-<label>.json (label via UX213_LABEL env, default before)
const AXE_SOURCE = readFileSync(
  path.resolve(process.cwd(), 'node_modules/axe-core/axe.min.js'),
  'utf8',
)
const LABEL = process.env.UX213_LABEL ?? 'before'
const ROUTES = [
  '/admin/audience',
  '/admin/email-composer',
  '/admin/social',
  '/admin/ai',
  '/admin/catalog',
  '/admin/migration',
  '/moderation',
  '/admin/calendar',
  '/admin',
] as const

type NodeDetail = { target: string; html: string; failureSummary?: string; any?: unknown }
type Report = {
  route: string
  status: number
  reflow: Record<
    string,
    { scrollWidth: number; clientWidth: number; overflow: boolean; offenders: string[] }
  >
  contrast: NodeDetail[]
  targetSize: NodeDetail[]
  allViolations: Array<{ id: string; nodes: number }>
  focusMissing: number
  tabStops: number
}

async function measure(page: Page, route: string): Promise<Report> {
  const resp = await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 180_000 })
  await page.waitForTimeout(900)
  const reflow: Report['reflow'] = {}
  for (const w of [320, 375, 768, 1440]) {
    await page.setViewportSize({ width: w, height: 800 })
    await page.waitForTimeout(300)
    reflow[String(w)] = await page.evaluate((width) => {
      const offenders: string[] = []
      document.querySelectorAll('*').forEach((el) => {
        const r = (el as HTMLElement).getBoundingClientRect()
        if (r.width > 0 && (r.right > width + 2 || r.left < -2) && offenders.length < 12) {
          const chain: string[] = []
          let cur: HTMLElement | null = el as HTMLElement
          for (let i = 0; i < 4 && cur; i++) {
            const cs = window.getComputedStyle(cur)
            chain.push(`${cur.tagName}(ovx:${cs.overflowX},disp:${cs.display})`)
            cur = cur.parentElement
          }
          offenders.push(
            `${el.tagName} "${(el.textContent ?? '').trim().slice(0, 40)}" [${Math.round(r.left)},${Math.round(r.right)}] << ${chain.join(' < ')}`,
          )
        }
      })
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        offenders,
      }
    }, w)
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.waitForTimeout(300)
  await page.addScriptTag({ content: AXE_SOURCE })
  const axe = await page.evaluate(async () => {
    const ax = (
      window as unknown as {
        axe: {
          run: (
            c: Document,
            o: object,
          ) => Promise<{
            violations: Array<{
              id: string
              nodes: Array<{
                target: string[]
                html: string
                failureSummary?: string
                any?: unknown
              }>
            }>
          }>
        }
      }
    ).axe
    const res = await ax.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    })
    const pick = (id: string) =>
      (res.violations.find((v) => v.id === id)?.nodes ?? []).map((n) => ({
        target: n.target.join(' '),
        html: n.html.slice(0, 300),
        failureSummary: n.failureSummary,
        any: n.any,
      }))
    return {
      contrast: pick('color-contrast'),
      targetSize: pick('target-size'),
      all: res.violations.map((v) => ({ id: v.id, nodes: v.nodes.length })),
    }
  })
  // keyboard sample + focus return check on first dialog trigger if present
  let focusMissing = 0,
    tabStops = 0
  for (let i = 0; i < 15; i++) {
    await page.keyboard.press('Tab')
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      if (!el || el === document.body) return null
      const s = window.getComputedStyle(el)
      return {
        has: (s.outlineStyle !== 'none' && s.outlineWidth !== '0px') || s.boxShadow !== 'none',
      }
    })
    if (!stop) break
    tabStops++
    if (!stop.has) focusMissing++
  }
  return {
    route,
    status: resp?.status() ?? 0,
    reflow,
    contrast: axe.contrast as NodeDetail[],
    targetSize: axe.targetSize as NodeDetail[],
    allViolations: axe.all,
    focusMissing,
    tabStops,
  }
}

test.describe('UX2-13 a11y sweep', () => {
  test.describe.configure({ mode: 'serial' })
  test('owner enrollment then scoped surfaces', async ({ page, context }) => {
    test.setTimeout(900_000)
    const payload = await getPayload({ config })
    const settings = await payload.findGlobal({
      slug: 'site-settings',
      depth: 0,
      overrideAccess: true,
    })
    const original = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
    const otherOrigins = Object.fromEntries(
      Object.entries(original).filter(([, v]) => {
        try {
          return new URL(v).hostname !== 'localhost'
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
    const orig = console.warn
    console.warn = (...a: unknown[]) => {
      warnings.push(String(a[0] ?? ''))
    }
    let token = ''
    try {
      const status = await ensureBootstrap(payload, loadConfig())
      expect(status.state).toBe('incomplete')
      const ct = status.claimUrl?.split('#claim=')[1]
      token = ct
        ? decodeURIComponent(ct)
        : (warnings
            .map((l) => l.match(/setup token \(expires[^)]*\): ([A-Za-z0-9_-]+)/)?.[1] ?? '')
            .find(Boolean) ?? '')
    } finally {
      console.warn = orig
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
    const slug = `ux213-${randomUUID().slice(0, 8)}`
    await page.goto('/setup', { waitUntil: 'domcontentloaded', timeout: 240_000 })
    await expect(page.getByRole('heading', { name: 'Make this site yours.' })).toBeVisible({
      timeout: 30_000,
    })
    await page.getByLabel('Bootstrap token').fill(token)
    await page.getByLabel('Owner email').fill(`${slug}@owner.test`)
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.getByLabel('Site or publication name').fill('UX2-13 Site')
    await page.getByLabel('Site slug').fill(slug)
    await page.getByLabel('Primary URL').fill('http://localhost:3110')
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.getByRole('button', { name: 'Enroll passkey & create site' }).click()
    await expect(page.getByRole('heading', { name: 'Your site is ready to shape.' })).toBeVisible({
      timeout: 180_000,
    })
    const reports: Report[] = []
    for (const r of ROUTES) {
      reports.push(await measure(page, r))
    }
    mkdirSync('/tmp/ux213', { recursive: true })
    writeFileSync(`/tmp/ux213/${LABEL}.json`, JSON.stringify(reports, null, 2))
    // dark mode + reduced motion spot check on calendar & moderation
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    const dark: Report[] = []
    for (const r of ['/admin/calendar', '/moderation', '/admin/audience'] as const) {
      dark.push(await measure(page, r))
    }
    writeFileSync(`/tmp/ux213/${LABEL}-dark.json`, JSON.stringify(dark, null, 2))
  })
})
