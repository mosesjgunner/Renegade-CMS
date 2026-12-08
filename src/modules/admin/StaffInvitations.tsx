'use client'

import { useEffect, useState, type FormEvent } from 'react'

type Invitation = { enrollmentUrl: string; enrollmentToken: string; expiresAt: string }

export default function StaffInvitations() {
  const [sites, setSites] = useState<Array<{ id: string; name: string }>>([])
  const [siteId, setSiteId] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState('staff')
  const [invitation, setInvitation] = useState<Invitation>()
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const [pending, setPending] = useState(false)
  const [busy, setBusy] = useState(false)
  const [owner, setOwner] = useState(false)

  const roleLabel = role === 'administrator' ? 'Administrator' : 'Staff'
  const siteName = sites.find((site) => site.id === siteId)?.name ?? ''

  useEffect(() => {
    let active = true
    void fetch('/api/admin/staff/invite')
      .then(async (response) => {
        if (response.status === 403 || !active) return
        if (!response.ok) throw new Error('Could not load invitation sites.')
        const body = (await response.json()) as { sites: Array<{ id: string; name: string }> }
        if (active) {
          setOwner(true)
          setSites(body.sites)
          setSiteId(body.sites[0]?.id ?? '')
        }
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : 'Could not load invitations.')
      })
    return () => {
      active = false
    }
  }, [])

  function reviewInvite(event: FormEvent) {
    event.preventDefault()
    setError('')
    setResult('')
    setInvitation(undefined)
    setPending(true)
  }

  async function invite() {
    setPending(false)
    setBusy(true)
    setError('')
    setInvitation(undefined)
    try {
      const response = await fetch('/api/admin/staff/invite', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, role, siteId }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error ?? 'Could not create invitation.')
      setInvitation(body)
      setResult(
        `Invitation created: ${email} can now enroll as ${roleLabel} for ${siteName}. The link below works once and expires ${new Date(body.expiresAt as string).toLocaleString()}.`,
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create invitation.')
    } finally {
      setBusy(false)
    }
  }

  async function revoke() {
    if (!invitation) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/admin/staff/invite', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: invitation.enrollmentToken }),
      })
      if (!response.ok)
        throw new Error((await response.json()).error ?? 'Could not revoke invitation.')
      setInvitation(undefined)
      setResult('Invitation revoked. That enrollment link no longer works.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not revoke invitation.')
    } finally {
      setBusy(false)
    }
  }

  if (!owner) return error ? <p role="alert">{error}</p> : null
  return (
    <section style={{ marginTop: 28 }}>
      <h2>Invite staff</h2>
      <p>Create a one-use passkey invitation. Send the private link to the intended colleague.</p>
      {error && <p role="alert">{error}</p>}
      {result && <p role="status">{result}</p>}
      <form onSubmit={reviewInvite}>
        <label htmlFor="staff-email">Staff email</label>
        <input
          id="staff-email"
          type="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <label htmlFor="staff-role">Staff role</label>
        <select id="staff-role" value={role} onChange={(event) => setRole(event.target.value)}>
          <option value="staff">Staff</option>
          <option value="administrator">Administrator</option>
        </select>
        <label htmlFor="staff-site">Staff site</label>
        <select
          id="staff-site"
          required
          value={siteId}
          onChange={(event) => setSiteId(event.target.value)}
        >
          {sites.map((site) => (
            <option key={site.id} value={site.id}>
              {site.name}
            </option>
          ))}
        </select>
        <button type="submit" disabled={busy || !siteId || pending}>
          {busy ? 'Creating invitation…' : 'Review invitation'}
        </button>
      </form>
      {pending && (
        <div role="group" aria-label="Confirm staff invitation" style={{ marginTop: 12 }}>
          <p>
            You are about to invite <strong>{email}</strong> as <strong>{roleLabel}</strong> for{' '}
            <strong>{siteName}</strong>.{' '}
            {role === 'administrator'
              ? 'Administrators can manage content and members on that site.'
              : 'Staff can work on content for that site.'}{' '}
            The invitation link works once, for that site only. This does not grant access to any
            other site.
          </p>
          <button type="button" disabled={busy} onClick={() => void invite()}>
            Confirm invitation
          </button>{' '}
          <button type="button" disabled={busy} onClick={() => setPending(false)}>
            Cancel
          </button>
        </div>
      )}
      {invitation && (
        <div role="status">
          <p>Invitation expires {new Date(invitation.expiresAt).toLocaleString()}.</p>
          <label htmlFor="staff-invitation-link">Private enrollment link</label>
          <input
            id="staff-invitation-link"
            readOnly
            value={invitation.enrollmentUrl}
            onFocus={(event) => event.target.select()}
          />
          <button type="button" disabled={busy} onClick={() => void revoke()}>
            Revoke invitation
          </button>
        </div>
      )}
    </section>
  )
}
