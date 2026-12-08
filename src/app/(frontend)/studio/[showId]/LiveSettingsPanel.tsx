'use client'

import { useEffect, useState, type FormEvent } from 'react'

import {
  DisabledWithReason,
  FormField,
  FormStatusSummary,
  SaveStateIndicator,
  type FormProblem,
} from '@/modules/admin/forms'
import { saveHttpError, useSaveState } from '@/modules/admin/forms/useSaveState'
import {
  buildSetProfilePayload,
  emptyLiveSettingsFormState,
  LIVE_BITRATE_OPTIONS,
  parseInitialState,
  readLiveSettingsResponse,
  validateLiveSettingsForm,
  type LiveSettingsErrors,
  type LiveSettingsField,
  type LiveSettingsFormState,
} from '@/modules/podcast-studio/live/live-settings-form'

const FIELD_LABELS: Record<LiveSettingsField, string> = {
  sourceUrl: 'Server address (stream URL)',
  title: 'Stream title',
  bitrateKbps: 'Sound quality (bitrate)',
  credentialEnvName: 'Environment variable name',
}

export function LiveSettingsPanel({ showId }: { showId: string }) {
  return <ShowLiveSettings key={showId} showId={showId} />
}

function ShowLiveSettings({ showId }: { showId: string }) {
  const [state, setState] = useState<LiveSettingsFormState>(emptyLiveSettingsFormState)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [baseline, setBaseline] = useState<LiveSettingsFormState>(emptyLiveSettingsFormState)
  const dirty = (Object.keys(state) as (keyof LiveSettingsFormState)[]).some(
    (key) => state[key] !== baseline[key],
  )
  const [errors, setErrors] = useState<LiveSettingsErrors>({})
  const [signInAgain, setSignInAgain] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [unknownOutcome, setUnknownOutcome] = useState(false)
  const { state: saveState, isSaving, save, reset } = useSaveState()

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError(null)
    setSignInAgain(false)
    void fetch(`/api/podcast-studio/live?showId=${encodeURIComponent(showId)}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.status === 401) {
          if (!controller.signal.aborted) setSignInAgain(true)
          throw new Error('Sign in to load this show’s settings.')
        }
        if (!response.ok)
          throw new Error('Could not load live settings. Check your access or try again.')
        const result = readLiveSettingsResponse(await response.json().catch(() => null), showId)
        if (!result)
          throw new Error('The server returned an incomplete settings response. Try loading again.')
        if (!controller.signal.aborted) {
          const loaded = parseInitialState(result.streamProfile)
          setState(loaded)
          setBaseline(loaded)
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setLoadError(cause instanceof Error ? cause.message : 'Could not load live settings.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [showId, loadAttempt])

  const patch = (partial: Partial<LiveSettingsFormState>) => {
    setState((current) => ({ ...current, ...partial }))
    setErrors((current) => {
      const next = { ...current }
      for (const key of Object.keys(partial) as LiveSettingsField[]) delete next[key]
      if (partial.useEnvCredential === false) delete next.credentialEnvName
      return next
    })
    reset()
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!dirty || isSaving || unknownOutcome) return
    const nextErrors = validateLiveSettingsForm(state)
    setErrors(nextErrors)
    const first = (Object.keys(FIELD_LABELS) as LiveSettingsField[]).find(
      (field) => nextErrors[field],
    )
    if (first) {
      if (first === 'credentialEnvName') setAdvanced(true)
      requestAnimationFrame(() => document.getElementById(`live-settings-${first}`)?.focus())
      return
    }
    setSignInAgain(false)
    setUnknownOutcome(false)
    const outcome = await save(async () => {
      let response: Response
      try {
        response = await fetch('/api/podcast-studio/live', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'set-profile', showId, ...buildSetProfilePayload(state) }),
        })
      } catch {
        setUnknownOutcome(true)
        throw new Error('The connection ended before the server confirmed the save.')
      }
      if (response.status === 401) {
        setSignInAgain(true)
        throw saveHttpError(
          401,
          'Sign in again before retrying. Keep this tab open to keep your entries.',
        )
      }
      if (response.status === 403)
        throw saveHttpError(
          403,
          'You do not have permission to save these settings. Ask an administrator to check your access.',
        )
      if (!response.ok) {
        if (response.status >= 500) setUnknownOutcome(true)
        throw saveHttpError(
          response.status,
          'The server did not confirm the save. Check the settings or contact your administrator.',
        )
      }
      const result = readLiveSettingsResponse(await response.json().catch(() => null), showId)
      if (!result?.streamProfile) {
        setUnknownOutcome(true)
        throw new Error('The save response was incomplete.')
      }
      return { profile: result.streamProfile }
    })
    if (outcome.ok) {
      const confirmed = parseInitialState(outcome.value.profile)
      setState(confirmed)
      setBaseline(confirmed)
    }
  }

  const problems: FormProblem[] = (Object.keys(FIELD_LABELS) as LiveSettingsField[]).flatMap(
    (field) =>
      errors[field]
        ? [
            {
              kind: 'input',
              fieldId: `live-settings-${field}`,
              label: FIELD_LABELS[field],
              message: errors[field],
            },
          ]
        : [],
  )
  const bitrateOptions: number[] = (LIVE_BITRATE_OPTIONS as readonly number[]).includes(
    state.bitrateKbps,
  )
    ? [...LIVE_BITRATE_OPTIONS]
    : [state.bitrateKbps, ...LIVE_BITRATE_OPTIONS]
  const signInLink = signInAgain ? (
    <p className="text-sm">
      <a
        className="underline"
        href="/login?reason=signin-required"
        target="_blank"
        rel="noopener noreferrer"
      >
        Sign in again (opens a new tab)
      </a>
      . Then return here.
    </p>
  ) : null

  return (
    <section className="surface-card p-5 space-y-3" aria-label="Live-stream settings">
      <h2 className="text-lg font-bold">Live-stream settings</h2>
      <p className="text-sm">
        Saving changes the show’s stream configuration. It does not start broadcasting.
      </p>
      {loading ? (
        <p role="status" className="text-sm">
          Loading live settings…
        </p>
      ) : loadError ? (
        <>
          <FormStatusSummary problems={[{ kind: 'service', message: loadError }]} />
          {signInLink}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setLoadAttempt((n) => n + 1)}
          >
            Retry loading settings
          </button>
        </>
      ) : (
        <form className="space-y-3" noValidate onSubmit={(event) => void submit(event)}>
          <FormStatusSummary problems={problems} />
          <fieldset disabled={isSaving} className="space-y-3">
            <FormField
              fieldId="live-settings-sourceUrl"
              label={FIELD_LABELS.sourceUrl}
              required
              error={errors.sourceUrl}
              hint="Include the mount path, for example https://stream.example/show-live. Never put a password in the URL."
            >
              {(aria) => (
                <input
                  {...aria}
                  className="form-input w-full"
                  type="url"
                  autoComplete="off"
                  value={state.sourceUrl}
                  onChange={(event) => patch({ sourceUrl: event.target.value })}
                  required
                />
              )}
            </FormField>
            <FormField
              fieldId="live-settings-title"
              label={FIELD_LABELS.title}
              required
              error={errors.title}
              hint="Required. The name listeners see for this live stream."
            >
              {(aria) => (
                <input
                  {...aria}
                  className="form-input w-full"
                  type="text"
                  value={state.title}
                  onChange={(event) => patch({ title: event.target.value })}
                  required
                />
              )}
            </FormField>
            <FormField
              fieldId="live-settings-bitrateKbps"
              label={FIELD_LABELS.bitrateKbps}
              error={errors.bitrateKbps}
              hint="128 kbps is the default. A higher bitrate uses more bandwidth."
            >
              {(aria) => (
                <select
                  {...aria}
                  className="form-select"
                  value={String(state.bitrateKbps)}
                  onChange={(event) => patch({ bitrateKbps: Number(event.target.value) })}
                >
                  {bitrateOptions.map((kbps) => (
                    <option key={kbps} value={kbps}>
                      {kbps} kbps
                    </option>
                  ))}
                </select>
              )}
            </FormField>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={state.enabled}
                onChange={(event) => patch({ enabled: event.target.checked })}
              />
              Stream enabled: this show can go live
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={state.nowPlayingEnabled}
                onChange={(event) => patch({ nowPlayingEnabled: event.target.checked })}
              />
              Now-playing updates
            </label>
            <FormField
              fieldId="live-settings-credential"
              label="Source password (optional)"
              hint={
                state.useEnvCredential
                  ? 'Password entry is off while using an environment variable.'
                  : state.hasCredential
                    ? 'Leave blank to keep the saved credential, or enter a new password to replace it.'
                    : 'Enter the source password if your stream server needs one. It is never shown after saving.'
              }
            >
              {(aria) => (
                <input
                  {...aria}
                  className="form-input w-full"
                  type="password"
                  autoComplete="new-password"
                  value={state.credential}
                  disabled={state.useEnvCredential}
                  onChange={(event) => patch({ credential: event.target.value })}
                />
              )}
            </FormField>
            <details open={advanced} onToggle={(event) => setAdvanced(event.currentTarget.open)}>
              <summary className="text-sm font-medium cursor-pointer">Advanced</summary>
              <label className="flex items-center gap-2 text-sm py-2">
                <input
                  type="checkbox"
                  checked={state.useEnvCredential}
                  onChange={(event) =>
                    patch({
                      useEnvCredential: event.target.checked,
                      ...(event.target.checked ? { credential: '' } : {}),
                    })
                  }
                />
                Use an environment variable instead
              </label>
              {state.useEnvCredential && (
                <FormField
                  fieldId="live-settings-credentialEnvName"
                  label={FIELD_LABELS.credentialEnvName}
                  required
                  error={errors.credentialEnvName}
                  hint="Enter the name only, not the password. This replaces the existing saved credential."
                >
                  {(aria) => (
                    <input
                      {...aria}
                      className="form-input w-full"
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="PODCAST_ICECAST_SOURCE_PASSWORD"
                      value={state.credentialEnvName}
                      required
                      onChange={(event) => patch({ credentialEnvName: event.target.value })}
                    />
                  )}
                </FormField>
              )}
            </details>
          </fieldset>
          <DisabledWithReason
            disabled={isSaving || !dirty || unknownOutcome}
            reason={
              isSaving
                ? 'Waiting for the server.'
                : unknownOutcome
                  ? 'Save outcome unknown. Check what was saved before sending again.'
                  : 'Change a setting before saving.'
            }
          >
            <button type="submit" className="btn btn-secondary">
              {isSaving ? 'Saving…' : 'Save live settings'}
            </button>
          </DisabledWithReason>
          {unknownOutcome ? (
            <div role="alert" className="text-sm">
              No confirmation received. Your entries are still here. Open this show in another tab
              and check its saved profile or ask an administrator before retrying.
              <button
                type="button"
                className="underline ml-2"
                onClick={() => {
                  setUnknownOutcome(false)
                  reset()
                }}
              >
                I’ve checked; allow another attempt
              </button>
            </div>
          ) : saveState.status === 'idle' ? (
            dirty && (
              <p role="status" className="text-sm">
                Unsaved changes
              </p>
            )
          ) : (
            <SaveStateIndicator state={saveState} />
          )}
          {signInLink}
        </form>
      )}
    </section>
  )
}
