'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import StaffInvitations from './StaffInvitations'
import { deriveSecurityWarnings } from './security-warnings'

type Passkey = {
  credential_id: string
  name: string
  created_at: string
  last_used_at: string | null
}

type SecurityEvent = {
  source: 'staff' | 'member'
  event: string
  actor: string | null
  credentialId: string | null
  at: string
}

type SecurityStatus = {
  staffPasskeyCount: number
  ownerPasskeyCount: number
  unusedRecoveryCodes: number
  lastRecoveryRotationAt: string | null
  failedAuthLast24h: number
}

type BackupSummary = {
  status: string
  lastSuccessfulAt: string | null
  verified: boolean | null
  destinationLabel: string
}

export default function SecurityCenter() {
  const router = useRouter()
  const [passkeys, setPasskeys] = useState<Passkey[]>([])
  const [name, setName] = useState('')
  const [error, setError] = useState<string>()
  const [signedOut, setSignedOut] = useState(false)
  const [busy, setBusy] = useState(false)
  const [rotatedCodes, setRotatedCodes] = useState<string[]>()
  const [rotating, setRotating] = useState(false)
  const [codesCopied, setCodesCopied] = useState(false)
  const [securityEvents, setSecurityEvents] = useState<SecurityEvent[]>([])
  const [securityStatus, setSecurityStatus] = useState<SecurityStatus>()
  const [backup, setBackup] = useState<BackupSummary>()
  const requireSignIn = useCallback((response: Response) => {
    if (response.status !== 401) return
    setSignedOut(true)
    setPasskeys([])
    setRotatedCodes(undefined)
    setSecurityEvents([])
    setSecurityStatus(undefined)
    setBackup(undefined)
    throw new Error('Your staff session ended. Sign in again to continue.')
  }, [])

  const loadSecurity = async () => {
    const response = await fetch('/api/auth/security-events?limit=50', {
      credentials: 'same-origin',
    })
    if (!response.ok) return
    const body = (await response.json()) as { events?: SecurityEvent[]; status?: SecurityStatus }
    if (Array.isArray(body.events)) setSecurityEvents(body.events)
    if (body.status) setSecurityStatus(body.status)
    // Backup summary reuses the GuidedOperationsPanel data source; display only.
    const guided = await fetch('/api/operations/guided', { credentials: 'same-origin' })
    if (guided.ok) {
      const guidedBody = (await guided.json()) as { backup?: BackupSummary }
      if (guidedBody.backup) setBackup(guidedBody.backup)
    }
  }
  const load = useCallback(async () => {
    const response = await fetch('/api/auth/passkeys', { credentials: 'same-origin' })
    requireSignIn(response)
    const body = (await response.json()) as Passkey[] | { error?: string }
    if (!response.ok || !Array.isArray(body))
      throw new Error((body as { error?: string }).error ?? 'Could not load passkeys.')
    setPasskeys(body)
  }, [requireSignIn])
  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      void load().catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : 'Could not load passkeys.')
      })
      void loadSecurity().catch(() => undefined)
    }, 0)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [load])

  async function addPasskey() {
    setBusy(true)
    setError(undefined)
    try {
      if (!window.PublicKeyCredential) throw new Error('This browser cannot enroll a passkey.')
      const start = await fetch('/api/auth/passkeys', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'options' }),
      })
      requireSignIn(start)
      const startBody = (await start.json()) as {
        options?: Record<string, unknown>
        error?: string
      }
      if (!start.ok || !startBody.options)
        throw new Error(startBody.error ?? 'Could not start passkey enrollment.')
      const credential = await navigator.credentials.create({
        publicKey: decodeOptions(startBody.options),
      })
      if (!credential) throw new Error('Passkey enrollment was cancelled.')
      const complete = await fetch('/api/auth/passkeys', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          action: 'complete',
          name,
          credential: serializeCredential(credential),
        }),
      })
      requireSignIn(complete)
      if (!complete.ok)
        throw new Error(
          ((await complete.json()) as { error?: string }).error ?? 'Could not save passkey.',
        )
      setName('')
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not add passkey.')
    } finally {
      setBusy(false)
    }
  }
  async function remove(credentialId: string, name: string) {
    if (
      !window.confirm(`Remove the passkey \u201c${name}\u201d? You cannot sign in with it again.`)
    )
      return
    try {
      const response = await fetch('/api/auth/passkeys', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ credentialId }),
      })
      requireSignIn(response)
      if (!response.ok)
        throw new Error(
          ((await response.json()) as { error?: string }).error ?? 'Could not remove passkey.',
        )
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not remove passkey.')
    }
  }
  async function rotateRecoveryCodes() {
    if (
      !window.confirm(
        'Generate a new set of recovery codes? Your current unused codes stop working immediately, and other signed-in sessions are signed out. This session stays signed in.',
      )
    )
      return
    setRotating(true)
    setError(undefined)
    try {
      const response = await fetch('/api/auth/recovery/rotate', {
        method: 'POST',
        credentials: 'same-origin',
      })
      requireSignIn(response)
      const body = (await response.json()) as { recoveryCodes?: string[]; error?: string }
      if (!response.ok || !body.recoveryCodes)
        throw new Error(body.error ?? 'Could not generate new recovery codes.')
      setRotatedCodes(body.recoveryCodes)
      setCodesCopied(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not generate new recovery codes.')
    } finally {
      setRotating(false)
    }
  }
  async function copyRotatedCodes() {
    if (!rotatedCodes) return
    try {
      await navigator.clipboard.writeText(rotatedCodes.join('\n'))
      setCodesCopied(true)
    } catch {
      setCodesCopied(false)
    }
  }
  function downloadRotatedCodes() {
    if (!rotatedCodes) return
    const blob = new Blob(
      [
        'Renegade CMoS emergency recovery codes\n',
        'Each code signs you in once if you lose your passkey device.\n',
        'Store this file in your password manager. Treat it like a password.\n\n',
        rotatedCodes.join('\n'),
        '\n',
      ],
      { type: 'text/plain' },
    )
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'renegade-recovery-codes.txt'
    anchor.click()
    URL.revokeObjectURL(url)
  }
  async function logout() {
    setError(undefined)
    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
      })
      if (!response.ok && response.status !== 401) throw new Error()
      setRotatedCodes(undefined)
      router.replace('/login')
    } catch {
      setError('Could not confirm sign-out. Try again before leaving this device unattended.')
    }
  }
  if (signedOut)
    return (
      <main className="gutter--left gutter--right">
        <h1>Security</h1>
        <p role="alert">Your staff session ended. Sign in again to continue.</p>
        <Link href="/login">Go to staff sign-in</Link>
      </main>
    )
  return (
    <main className="gutter--left gutter--right" style={{ maxWidth: 760, margin: '0 auto' }}>
      <h1>Security</h1>
      <p>
        Use at least two passkeys or retain your offline recovery codes before removing a device.
      </p>
      {error ? <p role="alert">{error}</p> : null}
      {securityStatus ? (
        <section aria-label="Security status">
          <h2>Status</h2>
          <p>
            Staff passkeys: <strong>{securityStatus.staffPasskeyCount}</strong> · Unused recovery
            codes: <strong>{securityStatus.unusedRecoveryCodes}</strong>
            {securityStatus.lastRecoveryRotationAt
              ? ` · Recovery codes last rotated ${new Date(securityStatus.lastRecoveryRotationAt).toLocaleString()}`
              : ''}
          </p>
          {backup ? (
            <p>
              Backups: <strong>{backup.status.replace('_', ' ')}</strong>
              {backup.lastSuccessfulAt
                ? ` · Last successful backup ${new Date(backup.lastSuccessfulAt).toLocaleString()}`
                : ' · No successful backup recorded yet'}
              {` · Destination: ${backup.destinationLabel}`}
            </p>
          ) : null}
          {deriveSecurityWarnings(securityStatus).map((warning) => (
            <p key={warning.id} role="alert">
              {warning.message}
            </p>
          ))}
        </section>
      ) : null}
      <section>
        <h2>Your passkeys</h2>
        {passkeys.length ? (
          <ul>
            {passkeys.map((passkey) => (
              <li key={passkey.credential_id}>
                <strong>{passkey.name}</strong> — added{' '}
                {new Date(passkey.created_at).toLocaleDateString()}{' '}
                {passkey.last_used_at
                  ? `— last used ${new Date(passkey.last_used_at).toLocaleDateString()}`
                  : ''}{' '}
                <button
                  type="button"
                  onClick={() => void remove(passkey.credential_id, passkey.name)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p>No passkeys found. Sign out and use local installation recovery.</p>
        )}
      </section>
      <section style={{ marginTop: 28 }}>
        <h2>Add a passkey</h2>
        <label htmlFor="passkey-name">Name (optional)</label>
        <input
          id="passkey-name"
          value={name}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          placeholder="Work laptop"
        />
        <button type="button" onClick={() => void addPasskey()} disabled={busy}>
          {busy ? 'Waiting for passkey…' : 'Add passkey'}
        </button>
      </section>
      <section style={{ marginTop: 28 }}>
        <h2>Recovery codes</h2>
        <p>
          Recovery codes are the fallback if you lose every passkey device. If you lost the set
          shown at setup — or never saved it — generate a fresh set here. The old unused codes stop
          working immediately, other signed-in sessions are signed out, and the new codes are shown
          only once.
        </p>
        <button type="button" onClick={() => void rotateRecoveryCodes()} disabled={rotating}>
          {rotating ? 'Generating…' : 'Generate new recovery codes'}
        </button>
        {rotatedCodes ? (
          <div style={{ marginTop: 16 }}>
            <p role="status">
              <strong>Save these codes now.</strong> They will not be shown again.
            </p>
            <ul
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 8,
                fontFamily: 'monospace',
                listStyle: 'none',
                padding: 0,
              }}
            >
              {rotatedCodes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
            <button type="button" onClick={() => void copyRotatedCodes()}>
              {codesCopied ? 'Copied ✓' : 'Copy all codes'}
            </button>{' '}
            <button type="button" onClick={downloadRotatedCodes}>
              Download as file
            </button>
          </div>
        ) : null}
      </section>
      <StaffInvitations />
      <section style={{ marginTop: 28 }} aria-label="Security event log">
        <h2>Security events</h2>
        {securityEvents.length ? (
          <ul>
            {securityEvents.map((event, index) => (
              <li key={`${event.at}-${event.event}-${index}`}>
                <strong>{event.event}</strong> — {event.source}
                {event.actor ? ` · actor ${event.actor}` : ''} ·{' '}
                {new Date(event.at).toLocaleString()}
              </li>
            ))}
          </ul>
        ) : (
          <p>No security events recorded yet.</p>
        )}
      </section>
      <section style={{ marginTop: 28 }}>
        <h2>Session</h2>
        <button type="button" onClick={() => void logout()}>
          Sign out
        </button>
      </section>
    </main>
  )
}

function decodeOptions(options: Record<string, unknown>): PublicKeyCredentialCreationOptions {
  return {
    ...options,
    challenge: bytes(String(options.challenge)),
    user: {
      ...(options.user as Record<string, unknown>),
      id: bytes(String((options.user as Record<string, unknown>).id)),
    },
    excludeCredentials: Array.isArray(options.excludeCredentials)
      ? options.excludeCredentials.map((item) => ({
          ...(item as Record<string, unknown>),
          id: bytes(String((item as Record<string, unknown>).id)),
        }))
      : undefined,
  } as PublicKeyCredentialCreationOptions
}
function serializeCredential(credential: Credential): Record<string, unknown> {
  const value = credential as PublicKeyCredential
  const response = value.response as AuthenticatorAttestationResponse
  return {
    id: value.id,
    rawId: text(value.rawId),
    type: value.type,
    response: {
      clientDataJSON: text(response.clientDataJSON),
      attestationObject: text(response.attestationObject),
      transports: response.getTransports?.(),
    },
    clientExtensionResults: value.getClientExtensionResults(),
  }
}
function bytes(value: string): ArrayBuffer {
  return Uint8Array.from(
    window.atob(
      value
        .replace(/-/g, '+')
        .replace(/_/g, '/')
        .padEnd(Math.ceil(value.length / 4) * 4, '='),
    ),
    (character) => character.charCodeAt(0),
  ).buffer
}
function text(value: ArrayBuffer): string {
  return window
    .btoa(String.fromCharCode(...new Uint8Array(value)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}
