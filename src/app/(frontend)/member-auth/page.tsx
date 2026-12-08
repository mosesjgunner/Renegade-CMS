'use client'

import { FormEvent, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { getMemberPasskey } from '@/modules/identity/member-passkey-browser'

/** Public member entry point. It never reads or writes Payload admin credentials. */
export default function MemberAuthPage() {
  const router = useRouter()
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])
  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState('')
  const [message, setMessage] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)

  async function recover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !code.trim()) return
    setBusy(true)
    setMessage('')
    try {
      const response = await fetch('/api/member-auth/recovery-codes/use', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: code.trim() }),
      })
      const outcome = await response.json().catch(() => null)
      if (response.ok && outcome?.status === 'ok') {
        setMessage('Signed in. Opening your settings…')
        router.replace('/members/settings')
      } else {
        setMessage(
          response.status === 429
            ? 'Too many attempts. Wait a moment before trying again.'
            : response.status === 400
              ? 'That code could not be used. Try another unused code or request an email sign-in link.'
              : 'Recovery is unavailable right now. Try again later or request an email sign-in link.',
        )
      }
    } catch {
      setMessage('Could not reach sign-in. Check your connection and try again.')
    } finally {
      setCode('')
      setBusy(false)
    }
  }

  async function requestLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    // The form is noValidate: validation errors are owned here so they are
    // exposed programmatically (aria-invalid + aria-describedby + alert),
    // not only as a native browser bubble (UXI-12/UXI-13).
    const value = email.trim()
    if (!value) {
      setEmailError('Enter your email address.')
      document.getElementById('member-auth-email')?.focus()
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      setEmailError('Enter a valid email address, like name@example.com.')
      document.getElementById('member-auth-email')?.focus()
      return
    }
    setEmailError('')
    const response = await fetch('/api/member-auth/magic-link/request', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: value }),
    })
    const body = await response.json().catch(() => ({}))
    setMessage(body.status ?? body.error ?? 'Could not request a sign-in link.')
  }
  async function signInWithPasskey() {
    if (!window.PublicKeyCredential)
      return setMessage(
        'This browser cannot use passkeys here. Try a supported browser, or use an email link or a saved recovery code below.',
      )
    try {
      const optionsResponse = await fetch('/api/member-auth/passkey/login/options', {
        method: 'POST',
      })
      const optionsBody = await optionsResponse.json()
      if (!optionsResponse.ok)
        return setMessage(optionsBody.error ?? 'Could not start passkey sign-in.')
      const credential = await getMemberPasskey(optionsBody.options)
      const complete = await fetch('/api/member-auth/passkey/login/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ challengeToken: optionsBody.challengeToken, credential }),
      })
      const completeBody = await complete.json()
      setMessage(
        complete.ok
          ? 'Signed in. Opening your settings…'
          : (completeBody.error ?? 'Passkey sign-in failed.'),
      )
      if (complete.ok) router.push('/members/settings')
    } catch {
      setMessage(
        'The passkey prompt did not finish. Try again, or use an email link or a saved recovery code.',
      )
    }
  }
  return (
    <main className="max-w-xl mx-auto px-6 py-16">
      <h1 className="text-3xl font-bold">Community sign in</h1>
      <p className="mt-3">
        Use your email to sign in or create a member account. This is not administrator access.
      </p>
      <form onSubmit={requestLink} className="mt-6 grid gap-4" noValidate>
        <label>
          Email address
          <input
            required
            id="member-auth-email"
            type="email"
            autoComplete="email"
            aria-label="Email address"
            aria-invalid={emailError ? true : undefined}
            aria-describedby={emailError ? 'member-auth-email-error' : undefined}
            className="form-input"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value)
              if (emailError) setEmailError('')
            }}
          />
        </label>
        {emailError ? (
          <p role="alert" id="member-auth-email-error" className="text-sm text-red-700">
            {emailError}
          </p>
        ) : null}
        <button className="btn btn-primary" type="submit" disabled={!ready}>
          Email me a sign-in link
        </button>
      </form>
      <div className="mt-6">
        <button
          className="btn"
          type="button"
          disabled={!ready}
          onClick={() => void signInWithPasskey()}
        >
          Sign in with a passkey
        </button>
      </div>
      <details className="mt-6">
        <summary>Can’t use your passkey?</summary>
        <p id="member-recovery-help" className="mt-2">
          Use an email sign-in link if you can still access your inbox, or use one of your saved
          member recovery codes. A successful recovery uses up the code and signs out your other
          member sessions. Without a working method, access may not be recoverable.
        </p>
        <form onSubmit={recover} className="mt-3 grid gap-3" autoComplete="off">
          <label htmlFor="member-recovery-code">Member recovery code</label>
          <input
            id="member-recovery-code"
            type="password"
            className="form-input"
            aria-describedby="member-recovery-help"
            autoComplete="off"
            spellCheck={false}
            required
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <button className="btn" type="submit" disabled={!ready || busy}>
            {busy ? 'Checking recovery code…' : 'Sign in with a member recovery code'}
          </button>
        </form>
      </details>
      <p className="mt-4">
        Working on a site? <Link href="/login">Go to staff sign-in</Link>.
      </p>
      {message ? (
        <p role="status" className="mt-4">
          {message}
        </p>
      ) : null}
    </main>
  )
}
