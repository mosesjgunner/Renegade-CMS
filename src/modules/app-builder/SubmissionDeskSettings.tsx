'use client'
import { useRef, useState } from 'react'

type Packet = {
  id: string
  digest: string
  packet: {
    platform: 'android' | 'ios'
    specRevision: number
    packageId: string
    versionName: string
    readiness: 'blocked'
    source: { permissions: string[] } | null
    submission: { state: 'not-submitted' }
    checks: { id: string; status: string; action: string }[]
  }
}
export default function SubmissionDeskSettings({
  site,
  audience,
  revision,
  androidId,
  iosId,
  disabled,
}: {
  site: string
  audience: 'reader' | 'staff'
  revision: number
  androidId: string | undefined
  iosId: string | undefined
  disabled: boolean
}) {
  const [platform, setPlatform] = useState<'android' | 'ios'>(androidId ? 'android' : 'ios')
  const [packet, setPacket] = useState<Packet | null>(null)
  const [reference, setReference] = useState('')
  const [status, setStatus] = useState(
    'Prepare a local review packet. No store submission will occur.',
  )
  const [busy, setBusy] = useState(false)
  const retry = useRef<{ platform: string; key: string } | null>(null)
  const statusRef = useRef<HTMLParagraphElement>(null)
  async function prepare() {
    if (busy || disabled) return
    if (retry.current?.platform !== platform) retry.current = { platform, key: crypto.randomUUID() }
    setBusy(true)
    try {
      const response = await fetch('/api/admin/app-builder', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'submission-packet',
          siteId: site,
          audience,
          revision,
          platform,
          idempotencyKey: retry.current.key,
        }),
      })
      const result = await response.json()
      if (!response.ok) throw Error(result.error || 'Unable to prepare packet.')
      setPacket(result)
      setReference(result.id)
      retry.current = null
      setStatus(
        'Review packet saved. Not submitted; signed-artifact and store checks remain unverified.',
      )
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Unable to prepare packet.')
    } finally {
      setBusy(false)
      statusRef.current?.focus()
    }
  }
  async function reopen() {
    if (busy || disabled || !reference.trim()) return
    setBusy(true)
    try {
      const response = await fetch(
        '/api/admin/app-builder?' +
          new URLSearchParams({ site, audience, submissionPacket: reference.trim() }),
        { cache: 'no-store' },
      )
      const result = await response.json()
      if (!response.ok) throw Error(result.error || 'Packet unavailable.')
      setPacket(result)
      setStatus('Saved preparation packet reopened. It is not a store submission.')
    } catch (e) {
      setPacket(null)
      setStatus(e instanceof Error ? e.message : 'Packet unavailable.')
    } finally {
      setBusy(false)
      statusRef.current?.focus()
    }
  }
  function download() {
    if (!packet || disabled || busy) return
    const href = URL.createObjectURL(
      new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' }),
    )
    const a = document.createElement('a')
    a.href = href
    a.download = 'renegade-submission-preparation.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(href), 1000)
    setStatus('Preparation packet exported. No artifact uploaded or submitted.')
    statusRef.current?.focus()
  }
  return (
    <section aria-label="Submission preparation" className="surface-card p-4 space-y-2 break-words">
      <h2 className="font-semibold">Submission desk</h2>
      <p>
        Prepare a versioned checklist for manual review. Generated source permissions are not the
        final signed app permissions.
      </p>
      <p role="status" tabIndex={-1} ref={statusRef}>
        {status}
      </p>
      <label className="block">
        Platform
        <select
          className="max-w-full"
          value={platform}
          disabled={disabled || busy}
          onChange={(e) => {
            setPlatform(e.target.value as 'android' | 'ios')
            setPacket(null)
            retry.current = null
          }}
        >
          {androidId && <option value="android">Android</option>}
          {iosId && <option value="ios">Apple</option>}
        </select>
      </label>
      <button type="button" disabled={disabled || busy} onClick={() => void prepare()}>
        Prepare submission review packet
      </button>
      <label className="block">
        Saved packet reference
        <input
          type="text"
          className="w-full"
          maxLength={36}
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          disabled={disabled || busy}
        />
      </label>
      <button
        type="button"
        disabled={disabled || busy || !reference.trim()}
        onClick={() => void reopen()}
      >
        Reopen saved packet
      </button>
      {packet && (
        <div className="space-y-2">
          <p>
            Revision {packet.packet.specRevision} · {packet.packet.packageId} ·{' '}
            {packet.packet.versionName}
          </p>
          {packet.packet.specRevision !== revision && (
            <p>This is a historical packet. Prepare a new packet for the current app revision.</p>
          )}
          <p>Readiness: blocked. Submission: not submitted.</p>
          <p className="break-all">Packet SHA-256: {packet.digest}</p>
          <p>
            Source permissions:{' '}
            {packet.packet.source?.permissions.join(', ') || 'No platform source inspected'}
          </p>
          <ul className="space-y-2">
            {packet.packet.checks.map((check) => (
              <li key={check.id}>
                <strong>{check.status}:</strong> {check.action}
              </li>
            ))}
          </ul>
          <button type="button" disabled={disabled || busy} onClick={download}>
            Download review packet (not submitted)
          </button>
        </div>
      )}
    </section>
  )
}
