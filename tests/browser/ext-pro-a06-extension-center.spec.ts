import { expect, request as apiRequest, test } from '@playwright/test'
import config from '@payload-config'
import { randomUUID } from 'node:crypto'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import {
  consumeMagicLink,
  currentMemberSession,
  issueMagicLink,
  MEMBER_SESSION_COOKIE,
} from '@/modules/identity/member-identity'
import { STAFF_SESSION_COOKIE_NAME } from '@/modules/identity/sign-in-return'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { bindPresentationSite } from './support/presentation-site'

/**
 * EXTENSION-PRO A06 — Extension Center browser acceptance.
 *
 * Three roles against the real standalone server:
 * - the global owner drives the full lifecycle by keyboard (search,
 *   recorded review, staged install, enable) and the state survives a
 *   page refresh, because it is persisted lifecycle state, not UI state;
 * - a site admin (site-scoped member role) can read the Center but the
 *   deployment buttons are disabled AND a direct API mutation with
 *   their own session is refused server-side with a reason and a
 *   recovery — hidden UI alone would prove nothing;
 * - an unauthenticated visitor never reaches the page (the admin shell
 *   redirects to /login), and a subscriber session is refused by the
 *   API.
 * A mobile viewport pass proves the Center stays usable on a phone.
 */

async function mintSession(
  payload: Awaited<ReturnType<typeof getPayload>>,
  user: { id: string | number; email?: string },
) {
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
  return session.token
}

test('A06 Extension Center: operator keyboard lifecycle, site-admin denial, unauthorized redirect, mobile', async ({
  page,
  context,
  baseURL: fixtureBaseURL,
}) => {
  const payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  const baseURL = process.env.A06_BASE_URL || fixtureBaseURL || 'http://localhost:3110'

  const site = (await payload.create({
    collection: 'sites',
    data: { name: `A06 ${suffix}`, slug: `a06-${suffix}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)) as unknown as { id: string }

  const restoreOrigin = await bindPresentationSite(payload, site.id, baseURL)
  try {
    const owner = (await payload.create({
      collection: 'users',
      data: { email: `a06-owner-${suffix}@renegade.test`, role: 'owner', isGlobalOwner: true },
      overrideAccess: true,
    } as never)) as unknown as { id: string; email?: string }

    const adminMember = (await payload.create({
      collection: 'members',
      data: {
        displayName: `A06 Admin ${suffix}`,
        email: `a06-admin-${suffix}@renegade.test`,
        status: 'active',
      },
      overrideAccess: true,
    } as never)) as unknown as { id: string }
    await payload.create({
      collection: 'member-site-roles',
      data: { member: adminMember.id, site: site.id, role: 'community-manager' },
      overrideAccess: true,
    } as never)
    const siteAdmin = (await payload.create({
      collection: 'users',
      data: {
        email: `a06-admin-${suffix}@renegade.test`,
        role: 'administrator',
        member: adminMember.id,
      },
      overrideAccess: true,
    } as never)) as unknown as { id: string; email?: string }

    // Subscribers are member identities, not a role on the operator users collection.
    const subscriberLink = await issueMagicLink(
      payload as never,
      `a06-subscriber-${suffix}@renegade.test`,
    )
    expect(subscriberLink.token).toBeTruthy()
    const subscriber = await consumeMagicLink(payload as never, subscriberLink.token!)
    expect(subscriber?.sessionToken).toBeTruthy()
    const subscriberToken = subscriber!.sessionToken
    expect(await currentMemberSession(payload as never, subscriberToken)).toMatchObject({
      memberId: subscriber!.memberId,
    })

    const ownerToken = await mintSession(payload, owner)
    const adminToken = await mintSession(payload, siteAdmin)

    // --- Unauthorized: no session at all → the shell sends us to /login.
    await page.goto(`${baseURL}/admin/extensions`)
    await expect(page).toHaveURL(/\/login/)

    // --- Unauthorized role: a subscriber session is refused by the API.
    const subscriberApi = await apiRequest.newContext({
      baseURL,
      extraHTTPHeaders: {
        Cookie: `${MEMBER_SESSION_COOKIE}=${subscriberToken}`,
        Origin: new URL(baseURL).origin,
      },
    })
    const subscriberList = await subscriberApi.post('/api/admin/integrations', {
      data: { action: 'center.list' },
    })
    expect(subscriberList.status()).toBe(403)

    // --- Operator: keyboard-first lifecycle.
    await context.addCookies([{ name: STAFF_SESSION_COOKIE_NAME, value: ownerToken, url: baseURL }])
    const catalogResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/admin/integrations') &&
        response.request().postDataJSON()?.action === 'center.list',
    )
    await page.goto(`${baseURL}/admin/extensions`)
    const catalog = await catalogResponse
    expect(catalog.status(), await catalog.text()).toBe(200)
    await expect(page.getByRole('heading', { name: 'Extension Center' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Native modules' })).toBeVisible()

    // Keyboard: focus the search by its label association, type, and the
    // catalog narrows to the email adapter card.
    await page.getByLabel('Search the Extension Center').focus()
    await page.keyboard.type('email.development')
    const extensionsSection = page.locator('section[aria-label="Extensions and packages"]')
    const emailCard = extensionsSection.locator('article', { hasText: 'email.development' })
    await expect(emailCard).toBeVisible()
    await expect(emailCard.getByText('not-reviewed', { exact: true })).toBeVisible()

    // Keyboard: Tab to the grant checkbox and toggle it with Space, then
    // activate the review button with Enter.
    const grantCheckbox = emailCard.getByRole('checkbox', { name: /connections\.manage/ })
    await grantCheckbox.focus()
    await page.keyboard.press('Space')
    await expect(grantCheckbox).toBeChecked()
    const reviewButton = emailCard.getByRole('button', { name: 'Save recorded review' })
    await reviewButton.focus()
    await page.keyboard.press('Enter')
    await expect(emailCard.getByText('granted', { exact: true })).toBeVisible()

    // Staged install, then enable — each click round-trips the server and
    // refetches, so the visible state is the persisted lifecycle state.
    await emailCard.getByRole('button', { name: 'Install (staged)' }).click()
    await expect(emailCard.getByText('installed', { exact: true })).toBeVisible()
    await emailCard.getByRole('button', { name: 'Enable' }).click()
    await expect(emailCard.getByText('enabled', { exact: true })).toBeVisible()
    await expect(grantCheckbox).toBeChecked()

    // State after refresh: a full reload shows the same enabled state and
    // the audit history the actions wrote.
    await page.reload()
    await page.getByLabel('Search the Extension Center').fill('email.development')
    const emailCardAfter = extensionsSection.locator('article', { hasText: 'email.development' })
    await expect(emailCardAfter.getByText('enabled', { exact: true })).toBeVisible()
    await emailCardAfter.getByText(/Audit history/).click()
    await expect(emailCardAfter.getByText(/extension\.enabled/)).toBeVisible()

    // Disable keeps data: the record and its configuration survive.
    await emailCardAfter.getByRole('button', { name: 'Disable (keeps data)' }).click()
    await expect(emailCardAfter.getByText('disabled', { exact: true })).toBeVisible()
    const records = await payload.find({
      collection: 'extension-records',
      where: { key: { equals: 'email.development' } },
      overrideAccess: true,
    } as never)
    expect(records.docs).toHaveLength(1)
    expect((records.docs[0] as unknown as { state: string }).state).toBe('disabled')

    // --- Mobile viewport: the Center stays reachable and searchable.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${baseURL}/admin/extensions`)
    await expect(page.getByRole('heading', { name: 'Extension Center' })).toBeVisible()
    await page.getByLabel('Search the Extension Center').fill('newsletter')
    await expect(page.getByText('requested:', { exact: false }).first()).toBeVisible()
    await page.setViewportSize({ width: 1280, height: 800 })

    // --- Site admin: read access, visible explanation, disabled actions,
    // and a server-side refusal with reason + recovery on a direct call.
    const adminContext = await page.context().browser()!.newContext()
    await adminContext.addCookies([
      { name: STAFF_SESSION_COOKIE_NAME, value: adminToken, url: baseURL },
    ])
    const adminPage = await adminContext.newPage()
    await adminPage.goto(`${baseURL}/admin/extensions`)
    await expect(adminPage.getByRole('heading', { name: 'Extension Center' })).toBeVisible()
    await expect(adminPage.getByText(/are operator-only/)).toBeVisible()
    await adminPage.getByLabel('Search the Extension Center').fill('email.development')
    const adminCard = adminPage
      .locator('section[aria-label="Extensions and packages"]')
      .locator('article', { hasText: 'email.development' })
    await expect(adminCard.getByRole('button', { name: 'Install (staged)' })).toBeDisabled()

    const adminApi = await apiRequest.newContext({
      baseURL,
      extraHTTPHeaders: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${adminToken}`,
        Origin: new URL(baseURL).origin,
      },
    })
    const denied = await adminApi.post('/api/admin/integrations', {
      data: { action: 'extensions.install', key: 'example.health-check' },
    })
    expect(denied.status()).toBe(403)
    const deniedBody = (await denied.json()) as { reason?: string; recovery?: string }
    expect(deniedBody.reason).toContain('deployment-scoped')
    expect(deniedBody.recovery).toContain('Ask the deployment operator (the global owner)')
    await adminApi.dispose()
    await subscriberApi.dispose()
    await adminContext.close()
  } finally {
    await restoreOrigin()
  }
})
