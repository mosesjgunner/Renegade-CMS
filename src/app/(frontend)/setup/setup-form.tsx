'use client'

import { FormEvent, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'

import { consumeClaimFragment } from '@/modules/operations/claim-handoff'
import {
  createSetupDraftSaver,
  type SetupDraftSaver,
  type SetupDraftSnapshot,
  type SetupDraftTransport,
} from '@/modules/operations/setup-draft-client'
import { useUnsavedWorkGuard } from '@/hooks/useUnsavedWorkGuard'
import { themes } from '@/modules/presentation/registry'
import type { OnboardingInput } from '@/modules/operations/onboarding'
import type { ResourceProfile } from '@/modules/extensions/contracts'

type RegistrationOptions = Omit<
  PublicKeyCredentialCreationOptions,
  'challenge' | 'excludeCredentials' | 'user'
> & {
  challenge: string
  user: PublicKeyCredentialUserEntity & { id: string }
  excludeCredentials?: { id: string; transports?: AuthenticatorTransport[]; type: 'public-key' }[]
}

type SetupResult = {
  recoveryCodes?: string[]
  onboarding?: {
    publicUrl: string
    adminUrl: string
    studioUrl?: string
    configuredCapabilities: string[]
    needsConfiguration: string[]
    availableLater: string[]
    systemHealth: string
  }
}

type ReadinessResponse = {
  readiness: {
    ready: boolean
    database: 'connected' | 'disconnected'
    migrationState: 'applied' | 'pending' | 'uninitialized'
    appliedMigrations: number
    totalMigrations: number
    recoveryAction?: string
  }
  providers: Record<string, { name: string; status: string; message: string; recovery?: string }>
}

const localeOptions = [
  'en-US',
  'en-GB',
  'es-ES',
  'es-MX',
  'fr-FR',
  'de-DE',
  'pt-BR',
  'pt-PT',
  'it-IT',
  'nl-NL',
  'pl-PL',
  'sv-SE',
  'da-DK',
  'nb-NO',
  'fi-FI',
  'cs-CZ',
  'hu-HU',
  'ro-RO',
  'tr-TR',
  'ru-RU',
  'uk-UA',
  'hi-IN',
  'ar-EG',
  'ja-JP',
  'ko-KR',
  'zh-CN',
  'zh-TW',
  'id-ID',
  'vi-VN',
  'th-TH',
]

function deriveSlug(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '')
}

/**
 * Fetch transport for the draft saver (UXF-033). The saver owns the
 * version threading and conflict resync; this only moves bytes.
 */
const setupDraftTransport: SetupDraftTransport = {
  async get() {
    const response = await fetch('/api/setup/draft', {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) return { draft: null }
    const body = (await response.json()) as { draft?: SetupDraftSnapshot | null }
    return { draft: body.draft ?? null }
  },
  async put(input) {
    const response = await fetch('/api/setup/draft', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(input),
    })
    const body = (await response.json().catch(() => ({}))) as { draft?: SetupDraftSnapshot }
    if (response.ok && body.draft) return { ok: true, draft: body.draft }
    return { ok: false, status: response.status }
  },
}

const steps = ['Secure owner', 'Site identity', 'Brand & starter', 'Features', 'Finish']
const optionalConnections = [
  ['email', 'Email'],
  ['ai', 'AI'],
  ['social', 'Social'],
  ['commerce', 'Commerce'],
  ['analytics', 'Analytics'],
  ['networking', 'Networking'],
] as const

export function SetupForm({
  initialEmail,
  appUrl,
  installedProfile,
  resumeEmail,
}: {
  initialEmail: string
  appUrl: string
  installedProfile: ResourceProfile
  resumeEmail?: string
}) {
  const resuming = Boolean(resumeEmail)
  const [step, setStep] = useState(0)
  const [email, setEmail] = useState(resumeEmail ?? initialEmail)
  const [token, setToken] = useState('')
  const [slugTouched, setSlugTouched] = useState(false)
  const [readiness, setReadiness] = useState<ReadinessResponse | 'error' | null>(null)
  const [form, setForm] = useState<OnboardingInput>({
    name: '',
    slug: '',
    description: '',
    primaryUrl: appUrl,
    locale: 'en-US',
    timezone:
      typeof Intl !== 'undefined'
        ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
        : 'UTC',
    themeId: 'neutral-starter',
    starterType: 'creator-publication',
    // The site feature profile has only two settings; a Lean server install
    // defaults to Lean features, every larger install to Standard features.
    featureProfile: installedProfile === 'Lean' ? 'Lean' : 'Standard',
    optionalConnections: [],
    starterContent: true,
    // Site visibility (UXI-06): the explicit launch choice. The site
    // starts public unless the owner picks a holding page here.
    siteVisibility: 'public',
    publishingDefaults: {
      indexingMode: 'index',
      commentsPolicy: 'open',
      visibility: 'public',
    },
  })
  const [error, setError] = useState<string>()
  const [result, setResult] = useState<SetupResult>()
  const [busy, setBusy] = useState(false)
  // Server-side setup draft (UXI-02): non-secret answers persist server-side
  // so a refresh/reopen resumes at the last safe checkpoint. The bootstrap
  // token is NEVER part of the draft — it stays only in this tab's state.
  const [operationId] = useState<string>(() =>
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `setup-${Date.now()}`,
  )
  // Draft-conflict banner (UXF-033): its own state, NOT the shared
  // `error` state (which belongs to final-submit errors), so a later
  // successful checkpoint save can clear it.
  const [draftConflict, setDraftConflict] = useState(false)
  // Serialized draft saver: one request in flight, version threaded
  // internally, 409s resynced before they are believed (UXF-033).
  const [draftSaver] = useState<SetupDraftSaver>(() =>
    createSetupDraftSaver({
      operationId,
      transport: setupDraftTransport,
      onConflict: () => setDraftConflict(true),
    }),
  )
  const [draftRestored, setDraftRestored] = useState(false)
  // Server-rendered controls must not accept input before React has connected,
  // or while restoring a checkpoint could replace the operator's answers.
  const [setupReady, setSetupReady] = useState(false)
  const [claimReceived, setClaimReceived] = useState(false)
  // Unsaved-work protection (UXI-07): answers typed into this form are
  // guarded against an accidental refresh/close until setup completes.
  // (The server draft also checkpoints them; the guard covers the gap
  // between typing and the next checkpoint save.)
  useUnsavedWorkGuard(!result && (step > 0 || form.name !== '' || token !== ''))

  // UXI-04 fragment claim handoff: the installer's claim link carries the
  // bootstrap token in the URL fragment (#claim=...), which the browser
  // never sends to the server. Read it once, immediately clear it from
  // the address bar and history, and keep it only in this tab's state —
  // the same place a manually pasted token lives. Without JavaScript
  // this never runs and the operator uses the log/CLI fallback instead.
  useEffect(() => {
    const claimed = consumeClaimFragment(window.location, window.history)
    if (claimed) {
      setToken(claimed)
      setClaimReceived(true)
    }
  }, [])
  const canContinue = useMemo(() => {
    if (step === 0) return resuming || Boolean(token && email)
    if (step === 1)
      return Boolean(form.name && form.slug && form.primaryUrl && form.locale && form.timezone)
    return true
  }, [email, form, resuming, step, token])

  // Restore the server draft once, on load. A draft belongs to this
  // browser's claim (or its enrollment session); a foreign draft simply
  // reads as no draft, and the form starts fresh.
  useEffect(() => {
    let cancelled = false
    draftSaver
      .restore()
      .then((draft) => {
        if (cancelled || !draft) return
        const answers = draft.answers as Partial<OnboardingInput> | undefined
        if (answers) {
          setForm((current) => ({ ...current, ...answers }))
          if (answers.slug && answers.name && answers.slug !== deriveSlug(answers.name)) {
            setSlugTouched(true)
          }
        }
        if (draft.ownerEmail) setEmail(draft.ownerEmail)
        if (typeof draft.currentStep === 'number') {
          setStep(Math.min(Math.max(draft.currentStep, 0), steps.length - 1))
        }
        setDraftRestored(true)
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setSetupReady(true)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Checkpoint the current answers at a step transition. The saver
  // serializes saves and threads the version itself, so firing without
  // awaiting is safe; a genuine another-tab conflict surfaces through
  // the saver's onConflict, and a successful save clears the banner.
  function saveCheckpoint(nextStep: number) {
    void draftSaver
      .save({ ownerEmail: email || undefined, answers: form, currentStep: nextStep })
      .then((result) => {
        if (result === 'saved') setDraftConflict(false)
      })
  }

  useEffect(() => {
    if (step !== 3 || readiness !== null) return
    let cancelled = false
    fetch('/api/setup/readiness', { credentials: 'same-origin' })
      .then(async (response) => {
        if (!response.ok) throw new Error('readiness unavailable')
        return (await response.json()) as ReadinessResponse
      })
      .then((body) => {
        if (!cancelled) setReadiness(body)
      })
      .catch(() => {
        if (!cancelled) setReadiness('error')
      })
    return () => {
      cancelled = true
    }
  }, [readiness, step])

  function update<K extends keyof OnboardingInput>(key: K, value: OnboardingInput[K]) {
    setForm((current) => ({ ...current, [key]: value }))
  }
  function updateName(value: string) {
    setForm((current) => ({
      ...current,
      name: value,
      slug: slugTouched ? current.slug : deriveSlug(value),
    }))
  }
  function updateSlug(value: string) {
    setSlugTouched(true)
    update('slug', value.toLowerCase())
  }
  function updatePublishingDefault<
    K extends keyof NonNullable<OnboardingInput['publishingDefaults']>,
  >(key: K, value: NonNullable<OnboardingInput['publishingDefaults']>[K]) {
    setForm((current) => ({
      ...current,
      publishingDefaults: {
        ...(current.publishingDefaults ?? {
          indexingMode: 'index',
          commentsPolicy: 'open',
          visibility: 'public',
        }),
        [key]: value,
      },
    }))
  }
  function toggleConnection(connection: (typeof optionalConnections)[number][0]) {
    update(
      'optionalConnections',
      form.optionalConnections.includes(connection)
        ? form.optionalConnections.filter((item) => item !== connection)
        : [...form.optionalConnections, connection],
    )
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!setupReady || !canContinue || busy) return
    if (step < steps.length - 1) {
      const nextStep = step + 1
      setStep(nextStep)
      saveCheckpoint(nextStep)
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      if (!window.PublicKeyCredential) throw new Error('This browser cannot enroll a passkey.')
      const optionsResponse = await fetch('/api/setup/options', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ email, token }),
      })
      const optionsBody = await readJson(optionsResponse)
      if (!optionsResponse.ok)
        throw new Error(optionsBody.error ?? 'Could not start passkey enrollment.')
      let credential: Credential | null = null
      try {
        credential = await navigator.credentials.create({
          publicKey: decodeOptions(optionsBody.options as RegistrationOptions),
        })
      } catch {
        // A cancelled or timed-out device prompt is an ordinary stumble, not
        // a failure: enrollment resumes from the session cookie on retry and
        // every answer entered so far is still on this page.
        throw new Error(
          'Passkey creation was cancelled. Your answers are still here — press the button again when you are ready.',
        )
      }
      if (!credential)
        throw new Error(
          'Passkey creation was cancelled. Your answers are still here — press the button again when you are ready.',
        )
      const completeResponse = await fetch('/api/setup/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ credential: serializeCredential(credential), onboarding: form }),
      })
      const completeBody = await readJson(completeResponse)
      if (!completeResponse.ok)
        throw new Error(completeBody.error ?? 'Setup could not be completed.')
      setResult(completeBody)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Setup could not be completed.')
    } finally {
      setBusy(false)
    }
  }

  if (result?.recoveryCodes && result.onboarding)
    return (
      <Completion
        result={
          result as SetupResult & {
            recoveryCodes: string[]
            onboarding: NonNullable<SetupResult['onboarding']>
          }
        }
      />
    )

  return (
    <main className="max-w-2xl mx-auto px-4 py-12 sm:py-20">
      <div className="surface-card p-6 sm:p-10 space-y-7 shadow-xl">
        <header className="space-y-3">
          <p className="text-xs font-semibold uppercase tracking-widest text-red-700 dark:text-red-300">
            Renegade CMS setup
          </p>
          <h1 className="text-3xl font-bold tracking-tight text-stone-950 dark:text-stone-50 font-display">
            Make this site yours.
          </h1>
          <p className="text-sm text-stone-600 dark:text-stone-400">
            A few choices now create a usable site, private starter content, and a secure owner
            account. Provider credentials can always wait.
          </p>
          {draftRestored ? (
            <p className="text-xs text-blue-700 dark:text-blue-300" role="status">
              Resumed from your saved progress — your earlier answers were restored from this
              installation.
            </p>
          ) : null}
          <ol
            className="grid grid-cols-5 gap-1 text-[10px] sm:text-xs text-stone-500"
            aria-label="Setup progress"
          >
            {steps.map((label, index) => (
              <li
                key={label}
                className={index <= step ? 'font-semibold text-red-700 dark:text-red-300' : ''}
              >
                {index + 1}. {label}
              </li>
            ))}
          </ol>
        </header>
        <form className="space-y-5" onSubmit={submit} aria-busy={!setupReady}>
          {!setupReady ? (
            <p className="text-sm text-stone-600 dark:text-stone-400" role="status">
              Loading setup and checking for saved progress…
            </p>
          ) : null}
          <fieldset disabled={!setupReady} className="space-y-5 min-w-0">
            {step === 0 ? (
              <OwnerStep
                email={email}
                setEmail={setEmail}
                token={token}
                setToken={setToken}
                resuming={resuming}
                claimReceived={claimReceived}
              />
            ) : null}
            {step === 1 ? (
              <IdentityStep
                form={form}
                update={update}
                onNameChange={updateName}
                onSlugChange={updateSlug}
              />
            ) : null}
            {step === 2 ? <BrandStep form={form} update={update} /> : null}
            {step === 3 ? (
              <FeatureStep
                form={form}
                update={update}
                updatePublishingDefault={updatePublishingDefault}
                toggleConnection={toggleConnection}
                readiness={readiness}
                installedProfile={installedProfile}
              />
            ) : null}
            {step === 4 ? <ReviewStep form={form} email={email} readiness={readiness} /> : null}
            {error ? (
              <div
                role="alert"
                className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300"
              >
                {error}
              </div>
            ) : null}
            {draftConflict ? (
              <div
                role="alert"
                className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300"
              >
                This setup was changed in another tab. Reload the page to pick up the latest answers
                before continuing.
              </div>
            ) : null}
            <div className="flex gap-3 pt-2">
              {step > 0 ? (
                <button
                  className="btn btn-secondary text-xs"
                  type="button"
                  onClick={() => {
                    const previousStep = step - 1
                    setStep(previousStep)
                    saveCheckpoint(previousStep)
                  }}
                  disabled={busy}
                >
                  Back
                </button>
              ) : null}
              <button
                className="btn btn-primary text-xs flex-1 py-3"
                disabled={!setupReady || !canContinue || busy}
                type="submit"
              >
                {step === steps.length - 1
                  ? busy
                    ? 'Creating your site-'
                    : 'Enroll passkey & create site'
                  : 'Continue'}
              </button>
            </div>
          </fieldset>
        </form>
      </div>
    </main>
  )
}

function OwnerStep({
  email,
  setEmail,
  token,
  setToken,
  resuming,
  claimReceived,
}: {
  email: string
  setEmail: (value: string) => void
  token: string
  setToken: (value: string) => void
  resuming: boolean
  claimReceived?: boolean
}) {
  const [hasPasskeySupport, setHasPasskeySupport] = useState(false)
  useEffect(() => {
    setHasPasskeySupport(Boolean(window.PublicKeyCredential))
  }, [])

  if (resuming) {
    return (
      <section className="space-y-4">
        <div className="flex items-center justify-between border-b pb-2 dark:border-stone-800">
          <h2 className="font-semibold text-lg">1. Secure owner & admin creation</h2>
          <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300">
            In progress
          </span>
        </div>
        <p className="text-sm text-stone-600 dark:text-stone-400">
          Setup already started for <strong>{email}</strong> in this browser. Continue and finish
          the passkey step at the end — nothing needs to be recovered, and the one-time token is not
          needed again.
        </p>
      </section>
    )
  }

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between border-b pb-2 dark:border-stone-800">
        <h2 className="font-semibold text-lg">1. Secure owner & admin creation</h2>
        <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
          Ready
        </span>
      </div>
      <p className="text-sm text-stone-600 dark:text-stone-400">
        The one-time bootstrap token proves local operator access. Your first admin account will be
        enrolled with passkey credentials after you confirm your choices.
      </p>
      {claimReceived ? (
        <p className="text-xs text-emerald-700 dark:text-emerald-300" role="status">
          Claim received from your installer link — the token was read from the link and removed
          from the address bar. It is filled in below; just add your owner email.
        </p>
      ) : null}

      <div className="p-3 rounded-xl border bg-stone-50 dark:bg-stone-900 border-stone-200 dark:border-stone-800 space-y-1.5 text-xs">
        <div className="flex items-center justify-between font-medium">
          <span>Browser Passkey / WebAuthn Support:</span>
          {hasPasskeySupport ? (
            <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
              ✓ Available in this browser
            </span>
          ) : (
            <span className="text-amber-700 dark:text-amber-400 font-semibold">
              ⚠ Not detected — enrollment at the final step will confirm
            </span>
          )}
        </div>
        <p className="text-stone-600">
          Normal admin sign-in occurs at <code className="font-mono">/login</code> via passkey.
          Emergency recovery codes will be generated at completion for fallback access.
        </p>
      </div>

      <Field label="Bootstrap token" badge="Required">
        <input
          className="form-input text-sm font-mono"
          required
          value={token}
          onChange={(event) => setToken(event.target.value)}
          placeholder="Filled by your installer claim link, or paste the one-time token"
        />
      </Field>
      <p className="text-[11px] text-stone-500">
        No claim link? On the server, the token is in the web container log (grep for “setup token”)
        or a fresh one comes from <code className="font-mono">npm run installation:recover</code> —
        paste it above. That log path is the fallback; the claim link is the normal handoff.
      </p>
      <Field label="Owner email" badge="Required">
        <input
          className="form-input text-sm"
          required
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="admin@example.org"
        />
      </Field>
    </section>
  )
}

function IdentityStep({
  form,
  update,
  onNameChange,
  onSlugChange,
}: {
  form: OnboardingInput
  update: <K extends keyof OnboardingInput>(key: K, value: OnboardingInput[K]) => void
  onNameChange: (value: string) => void
  onSlugChange: (value: string) => void
}) {
  const timezones = useMemo(() => {
    try {
      const values = Intl.supportedValuesOf('timeZone')
      return form.timezone && !values.includes(form.timezone) ? [form.timezone, ...values] : values
    } catch {
      return [form.timezone || 'UTC']
    }
  }, [form.timezone])
  const locales = useMemo(
    () =>
      form.locale && !localeOptions.includes(form.locale)
        ? [form.locale, ...localeOptions]
        : localeOptions,
    [form.locale],
  )
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between border-b pb-2 dark:border-stone-800">
        <h2 className="font-semibold text-lg">2. Site identity, domain & locale</h2>
        <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300">
          Configuration
        </span>
      </div>
      <Field label="Site or publication name" badge="Required">
        <input
          className="form-input text-sm"
          required
          value={form.name}
          onChange={(event) => onNameChange(event.target.value)}
          placeholder="e.g. Renegade Dispatch"
        />
      </Field>
      <Field label="Description" badge="Optional">
        <textarea
          className="form-input text-sm"
          rows={3}
          value={form.description}
          onChange={(event) => update('description', event.target.value)}
          placeholder="What will this site be for?"
        />
      </Field>
      <div className="grid sm:grid-cols-2 gap-4">
        <div className="space-y-1">
          <Field label="Site slug" badge="Required">
            <input
              className="form-input text-sm font-mono"
              required
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              value={form.slug}
              onChange={(event) => onSlugChange(event.target.value)}
              placeholder="renegade-dispatch"
            />
          </Field>
          <p className="text-[11px] text-stone-500">
            Filled in from the site name. Change it only if you need a different short identity.
          </p>
        </div>
        <Field label="Primary URL" badge="Required">
          <input
            className="form-input text-sm"
            required
            type="url"
            value={form.primaryUrl}
            onChange={(event) => update('primaryUrl', event.target.value)}
            placeholder="https://example.org"
          />
        </Field>
        <Field label="Locale" badge="Required">
          <select
            className="form-input text-sm"
            required
            value={form.locale}
            onChange={(event) => update('locale', event.target.value)}
          >
            {locales.map((locale) => (
              <option key={locale} value={locale}>
                {locale}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Timezone" badge="Required">
          <select
            className="form-input text-sm"
            required
            value={form.timezone}
            onChange={(event) => update('timezone', event.target.value)}
          >
            {timezones.map((timezone) => (
              <option key={timezone} value={timezone}>
                {timezone.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </section>
  )
}

function BrandStep({
  form,
  update,
}: {
  form: OnboardingInput
  update: <K extends keyof OnboardingInput>(key: K, value: OnboardingInput[K]) => void
}) {
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between border-b pb-2 dark:border-stone-800">
        <h2 className="font-semibold text-lg">3. Starter, theme & content</h2>
        <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300">
          Presentation
        </span>
      </div>
      <p className="text-sm text-stone-600 dark:text-stone-400">
        Choose a theme and starter recipe. You can customize colors, fonts, and assets in Site
        Settings anytime.
      </p>
      <div className="grid sm:grid-cols-2 gap-3">
        {Object.values(themes).map((theme) => (
          <Choice
            key={theme.id}
            checked={form.themeId === theme.id}
            onChange={() => update('themeId', theme.id)}
            title={theme.label}
            detail={theme.description}
          />
        ))}
      </div>
      <Field label="Starter site type" badge="Required">
        <select
          className="form-input text-sm"
          value={form.starterType}
          onChange={(event) => {
            const nextType = event.target.value as OnboardingInput['starterType']
            update('starterType', nextType)
            if (nextType === 'publication-community') {
              update('themeId', 'neutral-starter')
            } else if (nextType === 'campaign-commerce') {
              update('themeId', 'renegade-party')
            }
          }}
        >
          <option value="publication-community">
            ★ Publication / Community Starter (The Vanguard Chronicle)
          </option>
          <option value="campaign-commerce">
            ★ Campaign / Commerce Starter (Forward for the People)
          </option>
          <option value="media-podcast">Podcast / media</option>
          <option value="creator-publication">Creator / publication</option>
          <option value="business">Business</option>
          <option value="nonprofit-community">Nonprofit / community</option>
          <option value="portfolio">Portfolio</option>
          <option value="blank-minimal">Blank / minimal</option>
        </select>
      </Field>
      <div className="pt-2">
        <label className="flex items-start gap-3 text-sm p-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50/50 dark:bg-stone-900/50">
          <input
            type="checkbox"
            className="mt-0.5 h-6 w-6 shrink-0"
            checked={form.starterContent}
            onChange={(event) => update('starterContent', event.target.checked)}
          />
          <div>
            <span className="font-medium text-stone-900 dark:text-stone-100">
              Create starter pages and sample content
            </span>
            <span className="block text-xs text-stone-500">
              Provisions home, about, contact, privacy, and initial sample draft content. (Optional)
            </span>
          </div>
        </label>
      </div>
    </section>
  )
}

function ReadinessCards({ readiness }: { readiness: ReadinessResponse | 'error' | null }) {
  if (readiness === null) {
    return (
      <p className="text-xs text-stone-500" role="status">
        Checking the database and storage now…
      </p>
    )
  }
  if (readiness === 'error') {
    return (
      <p className="text-xs text-amber-700 dark:text-amber-300" role="status">
        Could not check the database and storage just now — the server did not answer. You can
        continue; setup checks again when you finish, and nothing here is marked verified until it
        does.
      </p>
    )
  }
  const { readiness: state, providers } = readiness
  const database = providers.database
  const storage = providers.storage
  const audioEngine = providers.audioEngine
  const databaseDetail =
    state.migrationState === 'applied'
      ? `Connected. Schema migrations applied (${state.appliedMigrations}/${state.totalMigrations}).`
      : (state.recoveryAction ?? database?.message ?? 'Not ready.')
  const cards = [
    {
      name: 'PostgreSQL Database',
      ok: database?.status === 'validated',
      detail: databaseDetail,
    },
    {
      name: 'Primary Storage',
      ok: storage?.status === 'validated',
      detail: storage?.message ?? 'Not checked.',
    },
    {
      name: 'Audio engine',
      ok: audioEngine?.status === 'validated',
      detail: audioEngine?.message ?? 'Not checked.',
    },
  ]
  return (
    <div className="grid sm:grid-cols-2 gap-2 text-xs">
      {cards.map((card) => (
        <div
          key={card.name}
          className={`p-3 rounded-lg border ${
            card.ok
              ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/20'
              : 'border-red-200 dark:border-red-800 bg-red-50/50 dark:bg-red-950/20'
          }`}
        >
          <div className="font-semibold flex items-center justify-between">
            <span>{card.name}</span>
            <span>{card.ok ? '✓ Verified' : '✗ Needs attention'}</span>
          </div>
          <p className="mt-1 text-[11px] text-stone-600 dark:text-stone-400">{card.detail}</p>
        </div>
      ))}
    </div>
  )
}

function FeatureStep({
  form,
  update,
  updatePublishingDefault,
  toggleConnection,
  readiness,
  installedProfile,
}: {
  form: OnboardingInput
  update: <K extends keyof OnboardingInput>(key: K, value: OnboardingInput[K]) => void
  updatePublishingDefault: <K extends keyof NonNullable<OnboardingInput['publishingDefaults']>>(
    key: K,
    value: NonNullable<OnboardingInput['publishingDefaults']>[K],
  ) => void
  toggleConnection: (key: (typeof optionalConnections)[number][0]) => void
  readiness: ReadinessResponse | 'error' | null
  installedProfile: ResourceProfile
}) {
  return (
    <section className="space-y-5">
      <div className="flex items-center justify-between border-b pb-2 dark:border-stone-800">
        <h2 className="font-semibold text-lg">4. Profile, providers & publishing defaults</h2>
        <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
          Operations
        </span>
      </div>

      {/* Site feature profile (not the server's resource profile) */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="form-label">Site features</span>
          <span className="text-[10px] uppercase font-bold text-red-600 bg-red-50 dark:bg-red-950/60 px-1.5 py-0.5 rounded">
            Required
          </span>
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
          <Choice
            checked={form.featureProfile === 'Lean'}
            onChange={() => update('featureProfile', 'Lean')}
            title="Lean"
            detail="Core publishing only. Media processing and site quality scanning stay off until you turn them on."
          />
          <Choice
            checked={form.featureProfile === 'Standard'}
            onChange={() => update('featureProfile', 'Standard')}
            title="Standard"
            detail="Core publishing plus media processing, site quality scanning, and background automation."
          />
        </div>
        <p className="text-[11px] text-stone-500">
          This controls site features only. The server itself was installed with the{' '}
          {installedProfile} resource profile, chosen by the installer for this host — setup does
          not change it.
        </p>
      </div>

      {/* Required Providers — live readiness, never static claims */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="form-label">Required infrastructure providers</span>
          <span className="text-[10px] uppercase font-bold text-blue-600 bg-blue-50 dark:bg-blue-950/60 px-1.5 py-0.5 rounded">
            Live check
          </span>
        </div>
        <ReadinessCards readiness={readiness} />
      </div>

      {/* Optional Providers */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="form-label">Optional connections</span>
          <span className="text-[10px] uppercase font-bold text-stone-500 bg-stone-100 dark:bg-stone-800 px-1.5 py-0.5 rounded">
            Skippable
          </span>
        </div>
        <p className="text-xs text-stone-500 dark:text-stone-400">
          Never show provider success before validation. These remain unconfigured and skippable
          until verified in Admin Studio.
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {optionalConnections.map(([key, label]) => (
            <label
              key={key}
              className="rounded-lg border border-stone-200 dark:border-stone-700 p-2.5 text-xs flex items-center justify-between cursor-pointer hover:bg-stone-50 dark:hover:bg-stone-800"
            >
              <div className="flex items-center">
                <input
                  className="mr-2 h-6 w-6 shrink-0"
                  type="checkbox"
                  checked={form.optionalConnections.includes(key)}
                  onChange={() => toggleConnection(key)}
                />
                <span>{label}</span>
              </div>
              <span className="text-[10px] text-stone-400">Skippable</span>
            </label>
          ))}
        </div>
      </div>

      {/* Publishing Defaults */}
      <div className="space-y-3 pt-2 border-t border-stone-200 dark:border-stone-800">
        <div className="flex items-center justify-between">
          <span className="form-label">Publishing defaults</span>
          <span className="text-[10px] uppercase font-bold text-stone-500 bg-stone-100 dark:bg-stone-800 px-1.5 py-0.5 rounded">
            Optional
          </span>
        </div>
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Search indexing" badge="Optional">
            <select
              className="form-input text-xs"
              value={form.publishingDefaults?.indexingMode ?? 'index'}
              onChange={(e) =>
                updatePublishingDefault('indexingMode', e.target.value as 'index' | 'noindex')
              }
            >
              <option value="index">Index (Search engines allowed)</option>
              <option value="noindex">No Index (Private/hidden)</option>
            </select>
          </Field>
          <Field label="Comments policy" badge="Optional">
            <select
              className="form-input text-xs"
              value={form.publishingDefaults?.commentsPolicy ?? 'open'}
              onChange={(e) =>
                updatePublishingDefault(
                  'commentsPolicy',
                  e.target.value as 'open' | 'members' | 'closed',
                )
              }
            >
              <option value="open">Open (Immediate)</option>
              <option value="members">Members only</option>
              <option value="closed">Closed (Disabled)</option>
            </select>
          </Field>
          <Field label="Default post visibility" badge="Optional">
            <select
              className="form-input text-xs"
              value={form.publishingDefaults?.visibility ?? 'public'}
              onChange={(e) =>
                updatePublishingDefault('visibility', e.target.value as 'public' | 'members-only')
              }
            >
              <option value="public">Public (Open to web)</option>
              <option value="members-only">Members-only</option>
            </select>
          </Field>
        </div>
      </div>

      {/* Site visibility / launch choice (UXI-06) */}
      <div className="space-y-3 pt-2 border-t border-stone-200 dark:border-stone-800">
        <div className="flex items-center justify-between">
          <span className="form-label">Who can see your site?</span>
          <span className="text-[10px] uppercase font-bold text-stone-500 bg-stone-100 dark:bg-stone-800 px-1.5 py-0.5 rounded">
            Launch choice
          </span>
        </div>
        <p className="text-xs text-stone-500 dark:text-stone-400">
          This is the whole site, not a single post. You can change it later in guided setup.
        </p>
        <div className="grid sm:grid-cols-3 gap-3">
          <Choice
            checked={(form.siteVisibility ?? 'public') === 'public'}
            onChange={() => update('siteVisibility', 'public')}
            title="Make site public"
            detail="Anyone can read your published pages as soon as setup finishes."
          />
          <Choice
            checked={form.siteVisibility === 'coming-soon'}
            onChange={() => update('siteVisibility', 'coming-soon')}
            title="Coming soon"
            detail="Visitors see a holding page with your site name and no content. You can still preview while signed in."
          />
          <Choice
            checked={form.siteVisibility === 'private'}
            onChange={() => update('siteVisibility', 'private')}
            title="Keep working privately"
            detail="Visitors see a holding page with a sign-in link. Only people with site access can preview."
          />
        </div>
      </div>
    </section>
  )
}

function ReviewStep({
  form,
  email,
  readiness,
}: {
  form: OnboardingInput
  email: string
  readiness: ReadinessResponse | 'error' | null
}) {
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between border-b pb-2 dark:border-stone-800">
        <h2 className="font-semibold text-lg">5. Review & passkey enrollment</h2>
        <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
          Ready to finish
        </span>
      </div>
      <p className="text-sm text-stone-600 dark:text-stone-400">
        Confirming will enroll your passkey for{' '}
        <strong className="text-stone-900 dark:text-stone-100">{email}</strong> and provision your
        site, starter content, and publishing defaults.
      </p>
      <dl className="grid grid-cols-2 gap-3 text-xs bg-stone-50 dark:bg-stone-900/50 p-4 rounded-xl border border-stone-200 dark:border-stone-800">
        <div>
          <dt className="text-stone-500 font-medium">Site Name</dt>
          <dd className="font-semibold text-stone-900 dark:text-stone-100">
            {form.name || '(Default)'}
          </dd>
        </div>
        <div>
          <dt className="text-stone-500 font-medium">Primary URL</dt>
          <dd className="font-mono text-stone-900 dark:text-stone-100">{form.primaryUrl}</dd>
        </div>
        <div>
          <dt className="text-stone-500 font-medium">Site Features</dt>
          <dd className="font-semibold text-stone-900 dark:text-stone-100">
            {form.featureProfile}
          </dd>
        </div>
        <div>
          <dt className="text-stone-500 font-medium">Starter Site</dt>
          <dd className="text-stone-900 dark:text-stone-100">{form.starterType}</dd>
        </div>
        <div>
          <dt className="text-stone-500 font-medium">Locale & Timezone</dt>
          <dd className="text-stone-900 dark:text-stone-100">
            {form.locale} ({form.timezone})
          </dd>
        </div>
        <div>
          <dt className="text-stone-500 font-medium">Publishing Defaults</dt>
          <dd className="text-stone-900 dark:text-stone-100">
            {form.publishingDefaults?.indexingMode ?? 'index'} /{' '}
            {form.publishingDefaults?.commentsPolicy ?? 'open'}
          </dd>
        </div>
        <div>
          <dt className="text-stone-500 font-medium">Who can see the site</dt>
          <dd className="text-stone-900 dark:text-stone-100">
            {form.siteVisibility === 'coming-soon'
              ? 'Coming soon — visitors see a holding page'
              : form.siteVisibility === 'private'
                ? 'Private — keep working privately'
                : 'Public — make site public'}
          </dd>
        </div>
        <div>
          <dt className="text-stone-500 font-medium">Required Providers</dt>
          <dd className="font-medium">
            {readiness && readiness !== 'error'
              ? readiness.readiness.ready
                ? 'Database & storage verified'
                : 'Needs attention — see previous step'
              : 'Checked again when you finish'}
          </dd>
        </div>
        <div>
          <dt className="text-stone-500 font-medium">Optional Connections</dt>
          <dd className="text-stone-600 dark:text-stone-400">
            {form.optionalConnections.length
              ? form.optionalConnections.join(', ')
              : 'None (Deferred)'}
          </dd>
        </div>
      </dl>
    </section>
  )
}
function Completion({
  result,
}: {
  result: SetupResult & {
    recoveryCodes: string[]
    onboarding: NonNullable<SetupResult['onboarding']>
  }
}) {
  const { onboarding } = result
  const [acknowledged, setAcknowledged] = useState(false)
  const [copied, setCopied] = useState(false)
  const codesText = result.recoveryCodes.join('\n')

  async function copyCodes() {
    try {
      await navigator.clipboard.writeText(codesText)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  function downloadCodes() {
    const blob = new Blob(
      [
        'Renegade CMoS emergency recovery codes\n',
        'Each code signs you in once if you lose your passkey device.\n',
        'Store this file in your password manager. Treat it like a password.\n\n',
        codesText,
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

  return (
    <main className="max-w-2xl mx-auto px-4 py-12 sm:py-20">
      <div className="surface-card p-8 sm:p-10 space-y-7 shadow-xl">
        <header>
          <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
            Setup complete
          </p>
          <h1 className="text-3xl font-bold font-display">Your site is ready to shape.</h1>
        </header>
        <section className="grid sm:grid-cols-2 gap-4 text-sm">
          <a className="rounded-xl border p-4 hover:border-red-400" href={onboarding.publicUrl}>
            Public site
            <br />
            <span className="text-stone-500">{onboarding.publicUrl}</span>
          </a>
          <Link className="rounded-xl border p-4 hover:border-red-400" href="/admin">
            Admin Studio
            <br />
            <span className="text-stone-500">{onboarding.adminUrl}</span>
          </Link>
        </section>
        <section>
          <h2 className="font-semibold mb-2">System health</h2>
          <p className="text-sm text-stone-600 dark:text-stone-400">{onboarding.systemHealth}</p>
        </section>
        <Summary title="Enabled capabilities" items={onboarding.configuredCapabilities} />
        <Summary
          title="Connections that need configuration"
          items={onboarding.needsConfiguration}
        />
        <Summary title="Available whenever you are ready" items={onboarding.availableLater} />
        <section>
          <h2 className="font-semibold mb-2">Save emergency recovery codes</h2>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
            Store these offline — they are shown only once, and any single code signs you in once if
            you lose your passkey device. If this screen is lost, sign in and generate a fresh set
            from Security settings; generating a new set makes these codes stop working. Browser
            setup is now permanently locked.
          </p>
          <ul className="grid grid-cols-2 gap-2 font-mono text-xs">
            {result.recoveryCodes.map((code) => (
              <li key={code} className="rounded border p-2 text-center">
                {code}
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={copyCodes} className="btn btn-secondary text-xs">
              {copied ? 'Copied ✓' : 'Copy all codes'}
            </button>
            <button type="button" onClick={downloadCodes} className="btn btn-secondary text-xs">
              Download as file
            </button>
          </div>
          <label className="mt-3 flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
              className="mt-0.5 h-6 w-6 shrink-0"
            />
            <span>I saved these codes somewhere safe.</span>
          </label>
        </section>
        <section>
          <h2 className="font-semibold mb-2">Production HTTPS boundary</h2>
          <p className="text-sm text-stone-600 dark:text-stone-400">
            Renegade listens on its private loopback port. Put Caddy, Nginx, Traefik, or an
            equivalent reverse proxy in front of it for TLS, and in trusted proxy mode have that
            proxy replace forwarded headers before sending requests to Renegade. Do not expose the
            application listener directly to the internet. The step-by-step managed Caddy path and
            the existing-proxy variant live in docs/operations/reverse-proxy.md. Public HTTPS is
            only reported ready when the DNS, certificate, and proxy checks actually pass — a failed
            check is shown as a failure, never as ready.
          </p>
        </section>
        {onboarding.studioUrl ? (
          <div className="flex gap-3 items-center">
            <Link
              href={onboarding.studioUrl}
              aria-disabled={!acknowledged}
              className={`btn btn-primary text-xs ${acknowledged ? '' : 'pointer-events-none opacity-50'}`}
            >
              Open your Studio
            </Link>
          </div>
        ) : null}
        <div className="flex gap-3 items-center">
          <Link
            href="/admin"
            aria-disabled={!acknowledged}
            className={`btn btn-primary text-xs ${acknowledged ? '' : 'pointer-events-none opacity-50'}`}
          >
            Open Admin Studio
          </Link>
          <a href={onboarding.publicUrl} className="btn btn-secondary text-xs">
            View your site
          </a>
          {!acknowledged ? (
            <span className="text-xs text-stone-500">
              Confirm you saved the recovery codes to continue.
            </span>
          ) : null}
        </div>
      </div>
    </main>
  )
}
function Summary({ title, items }: { title: string; items: string[] }) {
  return (
    <section>
      <h2 className="font-semibold mb-2">{title}</h2>
      <p className="text-sm text-stone-600 dark:text-stone-400">
        {items.length ? items.join(' - ') : 'None'}
      </p>
    </section>
  )
}
function Field({
  label,
  badge,
  children,
}: {
  label: string
  badge?: 'Required' | 'Optional'
  children: React.ReactNode
}) {
  return (
    <label className="block space-y-1">
      <div className="flex items-center justify-between">
        <span className="form-label">{label}</span>
        {badge ? (
          <span
            className={`text-[10px] uppercase font-bold px-1.5 py-0.5 rounded ${
              badge === 'Required'
                ? 'text-red-700 bg-red-50 dark:bg-red-950/60'
                : 'text-stone-700 bg-stone-100 dark:bg-stone-800'
            }`}
          >
            {badge}
          </span>
        ) : null}
      </div>
      {children}
    </label>
  )
}
function Choice({
  checked,
  onChange,
  title,
  detail,
}: {
  checked: boolean
  onChange: () => void
  title: string
  detail: string
}) {
  return (
    <label
      className={`rounded-xl border p-4 cursor-pointer ${checked ? 'border-red-500 bg-red-50/60 dark:bg-red-950/20' : 'border-stone-200 dark:border-stone-700'}`}
    >
      <input className="mr-2 h-6 w-6 shrink-0" type="radio" checked={checked} onChange={onChange} />{' '}
      <span className="font-medium">{title}</span>
      <span className="block text-xs text-stone-500 mt-1">{detail}</span>
    </label>
  )
}
async function readJson(
  response: Response,
): Promise<{ error?: string; options?: RegistrationOptions } & SetupResult> {
  return response.json() as Promise<{ error?: string; options?: RegistrationOptions } & SetupResult>
}
function decodeOptions(options: RegistrationOptions): PublicKeyCredentialCreationOptions {
  return {
    ...options,
    challenge: fromBase64Url(options.challenge),
    user: { ...options.user, id: fromBase64Url(options.user.id) },
    excludeCredentials: options.excludeCredentials?.map((credential) => ({
      ...credential,
      id: fromBase64Url(credential.id),
    })),
  }
}
function serializeCredential(credential: Credential): Record<string, unknown> {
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
function fromBase64Url(value: string): ArrayBuffer {
  const padded = value
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(value.length / 4) * 4, '=')
  const binary = window.atob(padded)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0)).buffer
}
function toBase64Url(value: ArrayBuffer): string {
  const bytes = new Uint8Array(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
