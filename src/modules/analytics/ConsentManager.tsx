'use client'

import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'

import { ANALYTICS_BEACON_EVENT, isBeaconDetail } from './beacon'

type Choices = { necessary: true; analytics: boolean; personalization: boolean; marketing: boolean }
type Policy = {
  analyticsEnabled: boolean
  consentVersion: string
  respectGlobalPrivacyControl: boolean
  respectDoNotTrack: boolean
}
const empty: Choices = {
  necessary: true,
  analytics: false,
  personalization: false,
  marketing: false,
}
const ids = () => ({ anonymousId: crypto.randomUUID(), sessionId: crypto.randomUUID() })
const readCookie = (name: string) =>
  document.cookie
    .split('; ')
    .find((item) => item.startsWith(`${name}=`))
    ?.slice(name.length + 1)
const cookie = (name: string, value: string, maxAge?: number) => {
  document.cookie = `${name}=${value}; Path=/; SameSite=Lax${maxAge ? `; Max-Age=${maxAge}` : '; Max-Age=0'}`
}

type Signals = { globalPrivacyControl?: boolean; doNotTrack?: boolean }

export function ConsentManager({ siteId }: { siteId?: string }) {
  const pathname = usePathname()
  const [policy, setPolicy] = useState<Policy | null>(null)
  const [choices, setChoices] = useState<Choices | null | undefined>(undefined)
  const [draft, setDraft] = useState<Choices | null>(null)
  const [signals, setSignals] = useState<Signals>({})
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    void fetch('/api/analytics/consent', { credentials: 'same-origin' })
      .then((r) => r.json())
      .then((value) => {
        setPolicy(value.policy)
        setChoices(value.choices)
        setDraft(value.choices ?? empty)
        if (value.signals) setSignals(value.signals)
      })
      .catch(() => {
        setChoices(empty)
        setDraft(empty)
      })
  }, [])
  const isGpc =
    Boolean(signals.globalPrivacyControl) ||
    (typeof navigator !== 'undefined' &&
      Boolean((navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl))
  const isDnt =
    Boolean(signals.doNotTrack) ||
    (typeof navigator !== 'undefined' && navigator.doNotTrack === '1')
  const save = async (next: Choices) => {
    setError('')
    // Stop tracking locally as soon as withdrawal is requested, including failed network saves.
    if (!next.analytics) {
      setChoices(empty)
      cookie('renegade-aid', '')
      cookie('renegade-sid', '')
    }
    try {
      if (!siteId) throw new Error('Publication unavailable.')
      const response = await fetch('/api/analytics/consent', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ siteId, choices: next }),
      })
      if (!response.ok) throw new Error('Consent could not be saved. Please try again.')
      const data = await response.json()
      setChoices(data.choices)
      setDraft(data.choices)
      setEditing(false)
      window.dispatchEvent(new Event('renegade:consent-changed'))
      if (data.signals) setSignals(data.signals)
    } catch {
      setError('Consent could not be saved. Please try again.')
      setEditing(true)
    }
  }
  useEffect(() => {
    if (
      !siteId ||
      !policy ||
      !choices?.analytics ||
      (policy.respectGlobalPrivacyControl && isGpc) ||
      (policy.respectDoNotTrack && isDnt) ||
      !policy.analyticsEnabled
    )
      return
    const identity = {
      anonymousId: readCookie('renegade-aid') ?? ids().anonymousId,
      sessionId: readCookie('renegade-sid') ?? ids().sessionId,
    }
    cookie('renegade-aid', identity.anonymousId, 60 * 60 * 24 * 90)
    cookie('renegade-sid', identity.sessionId, 60 * 30)
    const send = (eventType: string, contentId?: string) =>
      void fetch('/api/analytics/collect', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: crypto.randomUUID(),
          siteId,
          eventType,
          path: location.pathname + location.search,
          occurredAt: new Date().toISOString(),
          ...(contentId ? { contentId } : {}),
          ...identity,
        }),
      })
    send('page_view')
    // RC4-08 (#34): the collect endpoint has always accepted
    // click_internal / click_outbound / read_depth, but no client ever
    // emitted them — campaign engagement stages were structurally zero.
    // Emission stays inside the same consent gate as page_view: this
    // effect only runs with current analytics consent and no GPC/DNT.
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as HTMLElement | null)?.closest?.('a[href]')
      if (!anchor) return
      const href = anchor.getAttribute('href') ?? ''
      if (!href || href.startsWith('#')) return
      let url: URL
      try {
        url = new URL(href, location.origin)
      } catch {
        return
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return
      send(url.origin === location.origin ? 'click_internal' : 'click_outbound')
      // SITE-02 PX-10: a product link inside a product carousel is
      // also a product observation, keyed by the product the slide
      // carries. The generic click above is unchanged.
      const slide = anchor.closest('[data-component="commerce.product-carousel"] [data-product-id]')
      const productId = slide?.getAttribute('data-product-id')
      if (productId) send('product_click', productId)
    }
    // SITE-02 PX-10: the beacon bridge. Producers (the interaction
    // runtime's overlay actions) dispatch typed window events; this
    // listener — which exists only inside this consent-gated effect —
    // is the sole forwarder, so no consent means nothing is sent.
    const onBeacon = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail
      if (!isBeaconDetail(detail)) return
      send(detail.eventType, detail.contentId)
    }
    window.addEventListener(ANALYTICS_BEACON_EVENT, onBeacon)
    const depths = new Set<number>()
    const onScroll = () => {
      const doc = document.documentElement
      const max = doc.scrollHeight - window.innerHeight
      if (max <= 0) return
      const pct = Math.min(100, Math.round(((window.scrollY / max) * 100) / 25) * 25)
      if (pct > 0 && !depths.has(pct)) {
        depths.add(pct)
        send('read_depth')
      }
    }
    document.addEventListener('click', onClick)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      document.removeEventListener('click', onClick)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener(ANALYTICS_BEACON_EVENT, onBeacon)
    }
  }, [siteId, policy, choices, isGpc, isDnt])
  if (!policy || choices === undefined) return null
  // UXF-036: the unrecorded-choice banner must not cover the owner's
  // first-run operator surfaces (/setup, /guided-setup and sub-paths) —
  // a first-run owner has never recorded a choice, so the fixed banner
  // would block the very screens they need to work through. Suppressing
  // the prompt here records, implies, or skips nothing: with no recorded
  // choice the analytics effect above already stays off (it requires
  // choices.analytics). The editing state cannot resurrect the form on
  // these paths either: editing is only reachable via the "Privacy
  // choices" mini-button below, which renders only when choices exist —
  // and when choices exist this suppression does not apply.
  const isFirstRunSurface =
    pathname === '/setup' ||
    pathname?.startsWith('/setup/') ||
    pathname === '/guided-setup' ||
    pathname?.startsWith('/guided-setup/')
  if (choices === null && isFirstRunSurface) return null
  if (choices && !editing)
    return (
      <button
        type="button"
        onClick={() => {
          setDraft(choices)
          setEditing(true)
        }}
        className="fixed bottom-3 left-3 z-[9999] px-2 py-1.5 text-xs underline"
      >
        Privacy choices
      </button>
    )
  const current = draft ?? choices ?? empty
  return (
    <section
      aria-label="Privacy choices"
      className="fixed inset-x-3 bottom-3 z-[9999] mx-auto max-w-xl rounded-lg border bg-white p-4 shadow-xl dark:bg-stone-950"
    >
      {error && <p role="alert">{error}</p>}
      <p className="font-semibold">Your privacy choices</p>
      <p className="mt-1 text-sm">
        Necessary storage keeps your consent choice. Analytics is off unless you choose it; we honor
        supported privacy signals.
      </p>
      {(['analytics', 'personalization', 'marketing'] as const).map((category) => (
        <label key={category} className="mt-3 flex gap-2 text-sm">
          <input
            type="checkbox"
            className="h-6 w-6 shrink-0"
            checked={current[category]}
            onChange={(event) => setDraft({ ...current, [category]: event.target.checked })}
          />{' '}
          {category[0].toUpperCase() + category.slice(1)}
        </label>
      ))}
      <div className="mt-4 flex gap-3">
        <button
          type="button"
          className="min-h-8 px-3 py-2"
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            void save(empty)
          }}
        >
          Reject non-essential
        </button>
        <button
          type="button"
          className="min-h-8 px-3 py-2"
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            void save(current)
          }}
        >
          Save choices
        </button>
        <button
          type="button"
          className="min-h-8 px-3 py-2"
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            void save({ necessary: true, analytics: true, personalization: true, marketing: true })
          }}
        >
          Accept all
        </button>
      </div>
    </section>
  )
}
