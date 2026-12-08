'use client'

import { useEffect, useState, type FormEvent } from 'react'

type Invitation = { enrollmentUrl: string; enrollmentToken: string; expiresAt: string }

export default function StaffInvitations() {
  const [sites, setSites] = useState<Array<{ id: string; name: string }>>([])
  const [siteId, setSiteId] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState('staff')
  const [invitation, setInvitation] = useState<Invitation>()
  const [review, setReview] = useState(false)
  const [reviewRevoke, setReviewRevoke] = useState(false)
  const [status, setStatus] = useState('')
  const [scope, setScope] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [owner, setOwner] = useState(false)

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

  const selectedSite = sites.find((site) => site.id === siteId)
  const roleLabel = role === 'administrator' ? 'Site administrator' : 'Staff editor'

  function reviewInvitation(event: FormEvent) {
    event.preventDefault()
    setStatus('')
    setError('')
    if (selectedSite && email.trim()) setReview(true)
  }

  async function invite() {
    if (busy || !review || !selectedSite) return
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
      if ([401, 403, 404].includes(response.status))
        throw new Error('Invitation not created. Sign in again or choose a site you can manage.')
      if (
        !response.ok ||
        typeof body.enrollmentUrl !== 'string' ||
        typeof body.enrollmentToken !== 'string'
      )
        throw new Error('Could not confirm the invitation. Check before trying again.')
      setInvitation(body)
      setScope(selectedSite.name)
      setReview(false)
      setStatus(
        'Invitation created. Access is not active until enrollment. If needed, share the private link directly.',
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create invitation.')
    } finally {
      setBusy(false)
    }
  }

  async function revoke() {
    if (!invitation || busy || !reviewRevoke) return
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const response = await fetch('/api/admin/staff/invite', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: invitation.enrollmentToken }),
      })
      const outcome = await response.json().catch(() => null)
      if (!response.ok || outcome?.status !== 'revoked')
        throw new Error('Could not confirm revocation. Sign in again or ask an authorized owner.')
      setInvitation(undefined)
      setReviewRevoke(false)
      setStatus('The invitation link is no longer usable. Existing staff access was not removed.')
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
      <p role="status">{status}</p>
      <form onSubmit={reviewInvitation}>
        <fieldset disabled={busy || review}>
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
            <option value="staff">Staff editor</option>
            <option value="administrator">Site administrator</option>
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
          <button type="submit" disabled={busy || !siteId}>
            Review staff invitation
          </button>
        </fieldset>
      </form>
      {review && selectedSite ? (
        <section aria-label="Review staff invitation">
          <h3>Review staff invitation</h3>
          <p>
            {email.trim()} · {roleLabel} · {selectedSite.name}
          </p>
          <p>
            {role === 'administrator'
              ? 'Administrator access for the selected site. This is not installation owner access.'
              : 'Staff editing access for the selected site. This is not installation owner access.'}{' '}
            The invitation can be used once. Creating it may send an email if account email is
            configured.
          </p>
          <button type="button" disabled={busy} onClick={() => void invite()}>
            {busy ? 'Creating invitation…' : 'Create staff invitation'}
          </button>
          <button type="button" disabled={busy} onClick={() => setReview(false)}>
            Cancel review
          </button>
        </section>
      ) : null}
      {invitation && (
        <div>
          <p>Invitation expires {new Date(invitation.expiresAt).toLocaleString()}.</p>
          <label htmlFor="staff-invitation-link">Private enrollment link</label>
          <input
            id="staff-invitation-link"
            readOnly
            value={invitation.enrollmentUrl}
            onFocus={(event) => event.target.select()}
          />
          {reviewRevoke ? (
            <section aria-label="Review invitation revocation">
              <p>
                Disable this private invitation for {scope}? This won’t remove access already
                granted.
              </p>
              <button type="button" disabled={busy} onClick={() => void revoke()}>
                Disable invitation link
              </button>
              <button type="button" disabled={busy} onClick={() => setReviewRevoke(false)}>
                Keep invitation
              </button>
            </section>
          ) : (
            <button type="button" disabled={busy || review} onClick={() => setReviewRevoke(true)}>
              Revoke invitation
            </button>
          )}
        </div>
      )}
    </section>
  )
}
