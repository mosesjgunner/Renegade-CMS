'use client'

import { FormEvent, Suspense, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'

import { postSignInPath } from '@/modules/identity/sign-in-return'

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <main className="max-w-md mx-auto px-4 py-16 text-center text-xs text-stone-500">
          Loading sign in…
        </main>
      }
    >
      <LoginForm />
    </Suspense>
  )
}

function LoginForm() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const returnPath = postSignInPath(searchParams.get('next'))
  const publishStepUp =
    /^\/api\/native\/v1\/staff\/[0-9a-f-]{36}\/publish-confirm\?intent=[0-9a-f-]{36}$/.test(
      returnPath,
    )
  const [mode, setMode] = useState<'passkey' | 'recovery'>('passkey')
  const [email, setEmail] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const enrollToken = searchParams.get('enrollmentToken') || searchParams.get('token')
    if (enrollToken) {
      router.replace(`/enroll?token=${encodeURIComponent(enrollToken)}`)
    }
  }, [searchParams, router])

  async function submitPasskey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials) {
        throw new Error(
          'This browser or device does not support passkeys. Try a current browser with Touch ID, Face ID, Windows Hello, or a security key — or use an emergency recovery code below if you have one.',
        )
      }
      const optionsResponse = await fetch('/api/auth/passkey/options', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      const optionsBody = (await optionsResponse.json()) as {
        error?: string
        options?: Record<string, unknown>
      }
      if (!optionsResponse.ok || !optionsBody.options) {
        throw new Error(optionsBody.error ?? 'Failed to retrieve passkey challenge.')
      }
      const isRegistration = Boolean('user' in optionsBody.options)
      if (publishStepUp && isRegistration)
        throw new Error('Use an existing verified passkey to confirm this publication.')
      const credential = isRegistration
        ? await navigator.credentials.create({
            publicKey: decodeRegistrationOptions(optionsBody.options),
          })
        : await navigator.credentials.get({
            publicKey: decodeOptions(optionsBody.options),
          })
      if (!credential)
        throw new Error(
          isRegistration ? 'Passkey enrollment was cancelled.' : 'Passkey sign-in was cancelled.',
        )
      const completeResponse = await fetch('/api/auth/passkey/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          isRegistration
            ? serializeRegistrationCredential(credential)
            : serializeCredential(credential),
        ),
      })
      if (!completeResponse.ok) {
        const body = (await completeResponse.json()) as { error?: string }
        throw new Error(
          body.error ?? (isRegistration ? 'Passkey enrollment failed.' : 'Passkey sign-in failed.'),
        )
      }
      if (publishStepUp) window.location.assign(returnPath)
      else router.push(returnPath)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Passkey sign-in failed.')
    } finally {
      setBusy(false)
    }
  }

  async function submitRecovery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (publishStepUp) {
      setError('A new verified passkey is required for publication.')
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const response = await fetch('/api/auth/recovery', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, recoveryCode }),
      })
      const body = (await response.json()) as { error?: string; status?: string }
      if (!response.ok || body.status !== 'ok') {
        throw new Error(body.error ?? 'Recovery code sign-in failed.')
      }
      router.push(postSignInPath(searchParams.get('next')))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Emergency recovery failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="max-w-md mx-auto px-4 py-16 sm:py-24">
      <div className="surface-card p-8 sm:p-10 space-y-6 shadow-xl">
        {publishStepUp ? (
          <p role="status" className="rounded border border-stone-400 px-4 py-3 text-sm">
            Verify this publication using an existing passkey. Recovery codes do not authorize
            publication.
          </p>
        ) : searchParams.get('reason') === 'signin-required' ? (
          <p role="status" className="rounded border border-stone-400 px-4 py-3 text-sm">
            Sign in again to continue. If you opened this from a form, return to the original tab
            afterward so you don’t lose your entries.
          </p>
        ) : null}
        <div className="text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-red-100 dark:bg-red-950/60 border border-red-200 dark:border-red-800 flex items-center justify-center text-2xl mx-auto">
            {mode === 'passkey' ? '🔐' : '🛡️'}
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-stone-950 dark:text-stone-50 font-display">
            {mode === 'passkey' ? 'Passkey Sign-in' : 'Recovery Sign-in'}
          </h1>
          <p className="text-xs text-stone-500 dark:text-stone-400">
            {mode === 'passkey'
              ? 'Sign in securely using Touch ID, Face ID, Windows Hello, or a security key.'
              : 'Sign in using one of your single-use 20-character emergency recovery codes.'}
          </p>
        </div>

        <div className="flex rounded-lg border border-stone-200 dark:border-stone-800 p-1 bg-stone-50 dark:bg-stone-900 text-xs">
          <button
            type="button"
            className={`flex-1 py-1.5 rounded-md font-medium transition ${
              mode === 'passkey'
                ? 'bg-white dark:bg-stone-800 shadow-sm text-stone-900 dark:text-stone-100'
                : 'text-stone-500 hover:text-stone-800 dark:hover:text-stone-300'
            }`}
            onClick={() => {
              setMode('passkey')
              setError(undefined)
            }}
          >
            Passkey
          </button>
          <button
            type="button"
            className={`flex-1 py-1.5 rounded-md font-medium transition ${
              mode === 'recovery'
                ? 'bg-white dark:bg-stone-800 shadow-sm text-stone-900 dark:text-stone-100'
                : 'text-stone-500 hover:text-stone-800 dark:hover:text-stone-300'
            }`}
            disabled={publishStepUp}
            onClick={() => {
              setMode('recovery')
              setError(undefined)
            }}
          >
            Emergency Recovery Code
          </button>
        </div>

        {mode === 'passkey' ? (
          <form className="space-y-4" onSubmit={submitPasskey}>
            <div>
              <label className="form-label" htmlFor="email-input">
                Owner / Staff Email
              </label>
              <input
                id="email-input"
                className="form-input text-sm"
                required
                type="email"
                placeholder="owner@example.org"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>

            {error ? (
              <div
                role="alert"
                className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300"
              >
                <p>⚠️ {error}</p>
                {!publishStepUp && (
                  <p className="mt-2">
                    Lost your passkey? If you saved an emergency recovery code when you enrolled,
                    you can sign in with it instead. Without a passkey or a recovery code, an owner
                    or administrator must send you a new enrollment invitation — there is no other
                    way back in.{' '}
                    <button
                      type="button"
                      className="font-semibold underline"
                      onClick={() => {
                        setMode('recovery')
                        setError(undefined)
                      }}
                    >
                      Use a recovery code
                    </button>
                  </p>
                )}
              </div>
            ) : null}

            <button className="btn btn-primary text-xs w-full py-3" disabled={busy} type="submit">
              {busy ? 'Waiting for your passkey…' : '🔑 Authenticate with Passkey'}
            </button>
          </form>
        ) : (
          <form className="space-y-4" onSubmit={submitRecovery}>
            <div>
              <label className="form-label" htmlFor="recovery-email-input">
                Owner / Staff Email
              </label>
              <input
                id="recovery-email-input"
                className="form-input text-sm"
                required
                type="email"
                placeholder="owner@example.org"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>

            <div>
              <label className="form-label" htmlFor="recovery-code-input">
                Emergency Recovery Code
              </label>
              <input
                id="recovery-code-input"
                className="form-input text-sm font-mono tracking-wider"
                required
                maxLength={20}
                placeholder="e.g. 5A92B1C3D4E5F6A7B8C9"
                value={recoveryCode}
                onChange={(event) => setRecoveryCode(event.target.value.toUpperCase())}
              />
              <span className="block text-[11px] text-stone-400 mt-1">
                Each code can only be used once. Save your remaining codes offline. If you have no
                working passkey and no unused recovery code left, an owner or administrator must
                send you a new enrollment invitation — support cannot reset your sign-in for you.
              </span>
            </div>

            {error ? (
              <div
                role="alert"
                className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300"
              >
                ⚠️ {error}
              </div>
            ) : null}

            <button className="btn btn-primary text-xs w-full py-3" disabled={busy} type="submit">
              {busy ? 'Verifying recovery credentials...' : '🛡️ Sign In with Recovery Code'}
            </button>
          </form>
        )}

        <div className="pt-4 border-t border-stone-100 dark:border-stone-800 text-center text-xs text-stone-500">
          First time setting up this instance?{' '}
          <Link
            href="/setup"
            className="font-semibold text-red-600 dark:text-red-400 hover:underline"
          >
            Complete Setup &rarr;
          </Link>
        </div>
      </div>
    </main>
  )
}

function decodeOptions(options: Record<string, unknown>): PublicKeyCredentialRequestOptions {
  return {
    ...options,
    challenge: fromBase64Url(String(options.challenge)),
    allowCredentials: Array.isArray(options.allowCredentials)
      ? options.allowCredentials.map((credential) => ({
          ...(credential as Record<string, unknown>),
          id: fromBase64Url(String((credential as Record<string, unknown>).id)),
        }))
      : undefined,
  } as PublicKeyCredentialRequestOptions
}

function decodeRegistrationOptions(
  options: Record<string, unknown>,
): PublicKeyCredentialCreationOptions {
  const user = options.user as Record<string, unknown>
  return {
    ...options,
    challenge: fromBase64Url(String(options.challenge)),
    user: {
      ...user,
      id: fromBase64Url(String(user.id)),
      name: String(user.name ?? ''),
      displayName: String(user.displayName ?? user.name ?? ''),
    },
    excludeCredentials: Array.isArray(options.excludeCredentials)
      ? options.excludeCredentials.map((credential) => ({
          ...(credential as Record<string, unknown>),
          id: fromBase64Url(String((credential as Record<string, unknown>).id)),
        }))
      : undefined,
  } as PublicKeyCredentialCreationOptions
}

function serializeRegistrationCredential(credential: Credential): Record<string, unknown> {
  const publicKeyCredential = credential as PublicKeyCredential
  const response = publicKeyCredential.response as AuthenticatorAttestationResponse
  return {
    id: publicKeyCredential.id,
    rawId: toBase64Url(publicKeyCredential.rawId),
    type: publicKeyCredential.type,
    response: {
      clientDataJSON: toBase64Url(response.clientDataJSON),
      attestationObject: toBase64Url(response.attestationObject),
      transports: response.getTransports?.(),
    },
    clientExtensionResults: publicKeyCredential.getClientExtensionResults(),
  }
}

function serializeCredential(credential: Credential): Record<string, unknown> {
  const publicKeyCredential = credential as PublicKeyCredential
  const response = publicKeyCredential.response as AuthenticatorAssertionResponse
  return {
    id: publicKeyCredential.id,
    rawId: toBase64Url(publicKeyCredential.rawId),
    type: publicKeyCredential.type,
    response: {
      authenticatorData: toBase64Url(response.authenticatorData),
      clientDataJSON: toBase64Url(response.clientDataJSON),
      signature: toBase64Url(response.signature),
      userHandle: response.userHandle ? toBase64Url(response.userHandle) : undefined,
    },
    clientExtensionResults: publicKeyCredential.getClientExtensionResults(),
  }
}

function fromBase64Url(value: string): ArrayBuffer {
  const padded = value
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(value.length / 4) * 4, '=')
  return Uint8Array.from(window.atob(padded), (character) => character.charCodeAt(0)).buffer
}

function toBase64Url(value: ArrayBuffer): string {
  let binary = ''
  for (const byte of new Uint8Array(value)) binary += String.fromCharCode(byte)
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
