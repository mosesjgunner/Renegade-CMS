'use client'
import { useState, useEffect } from 'react'

type MapConnection = { id: string; status: string; verified: boolean; testedAt: string | null }
type Report = {
  connections: MapConnection[]
  canManage: boolean
  encryptionConfigured: boolean
  origin: string | null
  providerStatus: string
}
export function MapConnectionsPanel({ sites }: { sites: Array<{ id: string; name: string }> }) {
  const [site, setSite] = useState(''),
    [report, setReport] = useState<Report | null>(null),
    [key, setKey] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [disconnectId, setDisconnectId] = useState<string | null>(null)
  const endpoint = '/api/admin/integrations/location'
  useEffect(() => {
    const ctrl = new AbortController()
    setReport(null)
    setDisconnectId(null)
    setKey('')
    setConfirmed(false)
    setMessage('')
    if (site)
      void fetch(endpoint + '?siteId=' + encodeURIComponent(site), {
        signal: ctrl.signal,
        cache: 'no-store',
      })
        .then(async (r) => {
          if (!r.ok) throw new Error('Location connection unavailable.')
          const data = await r.json()
          if (!ctrl.signal.aborted) setReport(data)
        })
        .catch(() => {
          if (!ctrl.signal.aborted)
            setMessage('Location connection unavailable. Select the site again to retry.')
        })
    return () => ctrl.abort()
  }, [site])
  async function submit(body: Record<string, unknown>) {
    setBusy(true)
    setMessage('')
    try {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, siteId: site }),
      })
      if (!r.ok) throw new Error('Location connection could not be changed.')
      const updated = await r.json()
      setReport((old) => (old ? { ...old, connections: [updated.connection] } : old))
      setKey('')
      setConfirmed(false)
      setDisconnectId(null)
      setMessage(
        body.action === 'disconnect'
          ? 'Map disconnected. Published contact and directions remain.'
          : 'Saved; not verified. Map remains unavailable until approved verification.',
      )
    } catch {
      setMessage('Location connection could not be changed. Retry or check site settings.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-label="Location provider connections">
      <h2>Location and maps</h2>
      <p>
        Optional Google Maps Embed. Your contact details and directions work without a map provider.
      </p>
      <label>
        Site for location provider{' '}
        <select value={site} disabled={busy} onChange={(e) => setSite(e.target.value)}>
          <option value="">Choose a site</option>
          {sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      {report ? (
        <>
          <p>{report.providerStatus}</p>
          <p>
            {report.origin
              ? 'Public site origin: ' + report.origin
              : 'Set an explicit canonical HTTPS origin for this site first.'}
          </p>
          {report.connections.map((c) => (
            <p key={c.id}>
              Google Maps:{' '}
              {c.status === 'disconnected'
                ? 'disconnected'
                : c.verified
                  ? 'verified'
                  : 'configured, not verified'}{' '}
              {report.canManage && c.status !== 'disconnected' ? (
                <button disabled={busy} onClick={() => setDisconnectId(c.id)}>
                  Disconnect map
                </button>
              ) : null}
            </p>
          ))}
          {disconnectId ? (
            <div role="group" aria-label="Confirm map disconnection">
              <p>
                Remove this site’s saved display key? Contact details and directions will stay
                published.
              </p>
              <button disabled={busy} onClick={() => setDisconnectId(null)}>
                Keep map connection
              </button>
              <button
                disabled={busy}
                onClick={() => void submit({ action: 'disconnect', connectionId: disconnectId })}
              >
                Confirm disconnect map
              </button>
            </div>
          ) : null}
          {report.canManage && report.encryptionConfigured && report.origin ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void submit({
                  action: 'configure',
                  publicKey: key,
                  restrictionsConfirmed: confirmed,
                })
              }}
            >
              <label>
                Restricted public-display key{' '}
                <input
                  type="password"
                  value={key}
                  autoComplete="off"
                  onChange={(e) => setKey(e.target.value)}
                  maxLength={64}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />{' '}
                I restricted this key to Maps Embed API and this site's HTTPS domain. It is a
                browser-display key, not a private OAuth token.
              </label>
              <button disabled={busy || !key || !confirmed}>Save map configuration</button>
            </form>
          ) : null}
          {!report.encryptionConfigured ? (
            <p>Installation credential encryption is not configured.</p>
          ) : null}
          <p>
            Business Profile uses the existing Google Business social account; live read-only
            verification is not available yet.
          </p>
        </>
      ) : null}
      <p role="status">{message}</p>
    </section>
  )
}
