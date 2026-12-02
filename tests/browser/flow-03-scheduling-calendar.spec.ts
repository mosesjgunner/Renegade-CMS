import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'

test.describe('FLOW-03 Calendar & Scheduling Browser Suite', () => {
  test('renders Calendar Center with Month/Week/Agenda views, filters, and reschedule modal', async ({
    page,
    context,
    baseURL: fixtureBaseURL,
  }) => {
    const payload = await getPayload({ config })
    // Pin the seeded staff user by email: an unsorted limit:1 pick is
    // suite-order dependent — earlier specs in the shared gate DB create
    // and re-role users, and a non-staff pick makes the operator layout
    // redirect /admin/calendar to /login before the page can render.
    const user = (
      await payload.find({
        collection: 'users',
        where: { email: { equals: 'river@example.test' } },
        limit: 1,
        overrideAccess: true,
      } as never)
    ).docs[0] as unknown as { id: string; email?: string; role?: string }
    expect(user).toBeTruthy()
    expect(['owner', 'administrator', 'staff']).toContain(String(user.role))

    const session = await createPasskeySession(
      { id: String(user.id), email: String(user.email) },
      loadConfig().payloadSecret,
      async (sessionId, expiresAt) => {
        await payload.db.pool.query(
          'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
          [sessionId, user.id, expiresAt],
        )
      },
    )
    const baseURL = process.env.FLOW03_BASE_URL || fixtureBaseURL || 'http://localhost:3110'
    await context.addCookies([{ name: 'renegade-passkey', value: session.token, url: baseURL }])

    // Fixture: a coordinated release scheduled on the seeded demo site.
    // The Calendar Center projects content releases by title through the
    // unified calendar readback, so the series this suite asserts is a
    // real scheduled release row. The active-site cookie pins the admin
    // surface to that site, the same resolution the operator layout uses.
    const siteDoc = (
      await payload.find({
        collection: 'sites',
        where: { slug: { equals: 'demo-publication' } },
        limit: 1,
        overrideAccess: true,
      } as never)
    ).docs[0] as unknown as { id: string } | undefined
    if (!siteDoc) throw new Error('FLOW-03 fixture requires the seeded demo-publication site.')
    const siteId = String(siteDoc.id)
    const existingRelease = await payload.find({
      collection: 'content-releases',
      where: {
        and: [
          { site: { equals: siteId } },
          { title: { equals: 'Release: Autumn Feature Series' } },
        ],
      },
      limit: 1,
      overrideAccess: true,
    } as never)
    if (!existingRelease.docs[0]) {
      await payload.create({
        collection: 'content-releases',
        data: {
          title: 'Release: Autumn Feature Series',
          site: siteId,
          status: 'scheduled',
          scheduledFor: new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString(),
          timeZone: 'America/Chicago',
        },
        overrideAccess: true,
      } as never)
    }
    await context.addCookies([{ name: 'renegade-active-site', value: siteId, url: baseURL }])

    // 1. Visit the Calendar Center admin page
    await page.goto(`${baseURL}/admin/calendar`)
    const privacyReject = page.getByRole('button', { name: 'Reject non-essential' })
    if (await privacyReject.isVisible({ timeout: 1000 }).catch(() => false)) {
      await privacyReject.click()
    }

    // 2. Header and Title check (cold gate SSR can exceed the default 5s
    // visibility window; the standard asserted is unchanged)
    await expect(page.getByRole('heading', { name: 'Calendar Center' })).toBeVisible({
      timeout: 20_000,
    })
    await expect(page.getByText('Renegade CMoS Workflow Pass FLOW-03')).toBeVisible({
      timeout: 20_000,
    })

    // 3. Switch to Agenda List View
    await page.getByRole('button', { name: 'List View' }).click()
    await expect(page.getByText('Scheduled Items Agenda')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText('Release: Autumn Feature Series')).toBeVisible({
      timeout: 20_000,
    })

    // 4. Test Accessible Reschedule Modal
    const rescheduleBtns = page.getByRole('button', { name: 'Reschedule' })
    await expect(rescheduleBtns.first()).toBeVisible({ timeout: 20_000 })
    await rescheduleBtns.first().click()

    await expect(page.getByRole('heading', { name: 'Reschedule Item' })).toBeVisible()
    await expect(page.getByText('New Local Date & Time')).toBeVisible()

    // Cancel modal
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('heading', { name: 'Reschedule Item' })).toHaveCount(0)

    // 5. Switch back to Month View
    await page.getByRole('button', { name: 'Month View' }).click()
    await expect(page.getByText('Sun')).toBeVisible()
    await expect(page.getByText('Mon', { exact: true })).toBeVisible()
  })

  test('calendar export API returns valid iCalendar (.ics) feed', async ({ request }) => {
    const res = await request.get('/api/calendar/export?format=ics')
    expect(res.status()).toBe(200)
    expect(res.headers()['content-type']).toContain('text/calendar')
    const body = await res.text()
    expect(body).toContain('BEGIN:VCALENDAR')
    expect(body).toContain('END:VCALENDAR')
  })
})
