'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import StaffDashboardGrantSettings from './StaffDashboardGrantSettings'
import SigningProfileSettings from './SigningProfileSettings'
import SubmissionDeskSettings from './SubmissionDeskSettings'
import type { AppSpec, Attestation } from './contracts'
import type { AppDraft, AppSettingsView } from './settings'

type Choice = { id: string; title: string; width: number | null; height: number | null }
type Data = {
  site: string
  sites: { id: string; name: string }[]
  canWrite: boolean
  origin: string | null
  state: AppSettingsView
  choices: Choice[]
  communityTerms?: { id: string; version: number; text: string } | null
  seed: {
    name: string
    shortName: string
    locale: string
    colors: AppDraft['colors']
    icon: string
    splash: string
  }
}
type Audience = 'reader' | 'staff'
type BuildView = {
  id: string
  state: 'queued' | 'running' | 'failed' | 'cancelled' | 'succeeded'
  progress: number
  failureCode: string | null
  attestation: Attestation | null
}
const reader = [
  'articles',
  'podcasts',
  'video',
  'events',
  'community',
  'membership',
  'store',
  'notifications',
] as const
const staff = [
  'dashboard',
  'drafts',
  'approvals',
  'publishing',
  'moderation',
  'media-upload',
  'job-actions',
] as const
const pretty = (s: string) => s.replaceAll('-', ' ')
function newDraft(d: Data, audience: Audience): AppDraft {
  const spec = d.state.spec
  if (spec)
    return {
      name: spec.name,
      shortName: spec.shortName,
      locale: spec.locale,
      locales: spec.locales,
      colors: spec.colors,
      androidId: spec.androidId,
      iosId: spec.iosId,
      versionName: spec.versionName,
      versionCode: spec.versionCode,
      features: spec.features,
      navigation: spec.navigation,
      usageDescriptions: spec.usageDescriptions,
      metadata: spec.metadata,
      icon: spec.icon.mediaId,
      splash: spec.splash.mediaId,
    }
  return {
    ...d.seed,
    locales: [d.seed.locale],
    features: audience === 'reader' ? ['articles', 'podcasts'] : ['dashboard', 'drafts'],
    navigation: audience === 'reader' ? ['articles', 'podcasts'] : ['dashboard', 'drafts'],
    usageDescriptions: [],
    versionName: '0.1.0',
    versionCode: 1,
    metadata: { supportPath: '/support', privacyPath: '/privacy', ageRating: 'unrated' },
  }
}
const color = (value: string, fallback: string) =>
  /^#[a-f0-9]{6}$/i.test(value) ? value : fallback
type Permission = AppDraft['usageDescriptions'][number]['permissions'][number]['permission']
const permissions: Permission[] = ['notifications', 'camera', 'microphone', 'photo-library']
export default function AppBuilderSettings() {
  const [data, setData] = useState<Data | null>(null),
    [draft, setDraft] = useState<AppDraft | null>(null)
  const [audience, setAudience] = useState<Audience>('reader')
  const [site, setSite] = useState(''),
    [status, setStatus] = useState('Loading app settings…'),
    [busy, setBusy] = useState(true)
  const [dirty, setDirty] = useState(false),
    [online, setOnline] = useState(true)
  const [confirmSwitch, setConfirmSwitch] = useState<{ site: string; audience: Audience } | null>(
    null,
  )
  const [challenge, setChallenge] = useState<{
    record: string
    value: string
    expiresAt: string
  } | null>(null)
  const [review, setReview] = useState(false)
  const [buildReview, setBuildReview] = useState<{
    id: string
    digest: string
    supported: boolean
    intent: { specRevision: number; specDigest: string; target: string; output: string }
  } | null>(null)
  const [buildOutput, setBuildOutput] = useState<'apk' | 'aab'>('apk')
  const [buildStatus, setBuildStatus] = useState<BuildView | null>(null)
  const [refreshBuild, setRefreshBuild] = useState(0)
  const buildRetry = useRef<{ revision: number; output: 'apk' | 'aab'; key: string } | null>(null)
  const executeRetry = useRef<string | null>(null)
  const clearBuildReview = useCallback(() => {
    setBuildReview(null)
    buildRetry.current = null
    executeRetry.current = null
  }, [])
  const [pair, setPair] = useState<{ token: string; expiresAt: string; revision: number } | null>(
    null,
  )
  const [pairToken, setPairToken] = useState('')
  const [pairedPreview, setPairedPreview] = useState<AppSpec | null>(null)
  const [termsText, setTermsText] = useState('')
  const [termsDirty, setTermsDirty] = useState(false)
  const [termsReviewed, setTermsReviewed] = useState(false)
  const termsRetry = useRef<{ digest: string; key: string } | null>(null)
  const [localeInput, setLocaleInput] = useState('')
  const retry = useRef<{ digest: string; key: string } | null>(null)
  const savedRevision = useRef(0)
  const loadSequence = useRef(0)
  const statusRef = useRef<HTMLParagraphElement>(null)
  function patch<K extends keyof AppDraft>(key: K, value: AppDraft[K]) {
    setDraft((previous) => (previous ? { ...previous, [key]: value } : previous))
    setDirty(true)
    clearBuildReview()
    setReview(false)
    retry.current = null
  }
  const load = useCallback(
    async (nextSite: string, nextAudience: Audience) => {
      const sequence = ++loadSequence.current
      setBusy(true)
      setStatus('Loading app settings…')
      setChallenge(null)
      setPair(null)
      setPairToken('')
      setPairedPreview(null)
      clearBuildReview()
      setBuildStatus(null)
      setReview(false)
      try {
        const response = await fetch(
          '/api/admin/app-builder?audience=' +
            nextAudience +
            (nextSite ? '&site=' + encodeURIComponent(nextSite) : ''),
          { cache: 'no-store' },
        )
        const result = await response.json()
        if (sequence !== loadSequence.current) return
        if (!response.ok) throw Error(result.error || 'Unable to load app settings.')
        setData(result)
        setTermsText(result.communityTerms?.text ?? '')
        setTermsDirty(false)
        setTermsReviewed(false)
        termsRetry.current = null
        setSite(result.site)
        setAudience(nextAudience)
        const url = new URL(window.location.href)
        url.searchParams.set('site', result.site)
        url.searchParams.set('audience', nextAudience)
        window.history.replaceState(null, '', url.toString())
        setDraft(newDraft(result, nextAudience))
        setDirty(false)
        retry.current = null
        savedRevision.current = result.state.revision
        setStatus(
          result.state.revision ? 'Saved app draft reopened.' : 'New app draft. Save when ready.',
        )
      } catch (error) {
        if (sequence === loadSequence.current)
          setStatus(error instanceof Error ? error.message : 'Unable to load app settings.')
      } finally {
        if (sequence === loadSequence.current) setBusy(false)
      }
    },
    [clearBuildReview],
  )
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    void load(params.get('site') ?? '', params.get('audience') === 'staff' ? 'staff' : 'reader')
    setOnline(navigator.onLine)
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [load])
  useEffect(() => {
    if (
      !site ||
      !online ||
      !data?.canWrite ||
      data.state.domainStatus !== 'verified' ||
      !data.state.revision
    )
      return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      try {
        const response = await fetch(
          '/api/admin/app-builder?' + new URLSearchParams({ site, audience, buildLatest: '1' }),
          { cache: 'no-store', signal: controller.signal },
        )
        if (!response.ok) {
          if (!controller.signal.aborted) setBuildStatus(null)
          return
        }
        const body = (await response.json()) as { status: BuildView | null }
        if (controller.signal.aborted) return
        setBuildStatus(body.status)
        if (body.status?.state === 'queued' || body.status?.state === 'running')
          timer = setTimeout(poll, 2500)
      } catch {
        if (!controller.signal.aborted) timer = setTimeout(poll, 5000)
      }
    }
    void poll()
    return () => {
      controller.abort()
      if (timer) clearTimeout(timer)
    }
  }, [
    site,
    audience,
    online,
    data?.canWrite,
    data?.state.domainStatus,
    data?.state.revision,
    refreshBuild,
  ])
  const switchTo = (nextSite: string, nextAudience: Audience) =>
    dirty || termsDirty
      ? setConfirmSwitch({ site: nextSite, audience: nextAudience })
      : void load(nextSite, nextAudience)
  async function request(action: Record<string, unknown>) {
    const response = await fetch('/api/admin/app-builder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ siteId: site, ...action }),
    })
    const body = await response.json()
    if (!response.ok) throw Error(body.error || 'App settings request failed.')
    return body
  }
  async function publishTerms() {
    if (!data?.canWrite || !termsReviewed || !termsDirty || !online || busy) return
    const expectedVersion = data.communityTerms?.version ?? 0
    const text = termsText.trim()
    const digest = JSON.stringify({ site, expectedVersion, text })
    if (termsRetry.current?.digest !== digest)
      termsRetry.current = { digest, key: crypto.randomUUID() }
    setBusy(true)
    try {
      const body = await request({
        action: 'community-terms',
        expectedVersion,
        text,
        idempotencyKey: termsRetry.current.key,
      })
      setData((previous) =>
        previous ? { ...previous, communityTerms: body.communityTerms } : previous,
      )
      setTermsText(body.communityTerms.text)
      setTermsReviewed(false)
      setTermsDirty(false)
      termsRetry.current = null
      setStatus(
        'Community terms saved. Members must review and accept the new version before posting in the app.',
      )
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Terms were not saved. Retry or reopen settings.')
    } finally {
      setBusy(false)
      statusRef.current?.focus()
    }
  }
  async function save() {
    if (!draft || !data?.canWrite || !online) return
    setBusy(true)
    const digest = JSON.stringify({ audience, revision: savedRevision.current, draft })
    if (retry.current?.digest !== digest) retry.current = { digest, key: crypto.randomUUID() }
    try {
      const body = await request({
        action: 'save',
        input: {
          audience,
          expectedRevision: savedRevision.current,
          idempotencyKey: retry.current.key,
          draft,
        },
      })
      const state: AppSettingsView = body.state
      clearBuildReview()
      savedRevision.current = state.revision
      setData((previous) => (previous ? { ...previous, state } : previous))
      setDirty(false)
      setReview(false)
      retry.current = null
      setStatus('Draft saved. No native build has been created.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Save failed. Your changes remain here.')
    } finally {
      setBusy(false)
      statusRef.current?.focus()
    }
  }
  async function proof(action: 'challenge' | 'verify-domain') {
    setBusy(true)
    try {
      const body = await request({ action })
      if (action === 'challenge') {
        setChallenge(body.challenge)
        setData((previous) =>
          previous
            ? { ...previous, state: { ...previous.state, domainStatus: 'unverified' } }
            : previous,
        )
        setStatus('Add this TXT record at your DNS host, then verify.')
      } else {
        setData((previous) =>
          previous
            ? { ...previous, state: { ...previous.state, domainStatus: body.domainStatus } }
            : previous,
        )
        if (body.verified) setChallenge(null)
        setStatus(
          body.verified
            ? 'Domain verified.'
            : 'Record not verified yet. Check the DNS record and retry.',
        )
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Verification failed.')
    } finally {
      setBusy(false)
    }
  }
  async function exportSpec() {
    setBusy(true)
    try {
      const body = (await request({
        action: 'export',
        audience,
        revision: savedRevision.current,
      })) as { spec: AppSpec; digest: string }
      const href = URL.createObjectURL(
        new Blob([JSON.stringify(body, null, 2)], { type: 'application/json' }),
      )
      const anchor = document.createElement('a')
      anchor.href = href
      anchor.download = 'renegade-app-spec.json'
      anchor.click()
      setTimeout(() => URL.revokeObjectURL(href), 1000)
      setStatus('Validated app specification exported. This is not an installable app.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Export failed.')
    } finally {
      setBusy(false)
    }
  }
  async function exportAndroidSource(apple = false) {
    if (
      !data?.canWrite ||
      !(apple ? data.state.spec?.iosId : data.state.spec?.androidId) ||
      dirty ||
      !online ||
      busy ||
      data.state.domainStatus !== 'verified'
    )
      return
    setBusy(true)
    try {
      const response = await fetch('/api/admin/app-builder', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          siteId: site,
          action: apple ? 'export-apple-source' : 'export-source',
          audience,
          revision: savedRevision.current,
        }),
      })
      if (!response.ok) {
        const error = await response.json().catch(() => ({}))
        throw Error(error.error || 'Source export failed.')
      }
      if (!response.headers.get('content-type')?.startsWith('application/zip'))
        throw Error('Invalid source kit response.')
      const blob = await response.blob()
      if (!blob.size || blob.size > 32 * 1024 * 1024) throw Error('Invalid source kit size.')
      const href = URL.createObjectURL(blob),
        anchor = document.createElement('a')
      anchor.href = href
      anchor.download = apple ? 'renegade-apple-source.zip' : 'renegade-android-source.zip'
      anchor.click()
      setTimeout(() => URL.revokeObjectURL(href), 1000)
      setStatus(
        apple
          ? 'Apple project source exported. This is not an installable IPA; Mac build and signing remain separate.'
          : 'Android project source exported. This is not an installable APK; build and signing remain separate.',
      )
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Source export failed.')
    } finally {
      setBusy(false)
      statusRef.current?.focus()
    }
  }
  async function reviewAndroidBuild() {
    if (
      !data?.canWrite ||
      dirty ||
      !online ||
      busy ||
      data.state.domainStatus !== 'verified' ||
      !data.state.spec?.androidId
    )
      return
    setBusy(true)
    const revision = savedRevision.current
    if (buildRetry.current?.revision !== revision || buildRetry.current.output !== buildOutput)
      buildRetry.current = { revision, output: buildOutput, key: crypto.randomUUID() }
    try {
      const result = await request({
        action: 'build-review',
        audience,
        revision,
        target: 'android',
        output: buildOutput,
        idempotencyKey: buildRetry.current.key,
      })
      setBuildReview(result)
      executeRetry.current = null
      setStatus(
        result.supported
          ? 'Review the app build before confirming.'
          : buildOutput.toUpperCase() +
              ' runner is not configured. The Android source kit is available.',
      )
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Build review failed.')
    } finally {
      setBusy(false)
      statusRef.current?.focus()
    }
  }
  async function executeAndroidBuild() {
    if (
      !data?.canWrite ||
      dirty ||
      !online ||
      busy ||
      !buildReview?.supported ||
      buildReview.intent.specRevision !== savedRevision.current ||
      data.state.domainStatus !== 'verified'
    )
      return
    setBusy(true)
    executeRetry.current ??= crypto.randomUUID()
    try {
      const result = await request({
        action: 'build-execute',
        audience,
        revision: savedRevision.current,
        intentId: buildReview.id,
        intentDigest: buildReview.digest,
        idempotencyKey: executeRetry.current,
      })
      setBuildStatus(result.status)
      setRefreshBuild((n) => n + 1)
      setStatus('Build request state: ' + result.status.state + '.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Build request failed.')
    } finally {
      setBusy(false)
      statusRef.current?.focus()
    }
  }
  async function cancelBuild() {
    if (!buildStatus || !['queued', 'running'].includes(buildStatus.state) || busy || !online)
      return
    setBusy(true)
    try {
      const result = await request({
        action: 'build-cancel',
        audience,
        revision: savedRevision.current,
        runId: buildStatus.id,
      })
      setBuildStatus(result.status)
      setRefreshBuild((n) => n + 1)
      setStatus('Build cancelled.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Cancellation failed.')
    } finally {
      setBusy(false)
      statusRef.current?.focus()
    }
  }
  async function downloadBuild() {
    if (
      !buildStatus ||
      buildStatus.state !== 'succeeded' ||
      !buildStatus.attestation ||
      dirty ||
      busy ||
      !online ||
      !data?.canWrite
    )
      return
    setBusy(true)
    try {
      const base = { audience, revision: savedRevision.current, runId: buildStatus.id }
      const ticket = await request({ action: 'build-ticket', ...base })
      if (
        !['apk', 'aab'].includes(ticket.format) ||
        ticket.digest !== buildStatus.attestation.artifactDigest ||
        ticket.bytes !== buildStatus.attestation.artifactBytes ||
        ticket.bytes < 1 ||
        ticket.bytes > 64 * 1024 * 1024
      )
        throw Error('Artifact receipt changed; refresh the build.')
      const response = await fetch('/api/admin/app-builder', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'build-download',
          siteId: site,
          ...base,
          ticket: ticket.token,
        }),
      })
      if (!response.ok)
        throw Error((await response.json().catch(() => ({}))).error || 'Artifact unavailable.')
      if (response.headers.get('x-artifact-sha256') !== ticket.digest)
        throw Error('Artifact checksum missing.')
      const buffer = await response.arrayBuffer()
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buffer)))
        .map((n) => n.toString(16).padStart(2, '0'))
        .join('')
      if (buffer.byteLength !== ticket.bytes || digest !== ticket.digest)
        throw Error('Artifact checksum mismatch.')
      const href = URL.createObjectURL(
          new Blob([buffer], {
            type:
              ticket.format === 'apk'
                ? 'application/vnd.android.package-archive'
                : 'application/octet-stream',
          }),
        ),
        link = document.createElement('a')
      link.href = href
      link.download = 'renegade-app.' + ticket.format
      link.click()
      setTimeout(() => URL.revokeObjectURL(href), 1000)
      setStatus('Verified ' + ticket.format.toUpperCase() + ' downloaded.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Download failed; request a fresh ticket.')
    } finally {
      setBusy(false)
      statusRef.current?.focus()
    }
  }
  async function previewPair(action: 'pair-preview' | 'redeem-preview') {
    setBusy(true)
    try {
      const body = await request(
        action === 'pair-preview' ? { action, audience } : { action, token: pairToken },
      )
      if (action === 'pair-preview') {
        setPair(body.pair)
        setStatus(
          'Preview code expires in five minutes. Open this Settings page on your other signed-in device.',
        )
      } else {
        setPairedPreview(body.preview.spec)
        setPairToken('')
        setStatus('Paired simulation opened. This is not an installed app.')
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Unable to open preview.')
    } finally {
      setBusy(false)
    }
  }
  const available = audience === 'reader' ? reader : staff
  const reorder = (index: number, direction: number) => {
    if (!draft) return
    const next = [...draft.navigation],
      other = index + direction
    if (other < 0 || other >= next.length) return
    ;[next[index], next[other]] = [next[other], next[index]]
    patch('navigation', next)
  }
  const selectedAsset = (key: 'icon' | 'splash') =>
    data?.choices.find((choice) => choice.id === draft?.[key])
  if (!data || !draft)
    return (
      <section className="surface-card p-4">
        <p role="status">{status}</p>
        <button type="button" disabled={busy} onClick={() => void load(site, audience)}>
          Retry
        </button>
      </section>
    )
  return (
    <div className="space-y-5">
      <section className="surface-card p-4 space-y-3" aria-label="App scope">
        <div className="flex flex-wrap gap-3">
          <label>
            Site{' '}
            <select
              value={site}
              disabled={busy}
              onChange={(e) => switchTo(e.target.value, audience)}
            >
              {data.sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            App audience{' '}
            <select
              value={audience}
              disabled={busy}
              onChange={(e) => switchTo(site, e.target.value as Audience)}
            >
              <option value="reader">Reader and member</option>
              <option value="staff">Staff companion</option>
            </select>
          </label>
        </div>
        <p>Canonical domain: {data.origin ?? 'Not configured or ambiguous'}</p>
        <p>
          App identity: {data.state.appId ?? 'Assigned on first save'} · Revision{' '}
          {data.state.revision}
        </p>
        <p>
          Build unavailable: configure a supported native build runner in the next App Builder setup
          stage.
        </p>
        {!data.canWrite && <p>Read only. A site owner can change or export app settings.</p>}
        {!online && <p role="alert">Offline. Your unsaved edits stay here. Reconnect to save.</p>}
        <p ref={statusRef} role="status" tabIndex={-1}>
          {status}
        </p>
        {confirmSwitch && (
          <div role="alert" className="space-y-2">
            <p>You have unsaved edits. Discard them and switch?</p>
            <button
              type="button"
              onClick={() => {
                const next = confirmSwitch
                setConfirmSwitch(null)
                void load(next.site, next.audience)
              }}
            >
              Discard and switch
            </button>{' '}
            <button type="button" onClick={() => setConfirmSwitch(null)}>
              Keep editing
            </button>
          </div>
        )}
      </section>
      {audience === 'reader' && (
        <section className="surface-card p-4 space-y-3" aria-label="Community terms">
          <h2 className="text-lg font-semibold">Community terms</h2>
          <p>Site: {data.sites.find((s) => s.id === site)?.name ?? site}</p>
          <p>
            {data.communityTerms
              ? 'Published version ' + data.communityTerms.version
              : 'Not configured. New native forum posts are disabled.'}
          </p>
          <p>
            Supply your own site rules. Publishing a changed version requires members to accept
            again before posting. Reporting, blocking and account deletion remain available.
          </p>
          <label className="block">
            Community terms text
            <textarea
              className="block w-full min-h-32"
              value={termsText}
              maxLength={12000}
              disabled={!data.canWrite || busy}
              onChange={(e) => {
                setTermsText(e.target.value)
                setTermsDirty(true)
                setTermsReviewed(false)
                termsRetry.current = null
              }}
            />
          </label>
          {data.canWrite && (
            <>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={termsReviewed}
                  disabled={busy || !termsDirty}
                  onChange={(e) => setTermsReviewed(e.target.checked)}
                />{' '}
                I reviewed the text and intend to publish a new version for this site.
              </label>
              <button
                type="button"
                className="btn"
                disabled={busy || !online || !termsReviewed || !termsDirty || !termsText.trim()}
                onClick={() => void publishTerms()}
              >
                Publish community terms
              </button>
            </>
          )}
        </section>
      )}
      {audience === 'staff' && data.state.spec && data.state.domainStatus === 'verified' && (
        <StaffDashboardGrantSettings
          key={site + ':' + data.state.spec.revision}
          site={site}
          appId={data.state.spec.appId}
          specRevision={data.state.spec.revision}
          features={data.state.spec.features}
          canWrite={data.canWrite}
          online={online}
        />
      )}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,22rem)]">
        <fieldset disabled={!data.canWrite || busy} className="space-y-4 min-w-0">
          <legend className="font-semibold">App draft</legend>
          <div className="surface-card p-4 space-y-3">
            <h2 className="font-semibold">Identity and branding</h2>
            <label className="block">
              App name{' '}
              <input
                className="block w-full"
                value={draft.name}
                maxLength={80}
                onChange={(e) => patch('name', e.target.value)}
              />
            </label>
            <label className="block">
              Short name{' '}
              <input
                className="block w-full"
                value={draft.shortName}
                maxLength={30}
                onChange={(e) => patch('shortName', e.target.value)}
              />
            </label>
            <label className="block">
              Android application ID{' '}
              <input
                className="block w-full"
                value={draft.androidId ?? ''}
                disabled={Boolean(data.state.spec?.androidId)}
                onChange={(e) => patch('androidId', e.target.value || undefined)}
                placeholder="com.example.reader"
              />
            </label>
            <label className="block">
              iOS bundle ID{' '}
              <input
                className="block w-full"
                value={draft.iosId ?? ''}
                disabled={Boolean(data.state.spec?.iosId)}
                onChange={(e) => patch('iosId', e.target.value || undefined)}
                placeholder="com.example.reader"
              />
            </label>
            <div className="flex flex-wrap gap-3">
              <label>
                Version name{' '}
                <input
                  className="block"
                  value={draft.versionName}
                  onChange={(e) => patch('versionName', e.target.value)}
                />
              </label>
              <label>
                Version code{' '}
                <input
                  className="block"
                  type="number"
                  min={1}
                  value={draft.versionCode || ''}
                  onChange={(e) => patch('versionCode', Number(e.target.value))}
                />
              </label>
            </div>
            {(['icon', 'splash'] as const).map((key) => (
              <label className="block" key={key}>
                {key === 'icon' ? 'Launcher icon (square)' : 'Splash image'}
                <select
                  className="block w-full"
                  value={draft[key]}
                  onChange={(e) => patch(key, e.target.value)}
                >
                  <option value="">Choose approved media</option>
                  {data.choices
                    .filter(
                      (c) =>
                        !!c.width &&
                        !!c.height &&
                        c.width >= 512 &&
                        c.height >= 512 &&
                        (key !== 'icon' || c.width === c.height),
                    )
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title} · {c.width}×{c.height}
                      </option>
                    ))}
                </select>
              </label>
            ))}
            {!data.choices.length && (
              <p>No approved exportable images found. Add them in Media Studio.</p>
            )}
            {(['primary', 'background', 'foreground'] as const).map((key) => (
              <label className="flex items-center gap-2" key={key}>
                {pretty(key)} color{' '}
                <input
                  type="color"
                  value={color(draft.colors[key], '#111111')}
                  onChange={(e) => patch('colors', { ...draft.colors, [key]: e.target.value })}
                />
                <span>{draft.colors[key]}</span>
              </label>
            ))}
          </div>
          <div className="surface-card p-4 space-y-3">
            <h2 className="font-semibold">Features and navigation</h2>
            {available.map((feature) => (
              <label className="flex gap-2" key={feature}>
                <input
                  type="checkbox"
                  checked={draft.features.includes(feature)}
                  onChange={(e) => {
                    if (e.target.checked) {
                      patch('features', [...draft.features, feature])
                      patch('navigation', [...draft.navigation, feature])
                    } else {
                      patch(
                        'features',
                        draft.features.filter((x) => x !== feature),
                      )
                      patch(
                        'navigation',
                        draft.navigation.filter((x) => x !== feature),
                      )
                    }
                  }}
                />
                {pretty(feature)}
              </label>
            ))}
            <ol className="space-y-2" aria-label="Navigation order">
              {draft.navigation.map((feature, index) => (
                <li key={feature} className="flex flex-wrap items-center gap-2">
                  <span>
                    {index + 1}. {pretty(feature)}
                  </span>
                  <button
                    type="button"
                    aria-label={'Move ' + pretty(feature) + ' up'}
                    disabled={index === 0}
                    onClick={() => reorder(index, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    aria-label={'Move ' + pretty(feature) + ' down'}
                    disabled={index === draft.navigation.length - 1}
                    onClick={() => reorder(index, 1)}
                  >
                    ↓
                  </button>
                </li>
              ))}
            </ol>
          </div>
          <div className="surface-card p-4 space-y-3">
            <h2 className="font-semibold">Languages and permission explanations</h2>
            <label>
              Default language{' '}
              <select value={draft.locale} onChange={(e) => patch('locale', e.target.value)}>
                {draft.locales.map((locale) => (
                  <option key={locale}>{locale}</option>
                ))}
              </select>
            </label>
            <div className="flex flex-wrap gap-2">
              <label>
                Add locale{' '}
                <input
                  value={localeInput}
                  onChange={(e) => setLocaleInput(e.target.value)}
                  placeholder="es-US"
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  try {
                    const locale = Intl.getCanonicalLocales(localeInput)[0]
                    if (locale && !draft.locales.includes(locale)) {
                      patch('locales', [...draft.locales, locale])
                      setLocaleInput('')
                    }
                  } catch {
                    setStatus('Enter a valid language tag such as es-US.')
                  }
                }}
              >
                Add language
              </button>
            </div>
            {draft.locales.map((locale) => (
              <fieldset className="border p-2" key={locale}>
                <legend>{locale}</legend>
                {permissions.map((permission) => (
                  <label className="block" key={permission}>
                    {pretty(permission)} explanation{' '}
                    <textarea
                      className="block w-full"
                      maxLength={240}
                      value={
                        draft.usageDescriptions
                          .find((entry) => entry.locale === locale)
                          ?.permissions.find((p) => p.permission === permission)?.description ?? ''
                      }
                      onChange={(e) => {
                        const entries = draft.usageDescriptions.filter((x) => x.locale !== locale)
                        const previous =
                          draft.usageDescriptions
                            .find((x) => x.locale === locale)
                            ?.permissions.filter((p) => p.permission !== permission) ?? []
                        if (e.target.value.trim())
                          previous.push({ permission, description: e.target.value })
                        if (previous.length) entries.push({ locale, permissions: previous })
                        patch('usageDescriptions', entries)
                      }}
                    />
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
          <div className="surface-card p-4 space-y-2">
            <h2 className="font-semibold">Listing metadata</h2>
            <label className="block">
              Support page path{' '}
              <input
                value={draft.metadata.supportPath}
                onChange={(e) =>
                  patch('metadata', { ...draft.metadata, supportPath: e.target.value })
                }
              />
            </label>
            <label className="block">
              Privacy page path{' '}
              <input
                value={draft.metadata.privacyPath}
                onChange={(e) =>
                  patch('metadata', { ...draft.metadata, privacyPath: e.target.value })
                }
              />
            </label>
            <label>
              Age rating{' '}
              <select
                value={draft.metadata.ageRating}
                onChange={(e) =>
                  patch('metadata', {
                    ...draft.metadata,
                    ageRating: e.target.value as AppDraft['metadata']['ageRating'],
                  })
                }
              >
                <option value="unrated">Not assessed</option>
                <option value="general">General</option>
                <option value="teen">Teen</option>
                <option value="mature">Mature</option>
              </select>
            </label>
          </div>
          <button
            type="button"
            disabled={!online || (!dirty && data.state.revision > 0)}
            onClick={() => setReview(true)}
          >
            Review and save
          </button>
          {review && (
            <div
              className="surface-card p-4 space-y-2"
              role="region"
              aria-label="Review draft changes"
            >
              <h2>Review draft changes</h2>
              <p>
                Current revision {data.state.revision}; save creates revision{' '}
                {data.state.revision + 1} for {draft.name} ({audience}). No build, signing or
                publishing will occur.
              </p>
              <ul>
                {Object.entries(draft)
                  .filter(
                    ([key, value]) =>
                      JSON.stringify(value) !==
                      JSON.stringify(newDraft(data, audience)[key as keyof AppDraft]),
                  )
                  .map(([key, value]) => (
                    <li key={key} className="break-all">
                      <strong>{pretty(key)}</strong>
                      <br />
                      <span>
                        Before:{' '}
                        {JSON.stringify(newDraft(data, audience)[key as keyof AppDraft]) ??
                          'Not set'}
                      </span>
                      <br />
                      <span>After: {JSON.stringify(value) ?? 'Not set'}</span>
                    </li>
                  ))}
              </ul>
              <button type="button" disabled={!online} onClick={() => void save()}>
                Confirm save draft
              </button>{' '}
              <button type="button" onClick={() => setReview(false)}>
                Cancel review
              </button>
            </div>
          )}
        </fieldset>
        <aside className="space-y-4 min-w-0">
          <section className="surface-card p-4 space-y-2" aria-label="App simulation preview">
            <h2 className="font-semibold">Phone preview</h2>
            <p>Simulation only. Not an installed app.</p>
            <div className="space-y-2 border rounded p-2">
              {data.canWrite && (
                <button
                  type="button"
                  disabled={busy || dirty || !online || !data.state.revision}
                  onClick={() => void previewPair('pair-preview')}
                >
                  Create one-use preview code
                </button>
              )}
              {pair && (
                <div>
                  <label>
                    Preview code
                    <input readOnly className="block max-w-full" value={pair.token} />
                  </label>
                  <p>Expires: {pair.expiresAt}</p>
                </div>
              )}
              <label>
                Redeem preview code
                <input
                  className="block max-w-full"
                  value={pairToken}
                  autoComplete="off"
                  onChange={(e) => setPairToken(e.target.value)}
                />
              </label>
              <button
                type="button"
                disabled={busy || !online || !pairToken.trim()}
                onClick={() => void previewPair('redeem-preview')}
              >
                Open paired simulation
              </button>
              {pairedPreview && (
                <div
                  role="region"
                  aria-label="Paired app simulation"
                  style={{
                    background: color(pairedPreview.colors.background, '#ffffff'),
                    color: color(pairedPreview.colors.foreground, '#111111'),
                  }}
                  className="rounded border p-3 break-words"
                >
                  <p>
                    Paired preview: {pairedPreview.name} · Revision {pairedPreview.revision}
                  </p>
                  <ul>
                    {pairedPreview.navigation.map((item) => (
                      <li key={item}>{pretty(item)}</li>
                    ))}
                  </ul>
                  <button type="button" onClick={() => setPairedPreview(null)}>
                    Close paired simulation
                  </button>
                </div>
              )}
            </div>
            <div
              className="rounded-3xl border-4 p-4 overflow-hidden"
              style={{
                background: color(draft.colors.background, '#fff'),
                color: color(draft.colors.foreground, '#111111'),
              }}
            >
              <div className="space-y-2">
                <p className="font-bold break-words">{draft.name || 'App name'}</p>
                <div className="rounded-lg border p-3">
                  {selectedAsset('icon') && (
                    <img
                      className="h-14 w-14 rounded-xl object-contain"
                      src={'/media/' + encodeURIComponent(draft.icon)}
                      alt="Selected launcher icon"
                    />
                  )}
                  {selectedAsset('splash') && (
                    <img
                      className="h-24 w-full object-contain"
                      src={'/media/' + encodeURIComponent(draft.splash)}
                      alt="Selected splash image"
                    />
                  )}
                  <p>Selected icon: {selectedAsset('icon')?.title ?? 'None'}</p>
                  <p>Splash: {selectedAsset('splash')?.title ?? 'None'}</p>
                </div>
                <div
                  className="rounded p-3"
                  style={{ border: '2px solid ' + color(draft.colors.primary, '#111111') }}
                >
                  Example {audience === 'reader' ? 'reader home' : 'staff dashboard'}
                </div>
                <ul className="flex flex-wrap gap-2">
                  {draft.navigation.map((item) => (
                    <li key={item}>{pretty(item)}</li>
                  ))}
                </ul>
              </div>
            </div>
          </section>
          <section className="surface-card p-4 space-y-2" aria-label="Domain proof and export">
            <h2 className="font-semibold">Domain and export</h2>
            <p>Domain status: {data.state.domainStatus}</p>
            {data.canWrite && (
              <>
                <button
                  type="button"
                  disabled={busy || !online || !data.origin}
                  onClick={() => void proof('challenge')}
                >
                  Create DNS proof
                </button>
                {challenge && (
                  <div className="break-all">
                    <p>TXT name: {challenge.record}</p>
                    <p>TXT value: {challenge.value}</p>
                    <p>Expires: {challenge.expiresAt}</p>
                  </div>
                )}
                <button
                  type="button"
                  disabled={busy || !online || !data.origin}
                  onClick={() => void proof('verify-domain')}
                >
                  Verify DNS record
                </button>
                <button
                  type="button"
                  disabled={
                    busy ||
                    dirty ||
                    !online ||
                    !data.state.revision ||
                    data.state.domainStatus !== 'verified'
                  }
                  onClick={() => void exportSpec()}
                >
                  Export validated settings
                </button>
                <button
                  type="button"
                  disabled={
                    busy ||
                    dirty ||
                    !online ||
                    !data.state.spec?.androidId ||
                    data.state.domainStatus !== 'verified'
                  }
                  onClick={() => void exportAndroidSource()}
                >
                  Download Android source kit (not APK)
                </button>
                <button
                  type="button"
                  disabled={
                    busy ||
                    dirty ||
                    !online ||
                    !data.state.spec?.iosId ||
                    data.state.domainStatus !== 'verified'
                  }
                  onClick={() => void exportAndroidSource(true)}
                >
                  Download Apple source kit (not IPA)
                </button>
                <label className="block">
                  Android build format{' '}
                  <select
                    value={buildOutput}
                    disabled={busy}
                    onChange={(e) => {
                      setBuildOutput(e.target.value as 'apk' | 'aab')
                      clearBuildReview()
                    }}
                  >
                    <option value="apk">APK (direct installation)</option>
                    <option value="aab">AAB (store bundle)</option>
                  </select>
                </label>
                <button
                  type="button"
                  disabled={
                    busy ||
                    dirty ||
                    !online ||
                    !data.state.spec?.androidId ||
                    data.state.domainStatus !== 'verified'
                  }
                  onClick={() => void reviewAndroidBuild()}
                >
                  Review Android {buildOutput.toUpperCase()} build
                </button>
                {buildStatus && (
                  <div
                    role="region"
                    aria-label="Android build status"
                    className="space-y-2 break-all"
                  >
                    <p>
                      Build: {buildStatus.state} ({buildStatus.progress}%)
                    </p>
                    {buildStatus.failureCode && (
                      <p>Build error: {pretty(buildStatus.failureCode)}</p>
                    )}
                    {['queued', 'running'].includes(buildStatus.state) && (
                      <button
                        type="button"
                        disabled={busy || !online}
                        onClick={() => void cancelBuild()}
                      >
                        Cancel build
                      </button>
                    )}
                    {buildStatus.state === 'succeeded' && buildStatus.attestation && (
                      <>
                        <p>Artifact SHA-256: {buildStatus.attestation.artifactDigest}</p>
                        <button
                          type="button"
                          disabled={busy || dirty || !online}
                          onClick={() => void downloadBuild()}
                        >
                          Download verified {buildStatus.attestation.output.toUpperCase()}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={busy || !online}
                      onClick={() => setRefreshBuild((n) => n + 1)}
                    >
                      Refresh build status
                    </button>
                  </div>
                )}
                {buildReview && (
                  <div
                    role="region"
                    aria-label="Android build review"
                    className="space-y-2 break-all"
                  >
                    <p>
                      Reviewed revision {buildReview.intent.specRevision} · Android{' '}
                      {buildReview.intent.output.toUpperCase()}
                    </p>
                    <p>Specification SHA-256: {buildReview.intent.specDigest}</p>
                    <p>
                      {buildReview.supported
                        ? 'Confirm to queue this exact revision.'
                        : buildReview.intent.output.toUpperCase() +
                          ' runner is not configured. No ' +
                          buildReview.intent.output.toUpperCase() +
                          ' will be generated.'}
                    </p>
                    <button
                      type="button"
                      disabled={
                        busy ||
                        dirty ||
                        !online ||
                        !buildReview.supported ||
                        data.state.domainStatus !== 'verified'
                      }
                      onClick={() => void executeAndroidBuild()}
                    >
                      Confirm {buildReview.intent.output.toUpperCase()} build
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
          {data.canWrite && data.state.spec && data.state.domainStatus === 'verified' && (
            <SigningProfileSettings
              key={'signing:' + site + ':' + audience + ':' + data.state.revision}
              site={site}
              audience={audience}
              revision={data.state.revision}
              androidId={data.state.spec.androidId}
              iosId={data.state.spec.iosId}
              disabled={busy || dirty || !online}
            />
          )}
          {data.canWrite && data.state.spec && data.state.domainStatus === 'verified' && (
            <SubmissionDeskSettings
              key={'submission:' + site + ':' + audience + ':' + data.state.revision}
              site={site}
              audience={audience}
              revision={data.state.revision}
              androidId={data.state.spec.androidId}
              iosId={data.state.spec.iosId}
              disabled={busy || dirty || !online}
            />
          )}
        </aside>
      </div>
    </div>
  )
}
