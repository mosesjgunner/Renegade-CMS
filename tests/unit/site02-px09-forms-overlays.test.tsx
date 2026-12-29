/**
 * SITE-02 PX-09 — forms and overlays.
 *
 * The §8 PX-09 acceptance demonstrations as fixtures: the canonical
 * form block gains its client journey through the EmbeddedForm island
 * (JSON submit against the real endpoint contract, one idempotency key
 * per answer set, double-submit safe, honest delivery state, field
 * errors with focus and aria-invalid, 429/network honesty); the
 * conversion overlays arrive as the announcement bar (session
 * dismissal keyed by content) and the popup (native <dialog> opened by
 * the PX-06 runtime's open-overlay action, with session/once frequency
 * caps binding automatic opens only); and no secret material appears
 * in rendered output or request bodies. The real lead journey against
 * the database is proven by the PX-09 integration suite; browser
 * journeys are NOT RUN (no harness) per the RESULT. See
 * docs/v1/site/evidence/SITE-02-PX-09/RESULT.md.
 */
// @vitest-environment happy-dom
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AnnouncementBar } from '@/modules/presentation/AnnouncementBar'
import { EmbeddedForm } from '@/modules/presentation/EmbeddedForm'
import { installInteractionRuntime } from '@/modules/presentation/InteractionRuntime'
import { resolveTheme } from '@/modules/presentation/registry'
import { starterComponents } from '@/modules/presentation/themes/components'
import { renderLayout, type LayoutBlock, type PageLayout } from '@/modules/public/page-builder'
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const commonProps = {
  alignment: 'left',
  spacing: 'normal',
  width: 'standard',
  background: 'canvas',
  emphasis: 'normal',
}

const block = (
  component: string,
  props: Record<string, unknown> = {},
  id = 'b-1',
  extra: Partial<LayoutBlock> = {},
): LayoutBlock =>
  ({
    id,
    component,
    componentVersion: 1,
    props: { title: 'Sample heading', ...commonProps, variant: 'default', ...props },
    ...extra,
  }) as LayoutBlock

const layout = (blocks: LayoutBlock[]): PageLayout => ({
  version: 1,
  id: 'px09-layout',
  siteId: 'site-a',
  path: '/px09',
  status: 'draft',
  themeId: 'neutral-starter',
  surface: 'page',
  slot: 'main',
  blocks,
  unknownBlocks: [],
  revision: 1,
})

const renderBlocks = (blocks: LayoutBlock[]) =>
  renderToStaticMarkup(renderLayout(layout(blocks), 'all'))

function mountRuntime(blocks: LayoutBlock[]): HTMLElement {
  document.body.innerHTML = renderBlocks(blocks)
  installInteractionRuntime()
  return document.body
}

const byBlockId = (id: string): HTMLElement => {
  const element = document.querySelector(`[data-block-id="${id}"]`)
  if (!element) throw new Error(`no wrapper for ${id}`)
  return element as HTMLElement
}

const roots: Root[] = []
function mount(node: React.ReactNode): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(node))
  return container
}

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount())
  document.body.innerHTML = ''
  window.sessionStorage.clear()
  window.localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const FORM_DEFINITION = {
  id: 'form-1',
  title: 'Talk to sales',
  endpoint: '/api/forms/form-1',
  consentText: 'We reply by email and never share your details.',
  fields: [
    { key: 'name', type: 'text', label: 'Your name', required: true },
    { key: 'email', type: 'email', label: 'Email', required: true },
    { key: 'subscribe', type: 'checkbox', label: 'Send me updates' },
  ],
}

const renderFormBlock = (definition: Record<string, unknown> = FORM_DEFINITION) =>
  starterComponents['publisher.form'].render({
    title: 'Contact',
    ...commonProps,
    variant: 'default',
    formDefinition: definition,
  })

describe('PX-09 — registry: the two overlay components and the announcement slot', () => {
  it('registers announcement-bar and popup (92 total: the composed PX-07..09 tranche plus EXTENSION-PRO A07)', () => {
    // PX-09's two take the registry 80 -> 82; the composed tranche also
    // carries PX-07's five navigation surfaces and PX-08's four query
    // components, so the composed total is 91. EXTENSION-PRO A07
    // registers one further core component, `extension.contribution`
    // (the plugin-UI layout block), so the true registry total is 92.
    // (Count updated in EXTENSION-PRO A10 with this reason recorded.)
    expect(Object.keys(starterComponents)).toHaveLength(92)
    expect(starterComponents['publisher.announcement-bar'].label).toBe('Announcement bar')
    expect(starterComponents['publisher.popup'].label).toBe('Popup')
    const popupFields = starterComponents['publisher.popup'].fields
    expect(popupFields.children.type).toBe('slot')
    expect((popupFields.frequency as { options?: string[] }).options).toEqual([
      'session',
      'once',
      'always',
    ])
  })

  it('allows the announcement bar in every theme template announcement slot', () => {
    for (const theme of [resolveTheme('neutral-starter'), resolveTheme('editorial')]) {
      for (const template of Object.values(theme.templateRegistry)) {
        const slot = template.slots.announcement
        if (slot) expect(slot.allowedComponents).toContain('publisher.announcement-bar')
      }
    }
  })
})

describe('PX-09 — announcement bar', () => {
  it('renders the message and CTA server-side; dismissal is opt-out, not opt-in', () => {
    const html = renderToStaticMarkup(
      starterComponents['publisher.announcement-bar'].render({
        title: '',
        ...commonProps,
        variant: 'default',
        message: 'Spring sale — 20% off hosting',
        ctaLabel: 'See plans',
        link: { href: '/pricing', label: 'See plans' },
      }),
    )
    expect(html).toContain('Spring sale — 20% off hosting')
    expect(html).toContain('href="/pricing"')
    expect(html).toContain('rg-announcement-bar')
    expect(html).toContain('aria-label="Dismiss"')
  })

  it('renders a configuration state, not a blank bar, without a message', () => {
    const html = renderToStaticMarkup(
      starterComponents['publisher.announcement-bar'].render({
        title: '',
        ...commonProps,
        variant: 'default',
      }),
    )
    expect(html).toContain('data-announcement-configuration')
  })

  it('dismisses for the session, releases focus, and an edited message returns', () => {
    const container = mount(
      <AnnouncementBar storageKey="rg-announce:test1" closeLabel="Dismiss">
        <p>Hello</p>
      </AnnouncementBar>,
    )
    const button = container.querySelector('button[aria-label="Dismiss"]') as HTMLButtonElement
    expect(button).not.toBeNull()
    button.focus()
    expect(document.activeElement).toBe(button)
    act(() => button.click())
    expect(container.querySelector('.rg-announcement-bar')).toBeNull()
    expect(window.sessionStorage.getItem('rg-announce:test1')).toBe('1')
    expect(document.activeElement).toBe(document.body)
    // A fresh mount under the same key starts dismissed…
    const again = mount(
      <AnnouncementBar storageKey="rg-announce:test1" closeLabel="Dismiss">
        <p>Hello</p>
      </AnnouncementBar>,
    )
    expect(again.querySelector('.rg-announcement-bar')).toBeNull()
    // …and a different content key (an edited message) shows again.
    const edited = mount(
      <AnnouncementBar storageKey="rg-announce:test2" closeLabel="Dismiss">
        <p>Hello again</p>
      </AnnouncementBar>,
    )
    expect(edited.querySelector('.rg-announcement-bar')).not.toBeNull()
  })
})

describe('PX-09 — popup markup', () => {
  it('renders slot content inside a native dialog with the runtime close hook and cap data', () => {
    const html = renderBlocks([
      block(
        'publisher.popup',
        {
          title: 'Get the guide',
          presentation: 'modal',
          frequency: 'session',
          children: [block('publisher.rich-content', { body: 'Lead magnet body' }, 'pop-child')],
        },
        'popup-1',
      ),
    ])
    expect(html).toContain('data-component="publisher.popup"')
    expect(html).toContain('<dialog')
    expect(html).toContain('data-frequency="session"')
    expect(html).toMatch(/data-frequency-key="[a-z0-9]+"/)
    expect(html).toContain('data-overlay-close')
    expect(html).toContain('aria-label="Get the guide"')
    expect(html).toContain('Lead magnet body')
  })

  it('emits no cap data when frequency is always', () => {
    const html = renderBlocks([
      block('publisher.popup', { title: 'Hi', frequency: 'always' }, 'popup-1'),
    ])
    expect(html).not.toContain('data-frequency')
  })
})

describe('PX-09 — popup through the PX-06 runtime', () => {
  const popupLayout = (frequency: string, trigger: string) => [
    block('publisher.hero', { title: 'Hero' }, 'hero-1', {
      interactions: [{ trigger: trigger as never, action: 'open-overlay', target: 'popup-1' }],
    }),
    block(
      'publisher.popup',
      {
        title: 'Get the guide',
        frequency,
        children: [block('publisher.rich-content', { body: 'Popup body' }, 'pop-child')],
      },
      'popup-1',
    ),
  ]

  it('opens on click: overlay class, dialog opens, focus lands inside; Esc returns focus', () => {
    mountRuntime(popupLayout('session', 'click'))
    const source = byBlockId('hero-1')
    const target = byBlockId('popup-1')
    const dialog = target.querySelector('dialog') as HTMLDialogElement
    source.focus()
    source.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(target.classList.contains('rg-overlay-open')).toBe(true)
    if (typeof dialog.showModal === 'function') expect(dialog.open).toBe(true)
    expect(target.contains(document.activeElement)).toBe(true)
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    expect(target.classList.contains('rg-overlay-open')).toBe(false)
    expect(document.activeElement).toBe(source)
  })

  it('closes through the data-overlay-close button', () => {
    mountRuntime(popupLayout('session', 'click'))
    const source = byBlockId('hero-1')
    const target = byBlockId('popup-1')
    source.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(target.classList.contains('rg-overlay-open')).toBe(true)
    const close = target.querySelector('[data-overlay-close]') as HTMLButtonElement
    close.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(target.classList.contains('rg-overlay-open')).toBe(false)
  })

  it('caps automatic opens per session; a dismissed popup never auto-reopens; clicks always open', () => {
    // First page view: the load trigger opens the popup and records the cap.
    mountRuntime(popupLayout('session', 'load'))
    const firstTarget = byBlockId('popup-1')
    expect(firstTarget.classList.contains('rg-overlay-open')).toBe(true)
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    expect(firstTarget.classList.contains('rg-overlay-open')).toBe(false)
    // Second page view (fresh DOM, same session storage): no auto-open.
    mountRuntime(popupLayout('session', 'load'))
    const secondTarget = byBlockId('popup-1')
    expect(secondTarget.classList.contains('rg-overlay-open')).toBe(false)
    // But a visitor-initiated open is never capped.
    mountRuntime(popupLayout('session', 'click'))
    const source = byBlockId('hero-1')
    const thirdTarget = byBlockId('popup-1')
    source.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(thirdTarget.classList.contains('rg-overlay-open')).toBe(true)
  })

  it('honors the once cap through localStorage across sessions', () => {
    mountRuntime(popupLayout('once', 'load'))
    expect(byBlockId('popup-1').classList.contains('rg-overlay-open')).toBe(true)
    window.sessionStorage.clear()
    mountRuntime(popupLayout('once', 'load'))
    expect(byBlockId('popup-1').classList.contains('rg-overlay-open')).toBe(false)
  })

  it('never caps when frequency is always', () => {
    mountRuntime(popupLayout('always', 'load'))
    expect(byBlockId('popup-1').classList.contains('rg-overlay-open')).toBe(true)
    mountRuntime(popupLayout('always', 'load'))
    expect(byBlockId('popup-1').classList.contains('rg-overlay-open')).toBe(true)
  })
})

describe('PX-09 — embedded form journey (island over the canonical endpoint)', () => {
  const jsonResponse = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })

  function mountForm() {
    const container = mount(<>{renderFormBlock()}</>)
    const form = container.querySelector('form') as HTMLFormElement
    expect(form).not.toBeNull()
    return { container, form }
  }

  const fill = (form: HTMLFormElement, values: Record<string, string>) => {
    for (const [name, value] of Object.entries(values)) {
      const input = form.elements.namedItem(name) as HTMLInputElement
      input.value = value
    }
  }

  const submit = async (form: HTMLFormElement) => {
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
  }

  it('posts the answers once with a well-formed idempotency key and confirms receipt', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(201, { received: true, submissionId: 's-1' }))
    vi.stubGlobal('fetch', fetchMock)
    const { container, form } = mountForm()
    fill(form, { name: 'Jo', email: 'jo@example.com' })
    await submit(form)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/forms/form-1')
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['honeypot', 'idempotencyKey', 'values'])
    expect(String(body.idempotencyKey)).toMatch(/^[a-zA-Z0-9_-]{16,128}$/)
    expect(body.values).toMatchObject({ name: 'Jo', email: 'jo@example.com', subscribe: false })
    expect(container.querySelector('[data-form-status="received"]')?.textContent).toContain(
      'received',
    )
  })

  it('is double-submit safe: a second submit while pending sends nothing', async () => {
    let release: (response: Response) => void = () => undefined
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const { form } = mountForm()
    fill(form, { name: 'Jo', email: 'jo@example.com' })
    // Both submits dispatch inside one act scope: overlapping act
    // calls corrupt the test renderer for later mounts.
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await act(async () => release(jsonResponse(201, { received: true })))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reuses the key for retries of the same answers and mints a new key when answers change', async () => {
    const bodies: Array<{ idempotencyKey: string }> = []
    let calls = 0
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as { idempotencyKey: string })
      calls += 1
      if (calls === 1) throw new Error('offline')
      return jsonResponse(201, { received: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { container, form } = mountForm()
    fill(form, { name: 'Jo', email: 'jo@example.com' })
    await submit(form)
    expect(container.querySelector('[data-form-status="error"]')?.textContent).toContain(
      'could not be sent',
    )
    await submit(form)
    expect(bodies[1].idempotencyKey).toBe(bodies[0].idempotencyKey)
    fill(form, { name: 'Jo', email: 'jo@new.example.com' })
    await submit(form)
    expect(bodies[2].idempotencyKey).not.toBe(bodies[0].idempotencyKey)
  })

  it('renders field errors as a focusable summary, marks controls, and keeps the answers', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(422, {
        error: 'Please correct the highlighted fields.',
        errors: { email: 'Enter a valid email address.' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const { container, form } = mountForm()
    fill(form, { name: 'Jo', email: 'not-an-email' })
    await submit(form)
    const summary = container.querySelector('.rg-form-errors')
    expect(summary?.textContent).toContain('Email: Enter a valid email address.')
    const email = form.elements.namedItem('email') as HTMLInputElement
    expect(email.getAttribute('aria-invalid')).toBe('true')
    expect(email.value).toBe('not-an-email')
    expect(document.activeElement).toBe(email)
    expect(container.querySelector('[data-form-status="received"]')).toBeNull()
  })

  it('answers rate limiting honestly and never claims success', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(429, { error: 'Too many requests.' }))
    vi.stubGlobal('fetch', fetchMock)
    const { container, form } = mountForm()
    fill(form, { name: 'Jo', email: 'jo@example.com' })
    await submit(form)
    const status = container.querySelector('.rg-form-status')
    expect(status?.getAttribute('data-form-status')).toBe('error')
    expect(status?.textContent).toContain('Too many attempts')
  })

  it('keeps the honeypot out of the submitted values and sends it as the trap field', async () => {
    const bodies: Array<{ values: Record<string, unknown>; honeypot: string }> = []
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(
        JSON.parse(String(init?.body)) as {
          values: Record<string, unknown>
          honeypot: string
        },
      )
      return jsonResponse(201, { received: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { form } = mountForm()
    fill(form, { name: 'Jo', email: 'jo@example.com', honeypot: 'spammy' })
    await submit(form)
    expect(bodies[0].honeypot).toBe('spammy')
    expect(bodies[0].values).not.toHaveProperty('honeypot')
  })
})

describe('PX-09 — no secret exposure', () => {
  it('renders only the whitelisted definition and leaks no planted secret', () => {
    const poisoned = {
      ...FORM_DEFINITION,
      apiKey: 'SECRET-API-KEY-12345',
      webhookSecret: 'SECRET-WEBHOOK-67890',
    }
    const html = renderToStaticMarkup(<>{renderFormBlock(poisoned)}</>)
    expect(html).not.toContain('SECRET-API-KEY-12345')
    expect(html).not.toContain('SECRET-WEBHOOK-67890')
    expect(html).not.toContain('apiKey')
    expect(html).toContain('action="/api/forms/form-1"')
  })

  it('mounts the island without altering the server form markup contract', () => {
    const container = mount(
      <EmbeddedForm endpoint={FORM_DEFINITION.endpoint} fields={FORM_DEFINITION.fields}>
        <form method="post" action={FORM_DEFINITION.endpoint}>
          <label>
            Email <input name="email" type="email" />
          </label>
          <button type="submit">Submit</button>
        </form>
      </EmbeddedForm>,
    )
    const form = container.querySelector('form')
    expect(form?.getAttribute('action')).toBe('/api/forms/form-1')
    expect(container.querySelector('.rg-form-status')?.getAttribute('aria-live')).toBe('polite')
  })
})

describe('PX-09 — starter.css overlay and form-state section', () => {
  it('styles the bar, dialog and form states; slide-in animates only under no-preference', async () => {
    const css = await readFile(
      path.join(process.cwd(), 'src/modules/presentation/themes/starter.css'),
      'utf8',
    )
    const section = css.slice(css.indexOf('Forms and overlays (SITE-02 PX-09)'))
    expect(section).toContain('.rg-announcement-bar')
    expect(section).toContain('.rg-popup-dialog')
    expect(section).toContain('.rg-form-errors')
    expect(section).toContain('@keyframes rg-popup-slide-in')
    const noPreference = section.slice(section.indexOf('prefers-reduced-motion: no-preference'))
    expect(noPreference).toContain('rg-popup-slide-in')
    // The dialog's display is never overridden (a closed dialog must
    // stay display:none from the UA stylesheet).
    expect(section).not.toMatch(/\.rg-popup-dialog\s*\{[^}]*display:/)
  })
})
