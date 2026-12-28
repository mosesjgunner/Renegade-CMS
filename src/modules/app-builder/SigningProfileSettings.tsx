'use client'

import { useRef, useState } from 'react'

type Channel = 'android-fixture' | 'android-direct' | 'play-upload' | 'apple-export'
type Profile = {
  profileId: string
  revision: number
  appRevision: number
  channel: Channel
  packageId: string
  certificateFingerprint: string
  active: boolean
  verified: false
}
const channels: { id: Channel; name: string }[] = [
  { id: 'android-fixture', name: 'Android test APK' },
  { id: 'android-direct', name: 'Android direct release APK' },
  { id: 'play-upload', name: 'Google Play upload AAB' },
  { id: 'apple-export', name: 'Apple archive export' },
]

/** Owner manages public certificate references only, not private signing keys. */
export default function SigningProfileSettings({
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
  const options = channels.filter((c) => (c.id === 'apple-export' ? iosId : androidId))
  const [profiles, setProfiles] = useState<Profile[] | null>(null)
  const [channel, setChannel] = useState<Channel>(options[0]?.id ?? 'android-direct')
  const [fingerprint, setFingerprint] = useState('')
  const [reviewed, setReviewed] = useState(false)
  const [status, setStatus] = useState('Load public signing references for this app.')
  const [busy, setBusy] = useState(false)
  const retry = useRef<{ input: string; key: string } | null>(null)
  const statusRef = useRef<HTMLParagraphElement>(null)
  const current = profiles?.find((p) => p.channel === channel)
  const editable = !disabled && !busy && Boolean(profiles) && options.length > 0
  async function read() {
    if (disabled || busy) return
    setBusy(true)
    try {
      const response = await fetch(
        '/api/admin/app-builder?' + new URLSearchParams({ site, audience, signingProfiles: '1' }),
        { cache: 'no-store' },
      )
      const body = await response.json()
      if (!response.ok) throw Error(body.error || 'Signing references unavailable.')
      setProfiles(body.profiles)
      setReviewed(false)
      retry.current = null
      setStatus('Public signing references loaded. No signer is configured.')
    } catch (e) {
      setProfiles(null)
      setStatus(e instanceof Error ? e.message : 'Unable to load signing references.')
    } finally {
      setBusy(false)
      statusRef.current?.focus()
    }
  }
  async function save(active: boolean) {
    if (!editable || !reviewed || (!active && !current)) return
    const cert = current?.certificateFingerprint ?? fingerprint.trim().toLowerCase()
    if (!/^[a-f0-9]{64}$/.test(cert)) return
    const body = {
      action: 'signing-profile',
      siteId: site,
      audience,
      revision,
      channel,
      expectedProfileRevision: current?.revision ?? 0,
      certificateFingerprint: cert,
      active,
    }
    const input = JSON.stringify(body)
    if (retry.current?.input !== input) retry.current = { input, key: crypto.randomUUID() }
    setBusy(true)
    try {
      const response = await fetch('/api/admin/app-builder', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, idempotencyKey: retry.current.key }),
      })
      const result = await response.json()
      if (!response.ok) throw Error(result.error || 'Could not save signing reference.')
      const profile: Profile = result.profile
      setProfiles((previous) => [
        ...(previous ?? []).filter((p) => p.channel !== profile.channel),
        profile,
      ])
      setFingerprint('')
      setReviewed(false)
      retry.current = null
      setStatus(
        active
          ? 'Public signing reference saved. Unverified; signing remains disabled.'
          : 'Public signing reference disabled. Fingerprint history retained.',
      )
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Could not save signing reference.')
    } finally {
      setBusy(false)
      statusRef.current?.focus()
    }
  }
  return (
    <section className="surface-card p-4 space-y-2 break-words" aria-label="Signing references">
      <h2 className="font-semibold">Signing references</h2>
      <p>
        Use the public SHA-256 certificate fingerprint. Never paste a private key, password or key
        file. A saved reference does not authorize signing.
      </p>
      <p role="status" tabIndex={-1} ref={statusRef}>
        {status}
      </p>
      <button type="button" disabled={disabled || busy} onClick={() => void read()}>
        Load signing references
      </button>
      {profiles && (
        <div className="space-y-2">
          <label className="block">
            Distribution channel
            <select
              className="max-w-full"
              value={channel}
              disabled={!editable}
              onChange={(e) => {
                setChannel(e.target.value as Channel)
                setFingerprint('')
                setReviewed(false)
                retry.current = null
              }}
            >
              {options.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          {current ? (
            <>
              <p className="break-all">Fingerprint: {current.certificateFingerprint}</p>
              <p>
                {current.active ? 'Selected' : 'Disabled'} · unverified · revision{' '}
                {current.revision}
              </p>
              <p>Certificate changes require a separately verified lineage.</p>
            </>
          ) : (
            <label className="block">
              Public certificate SHA-256
              <input
                className="w-full"
                type="text"
                maxLength={64}
                value={fingerprint}
                disabled={!editable}
                onChange={(e) => {
                  setFingerprint(e.target.value)
                  setReviewed(false)
                  retry.current = null
                }}
              />
            </label>
          )}
          <label className="block">
            <input
              type="checkbox"
              checked={reviewed}
              disabled={!editable}
              onChange={(e) => setReviewed(e.target.checked)}
            />{' '}
            I reviewed the exact app identity, channel and public fingerprint.
          </label>
          <button
            type="button"
            disabled={
              !editable || !reviewed || (!current && !/^[a-fA-F0-9]{64}$/.test(fingerprint.trim()))
            }
            onClick={() => void save(true)}
          >
            Save public signing reference
          </button>
          {current?.active && (
            <button
              type="button"
              disabled={!editable || !reviewed}
              onClick={() => void save(false)}
            >
              Disable signing reference
            </button>
          )}
        </div>
      )}
    </section>
  )
}
