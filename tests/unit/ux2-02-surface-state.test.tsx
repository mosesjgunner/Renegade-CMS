// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { classifySurfaceFailure, SurfaceHttpError, SurfaceStatePanel } from '@/modules/admin/forms'
import { initialSaveState, saveStateReducer } from '@/modules/admin/forms/save-state'
import CatalogCommandCenter from '@/modules/admin/CatalogCommandCenter'

describe('UX2-02 classifySurfaceFailure', () => {
  it('401 is access-denied and requires sign-in', () => {
    const failure = classifySurfaceFailure(new SurfaceHttpError(401, 'Please sign in.'))
    expect(failure).toMatchObject({ kind: 'access-denied', requiresSignIn: true, status: 401 })
  })

  it('403 is access-denied without sign-in (signing in again does not fix it)', () => {
    const failure = classifySurfaceFailure(new SurfaceHttpError(403, 'Staff only.'))
    expect(failure).toMatchObject({ kind: 'access-denied', requiresSignIn: false })
  })

  it('503 and offline network failures are unavailable, not generic errors', () => {
    expect(classifySurfaceFailure(new SurfaceHttpError(503, 'Down.')).kind).toBe('unavailable')
    expect(classifySurfaceFailure(new TypeError('Failed to fetch'), { online: false }).kind).toBe(
      'unavailable',
    )
  })

  it('other failures are errors with the original message', () => {
    expect(classifySurfaceFailure(new SurfaceHttpError(500, 'Boom.'))).toMatchObject({
      kind: 'error',
      message: 'Boom.',
    })
  })
})

describe('UX2-02 SurfaceStatePanel', () => {
  it('error state renders a retry control', () => {
    const html = renderToStaticMarkup(
      <SurfaceStatePanel kind="error" message="The list could not be loaded." onRetry={() => {}} />,
    )
    expect(html).toContain('data-surface-state="error"')
    expect(html).toContain('role="alert"')
    expect(html).toContain('Retry')
  })

  it('auth access-denied renders a sign-in link and no retry', () => {
    const html = renderToStaticMarkup(
      <SurfaceStatePanel
        kind="access-denied"
        message="Your session has ended."
        requiresSignIn
        onRetry={() => {}}
      />,
    )
    expect(html).toContain('href="/login"')
    expect(html).toContain('Sign in')
    expect(html).not.toContain('Retry')
  })

  it('non-auth access-denied explains truthfully when no action exists', () => {
    const html = renderToStaticMarkup(
      <SurfaceStatePanel kind="access-denied" message="This is limited to administrators." />,
    )
    expect(html).toContain('Signing in again will not change this')
    expect(html).not.toContain('Retry')
  })

  it('loading is busy and never claims empty or success', () => {
    const html = renderToStaticMarkup(<SurfaceStatePanel kind="loading" message="Loading…" />)
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('data-surface-state="loading"')
    expect(html).not.toContain('Nothing here yet')
  })

  it('every kit kind renders with its shared heading', () => {
    for (const [kind, heading] of [
      ['empty', 'Nothing here yet'],
      ['not-configured', 'Not set up yet'],
      ['unavailable', 'This is unavailable right now'],
      ['stale', 'This may be out of date'],
      ['partial-success', 'Some of that worked'],
    ] as const) {
      const html = renderToStaticMarkup(<SurfaceStatePanel kind={kind} message="Example." />)
      expect(html).toContain(`data-surface-state="${kind}"`)
      expect(html).toContain(heading)
    }
  })

  it('retry button invokes the real callback', async () => {
    const onRetry = vi.fn()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    await act(async () => {
      root.render(<SurfaceStatePanel kind="error" message="Load failed." onRetry={onRetry} />)
    })
    const button = container.querySelector('button')
    expect(button?.textContent).toContain('Retry')
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onRetry).toHaveBeenCalledTimes(1)
    await act(async () => root.unmount())
    container.remove()
  })
})

describe('UX2-02 save-state dirty distinction (UXF-011)', () => {
  it('EDIT_DIRTY marks unsaved edits from idle and from saved', () => {
    expect(saveStateReducer(initialSaveState, { type: 'EDIT_DIRTY' })).toEqual({
      status: 'dirty',
    })
    const saved = saveStateReducer(
      saveStateReducer(initialSaveState, { type: 'SAVE_START', at: 1 }),
      { type: 'SAVE_ACK', at: 2 },
    )
    expect(saveStateReducer(saved, { type: 'EDIT_DIRTY' })).toEqual({ status: 'dirty' })
  })

  it('EDIT_DIRTY never masks an in-flight save or a failure state', () => {
    const saving = saveStateReducer(initialSaveState, { type: 'SAVE_START', at: 1 })
    expect(saveStateReducer(saving, { type: 'EDIT_DIRTY' })).toEqual(saving)
    const failed = saveStateReducer(saving, { type: 'SAVE_ERROR', message: 'Nope.' })
    expect(saveStateReducer(failed, { type: 'EDIT_DIRTY' })).toEqual(failed)
  })

  it('a dirty state can still save and reach saved only via ack', () => {
    const dirty = saveStateReducer(initialSaveState, { type: 'EDIT_DIRTY' })
    const saving = saveStateReducer(dirty, { type: 'SAVE_START', at: 3 })
    expect(saveStateReducer(saving, { type: 'SAVE_ACK', at: 4 }).status).toBe('saved')
  })
})

describe('UX2-02 CatalogCommandCenter error recovery (representative adoption)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('failed initial load renders the actionable panel and its retry refetches', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: 'Catalog service exploded.' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ products: [] }),
      })
    vi.stubGlobal('fetch', fetchMock)

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    await act(async () => {
      root.render(<CatalogCommandCenter />)
    })
    // Before UX2-02 this branch was a bare role="status" text line with
    // no control at all; the panel must offer the real refetch.
    const panel = container.querySelector('[data-testid="catalog-load-error"]')
    expect(panel).not.toBeNull()
    expect(panel?.textContent).toContain('Catalog service exploded.')
    const retry = Array.from(panel?.querySelectorAll('button') ?? []).find((button) =>
      button.textContent?.includes('Retry loading the catalog'),
    )
    expect(retry).toBeDefined()
    await act(async () => {
      retry?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-testid="catalog-load-error"]')).toBeNull()
    expect(container.textContent).toContain('No catalog products found.')
    await act(async () => root.unmount())
    container.remove()
  })

  it('401 initial load renders sign-in instead of a retry', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: 'Please sign in.' }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    await act(async () => {
      root.render(<CatalogCommandCenter />)
    })
    const panel = container.querySelector('[data-testid="catalog-load-error"]')
    expect(panel?.getAttribute('data-surface-state')).toBe('access-denied')
    expect(panel?.querySelector('a')?.getAttribute('href')).toBe('/login')
    await act(async () => root.unmount())
    container.remove()
  })
})
