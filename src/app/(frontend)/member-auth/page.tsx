'use client'

import { FormEvent, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { getMemberPasskey } from '@/modules/identity/member-passkey-browser'
import { validateSignInReturnPath } from '@/modules/identity/sign-in-return'

/** Public member entry point. It never reads or writes Payload admin credentials. */
export default function MemberAuthPage() {
  const router = useRouter()
  const [ready, setReady] = useState(false)
  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState('')
  const [message, setMessage] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')
  const [recoveryMessage, setRecoveryMessage] = useState('')
  // ACQ-01E: preserve the visitor's intent — a validated same-site
  // return path and, when they arrived through a member invite,
  // the invite token — across sign-in, so joining returns them to
  // the discussion/event/episode they came from, not a dashboard.
  const [nextPath, setNextPath] = useState<string | null>(null)
  const [inviteToken, setInviteToken] = useState<string | null>(null)
  useEffect(() => {
    setReady(true)
    // UXF-052: the magic-link completion route redirects here with
    // ?error=invalid-token or ?status=pending-approval when a link
    // cannot sign the member in. Surface why, with the next action,
    // instead of landing on a silent sign-in form.
    const params = new URLSearchParams(window.location.search)
    setNextPath(validateSignInReturnPath(params.get('next')))
    const invite = params.get('invite')
    if (invite && /^inv_[A-Za-z0-9_-]{40,64}$/.test(invite)) setInviteToken(invite)
    if (params.get('error') === 'invalid-token') {
      setMessage(
        'That sign-in link is invalid, has expired, or was already used. Request a new link below.',
      )
    } else if (params.get('status') === 'pending-approval') {
      setMessage(
        'Your registration is awaiting staff approval. Once it is approved, request a new sign-in link below to continue.',
      )
    }
  }, [])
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
      body: JSON.stringify({
        email: value,
        ...(inviteToken ? { invite: inviteToken } : {}),
        ...(nextPath ? { next: nextPath } : {}),
      }),
    })
    const body = await response.json().catch(() => ({}))
    setMessage(body.status ?? body.error ?? 'Could not request a sign-in link.')
  }
  async function signInWithPasskey() {
    if (!window.PublicKeyCredential)
      return setMessage(
        'Passkeys are not supported by this browser. Use the email sign-in link above, or a recovery code below, instead.',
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
          ? 'Signed in. Taking you back…'
          : (completeBody.error ?? 'Passkey sign-in failed.'),
      )
      if (complete.ok) router.push(nextPath ?? '/members/settings')
    } catch {
      setMessage(
        'Passkey sign-in was cancelled or could not be completed. You can try again, use the email sign-in link above, or use a recovery code below.',
      )
    }
  }
  async function signInWithRecoveryCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const code = recoveryCode.trim()
    if (!code) {
      setRecoveryMessage('Enter one of your recovery codes.')
      document.getElementById('member-auth-recovery-code')?.focus()
      return
    }
    const response = await fetch('/api/member-auth/recovery-codes/use', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      // The API deliberately returns one message for an unknown,
      // already-used, or replaced code, so this copy names all three
      // without revealing which one happened.
      setRecoveryMessage(
        body.error
          ? `${body.error} A code stops working once it has been used, or when you generate a new set in your settings. Check the code and try again, or use the email sign-in link above.`
          : 'That recovery code could not be used. Check the code and try again, or use the email sign-in link above.',
      )
      return
    }
    setRecoveryMessage('Signed in with your recovery code. Taking you back…')
    router.push(nextPath ?? '/members/settings')
  }
  return (
    <main className="max-w-xl mx-auto px-6 py-16">
      <h1 className="text-3xl font-bold">Community sign in</h1>
      <p className="mt-3">
        Use your email to sign in or create a member account. This is not administrator access.
      </p>
      <p className="mt-2 text-sm text-stone-600 dark:text-stone-400">
        Joining creates a membership only — it does not subscribe you to any newsletter or marketing
        list. Those are separate choices, confirmed from your own inbox.
      </p>
      {inviteToken ? (
        <p className="mt-2 text-sm">
          You arrived with a member invite. Joining with it simply lets the member who invited you
          know their invite worked, in aggregate — they never see who joined.
        </p>
      ) : null}
      {nextPath ? (
        <p className="mt-2 text-sm">
          <a className="underline font-semibold" href={nextPath}>
            Browse first
          </a>{' '}
          — you can read without an account and join whenever you are ready.
        </p>
      ) : null}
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
        <p className="text-sm text-stone-600 dark:text-stone-400">
          Sign-in links work once and expire after 15 minutes. If yours has expired or was already
          used, request a new one.
        </p>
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
        <p className="mt-2 text-sm text-stone-600 dark:text-stone-400">
          Lost access to your passkey? A passkey that is gone cannot always be recovered. Use the
          email sign-in link above, or a recovery code below if you saved one.
        </p>
      </div>
      {message ? (
        <p role="status" className="mt-4">
          {message}
        </p>
      ) : null}
      <section className="mt-10 border-t pt-6" aria-label="Sign in with a recovery code">
        <h2 className="text-xl font-semibold">Use a recovery code</h2>
        <p className="mt-2 text-sm text-stone-600 dark:text-stone-400">
          Recovery codes are the set of codes shown once in your member settings. Each code works
          once, codes do not expire, and using one signs out your other sessions. A code stops
          working after it is used, or when you generate a new set.
        </p>
        <form onSubmit={signInWithRecoveryCode} className="mt-4 grid gap-4" noValidate>
          <label>
            Recovery code
            <input
              id="member-auth-recovery-code"
              type="text"
              autoComplete="one-time-code"
              aria-label="Recovery code"
              className="form-input font-mono"
              value={recoveryCode}
              onChange={(event) => setRecoveryCode(event.target.value)}
            />
          </label>
          <button className="btn" type="submit" disabled={!ready}>
            Sign in with recovery code
          </button>
        </form>
        {recoveryMessage ? (
          <p role="status" className="mt-4">
            {recoveryMessage}
          </p>
        ) : null}
      </section>
    </main>
  )
}
