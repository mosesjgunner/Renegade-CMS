'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

type Site = { id: string; name: string }
type StockConnection = {
  id: string
  providerKey: string
  status: string
  lastHealthCheckAt?: string | null
}
type View = {
  connections: StockConnection[]
  canManage: boolean
  encryptionConfigured: boolean
  verificationAvailable: boolean
}
const route = '/api/admin/integrations/stock'
const providers = [
  { key: 'stock.pexels', label: 'Pexels' },
  { key: 'stock.pixabay', label: 'Pixabay' },
]

function SiteStockConnections({
  siteId,
  setParentBusy,
}: {
  siteId: string
  setParentBusy: (busy: boolean) => void
}) {
  const [view, setView] = useState<View | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [provider, setProvider] = useState(providers[0].key)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const inFlight = useRef(false)
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const response = await fetch(`${route}?siteId=${encodeURIComponent(siteId)}`, {
        cache: 'no-store',
        signal,
      })
      if (!response.ok) throw new Error('Stock connection status unavailable.')
      setView((await response.json()) as View)
    },
    [siteId],
  )
  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal).catch(() => {
      if (!controller.signal.aborted) setMessage('Stock connection status unavailable.')
    })
    return () => controller.abort()
  }, [load])
  async function mutate(body: Record<string, unknown>) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setParentBusy(true)
    setMessage('')
    try {
      const response = await fetch(route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, siteId }),
      })
      if (!response.ok) throw new Error('Operation not confirmed.')
      const outcome = await response.json()
      await load()
      if (body.action === 'disconnect') setMessage('Disconnected locally.')
      else if (body.action === 'test') {
        setMessage(
          outcome.connection?.verificationDeferred
            ? 'No new verification: cached results are still valid. Previous status is unchanged.'
            : outcome.connection?.status === 'active'
              ? 'Provider verification succeeded.'
              : 'Provider verification failed. Search is unavailable.',
        )
      } else {
        setMessage(
          outcome.verificationAvailable
            ? 'Key saved. Test the connection before searching.'
            : 'Key saved. Provider verification is not yet available.',
        )
      }
    } catch {
      setMessage('Operation not confirmed. Refresh Connections before retrying.')
      setView(null)
    } finally {
      setConfirmId(null)
      setBusy(false)
      setParentBusy(false)
      inFlight.current = false
    }
  }
  return (
    <div className="space-y-3" aria-busy={busy}>
      {view && (
        <>
          <p>
            {view.verificationAvailable
              ? 'Stock search is available for verified connections.'
              : 'Stock search is not enabled on this installation.'}
          </p>
          <ul className="space-y-2">
            {providers.map((p) => {
              const connection = view.connections.find((item) => item.providerKey === p.key)
              return (
                <li key={p.key}>
                  <span className="font-medium">{p.label}: </span>
                  {!connection || connection.status === 'disconnected'
                    ? 'Not connected'
                    : connection.status === 'active' && view.verificationAvailable
                      ? 'Verified for search'
                      : connection.status === 'active'
                        ? 'Previously verified; provider requests disabled'
                        : connection.status === 'degraded'
                          ? 'Verification failed; search unavailable'
                          : 'Saved; not available for search (not verified)'}
                  {connection?.lastHealthCheckAt && (
                    <small className="ml-2">
                      Last check: {new Date(connection.lastHealthCheckAt).toLocaleString()}
                    </small>
                  )}
                  {connection &&
                    connection.status !== 'disconnected' &&
                    view.canManage &&
                    view.verificationAvailable && (
                      <button
                        className="ml-3 underline"
                        type="button"
                        disabled={busy}
                        onClick={() => void mutate({ action: 'test', connectionId: connection.id })}
                      >
                        Test {p.label}
                      </button>
                    )}
                  {connection && connection.status !== 'disconnected' && view.canManage && (
                    <button
                      className="ml-3 underline"
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmId(connection.id)}
                    >
                      Disconnect {p.label}
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
          {confirmId && (
            <div role="group" aria-label="Confirm disconnect">
              <p>Remove this saved key from Renegade? This does not revoke it at the provider.</p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void mutate({ action: 'disconnect', connectionId: confirmId })}
              >
                Confirm disconnect
              </button>
              <button
                className="ml-3"
                type="button"
                disabled={busy}
                onClick={() => setConfirmId(null)}
              >
                Keep connection
              </button>
            </div>
          )}
          {!view.encryptionConfigured && (
            <p>
              Installation credential encryption is not configured. An installation owner must
              configure the separate extension credential key.
            </p>
          )}
          {view.canManage && view.encryptionConfigured && (
            <form
              className="space-y-2"
              autoComplete="off"
              onSubmit={(event) => {
                event.preventDefault()
                if (!input.current || busy) return
                const apiKey = input.current.value
                input.current.value = ''
                void mutate({ action: 'configure', provider, apiKey })
              }}
            >
              <label className="block">
                Provider
                <select
                  className="ml-2 border rounded p-1"
                  aria-label="Provider"
                  value={provider}
                  onChange={(event) => setProvider(event.target.value)}
                  disabled={busy}
                >
                  {providers.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                Your provider API key
                <input
                  className="ml-2 border rounded p-1"
                  ref={input}
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={4}
                  maxLength={256}
                  pattern="[A-Za-z0-9_\-]+"
                  disabled={busy}
                />
              </label>
              <p>
                Saving replaces the previous key for this site. No search, provider call or
                verification will occur.
              </p>
              <button type="submit" className="border rounded px-3 py-1" disabled={busy}>
                Save key (not verified)
              </button>
            </form>
          )}
        </>
      )}
      <p role="status">{message || (!view ? 'Loading status…' : '')}</p>
    </div>
  )
}

/** A section of the existing Connections Center, not a parallel provider registry. */
export function StockConnectionsPanel({ sites }: { sites: Site[] }) {
  const [open, setOpen] = useState(false)
  const [siteId, setSiteId] = useState(sites[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  if (!sites.length) return null
  return (
    <section aria-label="Stock media connections" className="border rounded-xl p-4 space-y-3">
      <h2 className="font-semibold">Stock media connections</h2>
      <p>Optional, customer-owned stock-media provider keys.</p>
      {!open ? (
        <button type="button" className="underline" onClick={() => setOpen(true)}>
          Manage stock connections
        </button>
      ) : (
        <>
          <label className="block">
            Site
            <select
              className="ml-2 border rounded p-1"
              aria-label="Site"
              value={siteId}
              disabled={busy}
              onChange={(event) => setSiteId(event.target.value)}
            >
              {sites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </select>
          </label>
          <SiteStockConnections key={siteId} siteId={siteId} setParentBusy={setBusy} />
        </>
      )}
    </section>
  )
}
