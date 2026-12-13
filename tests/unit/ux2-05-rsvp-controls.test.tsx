// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EventRsvpControls } from '../../src/modules/events/EventRsvpControls'
import { EventRsvpRoster } from '../../src/modules/events/EventRsvpRoster'

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string
    children: unknown
    [key: string]: unknown
  }) => createElement('a', { href, ...props }, children as never),
}))

let root: Root | null = null
let container: HTMLDivElement | null = null

const render = async (element: React.ReactElement) => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(element)
  })
  await act(async () => {
    await Promise.resolve()
  })
  return container
}

const jsonResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
})

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = null
  container?.remove()
  container = null
  vi.unstubAllGlobals()
})

describe('UX2-05 / V1-16 INV-02 EventRsvpControls', () => {
  it('registers via the RSVP route and offers cancel once confirmed', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, { rsvp: { status: 'confirmed' } }))
    vi.stubGlobal('fetch', fetchMock)
    const el = await render(createElement(EventRsvpControls, { eventId: 'event-1' }))
    const button = el.querySelector('button')!
    expect(button.textContent).toBe('RSVP')
    await act(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/events/event-1/rsvp',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(el.textContent).toContain('You are registered for this event.')
    expect(el.querySelector('button')!.textContent).toBe('Cancel RSVP')
  })

  it('signed-out RSVP offers a sign-in next action, not a text-only dead end', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(401, { error: 'Sign-in required to RSVP' })),
    )
    const el = await render(createElement(EventRsvpControls, { eventId: 'event-1' }))
    await act(async () => {
      el.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => {
      await Promise.resolve()
    })
    const link = el.querySelector('a[href^="/login"]')
    expect(link).not.toBeNull()
    expect(link!.textContent).toContain('Sign in')
  })
})

describe('UX2-05 / V1-16 INV-02 EventRsvpRoster', () => {
  it('renders the roster when the operator GET succeeds', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, {
          rsvps: [
            {
              id: 'r1',
              memberId: 'member-1',
              status: 'confirmed',
              createdAt: '2026-12-01T00:00:00Z',
            },
            {
              id: 'r2',
              memberId: 'member-2',
              status: 'cancelled',
              createdAt: '2026-12-01T00:00:00Z',
            },
          ],
          counts: { confirmed: 1, waitlisted: 0, cancelled: 1 },
        }),
      ),
    )
    const el = await render(createElement(EventRsvpRoster, { eventId: 'event-1' }))
    expect(el.textContent).toContain('RSVP roster')
    expect(el.textContent).toContain('member-1')
    expect(el.textContent).not.toContain('member-2')
  })

  it('renders nothing for a non-operator (403): no roster leak', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(403, { error: 'Operator access to this event is required.' })),
    )
    const el = await render(createElement(EventRsvpRoster, { eventId: 'event-1' }))
    expect(el.textContent).toBe('')
  })
})
