'use client'

import { useEffect, useState, type FormEvent } from 'react'
import type { LoyaltyRule, LoyaltyRules } from '@/modules/commerce/loyalty-admin'

type Site = { id: string; name: string }
const rulesUrl = (siteId: string, currency: string) =>
  '/api/admin/commerce/loyalty?' + new URLSearchParams({ siteId, currency })

function RuleForm({
  kind,
  rule,
  url,
  currency,
}: {
  kind: keyof LoyaltyRules
  rule: LoyaltyRule
  url: string
  currency: string
}) {
  const [current, setCurrent] = useState(rule)
  const [points, setPoints] = useState(String(rule.points))
  const [amountMinor, setAmount] = useState(rule.amountMinor)
  const [enabled, setEnabled] = useState(rule.enabled)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind,
          revision: current.revision,
          enabled,
          points: Number(points),
          amountMinor,
        }),
      })
      const result = await response.json()
      if (!response.ok) {
        setError(result.error ?? 'The loyalty rule wasn’t saved.')
        return
      }
      setCurrent(result.rule)
      setNotice(result.rule.enabled ? 'Saved. Rule enabled.' : 'Saved. Rule off.')
    } catch {
      setError('Save could not be confirmed. Reload settings before trying again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save}>
      <fieldset disabled={busy}>
        <legend>{kind === 'earning' ? 'Earn points' : 'Redeem points'}</legend>
        <p>
          <label>
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
            />{' '}
            Enable this rule
          </label>
        </p>
        <p>
          <label>
            {kind === 'earning' ? 'Points per eligible paid order' : 'Points to redeem'}{' '}
            <input
              type="number"
              min="1"
              max="1000000"
              step="1"
              required
              value={points}
              onChange={(event) => setPoints(event.target.value)}
            />
          </label>
        </p>
        <p>
          <label>
            {kind === 'earning' ? 'Minimum paid amount' : 'Merchandise discount'} ({currency}, minor
            units){' '}
            <input
              type="text"
              inputMode="numeric"
              pattern="[1-9][0-9]{0,17}"
              required
              value={amountMinor}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
        </p>
        <button type="submit">Save {kind === 'earning' ? 'earning' : 'redemption'} rule</button>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </form>
  )
}

export function LoyaltyRuleSettings() {
  const [sites, setSites] = useState<Site[]>([])
  const [siteId, setSiteId] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [result, setResult] = useState<{
    rules: LoyaltyRules
    url: string
    currency: string
    siteName: string
  } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    async function findSites() {
      try {
        const active = await fetch('/api/admin/active-site', { signal: controller.signal })
        if (!active.ok) return
        const selection = await active.json()
        const response = await fetch(rulesUrl(selection.activeSiteId, 'USD'), {
          signal: controller.signal,
        })
        if (response.status === 403) return
        if (!response.ok) throw new Error('Loyalty settings could not be opened.')
        setSites(selection.sites)
        setSiteId(selection.activeSiteId)
        setResult({
          rules: await response.json(),
          url: rulesUrl(selection.activeSiteId, 'USD'),
          currency: 'USD',
          siteName:
            selection.sites.find((site: Site) => site.id === selection.activeSiteId)?.name ??
            'Active site',
        })
      } catch {
        if (!controller.signal.aborted)
          setError('Loyalty settings could not be opened. Refresh to try again.')
      }
    }
    void findSites()
    return () => controller.abort()
  }, [])

  const loadRules = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setLoading(true)
    setError('')
    setResult(null)
    const url = rulesUrl(siteId, currency)
    const siteName = sites.find((site) => site.id === siteId)?.name ?? ''
    try {
      const response = await fetch(url)
      const body = await response.json()
      if (!response.ok) setError(body.error ?? 'Loyalty settings are unavailable.')
      else setResult({ rules: body, url, siteName, currency })
    } catch {
      setError('Loyalty settings could not be loaded. Try again.')
    } finally {
      setLoading(false)
    }
  }

  if (!sites.length) return error ? <p role="alert">{error}</p> : null
  return (
    <section aria-labelledby="loyalty-rules-heading">
      <h2 id="loyalty-rules-heading">Loyalty rules</h2>
      <p>
        Rules start off. You can enable earning and redemption separately. Checkout redemption works
        only in local test checkout; enabling the rule does not turn on live redemption.
      </p>
      <p>
        Enter currency amounts in their smallest units (for example, 100 is $1.00 in USD). Points
        are not cash. Existing coupons stay separate.
      </p>
      <form onSubmit={loadRules}>
        <fieldset disabled={loading}>
          <legend>Choose the rules to edit</legend>
          <label>
            Site{' '}
            <select
              value={siteId}
              onChange={(event) => {
                setResult(null)
                setSiteId(event.target.value)
              }}
            >
              {sites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </select>
          </label>{' '}
          <label>
            Currency{' '}
            <input
              value={currency}
              onChange={(event) => {
                setResult(null)
                setCurrency(event.target.value.toUpperCase())
              }}
              pattern="[A-Z]{3}"
              maxLength={3}
              required
            />
          </label>{' '}
          <button type="submit">{loading ? 'Loading…' : 'Load rules'}</button>
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <h3>
            {result.siteName} · {result.currency}
          </h3>
          <RuleForm
            kind="earning"
            rule={result.rules.earning}
            url={result.url}
            currency={result.currency}
          />
          <RuleForm
            kind="reward"
            rule={result.rules.reward}
            url={result.url}
            currency={result.currency}
          />
        </>
      )}
    </section>
  )
}
