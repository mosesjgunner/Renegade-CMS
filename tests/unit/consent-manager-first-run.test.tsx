// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ConsentManager } from '../../src/modules/analytics/ConsentManager'

const navigation = vi.hoisted(() => ({ pathname: '/' as string }))
vi.mock('next/navigation', () => ({ usePathname: () => navigation.pathname }))

const policy = {
  analyticsEnabled: false,
  consentVersion: '1',
  respectGlobalPrivacyControl: true,
  respectDoNotTrack: true,
}
const recorded = { necessary: true, analytics: false, personalization: false, marketing: false }

let root: Root | null = null
let container: HTMLDivElement | null = null

const renderManager = async (pathname: string, choices: unknown) => {
  navigation.pathname = pathname
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ json: async () => ({ policy, choices, signals: {} }) })),
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(createElement(ConsentManager, { siteId: 'site-1' }))
  })
  // Flush the consent fetch promise chain into state.
  await act(async () => {
    await Promise.resolve()
  })
  return container
}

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

describe('ConsentManager first-run surfaces (UXF-036)', () => {
  it.each(['/setup', '/setup/site', '/guided-setup', '/guided-setup/welcome'])(
    'does not render the unrecorded-choice banner on %s',
    async (pathname) => {
      const el = await renderManager(pathname, null)
      expect(el.textContent).not.toContain('Your privacy choices')
      expect(el.textContent).not.toContain('Privacy choices')
    },
  )

  it('still renders the banner for an unrecorded choice on ordinary paths', async () => {
    const el = await renderManager('/', null)
    expect(el.textContent).toContain('Your privacy choices')
  })

  it('keeps the Privacy choices mini-button on first-run surfaces when a choice exists', async () => {
    const el = await renderManager('/setup', recorded)
    expect(el.textContent).toContain('Privacy choices')
    expect(el.textContent).not.toContain('Your privacy choices')
  })
})
