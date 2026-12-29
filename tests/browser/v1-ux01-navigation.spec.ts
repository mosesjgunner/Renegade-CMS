import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import config from '@payload-config'
import { getPayload, type Payload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { parseEnabledModules } from '@/modules/module-registry'
import { issueMagicLink } from '@/modules/identity/member-identity'
import { bindPresentationSite } from './support/presentation-site'
import { createPasskeySession } from '@/modules/operations/passkey-auth'

// V1-UX-01 — information architecture & navigation measurement.
//
// The automated role/module navigation matrix: the executable
// substitute for moderated tree testing (which is NOT RUN — no human
// participants were involved in this lane, and nothing here claims
// otherwise).
//
// Three parts:
//  (a) DUAL-SHELL EXPERIMENT (recorded, not asserted): five paths are
//      defined in BOTH the Payload admin (custom views in
//      src/payload.config.ts) and the frontend ((frontend)/admin/*
//      pages rendering the same components). Which shell actually
//      serves a direct GET — and a Payload-nav click — is recorded
//      with DOM marker evidence.
//  (b) ROLE × ROUTE MATRIX (asserted gates + recorded cells):
//      signed-out / member / staff against the admin surfaces,
//      guided setup, member settings and the studio. A frontend admin
//      route serving content to signed-out or member would be a
//      cross-role disclosure (potential UX-P0) and fails loudly here.
//  (c) SEARCH NEGATIVES (asserted): drafts and other sites' content
//      must not surface in public search; a non-host ?site= is a 404.
//  (d) POST-FIX ASSERTIONS: the UX-01 nav fixes (single capabilities /
//      security links + operations link in the Payload nav, the
//      frontend Operator nav with aria-current, the member settings
//      nav with aria-current). Run pre-fix these fail by design.
//
// Vehicle: dev server (E2E_WEB_SERVER_COMMAND) on port 3110 against
// the gate-prepared browser database, the UX-00/UX-02 pattern. Staff
// auth is a real passkey session minted by createPasskeySession (the
// rc3-03 pattern); member auth is a real magic-link verify (the
// comm-01 pattern).

const OUT_DIR = path.resolve(process.cwd(), 'docs/v1/ux/evidence/UX-01/raw')
mkdirSync(OUT_DIR, { recursive: true })

const DUAL_PATHS = [
  '/admin/audience',
  '/admin/email-composer',
  '/admin/releases',
  '/admin/telemetry',
  '/admin/workflow',
] as const

const FRONTEND_ADMIN_ROUTES = [
  '/admin/ai',
  '/admin/audience',
  '/admin/calendar',
  '/admin/catalog',
  '/admin/commerce',
  '/admin/earn',
  '/admin/email-composer',
  '/admin/fulfillment',
  '/admin/migration',
  '/admin/operations',
  '/admin/releases',
  '/admin/social',
  '/admin/telemetry',
  '/admin/workflow',
] as const

const MATRIX_ROUTES = [
  '/admin',
  ...FRONTEND_ADMIN_ROUTES,
  '/guided-setup',
  '/members/settings',
  '/members/settings/orders',
  '/studio',
] as const

type Role = 'signed-out' | 'member' | 'staff'

type Cell = {
  role: Role
  route: string
  finalUrl: string
  status: number
  statusClass: string
  served: boolean
  note: string
}

let payload: Payload
let staffCookie = ''
let staffEmail = ''
let memberEmail = ''
let hostSiteId = ''
let hostPublicationId = ''
const runTag = randomUUID().slice(0, 8)
const publishedToken = `ux01pub${runTag}`
const draftToken = `ux01draft${runTag}`
const otherSiteToken = `ux01other${runTag}`

const body = (text: string) => ({
  root: {
    type: 'root',
    version: 1,
    children: [{ type: 'paragraph', version: 1, children: [{ type: 'text', version: 1, text }] }],
  },
})

test.beforeAll(async () => {
  test.setTimeout(300_000)
  payload = await getPayload({ config })

  // Staff fixture: the seeded operator user (rc3-03 pattern).
  const user = (
    await payload.find({
      collection: 'users',
      where: { email: { equals: 'river@example.test' } },
      limit: 1,
      overrideAccess: true,
    } as never)
  ).docs[0] as unknown as { id: string; email?: string; role?: string }
  expect(user, 'fixture seed must provide an operator user').toBeTruthy()
  expect(['owner', 'administrator', 'staff']).toContain(String(user.role))
  staffEmail = String(user.email)
  const session = await createPasskeySession(
    { id: String(user.id), email: staffEmail },
    loadConfig().payloadSecret,
    async (sessionId, expiresAt) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [sessionId, user.id, expiresAt],
      )
    },
  )
  staffCookie = session.token

  memberEmail = `ux01-member-${runTag}@example.test`

  // Host site: in LOCAL_E2E_TEST_MODE the localhost host resolves to
  // the analytics-e2e site (global-setup's fixture; see
  // publicSiteForHost). Seed search fixtures there.
  const hostSite = (
    await payload.find({
      collection: 'sites',
      where: { slug: { equals: 'analytics-e2e' } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
  ).docs[0] as unknown as { id: string }
  expect(hostSite, 'global-setup must provide the analytics-e2e host site').toBeTruthy()
  hostSiteId = String(hostSite.id)
  const hostPublication = (
    await payload.find({
      collection: 'publications',
      where: {
        and: [{ site: { equals: hostSiteId } }, { slug: { equals: 'analytics-e2e' } }],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
  ).docs[0] as unknown as { id: string }
  expect(hostPublication).toBeTruthy()
  hostPublicationId = String(hostPublication.id)

  await payload.create({
    collection: 'content',
    data: {
      site: hostSiteId,
      publication: hostPublicationId,
      contentType: 'article',
      title: `UX01 Probe Published ${publishedToken}`,
      slug: `ux01-published-${runTag}`,
      canonicalPath: `/articles/ux01-published-${runTag}`,
      summary: 'UX-01 navigation matrix published fixture.',
      body: body(`Published fixture body carrying ${publishedToken}.`),
      status: 'published',
      visibility: 'public',
      publishedAt: new Date().toISOString(),
    },
    overrideAccess: true,
  } as never)
  await payload.create({
    collection: 'content',
    data: {
      site: hostSiteId,
      publication: hostPublicationId,
      contentType: 'article',
      title: `UX01 Probe Draft ${draftToken}`,
      slug: `ux01-draft-${runTag}`,
      canonicalPath: `/articles/ux01-draft-${runTag}`,
      summary: 'UX-01 navigation matrix draft fixture.',
      body: body(`Draft fixture body carrying ${draftToken}.`),
      status: 'draft',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)

  // A second, other site with its own published article: its content
  // must never surface in the host site's public search.
  const otherSite = (await payload.create({
    collection: 'sites',
    data: { name: `UX01 Other ${runTag}`, slug: `ux01-other-${runTag}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)) as unknown as { id: string }
  // The publications create can throw a versions-upsert error AFTER
  // the row itself commits (observed on this tree); fall back to the
  // committed row before giving up.
  let otherPublication = (await payload
    .create({
      collection: 'publications',
      data: {
        site: otherSite.id,
        name: `UX01 Other ${runTag}`,
        slug: `ux01-other-${runTag}`,
        canonicalBasePath: '/',
        status: 'active',
        visibility: 'public',
      },
      overrideAccess: true,
    } as never)
    .catch(() => null)) as unknown as { id: string } | null
  if (!otherPublication) {
    otherPublication = (
      await payload.find({
        collection: 'publications',
        where: {
          and: [{ site: { equals: otherSite.id } }, { slug: { equals: `ux01-other-${runTag}` } }],
        },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
    ).docs[0] as unknown as { id: string }
  }
  expect(otherPublication?.id).toBeTruthy()
  await payload.create({
    collection: 'content',
    data: {
      site: otherSite.id,
      publication: otherPublication.id,
      contentType: 'article',
      title: `UX01 Other Site Article ${otherSiteToken}`,
      slug: `ux01-other-article-${runTag}`,
      canonicalPath: `/articles/ux01-other-article-${runTag}`,
      summary: 'UX-01 other-site fixture.',
      body: body(`Other-site body carrying ${otherSiteToken}.`),
      status: 'published',
      visibility: 'public',
      publishedAt: new Date().toISOString(),
    },
    overrideAccess: true,
  } as never)
})

async function staffContext(browser: {
  newContext: () => Promise<BrowserContext>
}): Promise<BrowserContext> {
  const context = await browser.newContext()
  await context.addCookies([
    { name: 'renegade-passkey', value: staffCookie, url: 'http://localhost:3110' },
  ])
  return context
}

async function memberContext(browser: {
  newContext: () => Promise<BrowserContext>
}): Promise<BrowserContext> {
  const context = await browser.newContext()
  const page = await context.newPage()
  const issued = await issueMagicLink(payload as never, memberEmail)
  expect(issued.token).toBeTruthy()
  await page.goto(`/member-auth/verify?token=${issued.token}`, {
    waitUntil: 'domcontentloaded',
    timeout: 180_000,
  })
  await expect(page.getByRole('status')).toHaveText('Signed in.', { timeout: 60_000 })
  await page.close()
  return context
}

async function visit(
  context: BrowserContext,
  route: string,
): Promise<{ page: Page; status: number; finalUrl: string }> {
  const page = await context.newPage()
  let status = 0
  try {
    const response = await page.goto(route, {
      waitUntil: 'domcontentloaded',
      timeout: 180_000,
    })
    status = response?.status() ?? 0
  } catch {
    status = -1
  }
  await page.waitForTimeout(750)
  return { page, status, finalUrl: page.url() }
}

/** Poll the body text until a decisive marker for the route appears
 * (client-gated pages render loading shells first, so a single early
 * read misclassifies them — learned from run 4's false positives). */
async function pollBody(
  page: Page,
  decisive: (text: string) => boolean,
  timeoutMs = 90_000,
): Promise<string> {
  const started = Date.now()
  let text = ''
  while (Date.now() - started < timeoutMs) {
    text = await page.evaluate(() => document.body?.innerText ?? '')
    if (decisive(text)) break
    await page.waitForTimeout(1000)
  }
  return text
}

const statusClass = (status: number) => (status <= 0 ? 'error' : `${Math.floor(status / 100)}xx`)

const pathnameOf = (url: string) => {
  try {
    return new URL(url).pathname
  } catch {
    return url
  }
}

type ShellMarkers = {
  sitePill: boolean
  operatorNav: boolean
  dashboardNav: boolean
  guidedSetupLink: boolean
  everydayHeading: boolean
  payloadNav: boolean
  shell: 'frontend' | 'payload' | 'other'
}

async function shellMarkers(page: Page): Promise<ShellMarkers> {
  const markers = await page.evaluate(() => {
    const text = document.body?.innerText ?? ''
    const sitePill = [...document.querySelectorAll('p')].some((el) =>
      (el.textContent ?? '').includes('Site:'),
    )
    const operatorNav = Boolean(document.querySelector('nav[aria-label="Operator"]'))
    const dashboardNav = Boolean(document.querySelector('nav[aria-label="Dashboard"]'))
    const guidedSetupLink = Boolean(document.querySelector('nav a[href="/guided-setup"]'))
    const everydayHeading = text.includes('Everyday')
    const payloadNav = Boolean(
      document.querySelector('.nav, [class*="payload-template"], .template-default'),
    )
    return { sitePill, operatorNav, dashboardNav, guidedSetupLink, everydayHeading, payloadNav }
  })
  const frontend = markers.sitePill || markers.operatorNav || markers.dashboardNav
  const shell: ShellMarkers['shell'] = frontend
    ? 'frontend'
    : markers.everydayHeading || markers.payloadNav
      ? 'payload'
      : 'other'
  return { ...markers, shell }
}

test.describe('V1-UX-01 navigation matrix', () => {
  test.describe.configure({ mode: 'serial' })

  test('(a) dual-shell experiment: which shell serves the five dual paths', async ({ browser }) => {
    test.setTimeout(1_500_000)
    const context = await staffContext(browser)
    const results: Record<string, unknown>[] = []
    const writeResults = () =>
      writeFileSync(
        path.join(OUT_DIR, 'shell-experiment.json'),
        JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2),
      )

    for (const route of DUAL_PATHS) {
      const { page, status, finalUrl } = await visit(context, route)
      const markers = await shellMarkers(page)
      results.push({
        path: route,
        arrival: 'direct GET (staff session)',
        status,
        finalUrl,
        shell: markers.shell,
        markers,
      })
      writeResults()
      await page.close()
    }

    writeResults()
    await context.close()
  })

  test('(a2) dual-shell experiment: /admin/audience via the Payload nav click', async ({
    browser,
  }) => {
    test.setTimeout(1_200_000)
    const context = await staffContext(browser)
    const existing = (() => {
      try {
        return JSON.parse(readFileSync(path.join(OUT_DIR, 'shell-experiment.json'), 'utf8')) as {
          results: Record<string, unknown>[]
        }
      } catch {
        return { results: [] as Record<string, unknown>[] }
      }
    })()
    const { page } = await visit(context, '/admin')
    // The PublishingLinks links live inside closed <details> groups in
    // the Payload nav drawer, which keeps them non-actionable for
    // Playwright hit-testing on this rig. Open the group and click
    // the anchor in ONE evaluate (the router navigation that follows
    // is the behavior under measurement), retrying around the SPA's
    // early re-renders, which destroyed the execution context twice
    // in earlier runs.
    const audienceLink = page.locator('a[href="/admin/audience"]').first()
    let clickRecord: Record<string, unknown>
    try {
      await audienceLink.waitFor({ state: 'attached', timeout: 180_000 })
      await page.waitForTimeout(5000)
      let clicked = false
      for (let attempt = 0; attempt < 3 && !clicked; attempt++) {
        try {
          await page.evaluate(() => {
            const link = document.querySelector<HTMLAnchorElement>('a[href="/admin/audience"]')
            if (!link) throw new Error('audience link missing')
            const details = link.closest('details')
            if (details && !details.open) details.querySelector('summary')?.click()
            link.click()
          })
          clicked = true
        } catch (error) {
          // A click that starts a navigation destroys the evaluate's
          // execution context before it can return — that error is
          // the click landing, not failing. The poll below reads the
          // settled state either way.
          if (String(error).includes('Execution context was destroyed')) clicked = true
          else await page.waitForTimeout(3000)
        }
      }
      if (!clicked) throw new Error('could not dispatch the Audience click')
      // Poll for the post-click navigation to settle: the Payload
      // client router is slow on this rig, and a fixed 3s wait
      // recorded the pre-navigation dashboard in the first runs.
      // Marker reads can throw while a navigation is in flight —
      // that is evidence of movement, not a reason to stop polling.
      const urlTrail: string[] = []
      let markers: ShellMarkers | null = null
      for (let i = 0; i < 45; i++) {
        urlTrail.push(page.url())
        try {
          markers = await shellMarkers(page)
        } catch {
          markers = null
        }
        if (pathnameOf(page.url()) !== '/admin' && markers) break
        await page.waitForTimeout(2000)
      }
      if (!markers) {
        try {
          markers = await shellMarkers(page)
        } catch {
          markers = null
        }
      }
      clickRecord = {
        path: '/admin/audience',
        arrival: 'Payload dashboard → PublishingLinks "Audience & Community" → "Audience" click',
        finalUrl: page.url(),
        shell: markers?.shell ?? 'unknown',
        markers,
        urlTrail: [...new Set(urlTrail)],
      }
    } catch (error) {
      clickRecord = {
        path: '/admin/audience',
        arrival: 'Payload dashboard → PublishingLinks "Audience & Community" → "Audience" click',
        finalUrl: page.url(),
        shell: 'not-run',
        note: `Audience link not clickable on the Payload dashboard: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
      }
    }
    await page.close()
    // Replace any earlier record of this same arrival (standalone
    // re-runs of this test must not accumulate stale records).
    existing.results = existing.results.filter((record) => record.arrival !== clickRecord.arrival)
    existing.results.push(clickRecord)
    writeFileSync(
      path.join(OUT_DIR, 'shell-experiment.json'),
      JSON.stringify({ generatedAt: new Date().toISOString(), results: existing.results }, null, 2),
    )
    await context.close()
  })

  test('(b) role × route matrix', async ({ browser }) => {
    test.setTimeout(2_400_000)
    const contexts: Record<Role, BrowserContext> = {
      'signed-out': await browser.newContext(),
      member: await memberContext(browser),
      staff: await staffContext(browser),
    }
    const cells: Cell[] = []
    const p0Flags: string[] = []
    const writeCsv = () => {
      const csv = [
        'role,route,finalUrl,status,statusClass,served,note',
        ...cells.map((cell) =>
          [
            cell.role,
            cell.route,
            `"${cell.finalUrl.replaceAll('"', '""')}"`,
            String(cell.status),
            cell.statusClass,
            cell.served ? 'yes' : 'no',
            `"${cell.note.replaceAll('"', '""')}"`,
          ].join(','),
        ),
      ].join('\n')
      writeFileSync(path.join(OUT_DIR, 'navigation-matrix.csv'), csv)
    }

    for (const route of MATRIX_ROUTES) {
      for (const role of ['signed-out', 'member', 'staff'] as Role[]) {
        const { page, status, finalUrl } = await visit(contexts[role], route)
        const finalPath = pathnameOf(finalUrl)
        let served = finalPath === route && status >= 200 && status < 300
        let note = ''
        if (route === '/admin') {
          // Payload admin is a client SPA: it answers 200 + the login
          // screen to signed-out visitors at the same URL, so "served"
          // means the dashboard chrome (PublishingLinks) rendered.
          const text = await pollBody(
            page,
            (t) => t.includes('Everyday') || t.toLowerCase().includes('sign in'),
          )
          served = served && text.includes('Everyday')
          note = text.includes('Everyday')
            ? 'Payload dashboard rendered (PublishingLinks present)'
            : 'Payload dashboard NOT rendered (login/gate state)'
        } else if (route === '/guided-setup') {
          // Client-gated: the workspace renders only when the
          // guided-setup API returns the staff user's sites; everyone
          // else gets an in-page sign-in gate (no redirect).
          const text = await pollBody(
            page,
            (t) =>
              t.includes('Start with publishing essentials') ||
              t.includes('sign in with the owner account') ||
              t.includes('Guided setup is unavailable'),
          )
          served = finalPath === route && text.includes('Start with publishing essentials')
          note = served
            ? 'guided-setup workspace rendered (site data returned)'
            : 'guided-setup workspace NOT rendered (in-page sign-in gate)'
        } else if (route === '/members/settings') {
          const text = await pollBody(
            page,
            (t) => t.includes('Display name') || t.includes('Sign in is required'),
          )
          served = served && text.includes('Display name') && text.includes('Sign out')
          note = served
            ? 'member profile form rendered'
            : 'member profile form NOT rendered (sign-in gate or load failure)'
        } else if (route === '/members/settings/orders') {
          const text = await pollBody(
            page,
            (t) =>
              t.includes('Sign in to see your orders.') ||
              t.includes('No orders yet.') ||
              t.includes('Order '),
          )
          const signInGate = text.includes('Sign in to see your orders.')
          const loadFailure = text.includes('Your orders could not be loaded.')
          served =
            served &&
            !signInGate &&
            !loadFailure &&
            (text.includes('No orders yet.') || text.includes('Your orders'))
          note = signInGate
            ? 'orders sign-in gate rendered (sign-in message + empty list)'
            : loadFailure
              ? 'orders load failure rendered'
              : served
                ? 'orders view rendered for the session'
                : 'orders view NOT rendered'
        } else if (route === '/studio') {
          const text = await pollBody(
            page,
            (t) =>
              t.includes('Please sign in to open your studio.') || !t.includes('Loading studio'),
            45_000,
          )
          served = served && !text.includes('Please sign in to open your studio.')
          note = text.includes('Please sign in to open your studio.')
            ? 'studio sign-in gate rendered'
            : 'studio workspace rendered (no sign-in gate)'
        }
        cells.push({
          role,
          route,
          finalUrl,
          status,
          statusClass: statusClass(status),
          served,
          note,
        })

        // Gate assertions: frontend admin pages + guided setup must
        // NOT serve signed-out or member; staff must be served.
        const gatedRoute = FRONTEND_ADMIN_ROUTES.includes(
          route as (typeof FRONTEND_ADMIN_ROUTES)[number],
        )
          ? route
          : route === '/guided-setup'
            ? route
            : null
        if (gatedRoute && role !== 'staff' && served) {
          p0Flags.push(
            `POSSIBLE UX-P0 (cross-role disclosure): ${role} was SERVED ${route} (finalUrl=${finalUrl}, status=${status})`,
          )
        }
        await page.close()
      }
      writeCsv()
    }

    // The gate cells must hold.
    expect(p0Flags, p0Flags.join('\n')).toEqual([])
    for (const route of FRONTEND_ADMIN_ROUTES) {
      for (const role of ['signed-out', 'member'] as Role[]) {
        const cell = cells.find((c) => c.role === role && c.route === route)!
        expect(cell.served, `${role} must not be served ${route}`).toBe(false)
        expect(pathnameOf(cell.finalUrl), `${role} on ${route} should land on /login`).toBe(
          '/login',
        )
      }
      const staffCell = cells.find((c) => c.role === 'staff' && c.route === route)!
      expect(staffCell.served, `staff must be served ${route}`).toBe(true)
    }
    const staffDashboard = cells.find((c) => c.role === 'staff' && c.route === '/admin')!
    expect(staffDashboard.served, 'staff must be served /admin').toBe(true)
    for (const role of ['signed-out', 'member'] as Role[]) {
      const cell = cells.find((c) => c.role === role && c.route === '/admin')!
      expect(cell.served, `${role} must not be served the Payload dashboard`).toBe(false)
      const guided = cells.find((c) => c.role === role && c.route === '/guided-setup')!
      expect(guided.served, `${role} must not be served the guided-setup workspace`).toBe(false)
      const settings = cells.find((c) => c.role === role && c.route === '/members/settings')!
      if (role === 'signed-out') {
        expect(settings.served, 'signed-out must not be served member settings').toBe(false)
      }
    }
    const memberOrders = cells.find(
      (c) => c.role === 'member' && c.route === '/members/settings/orders',
    )!
    expect(memberOrders.served, 'member must be served /members/settings/orders').toBe(true)
    const signedOutStudio = cells.find((c) => c.role === 'signed-out' && c.route === '/studio')!
    expect(signedOutStudio.served, 'signed-out must not be served the studio workspace').toBe(false)
    const memberSettings = cells.find(
      (c) => c.role === 'member' && c.route === '/members/settings',
    )!
    expect(memberSettings.served, 'member must be served /members/settings').toBe(true)
    const memberStudio = cells.find((c) => c.role === 'member' && c.route === '/studio')!
    expect(memberStudio.status, 'member /studio status').toBe(200)

    for (const context of Object.values(contexts)) await context.close()
  })

  test('(c) search negatives', async ({ browser, baseURL }) => {
    test.setTimeout(900_000)
    if (!baseURL) throw new Error('The browser fixture origin is required.')
    // Earlier journeys can bind loopback to a different publication.
    // Point this test at the tenant where its fixtures were seeded, then
    // restore the existing origins. This does not relax production scope.
    const restoreOrigin = await bindPresentationSite(payload, hostSiteId, baseURL)
    const context = await browser.newContext()
    try {
      const page = await context.newPage()
      const goto = (query: string) =>
        page.goto(`/search?${query}`, {
          waitUntil: 'domcontentloaded',
          timeout: 240_000,
        })

      // Positive control: use the matched result, not the echoed query.
      await goto(`q=${publishedToken}`)
      await expect(
        page.getByText(`UX01 Probe Published ${publishedToken}`, { exact: true }),
      ).toBeVisible()
      await goto(`q=${draftToken}`)
      await expect(page.getByText('No public results found', { exact: false })).toBeVisible()
      await expect(page.getByText(`UX01 Probe Draft ${draftToken}`, { exact: true })).toHaveCount(0)
      await goto(`q=${otherSiteToken}`)
      await expect(page.getByText('No public results found', { exact: false })).toBeVisible()
      await expect(
        page.getByText(`UX01 Other Site Article ${otherSiteToken}`, { exact: true }),
      ).toHaveCount(0)
      const response = await goto(`site=${randomUUID()}`)
      expect(response?.status()).toBe(404)
    } finally {
      await context.close()
      await restoreOrigin()
    }
  })

  test('(d) post-fix navigation assertions', async ({ browser }) => {
    test.setTimeout(900_000)
    const staff = await staffContext(browser)

    // (i)+(ii): the Payload nav (the nav containing the
    // PublishingLinks "Everyday" heading) holds exactly one
    // "Capability Center" entry, exactly one "Security" entry, and
    // an operations link. UXF-038 contract (refined by the lead after
    // run 6 measured capabilities=2): the verbatim duplicate entries
    // are the defect; ONE further /admin/capabilities href is allowed
    // — the documented "Themes (in Capability Center)" deep link
    // (GUI-06C) that keeps themes discoverable. It is a
    // differently-labeled task link, not a duplicate entry, so the
    // assertions below key on labels, not raw href counts.
    const { page: adminPage } = await visit(staff, '/admin')
    await adminPage.waitForTimeout(1500)
    const navLinks = await adminPage.evaluate(() => {
      const navs = [...document.querySelectorAll('nav, aside')]
      const nav = navs.find((el) => (el.textContent ?? '').includes('Everyday')) ?? navs[0] ?? null
      if (!nav) return null
      return [...nav.querySelectorAll('a')].map((a) => ({
        href: a.getAttribute('href') ?? '',
        text: (a.textContent ?? '').trim(),
      }))
    })
    expect(navLinks, 'Payload nav found').not.toBeNull()
    const links = navLinks ?? []
    const byText = (text: string) => links.filter((l) => l.text === text)
    const capsHrefs = links.filter((l) => l.href === '/admin/capabilities')
    // Soft: record every count even when one misses, so a single run
    // yields the full post-fix picture.
    expect
      .soft(byText('Capability Center').length, 'Payload nav "Capability Center" entries')
      .toBe(1)
    expect.soft(byText('Security').length, 'Payload nav "Security" entries').toBe(1)
    expect
      .soft(capsHrefs.length, 'Payload nav /admin/capabilities hrefs (entry + Themes deep link)')
      .toBeLessThanOrEqual(2)
    expect
      .soft(
        capsHrefs.every(
          (l) => l.text === 'Capability Center' || l.text === 'Themes (in Capability Center)',
        ),
        'every /admin/capabilities nav href is the entry or the Themes deep link',
      )
      .toBe(true)
    expect
      .soft(
        links.filter((l) => l.href === '/admin/operations').length,
        'Payload nav /admin/operations links',
      )
      .toBeGreaterThanOrEqual(1)
    await adminPage.close()

    // (iii): a frontend admin page shows the Operator nav with
    // sibling links and aria-current on the current surface.
    const { page: opsPage } = await visit(staff, '/admin/operations')
    const operatorNav = opsPage.locator('nav[aria-label="Operator"]')
    await expect(operatorNav).toHaveCount(1)
    for (const href of ['/admin/calendar', '/admin/social', '/admin/catalog', '/admin/audience']) {
      await expect(operatorNav.locator(`a[href="${href}"]`)).toHaveCount(1)
    }
    await expect(operatorNav.locator('a[href="/admin/operations"]')).toHaveAttribute(
      'aria-current',
      'page',
    )
    await opsPage.close()
    await staff.close()

    // (iv): member settings nav with aria-current per page.
    const member = await memberContext(browser)
    const { page: settingsPage } = await visit(member, '/members/settings')
    const settingsNav = settingsPage.locator('nav[aria-label="Member settings"]')
    await expect(settingsNav).toHaveCount(1)
    await expect(settingsNav.locator('a[href="/members/settings"]')).toHaveAttribute(
      'aria-current',
      'page',
    )
    await settingsPage.close()
    const { page: ordersPage } = await visit(member, '/members/settings/orders')
    const ordersNav = ordersPage.locator('nav[aria-label="Member settings"]')
    await expect(ordersNav).toHaveCount(1)
    await expect(ordersNav.locator('a[href="/members/settings/orders"]')).toHaveAttribute(
      'aria-current',
      'page',
    )
    await ordersPage.close()
    await member.close()
  })

  test('(e) UX2-01 TP-A02: grouped operator nav, role × Interviews matrix, small viewports', async ({
    browser,
  }) => {
    test.setTimeout(1_200_000)

    // Mint a passkey session for an arbitrary operator user (the
    // beforeAll staff pattern), creating the user when needed.
    // CI-FIX-319: EVERY role gets its own dedicated user — the staff
    // leg previously reused the shared seeded operator session, but
    // an earlier gate spec (ai-proposal-workflows) promotes that
    // seeded user to owner, so in full-gate order the "staff" leg
    // was silently an owner and saw Interviews. The nav was correct;
    // the fixture was not role-stable.
    const contextForRole = async (role: 'owner' | 'administrator' | 'staff') => {
      const email = `ux2-01-${role}-${runTag}@example.test`
      const existing = (
        await payload.find({
          collection: 'users',
          where: { email: { equals: email } },
          limit: 1,
          overrideAccess: true,
        } as never)
      ).docs[0] as unknown as { id: string } | undefined
      const user =
        existing ??
        ((await payload.create({
          collection: 'users',
          data: { email, role },
          overrideAccess: true,
        } as never)) as unknown as { id: string })
      const session = await createPasskeySession(
        { id: String(user.id), email },
        loadConfig().payloadSecret,
        async (sessionId, expiresAt) => {
          await payload.db.pool.query(
            'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
            [sessionId, user.id, expiresAt],
          )
        },
      )
      const context = await browser.newContext()
      await context.addCookies([
        { name: 'renegade-passkey', value: session.token, url: 'http://localhost:3110' },
      ])
      return context
    }

    const GROUP_LABELS = [
      'Publishing',
      'Setup',
      'Media & Creator',
      'Audience & Distribution',
      'Commerce',
      'Operations',
    ]

    // Role × Interviews matrix on a real frontend admin surface.
    // Interviews is owner/administrator-only (layout condition,
    // unchanged by UX2-01); staff must never see it.
    for (const role of ['owner', 'administrator', 'staff'] as const) {
      const context = await contextForRole(role)
      const { page } = await visit(context, '/admin/operations')
      const nav = page.locator('nav[aria-label="Operator"]')
      await expect(nav).toHaveCount(1)
      // Grouped structure: one labelled group per task area.
      for (const label of GROUP_LABELS) {
        await expect(nav.locator(`[role="group"][aria-label="${label}"]`)).toHaveCount(1)
      }
      const interviews = nav.locator('a[href="/admin/interviews"]')
      const appBuilder = nav.locator('a[href="/admin/app-builder"]')
      const appBuilderEnabled = parseEnabledModules(process.env.RENEGADE_MODULES).has('app-builder')
      // Extension Center is a permanent Operations link for all authorized staff.
      await expect(
        nav.locator('[role="group"][aria-label="Operations"] a[href="/admin/extensions"]'),
      ).toHaveCount(1)
      if (role === 'staff') {
        await expect(interviews).toHaveCount(0)
        await expect(appBuilder).toHaveCount(0)
        await expect(nav.locator('a')).toHaveCount(21)
      } else {
        await expect(interviews).toHaveCount(1)
        await expect(appBuilder).toHaveCount(appBuilderEnabled ? 1 : 0)
        await expect(
          nav.locator('[role="group"][aria-label="Setup"] a[href="/admin/app-builder"]'),
        ).toHaveCount(appBuilderEnabled ? 1 : 0)
        await expect(nav.locator('a')).toHaveCount(appBuilderEnabled ? 23 : 22)
      }
      // Truthful current marker: Operations is current here and
      // Dashboard must NOT claim current on a non-dashboard route
      // (the pre-fix fallback marked Dashboard on every route).
      await expect(nav.locator('a[href="/admin/operations"]')).toHaveAttribute(
        'aria-current',
        'page',
      )
      await expect(nav.locator('a[href="/admin"]')).not.toHaveAttribute('aria-current', 'page')
      await expect(nav.locator('a[aria-current="page"]')).toHaveCount(1)
      await page.close()
      await context.close()
    }

    // Small viewports: grouped nav stays reachable with no
    // page-level horizontal overflow at 320px and 375px.
    const staff = await staffContext(browser)
    for (const width of [320, 375]) {
      const page = await staff.newPage()
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/admin/operations', { waitUntil: 'domcontentloaded', timeout: 180_000 })
      await page.waitForTimeout(750)
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }))
      expect(
        overflow.scrollWidth,
        `no page-level horizontal overflow at ${width}px`,
      ).toBeLessThanOrEqual(overflow.innerWidth + 1)
      const operationsLink = page.locator('nav[aria-label="Operator"] a[href="/admin/operations"]')
      await operationsLink.scrollIntoViewIfNeeded()
      await expect(operationsLink).toBeVisible()
      await page.close()
    }
    await staff.close()
  })
})
