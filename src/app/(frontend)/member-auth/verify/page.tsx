'use client'

import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'

type VerifyState = 'working' | 'signed-in' | 'pending-approval' | 'failed'

/** ACQ-01E: only a safe same-site path may be a post-sign-in destination. */
function safeNext(value: unknown): string {
  return typeof value === 'string' &&
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !value.includes('\\')
    ? value
    : '/members/settings'
}

export default function VerifyMemberLink() {
  const token = useSearchParams()?.get('token')
  const [message, setMessage] = useState('Signing you in…')
  const [state, setState] = useState<VerifyState>('working')
  const [nextPath, setNextPath] = useState('/members/settings')
  const requested = useRef<string | null>(null)
  useEffect(() => {
    if (!token) {
      setMessage('This sign-in link is invalid or expired.')
      setState('failed')
      return
    }
    if (requested.current === token) return
    requested.current = token
    void fetch('/api/member-auth/magic-link/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    })
      .then(async (response) => {
        const data = await response.json()
        if (response.ok && data.status === 'pending-approval') {
          setMessage(data.message)
          setState('pending-approval')
          return
        }
        setMessage(
          response.ok ? 'Signed in.' : (data.error ?? 'This sign-in link is invalid or expired.'),
        )
        if (response.ok) setNextPath(safeNext(data.next))
        setState(response.ok ? 'signed-in' : 'failed')
      })
      .catch(() => {
        setMessage('Sign-in unavailable. Please request a new link.')
        setState('failed')
      })
  }, [token])
  return (
    <main className="max-w-xl mx-auto px-6 py-16">
      <h1 className="text-3xl font-bold">Member sign-in</h1>
      <p role="status" className="mt-4">
        {message}
      </p>
      {/* UXF-052: every terminal state offers its own next action.
          Only a completed sign-in leads to member settings; a failed
          or expired link (links work once and expire after 15
          minutes) leads back to requesting a new one, and a pending
          registration explains that a new link is needed after
          approval instead of bouncing off the settings gate. */}
      {state === 'signed-in' ? (
        <Link className="btn btn-primary mt-6 inline-block" href={nextPath}>
          Continue
        </Link>
      ) : null}
      {state === 'failed' ? (
        <Link className="btn btn-primary mt-6 inline-block" href="/member-auth">
          Request a new sign-in link
        </Link>
      ) : null}
      {state === 'pending-approval' ? (
        <p className="mt-4">
          Once your registration is approved,{' '}
          <Link className="underline font-semibold" href="/member-auth">
            request a new sign-in link
          </Link>{' '}
          to finish signing in.
        </p>
      ) : null}
    </main>
  )
}
