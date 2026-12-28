'use client'

import Link from 'next/link'
import { useState } from 'react'

const signInPath = '/member-auth?next=%2Fmembers%2Fsettings%2Fdelete'

export default function AccountDeletionRequestPage() {
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [receipt, setReceipt] = useState<string | null>(null)
  const [reauth, setReauth] = useState(false)
  async function requestDeletion() {
    if (!confirmed || busy || receipt) return
    setBusy(true)
    setMessage('')
    try {
      const csrf = document.cookie
        .split('; ')
        .find((part) => part.startsWith('renegade-member-csrf='))
        ?.split('=')[1]
      const response = await fetch('/api/member-auth/delete', {
        method: 'POST',
        headers: csrf ? { 'x-member-csrf': decodeURIComponent(csrf) } : {},
        cache: 'no-store',
      })
      if ([401, 403, 409].includes(response.status)) {
        setReauth(true)
        setMessage('Sign in again to confirm your account deletion request.')
        return
      }
      if (!response.ok) throw new Error('Request unavailable.')
      const result = await response.json()
      if (result.status !== 'deletion-pending' || typeof result.requestedAt !== 'string')
        throw new Error('Receipt unavailable.')
      try {
        sessionStorage.removeItem('member-settings-draft')
      } catch {
        /* browser storage may be unavailable */
      }
      setReceipt(result.requestedAt)
      setMessage(
        'Deletion requested. Your sessions are revoked. The operator will review and finalize your request.',
      )
    } catch {
      setMessage(
        'Could not confirm the request. Sign in again to check your account, or contact the site operator.',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      <h1 className="text-2xl font-semibold">Request account deletion</h1>
      <p>
        This requests deletion of your account across this installation. Your sessions will end, and
        the site operator will finalize the request. Required moderation and financial records may
        be retained. This is not the same as cancelling a subscription.
      </p>
      {receipt ? (
        <p>
          Request receipt: <time dateTime={receipt}>{receipt}</time>
        </p>
      ) : (
        <>
          <p>For your protection, sign in within the last five minutes before submitting.</p>
          <Link className="underline" href={signInPath}>
            Sign in again
          </Link>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />{' '}
            I understand and request account deletion.
          </label>
          <button
            className="btn"
            type="button"
            disabled={!confirmed || busy || reauth}
            onClick={() => void requestDeletion()}
          >
            {busy ? 'Submitting…' : 'Request deletion'}
          </button>
          <Link className="block underline" href="/members/settings">
            Cancel and return to settings
          </Link>
        </>
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
    </main>
  )
}
