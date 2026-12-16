'use client'

import { FormEvent, useCallback, useEffect, useState } from 'react'

type Invite = {
  id: string
  label: string | null
  landingPath: string
  status: 'active' | 'revoked'
  expiresAt: string | null
  visitCount: number
  joinCount: number
  createdAt: string | null
}

/**
 * ACQ-01E — member invite management in member settings.
 *
 * Invites are opt-in and explicit: nothing exists until the member
 * creates a link here, the link is shown once (only its hash is
 * stored), and it can be revoked at any time. Reporting is
 * aggregate-only — visits and confirmed joins, never who. The copy
 * keeps the ruling plain: this is an invite, not an affiliate
 * link; there are no points and nothing to earn.
 */
export function MemberInvitesPanel({ csrf }: { csrf: () => Record<string, string> }) {
  const [invites, setInvites] = useState<Invite[]>([])
  const [label, setLabel] = useState('')
  const [landingPath, setLandingPath] = useState('/')
  const [createdPath, setCreatedPath] = useState('')
  const [message, setMessage] = useState('')
  const load = useCallback(async () => {
    const response = await fetch('/api/member-auth/invites')
    if (!response.ok) return
    const body = (await response.json().catch(() => ({}))) as { invites?: Invite[] }
    setInvites(body.invites ?? [])
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const response = await fetch('/api/member-auth/invites', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...csrf() },
      body: JSON.stringify({ label: label.trim() || undefined, landingPath }),
    })
    const body = (await response.json().catch(() => ({}))) as {
      invitePath?: string
      error?: string
    }
    if (!response.ok || !body.invitePath) {
      setMessage(body.error ?? 'Invite could not be created.')
      return
    }
    setCreatedPath(new URL(body.invitePath, window.location.origin).toString())
    setMessage('Invite link created. Copy it now — it is shown only once.')
    setLabel('')
    await load()
  }
  async function revoke(inviteId: string) {
    const response = await fetch('/api/member-auth/invites', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', ...csrf() },
      body: JSON.stringify({ inviteId }),
    })
    setMessage(response.ok ? 'Invite revoked. It no longer works.' : 'Invite could not be revoked.')
    await load()
  }
  return (
    <section className="mt-8" aria-label="Invite links">
      <h2 className="text-xl font-semibold">Invite links</h2>
      <p className="mt-2 text-sm text-stone-600 dark:text-stone-400">
        Invite someone to this community with a link only you control. It is an invite, not an
        affiliate link — no points, no commission, nothing to earn. You will see how many people
        visited and joined in total, never who they are. Revoke a link any time and it stops working
        immediately.
      </p>
      <form onSubmit={create} className="mt-4 grid gap-3">
        <label>
          Label (only you see this)
          <input
            className="form-input"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="e.g. For the book club"
          />
        </label>
        <label>
          Landing page on this site
          <input
            className="form-input"
            value={landingPath}
            onChange={(event) => setLandingPath(event.target.value)}
            placeholder="/"
          />
        </label>
        <button className="btn btn-primary" type="submit">
          Create invite link
        </button>
      </form>
      {createdPath ? (
        <p className="mt-3 break-all text-sm">
          Your invite link: <span className="font-mono">{createdPath}</span>
        </p>
      ) : null}
      {message ? (
        <p role="status" className="mt-3 text-sm">
          {message}
        </p>
      ) : null}
      {invites.length ? (
        <ul className="mt-4 grid gap-3">
          {invites.map((invite) => (
            <li key={invite.id} className="rounded border p-3 text-sm">
              <span className="font-semibold">{invite.label ?? 'Invite link'}</span> —{' '}
              {invite.status === 'active' ? 'active' : 'revoked'} · lands on {invite.landingPath} ·{' '}
              {invite.visitCount} visits · {invite.joinCount} joins
              {invite.status === 'active' ? (
                <button type="button" className="btn ml-3" onClick={() => void revoke(invite.id)}>
                  Revoke
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-sm">No invite links yet.</p>
      )}
    </section>
  )
}
