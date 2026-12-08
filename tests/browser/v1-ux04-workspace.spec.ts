import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'

test('staff workspace stays on the granted site and resumes a real saved draft', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000)
  const payload = await getPayload({ config })
  const tag = randomUUID().slice(0, 8)
  const firstName = `Workspace Alpha ${tag}`
  const foreignName = `Workspace Beta ${tag}`
  const email = `ux04-${tag}@example.test`
  const createSite = (name: string, slug: string) =>
    payload.create({
      collection: 'sites',
      data: { name, slug: `${slug}-${tag}`, lifecycle: 'active' },
      overrideAccess: true,
    } as never)
  const first = await createSite(firstName, 'ux04-alpha')
  const foreign = await createSite(foreignName, 'ux04-beta')
  const member = await payload.create({
    collection: 'members',
    data: { displayName: 'Workspace Writer', email, site: first.id, status: 'active' },
    overrideAccess: true,
  } as never)
  const staff = await payload.create({
    collection: 'users',
    data: { email, role: 'staff', member: member.id },
    overrideAccess: true,
    context: { skipEnrollmentToken: true, seeding: true },
  } as never)
  await payload.create({
    collection: 'member-site-roles',
    data: { member: member.id, site: first.id, role: 'contributor' },
    overrideAccess: true,
  } as never)
  async function seed(site: string, title: string, slug: string, owner?: string) {
    const pubs = await payload.find({
      collection: 'publications',
      where: { site: { equals: site } },
      limit: 1,
      overrideAccess: true,
    } as never)
    expect(pubs.docs[0], 'site provides its default publication').toBeTruthy()
    return payload.create({
      collection: 'content',
      data: {
        site,
        publication: pubs.docs[0].id,
        owner,
        contentType: 'article',
        title,
        slug: `ux04-${slug}-${tag}`,
        canonicalPath: `/articles/ux04-${slug}-${tag}`,
        status: 'draft',
        visibility: 'private',
      },
      overrideAccess: true,
    } as never)
  }
  const draft = await seed(String(first.id), `Alpha saved draft ${tag}`, 'alpha', String(member.id))
  await seed(String(foreign.id), `Beta private draft ${tag}`, 'beta')
  const session = await createPasskeySession(
    { id: String(staff.id), email },
    loadConfig().payloadSecret,
    async (id, expiry) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [id, staff.id, expiry],
      )
    },
  )
  await context.addCookies([
    { name: 'renegade-passkey', value: session.token, url: 'http://localhost:3110' },
    { name: 'renegade-active-site', value: String(foreign.id), url: 'http://localhost:3110' },
  ])
  await page.goto('/admin', { waitUntil: 'domcontentloaded', timeout: 180_000 })
  const dashboard = page
    .locator('main')
    .filter({ has: page.getByRole('heading', { name: 'Dashboard', exact: true }) })
  await expect(dashboard.getByText(`Workspace for ${firstName}`)).toBeVisible({ timeout: 30_000 })
  await expect(dashboard.getByRole('heading', { name: 'Needs attention' })).toBeVisible()
  await expect(dashboard.getByRole('heading', { name: 'Upcoming publishing' })).toBeVisible()
  await expect(dashboard.getByText(`Beta private draft ${tag}`)).toHaveCount(0)
  await expect(dashboard.getByText(foreignName)).toHaveCount(0)
  await expect(dashboard.getByText('Site setup progress')).toHaveCount(0)
  await expect(dashboard.getByRole('link', { name: /View public page:/ })).toHaveCount(0)
  const resume = dashboard.getByRole('link', {
    name: `Resume your last saved draft: Alpha saved draft ${tag}`,
  })
  await expect(resume).toHaveAttribute('href', `/admin/collections/content/${draft.id}`)
  await resume.click()
  await expect(page).toHaveURL(new RegExp(`/admin/collections/content/${draft.id}$`))
})
