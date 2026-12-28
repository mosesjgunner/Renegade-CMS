'use client'

import { FormEvent, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { WalletLinkSettings } from '@/modules/identity/WalletLinkSettings'
import { MemberInvitesPanel } from '@/modules/identity/MemberInvitesPanel'
import { createMemberPasskey } from '@/modules/identity/member-passkey-browser'
import { MemberRelationshipList } from '@/modules/community/MemberRelationshipList'
import { NotificationPreferences } from '@/modules/community/NotificationPreferences'
import { MemberLoyaltyPanel } from '@/modules/commerce/MemberLoyaltyPanel'
import { MemberBilling } from '@/modules/commerce/MemberBilling'

function csrfHeader(): Record<string, string> {
  const token = document.cookie
    .split('; ')
    .find((part) => part.startsWith('renegade-member-csrf='))
    ?.split('=')[1]
  return token ? { 'x-member-csrf': decodeURIComponent(token) } : {}
}

export default function MemberSettingsPage() {
  const router = useRouter()
  const [profile, setProfile] = useState<Record<string, unknown>>({})
  const [initialHandle, setInitialHandle] = useState('')
  const [siteId, setSiteId] = useState('')
  const [profileLoaded, setProfileLoaded] = useState(false)
  const [profileLoadFailed, setProfileLoadFailed] = useState(false)
  const [message, setMessage] = useState('')
  const [confirmingDeactivate, setConfirmingDeactivate] = useState(false)
  const [imageMessage, setImageMessage] = useState('')
  const [history, setHistory] = useState<
    Array<{ id: string; event: string; at: string; details?: { fields?: string[] } }>
  >([])
  const [passkeyIdentities, setPasskeyIdentities] = useState<
    Array<{ id: string; kind: string; verifiedAt: string | null; revokedAt: string | null }>
  >([])
  const [unusedRecoveryCodes, setUnusedRecoveryCodes] = useState<number | null>(null)
  const [newRecoveryCodes, setNewRecoveryCodes] = useState<string[]>([])
  const [sessions, setSessions] = useState<
    Array<{
      id: string
      createdFrom: string
      deviceLabel: string | null
      lastSeenAt: string
      expiresAt: string
      revokedAt: string | null
    }>
  >([])
  const [sessionExpired, setSessionExpired] = useState(false)
  const [sessionsLoaded, setSessionsLoaded] = useState(false)
  const links = Array.isArray(profile.links)
    ? (profile.links as Array<{ label: string; url: string }>)
    : []
  function updateLink(index: number, field: 'label' | 'url', value: string) {
    setProfile({
      ...profile,
      links: links.map((link, position) =>
        position === index ? { ...link, [field]: value } : link,
      ),
    })
  }
  useEffect(() => {
    void fetch('/api/member-auth/me')
      .then(async (r) => {
        if (r.status === 401) return setMessage('Sign in required.')
        if (!r.ok) throw new Error('Profile unavailable.')
        const data = await r.json()
        if (!data.profile) throw new Error('Profile unavailable.')
        // UXF-054: if a save was interrupted by session expiry, the
        // unsaved edits were stashed before the member left to sign in
        // again. Restore them on top of the freshly loaded profile so
        // re-authentication does not silently lose in-progress work.
        let restoredDraft = false
        const serverHandle = String(data.profile.handle ?? '')
        try {
          const stash = window.sessionStorage.getItem('member-settings-draft')
          if (stash) {
            const draft = JSON.parse(stash) as Record<string, unknown>
            data.profile = { ...data.profile, ...draft }
            window.sessionStorage.removeItem('member-settings-draft')
            restoredDraft = true
          }
        } catch {
          // A malformed stash must never block profile loading.
          window.sessionStorage.removeItem('member-settings-draft')
        }
        setProfile(data.profile)
        if (restoredDraft)
          setMessage(
            'Welcome back. Your unsaved edits from before your session expired are restored — review them and save.',
          )
        setInitialHandle(serverHandle)
        setSiteId(data.siteId ?? '')
        setProfileLoaded(true)
        void loadSecuritySettings().catch(() => undefined)
        void fetch('/api/member-auth/profile')
          .then(async (response) => {
            if (response.ok) setHistory((await response.json()).history ?? [])
          })
          .catch(() => setHistory([]))
      })
      .catch(() => setProfileLoadFailed(true))
  }, [])
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const editable = [
      'displayName',
      'handle',
      'bio',
      'visibility',
      'fieldAudience',
      'links',
      'discoveryOptOut',
      'relationshipNotifications',
      'avatarAlt',
      'coverAlt',
      'locale',
      'timeZone',
    ]
    const changes = Object.fromEntries(
      editable
        .filter(
          (field) =>
            profile[field] !== undefined &&
            profile[field] !== null &&
            (field !== 'handle' || profile.handle !== initialHandle),
        )
        .map((field) => [field, profile[field]]),
    )
    const response = await fetch('/api/member-auth/profile', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...csrfHeader() },
      body: JSON.stringify(changes),
    })
    if (response.status === 401) {
      // UXF-054: session expiry mid-task. Stash the unsaved edits so
      // they survive the trip to sign in again (restored on load),
      // and say plainly what happened and what to do next instead of
      // surfacing the API's raw "Authentication required."
      try {
        window.sessionStorage.setItem('member-settings-draft', JSON.stringify(profile))
      } catch {
        // Storage unavailable: the edits still remain on this page
        // until the member chooses to leave it.
      }
      setSessionExpired(true)
      setMessage('')
      return
    }
    setMessage(
      response.ok ? 'Profile saved.' : ((await response.json()).error ?? 'Could not save profile.'),
    )
    if (response.ok) setInitialHandle(String(profile.handle ?? ''))
  }
  async function uploadImage(field: 'avatar' | 'cover', file: File | undefined) {
    if (!file) return
    const form = new FormData()
    form.set('field', field)
    form.set('file', file)
    form.set('altText', String(profile[field === 'avatar' ? 'avatarAlt' : 'coverAlt'] ?? ''))
    form.set('focalX', String(profile[`${field}FocalX`] ?? '0.5'))
    form.set('focalY', String(profile[`${field}FocalY`] ?? '0.5'))
    setImageMessage('Uploading image…')
    const response = await fetch('/api/member-auth/profile-media', {
      method: 'POST',
      headers: csrfHeader(),
      body: form,
    })
    const body = await response.json()
    if (!response.ok) return setImageMessage(body.error ?? 'Image upload failed.')
    setProfile((current) => ({ ...current, [field]: body.image.assetId }))
    setImageMessage('Image uploaded and awaiting media approval. It is not public yet.')
  }
  async function deactivate() {
    const response = await fetch('/api/member-auth/deactivate', {
      method: 'POST',
      headers: csrfHeader(),
    })
    if (response.ok) {
      // UXF-059: deactivation cleared the session server-side; do not
      // leave the member staring at a fully rendered settings page as
      // if they were still signed in.
      setMessage('Account deactivated.')
      router.push('/member-auth')
    } else {
      setMessage('Could not deactivate account.')
    }
  }
  async function exportData() {
    setMessage('Exporting member data…')
    const response = await fetch('/api/member-auth/export')
    if (!response.ok) return setMessage('Could not export member data.')
    const blob = await response.blob()
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'member-data-export.json'
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => window.URL.revokeObjectURL(url), 0)
    setMessage('Member data export downloaded.')
  }
  async function signOut() {
    const response = await fetch('/api/member-auth/logout', {
      method: 'POST',
      headers: csrfHeader(),
    })
    if (response.ok) router.push('/member-auth')
    else setMessage('Could not sign out. Please try again.')
  }
  async function loadSecuritySettings() {
    const linkResponse = await fetch('/api/member-auth/link')
    if (linkResponse.ok) {
      const body = await linkResponse.json()
      setPasskeyIdentities(
        (body.identities ?? []).filter(
          (identity: { kind: string; revokedAt: string | null }) =>
            identity.kind === 'passkey' && !identity.revokedAt,
        ),
      )
    }
    const codesResponse = await fetch('/api/member-auth/recovery-codes/issue')
    if (codesResponse.ok) setUnusedRecoveryCodes((await codesResponse.json()).unused ?? 0)
    const sessionsResponse = await fetch('/api/member-auth/sessions')
    if (sessionsResponse.ok) setSessions((await sessionsResponse.json()).sessions ?? [])
    setSessionsLoaded(true)
  }
  async function revokeSession(sessionId: string) {
    const response = await fetch(
      `/api/member-auth/sessions/${encodeURIComponent(sessionId)}/revoke`,
      {
        method: 'POST',
        headers: csrfHeader(),
      },
    )
    const body = await response.json().catch(() => ({}))
    setMessage(
      response.ok
        ? 'That session has been signed out. If it was this browser, sign in again to keep using settings.'
        : (body.error ?? 'Could not sign out that session.'),
    )
    if (response.ok) void loadSecuritySettings().catch(() => undefined)
  }
  async function revokeAllSessions() {
    const response = await fetch('/api/member-auth/sessions/revoke-all', {
      method: 'POST',
      headers: csrfHeader(),
    })
    if (!response.ok) return setMessage('Could not sign out everywhere. Please try again.')
    // Revoke-all also clears this browser's session cookie.
    router.push('/member-auth')
  }
  async function removePasskey(identityId: string) {
    const response = await fetch('/api/member-auth/unlink', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...csrfHeader() },
      body: JSON.stringify({ identityId }),
    })
    const body = await response.json().catch(() => ({}))
    setMessage(response.ok ? 'Passkey removed.' : (body.error ?? 'Could not remove passkey.'))
    if (response.ok) void loadSecuritySettings()
  }
  async function issueRecoveryCodes() {
    const response = await fetch('/api/member-auth/recovery-codes/issue', {
      method: 'POST',
      headers: csrfHeader(),
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) return setMessage(body.error ?? 'Could not generate recovery codes.')
    setNewRecoveryCodes(body.recoveryCodes ?? [])
    setUnusedRecoveryCodes(body.unused ?? 0)
    setMessage('New recovery codes generated. Save them now — they are shown only once.')
  }
  async function enrollPasskey() {
    if (!window.PublicKeyCredential)
      return setMessage(
        'Passkeys are not supported by this browser. You can keep signing in with an email sign-in link instead.',
      )
    try {
      const optionsResponse = await fetch('/api/member-auth/passkey/register/options', {
        method: 'POST',
        headers: csrfHeader(),
      })
      const optionsBody = await optionsResponse.json()
      if (!optionsResponse.ok)
        return setMessage(optionsBody.error ?? 'Could not start passkey enrollment.')
      const credential = await createMemberPasskey(optionsBody.options)
      const complete = await fetch('/api/member-auth/passkey/register/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...csrfHeader() },
        body: JSON.stringify({ challengeToken: optionsBody.challengeToken, credential }),
      })
      const completeBody = await complete.json()
      setMessage(
        complete.ok ? 'Passkey enrolled.' : (completeBody.error ?? 'Passkey enrollment failed.'),
      )
      if (complete.ok) void loadSecuritySettings().catch(() => undefined)
    } catch {
      setMessage('Passkey enrollment was cancelled or could not be completed.')
    }
  }
  if (message === 'Sign in required.') {
    return (
      <main className="max-w-xl mx-auto px-6 py-16">
        <h1 className="text-3xl font-bold">Member settings</h1>
        <div className="mt-6 p-8 rounded-xl border border-stone-200 bg-stone-50 dark:border-stone-800 dark:bg-stone-900 text-center">
          <p className="text-base text-stone-700 dark:text-stone-300">
            Sign in is required to view and manage your member profile and settings.
          </p>
          <div className="mt-5">
            <Link
              href="/member-auth"
              className="inline-block px-5 py-2.5 rounded-lg bg-stone-900 text-white font-medium hover:bg-stone-800 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-white transition"
            >
              Sign in or create account &rarr;
            </Link>
          </div>
        </div>
      </main>
    )
  }

  if (!profileLoaded) {
    return (
      <main className="max-w-xl mx-auto px-6 py-16">
        <h1 className="text-3xl font-bold">Member settings</h1>
        {profileLoadFailed ? (
          <>
            <p role="alert">Could not load your profile. Try again.</p>
            <button type="button" onClick={() => window.location.reload()}>
              Retry profile loading
            </button>
          </>
        ) : (
          <p role="status">Loading your profile…</p>
        )}
      </main>
    )
  }

  return (
    <main className="max-w-xl mx-auto px-6 py-16">
      <h1 className="text-3xl font-bold">Member settings</h1>
      {sessionExpired ? (
        <div role="alert" className="mt-6 rounded border p-4">
          <p>
            Your session expired, so your changes were not saved. Your edits are kept safe: sign in
            again and they will be restored here for you to review and save.
          </p>
          <Link href="/member-auth" className="btn btn-primary mt-3 inline-block">
            Sign in again
          </Link>
        </div>
      ) : null}
      <form onSubmit={save} className="mt-6 grid gap-4">
        <label>
          Display name
          <input
            aria-label="Display name"
            className="form-input"
            value={String(profile.displayName ?? '')}
            onChange={(e) => setProfile({ ...profile, displayName: e.target.value })}
          />
        </label>
        <label>
          Handle
          <input
            aria-label="Handle"
            className="form-input"
            value={String(profile.handle ?? '')}
            onChange={(e) => setProfile({ ...profile, handle: e.target.value })}
          />
        </label>
        <label>
          Bio
          <textarea
            aria-label="Bio"
            className="form-input"
            value={String(profile.bio ?? '')}
            onChange={(e) => setProfile({ ...profile, bio: e.target.value })}
          />
        </label>
        <label>
          Visibility
          <select
            aria-label="Visibility"
            className="form-input"
            value={String(profile.visibility ?? 'private')}
            onChange={(e) => setProfile({ ...profile, visibility: e.target.value })}
          >
            <option value="private">Private</option>
            <option value="unlisted">Unlisted</option>
            <option value="public">Public</option>
            <option value="members">Signed-in members</option>
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={profile.discoveryOptOut === true}
            onChange={(e) => setProfile({ ...profile, discoveryOptOut: e.target.checked })}
          />
          Do not list my profile in member search
        </label>
        {(
          [
            ['bio', 'Bio'],
            ['avatar', 'Avatar'],
            ['cover', 'Header image'],
            ['links', 'Links'],
            ['locale', 'Locale'],
            ['timeZone', 'Time zone'],
          ] as const
        ).map(([field, label]) => (
          <label key={field}>
            {label} audience
            <select
              className="form-input"
              value={String(
                (profile.fieldAudience as Record<string, string> | undefined)?.[field] ?? 'public',
              )}
              onChange={(event) =>
                setProfile({
                  ...profile,
                  fieldAudience: {
                    ...((profile.fieldAudience as object) ?? {}),
                    [field]: event.target.value,
                  },
                })
              }
            >
              <option value="public">Everyone allowed to view my profile</option>
              <option value="members">Signed-in members</option>
              <option value="followers">Followers</option>
              <option value="private">Only me</option>
            </select>
          </label>
        ))}
        <label>
          Avatar description
          <input
            className="form-input"
            maxLength={240}
            value={String(profile.avatarAlt ?? '')}
            onChange={(event) => setProfile({ ...profile, avatarAlt: event.target.value })}
          />
        </label>
        <fieldset className="grid gap-2 rounded border p-3" aria-describedby="profile-image-help">
          <legend>Avatar image</legend>
          <p id="profile-image-help">
            Images use the governed media review queue. Provide a description and choose the crop
            focus with the two sliders.
          </p>
          <label>
            Upload avatar
            <input
              aria-label="Upload avatar"
              type="file"
              accept="image/*"
              onChange={(event) => void uploadImage('avatar', event.target.files?.[0])}
            />
          </label>
          <label>
            Avatar crop horizontal focus
            <input
              aria-label="Avatar crop horizontal focus"
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={String(profile.avatarFocalX ?? '0.5')}
              onChange={(event) => setProfile({ ...profile, avatarFocalX: event.target.value })}
            />
          </label>
          <label>
            Avatar crop vertical focus
            <input
              aria-label="Avatar crop vertical focus"
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={String(profile.avatarFocalY ?? '0.5')}
              onChange={(event) => setProfile({ ...profile, avatarFocalY: event.target.value })}
            />
          </label>
        </fieldset>
        <label>
          Header image description
          <input
            className="form-input"
            maxLength={240}
            value={String(profile.coverAlt ?? '')}
            onChange={(event) => setProfile({ ...profile, coverAlt: event.target.value })}
          />
        </label>
        <fieldset className="grid gap-2 rounded border p-3">
          <legend>Header image</legend>
          <label>
            Upload header image
            <input
              aria-label="Upload header image"
              type="file"
              accept="image/*"
              onChange={(event) => void uploadImage('cover', event.target.files?.[0])}
            />
          </label>
          <label>
            Header crop horizontal focus
            <input
              aria-label="Header crop horizontal focus"
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={String(profile.coverFocalX ?? '0.5')}
              onChange={(event) => setProfile({ ...profile, coverFocalX: event.target.value })}
            />
          </label>
          <label>
            Header crop vertical focus
            <input
              aria-label="Header crop vertical focus"
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={String(profile.coverFocalY ?? '0.5')}
              onChange={(event) => setProfile({ ...profile, coverFocalY: event.target.value })}
            />
          </label>
        </fieldset>
        <fieldset>
          <legend>In-app event notifications</legend>
          {(['follows', 'mentions', 'messages'] as const).map((key) => {
            const switches = (profile.relationshipNotifications ?? {}) as Record<string, boolean>
            return (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={switches[key] !== false}
                  onChange={(event) =>
                    setProfile({
                      ...profile,
                      relationshipNotifications: { ...switches, [key]: event.target.checked },
                    })
                  }
                />
                {key === 'follows'
                  ? 'New followers'
                  : key === 'mentions'
                    ? 'Mentions'
                    : 'Direct and group messages'}
              </label>
            )
          })}
        </fieldset>
        <label>
          Locale
          <input
            className="form-input"
            placeholder="en-US"
            value={String(profile.locale ?? '')}
            onChange={(event) => setProfile({ ...profile, locale: event.target.value })}
          />
        </label>
        <label>
          Time zone
          <input
            className="form-input"
            placeholder="America/Chicago"
            value={String(profile.timeZone ?? '')}
            onChange={(event) => setProfile({ ...profile, timeZone: event.target.value })}
          />
        </label>
        <fieldset className="grid gap-3">
          <legend>Profile links</legend>
          {links.map((link, index) => (
            <div key={index} className="grid gap-2 rounded border p-3">
              <label>
                Label
                <input
                  className="form-input"
                  maxLength={80}
                  value={String(link.label ?? '')}
                  onChange={(event) => updateLink(index, 'label', event.target.value)}
                />
              </label>
              <label>
                HTTPS URL
                <input
                  className="form-input"
                  type="url"
                  value={String(link.url ?? '')}
                  onChange={(event) => updateLink(index, 'url', event.target.value)}
                />
              </label>
              <button
                className="btn"
                type="button"
                onClick={() =>
                  setProfile({
                    ...profile,
                    links: links.filter((_, position) => position !== index),
                  })
                }
              >
                Remove link
              </button>
            </div>
          ))}
          <button
            className="btn"
            type="button"
            disabled={links.length >= 8}
            onClick={() => setProfile({ ...profile, links: [...links, { label: '', url: '' }] })}
          >
            Add link
          </button>
        </fieldset>
        {typeof profile.handle === 'string' && profile.handle ? (
          <a href={`/members/${profile.handle}`} className="underline">
            Preview public profile
          </a>
        ) : null}
        <section className="rounded border p-4" aria-label="Profile preview">
          <h2 className="text-xl font-semibold">Profile preview</h2>
          <p className="mt-2">{String(profile.displayName ?? 'Community member')}</p>
          {profile.bio ? <p className="whitespace-pre-wrap">{String(profile.bio)}</p> : null}
          <p className="text-sm">
            Images appear here after governed media approval; private originals never appear in
            preview.
          </p>
        </section>
        <button className="btn btn-primary" type="submit">
          Save profile
        </button>
      </form>
      <WalletLinkSettings csrf={csrfHeader} />

      <section className="mt-8">
        <h2 className="text-xl font-semibold">Passkeys</h2>
        <p className="mt-2">
          Add a passkey for passwordless sign-in on this device or a synced authenticator.
        </p>
        {passkeyIdentities.length ? (
          <ul className="mt-3 grid gap-2">
            {passkeyIdentities.map((identity) => (
              <li key={identity.id} className="flex items-center gap-3">
                <span>
                  Passkey
                  {identity.verifiedAt
                    ? ` added ${new Date(identity.verifiedAt).toLocaleDateString()}`
                    : ''}
                </span>
                <button
                  className="btn"
                  type="button"
                  onClick={() => void removePasskey(identity.id)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2">No passkeys enrolled yet.</p>
        )}
        <button className="btn mt-3" type="button" onClick={() => void enrollPasskey()}>
          Add a passkey
        </button>
      </section>
      <section className="mt-8">
        <h2 className="text-xl font-semibold">Recovery codes</h2>
        <p className="mt-2">
          Recovery codes are a backup way to sign in if you lose access to your passkey — a lost
          passkey cannot always be recovered, so save these somewhere safe.
          {unusedRecoveryCodes !== null
            ? ` You have ${unusedRecoveryCodes} unused code${unusedRecoveryCodes === 1 ? '' : 's'}.`
            : ''}{' '}
          Each code works once, codes do not expire, and using one signs out your other sessions.
          Generating a new set replaces every unused code.
        </p>
        <button className="btn mt-3" type="button" onClick={() => void issueRecoveryCodes()}>
          Generate new recovery codes
        </button>
        {newRecoveryCodes.length ? (
          <div className="mt-3">
            <p role="status">
              <strong>Save these codes now.</strong> They will not be shown again.
            </p>
            <ul className="mt-2 grid grid-cols-2 gap-2 font-mono">
              {newRecoveryCodes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
      <section className="mt-8">
        <h2 className="text-xl font-semibold">Sign-in sessions</h2>
        <p className="mt-2">
          These are the browsers and devices currently signed in as you. Sessions last up to 30
          days. Sign out any session you do not recognize.
        </p>
        {!sessionsLoaded ? (
          <p role="status" className="mt-2">
            Loading your sessions…
          </p>
        ) : sessions.filter((session) => !session.revokedAt).length ? (
          <ul className="mt-3 grid gap-2">
            {sessions
              .filter((session) => !session.revokedAt)
              .map((session) => (
                <li key={session.id} className="flex items-center gap-3">
                  <span>
                    {session.deviceLabel ??
                      (session.createdFrom === 'passkey'
                        ? 'Passkey sign-in'
                        : session.createdFrom === 'recovery'
                          ? 'Recovery code sign-in'
                          : session.createdFrom === 'magic-link'
                            ? 'Email sign-in link'
                            : session.createdFrom === 'oauth'
                              ? 'Connected account sign-in'
                              : 'Signed-in session')}
                    {session.lastSeenAt
                      ? ` · last active ${new Date(session.lastSeenAt).toLocaleString()}`
                      : ''}
                    {session.expiresAt
                      ? ` · expires ${new Date(session.expiresAt).toLocaleDateString()}`
                      : ''}
                  </span>
                  <button
                    className="btn"
                    type="button"
                    onClick={() => void revokeSession(session.id)}
                  >
                    Sign out
                  </button>
                </li>
              ))}
          </ul>
        ) : (
          <p className="mt-2">No active sessions found.</p>
        )}
        <button className="btn mt-3" type="button" onClick={() => void revokeAllSessions()}>
          Sign out everywhere
        </button>
        <p className="mt-2 text-sm">
          Signing out everywhere signs out every session, including this one, and returns you to the
          sign-in page.
        </p>
      </section>
      {siteId ? <MemberRelationshipList siteId={siteId} /> : null}
      {siteId ? <NotificationPreferences siteId={siteId} /> : null}
      <section className="mt-8" aria-label="Profile revision history">
        <h2 className="text-xl font-semibold">Profile revision history</h2>
        {history.length ? (
          <ul>
            {history.map((entry) => (
              <li key={entry.id}>
                {new Date(entry.at).toLocaleString()}:{' '}
                {/* UXF-056: audit event codes are developer-shaped;
                    members get plain language. */}
                {entry.event === 'member.profile.updated'
                  ? 'Profile updated'
                  : entry.event === 'member.profile.image.uploaded'
                    ? 'Profile image uploaded'
                    : 'Profile changed'}{' '}
                {entry.details?.fields?.length ? `(${entry.details.fields.join(', ')})` : ''}
              </li>
            ))}
          </ul>
        ) : (
          <p>No consequential profile changes recorded yet.</p>
        )}
      </section>
      {profileLoaded && <MemberBilling />}
      {profileLoaded && <MemberLoyaltyPanel />}
      <MemberInvitesPanel csrf={csrfHeader} />
      <section className="mt-8 rounded border p-4" aria-label="Account lifecycle and data">
        <h2 className="text-xl font-semibold">Privacy, Data & Account</h2>
        <p className="mt-2 text-sm text-stone-600 dark:text-stone-400">
          Download your account, profile, billing, relationships and identity audit data. Export
          includes your contributions and conversation history you can access, plus messages you
          sent. Private attachment bytes are unavailable. You can request account deletion for
          operator review; deactivation revokes all sessions and hides your profile. Retained
          contributions and messages are not erased. Contact the site operator for account
          reinstatement.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button className="btn" type="button" onClick={() => void exportData()}>
            Export my data (JSON)
          </button>
          <Link className="btn" href="/members/settings/delete">
            Request account deletion
          </Link>
          <button className="btn" type="button" onClick={() => void signOut()}>
            Sign out
          </button>
          {confirmingDeactivate ? (
            <>
              <p role="alert" className="text-sm font-medium">
                Deactivate your account? This revokes all sessions and hides your profile right
                away. The site operator can reinstate it.
              </p>
              <button className="btn" type="button" onClick={() => void deactivate()}>
                Yes, deactivate my account
              </button>
              <button className="btn" type="button" onClick={() => setConfirmingDeactivate(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button className="btn" type="button" onClick={() => setConfirmingDeactivate(true)}>
              Deactivate account
            </button>
          )}
        </div>
      </section>
      {message ? (
        <p role="status" className="mt-4">
          {message}
        </p>
      ) : null}
      {imageMessage ? (
        <p role="status" className="mt-4">
          {imageMessage}
        </p>
      ) : null}
    </main>
  )
}
