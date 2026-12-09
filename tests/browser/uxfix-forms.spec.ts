import { randomUUID } from 'node:crypto'

import { expect, test, type Browser, type Page } from '@playwright/test'
import config from '@payload-config'
import { getPayload, type Payload } from 'payload'

import { issueMagicLink } from '@/modules/identity/member-identity'

/**
 * UX-FIX forms/validation lane.
 *
 * (a) Messages: a double submit while a send is in flight makes only ONE
 *     request, the Send button is disabled in flight, and a successful
 *     send clears the composer.
 * (b) Messages: a network failure shows a visible error and preserves the
 *     typed body so the member can retry without retyping.
 * (d) Messages: a load response with invalid JSON surfaces a visible
 *     load-error state instead of an unhandled rejection / hung page.
 * (c) PublicForm: a per-field server rejection renders field-linked
 *     errors (aria-invalid + describedby), an alert summary, moves focus
 *     to the first errored field, and preserves entered values.
 */

async function bindSite(
  payload: Payload,
): Promise<{ siteId: string; restore: () => Promise<void> }> {
  const settings = await payload.findGlobal({
    slug: 'site-settings',
    depth: 0,
    overrideAccess: true,
  })
  const original = settings.canonicalOriginsBySite as Record<string, string> | undefined
  const sites = await payload.find({
    collection: 'sites',
    where: { lifecycle: { equals: 'active' } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  expect(sites.docs.length).toBeGreaterThan(0)
  const siteId = String((sites.docs[0] as { id: string }).id)
  // Drop every other localhost origin (any port): the host matcher treats
  // all localhost origins as this host, so a second one makes site
  // resolution ambiguous and the public site fails closed.
  const origins = Object.fromEntries(
    Object.entries(original ?? {}).filter(([, origin]) => {
      try {
        return !['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname)
      } catch {
        return true
      }
    }),
  )
  await payload.updateGlobal({
    slug: 'site-settings',
    data: { canonicalOriginsBySite: { ...origins, [siteId]: 'http://localhost:3110' } },
    overrideAccess: true,
  } as never)
  return {
    siteId,
    restore: async () => {
      await payload.updateGlobal({
        slug: 'site-settings',
        data: { canonicalOriginsBySite: original ?? {} },
        overrideAccess: true,
      } as never)
    },
  }
}

async function signIn(browser: Browser, payload: Payload, email: string): Promise<Page> {
  const context = await browser.newContext()
  const page = await context.newPage()
  const issued = await issueMagicLink(payload as never, email)
  expect(issued.token).toBeTruthy()
  await page.goto(`/member-auth/verify?token=${issued.token}`)
  // Generous timeout: a cold dev server compiles routes on first hit.
  await expect(page.getByRole('status')).toHaveText('Signed in.', { timeout: 90_000 })
  return page
}

async function memberIdOf(page: Page): Promise<string> {
  const me = await page.request.get('/api/member-auth/me')
  expect(me.ok()).toBe(true)
  return String(((await me.json()) as { memberId: string }).memberId)
}

/** A starts a direct conversation with B; B accepts the request. */
async function openConversation(sender: Page, recipient: Page, recipientId: string) {
  await sender.goto('/messages')
  await sender.getByRole('textbox', { name: /Recipients/ }).fill(recipientId, { timeout: 90_000 })
  await sender.getByRole('button', { name: 'Start conversation' }).click()
  await expect(sender.getByRole('status')).toHaveText('Conversation ready.', { timeout: 30_000 })

  await recipient.goto('/messages')
  const conversationButton = recipient.locator('section[aria-label="Conversations"] button').first()
  await expect(conversationButton).toBeVisible({ timeout: 30_000 })
  await conversationButton.click()
  await recipient.getByRole('button', { name: 'Accept', exact: true }).click()
  await expect(recipient.getByRole('status')).toHaveText('Message request accepted.', {
    timeout: 30_000,
  })

  await sender.goto('/messages')
  const senderConversation = sender.locator('section[aria-label="Conversations"] button').first()
  await expect(senderConversation).toBeVisible({ timeout: 30_000 })
  await senderConversation.click()
  await expect(sender.getByRole('textbox', { name: 'New message' })).toBeVisible({
    timeout: 30_000,
  })
}

test.describe('UX-FIX messages send path', () => {
  test('double submit collapses to one in-flight request; success clears the composer', async ({
    browser,
  }) => {
    test.setTimeout(300_000)
    const payload = await getPayload({ config })
    const marker = randomUUID().slice(0, 8)
    const { restore } = await bindSite(payload)
    try {
      const sender = await signIn(browser, payload, `uxfix-a-${marker}@example.test`)
      const recipient = await signIn(browser, payload, `uxfix-b-${marker}@example.test`)
      await openConversation(sender, recipient, await memberIdOf(recipient))

      const requests: Array<Record<string, unknown>> = []
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      await sender.route('**/api/community/messages', async (route) => {
        if (route.request().method() !== 'POST') return route.continue()
        requests.push(JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>)
        await gate
        return route.continue()
      })

      const composer = sender.getByRole('textbox', { name: 'New message' })
      await composer.fill(`Hello from UX-FIX ${marker}`)
      // CSS locator: the button's accessible name changes to 'Sending…'
      // while in flight, so a name-based locator would lose it mid-test.
      const sendButton = sender.locator('section[aria-label="Messages"] form button[type="submit"]')
      await sendButton.click()
      // Second submit attempt while the first is still in flight: the
      // button is disabled, and dispatching submit on the form directly
      // must be stopped by the in-flight guard.
      await expect(sendButton).toBeDisabled()
      await composer.evaluate((element) => {
        element
          .closest('form')
          ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await sender.waitForTimeout(1_000)
      expect(requests).toHaveLength(1)
      expect(typeof requests[0]?.idempotencyKey).toBe('string')

      release()
      await expect(sender.getByRole('status')).toHaveText('Message sent.', { timeout: 30_000 })
      await expect(composer).toHaveValue('')
      expect(requests).toHaveLength(1)
    } finally {
      await restore()
    }
  })

  test('network failure shows an error and preserves the typed body', async ({ browser }) => {
    test.setTimeout(300_000)
    const payload = await getPayload({ config })
    const marker = randomUUID().slice(0, 8)
    const { restore } = await bindSite(payload)
    try {
      const sender = await signIn(browser, payload, `uxfix-c-${marker}@example.test`)
      const recipient = await signIn(browser, payload, `uxfix-d-${marker}@example.test`)
      await openConversation(sender, recipient, await memberIdOf(recipient))

      await sender.route('**/api/community/messages', async (route) => {
        if (route.request().method() !== 'POST') return route.continue()
        return route.abort('failed')
      })

      const composer = sender.getByRole('textbox', { name: 'New message' })
      const bodyText = `Do not lose this ${marker}`
      await composer.fill(bodyText)
      await sender.getByRole('button', { name: 'Send message' }).click()
      await expect(sender.getByRole('status')).toHaveText(
        'Could not send message. Your message is still here — try again.',
        { timeout: 30_000 },
      )
      await expect(composer).toHaveValue(bodyText)
    } finally {
      await restore()
    }
  })

  test('invalid JSON on the messages load path shows a load error, no hang', async ({
    browser,
  }) => {
    test.setTimeout(300_000)
    const payload = await getPayload({ config })
    const marker = randomUUID().slice(0, 8)
    const { restore } = await bindSite(payload)
    try {
      const sender = await signIn(browser, payload, `uxfix-e-${marker}@example.test`)
      const recipient = await signIn(browser, payload, `uxfix-f-${marker}@example.test`)
      await openConversation(sender, recipient, await memberIdOf(recipient))

      await sender.route('**/api/community/messages**', async (route) => {
        if (route.request().method() !== 'GET') return route.continue()
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: 'this is not json{',
        })
      })

      await sender.reload()
      const conversationButton = sender
        .locator('section[aria-label="Conversations"] button')
        .first()
      await expect(conversationButton).toBeVisible({ timeout: 30_000 })
      await conversationButton.click()
      // Filtered: Next's route announcer is also role="alert" on every page.
      const loadAlert = sender.getByRole('alert').filter({ hasText: 'Could not load messages.' })
      await expect(loadAlert).toBeVisible({ timeout: 30_000 })
      // The page is still responsive (no hang): the composer area heading
      // for the selected conversation is rendered.
      await expect(sender.locator('section[aria-label="Messages"]')).toBeVisible()
    } finally {
      await restore()
    }
  })
})

test('UX-FIX PublicForm field-linked errors, alert summary and focus', async ({ page }) => {
  test.setTimeout(300_000)
  const payload = await getPayload({ config })
  const marker = randomUUID().slice(0, 8)
  const { siteId, restore } = await bindSite(payload)
  try {
    const schemaSnapshot = {
      version: 1,
      locale: 'en',
      consentText: 'I consent to receive occasional updates.',
      consentRevision: '2026.1',
      fields: [
        {
          key: 'email',
          type: 'email',
          label: 'Email Address',
          required: true,
          validation: { pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' },
        },
        { key: 'full_name', type: 'text', label: 'Full Name', required: false },
        { key: 'consent', type: 'checkbox', label: 'Consent', required: true },
      ],
    }
    const formDef = (await payload.create({
      collection: 'form-definitions',
      data: {
        site: siteId,
        name: `UX-FIX Signup ${marker}`,
        title: 'UX-FIX Signup',
        template: 'newsletter-signup',
        publicPath: `/forms/uxfix-${marker}`,
        visibility: 'public',
        settings: { allowedEmbedOrigins: ['http://localhost:3110'] },
        actions: [{ type: 'create-contact', emailField: 'email', nameField: 'full_name' }],
      },
      overrideAccess: true,
    } as never)) as unknown as { id: string }
    const formSchema = (await payload.create({
      collection: 'form-schemas',
      data: {
        site: siteId,
        form: formDef.id,
        version: 1,
        state: 'published',
        locale: 'en',
        consentText: schemaSnapshot.consentText,
        // loadPublicForm reads consentRevision from the schema document
        // itself (not the JSON snapshot) and refuses unversioned consent.
        consentRevision: schemaSnapshot.consentRevision,
        schema: schemaSnapshot,
      },
      overrideAccess: true,
    } as never)) as unknown as { id: string }
    await payload.update({
      collection: 'form-definitions',
      id: formDef.id,
      data: { activeSchema: formSchema.id },
      overrideAccess: true,
    } as never)

    await page.goto(`/forms/uxfix-${marker}`)
    const email = page.locator('#email')
    await expect(email).toBeVisible({ timeout: 90_000 })
    await email.fill('not-an-email')
    await page.locator('#full_name').fill('Preserved Name')
    await page.locator('#consent').check()
    await page.getByRole('button', { name: 'Submit' }).click()

    // Per-field error node, linked from the control.
    const fieldError = page.locator('#email-error')
    await expect(fieldError).toBeVisible({ timeout: 30_000 })
    await expect(email).toHaveAttribute('aria-invalid', 'true')
    await expect(email).toHaveAttribute('aria-describedby', /email-error/)
    // Alert summary above the submit button, linking to the field.
    // Filtered: Next's route announcer is also role="alert" on every page.
    const summary = page.getByRole('alert').filter({ hasText: 'Please fix the following:' })
    await expect(summary).toBeVisible()
    await expect(summary.locator('a[href="#email"]')).toBeVisible()
    // Focus moved to the first errored field; values preserved.
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('email')
    await expect(email).toHaveValue('not-an-email')
    await expect(page.locator('#full_name')).toHaveValue('Preserved Name')
  } finally {
    await restore()
  }
})
