'use client'

import { useEffect, useRef, useState } from 'react'

type EditorialAction =
  | 'read'
  | 'submit'
  | 'approve'
  | 'proposal-read'
  | 'proposal-decide'
  | 'publish'
const actions: { key: EditorialAction; label: string }[] = [
  { key: 'read', label: 'Read draft revisions' },
  { key: 'submit', label: 'Submit revisions for review' },
  { key: 'approve', label: 'Approve reviewed revisions' },
  { key: 'proposal-read', label: 'Review change proposal diffs' },
  { key: 'proposal-decide', label: 'Accept or reject reviewed proposals' },
  { key: 'publish', label: 'Publish approved revisions after verified passkey confirmation' },
]
type JobAction = 'read' | 'retry' | 'cancel'
const jobChoices: { key: JobAction; label: string }[] = [
  { key: 'read', label: 'Review allowed local media jobs' },
  { key: 'retry', label: 'Retry failed allowed jobs' },
  { key: 'cancel', label: 'Cancel queued allowed jobs' },
]
type Grant = {
  actorId: string
  appId: string
  specRevision: number
  permissionRevision: number
  dashboard: boolean
  moderation?: boolean
  mediaUpload?: boolean
  jobActions?: JobAction[]
  editorialActions: EditorialAction[]
  eligible?: boolean
  publisherEligible?: boolean
}
type Props = {
  site: string
  appId: string
  specRevision: number
  canWrite: boolean
  online: boolean
  features: readonly string[]
}
export default function StaffDashboardGrantSettings({
  site,
  appId,
  specRevision,
  canWrite,
  online,
  features,
}: Props) {
  const [actor, setActor] = useState('')
  const [grant, setGrant] = useState<Grant | null>(null)
  const [allow, setAllow] = useState(false)
  const [moderation, setModeration] = useState(false)
  const [mediaUpload, setMediaUpload] = useState(false)
  const [jobActions, setJobActions] = useState<JobAction[]>([])
  const [allowedActions, setAllowedActions] = useState<EditorialAction[]>([])
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const statusRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (!busy && status) statusRef.current?.focus()
  }, [busy, status])
  const retry = useRef<{ key: string; signature: string } | null>(null)
  const signature = JSON.stringify([
    allow,
    moderation,
    mediaUpload,
    [...jobActions].sort(),
    [...allowedActions].sort(),
  ])
  const dirty = Boolean(
    grant &&
      signature !==
        JSON.stringify([
          grant.dashboard,
          Boolean(grant.moderation),
          Boolean(grant.mediaUpload),
          [...(grant.jobActions ?? [])].sort(),
          [...(grant.editorialActions ?? [])].sort(),
        ]),
  )
  async function load() {
    setBusy(true)
    setGrant(null)
    setReview(false)
    retry.current = null
    try {
      const res = await fetch(
        '/api/admin/app-builder?' +
          new URLSearchParams({ site, audience: 'staff', staffActor: actor.trim() }),
        { cache: 'no-store' },
      )
      const data = await res.json()
      if (!res.ok) throw Error(data.error || 'Staff access unavailable.')
      if (data.grant.appId !== appId || data.grant.specRevision !== specRevision)
        throw Error('App changed. Reopen settings.')
      setGrant(data.grant)
      setAllow(data.grant.dashboard)
      setModeration(Boolean(data.grant.moderation))
      setMediaUpload(Boolean(data.grant.mediaUpload))
      setJobActions(data.grant.jobActions ?? [])
      setAllowedActions(data.grant.editorialActions ?? [])
      setStatus('Current access loaded.')
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Unable to load staff access.')
    } finally {
      setBusy(false)
    }
  }
  async function save() {
    if (!grant || !review || !online || !canWrite) return
    setBusy(true)
    try {
      const key = retry.current?.signature === signature ? retry.current.key : crypto.randomUUID()
      retry.current = { key, signature }
      const res = await fetch('/api/admin/app-builder', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'staff-dashboard-grant',
          siteId: site,
          input: {
            appId,
            actorId: grant.actorId,
            specRevision,
            expectedRevision: grant.permissionRevision,
            idempotencyKey: key,
            dashboard: allow,
            moderation,
            mediaUpload,
            jobActions: [...jobActions].sort(),
            editorialActions: [...allowedActions].sort(),
          },
        }),
      })
      const data = await res.json()
      if (!res.ok) throw Error(data.error || 'Staff access was not saved.')
      setGrant({
        ...data.grant,
        eligible: grant.eligible,
        publisherEligible: grant.publisherEligible,
      })
      setAllow(data.grant.dashboard)
      setModeration(Boolean(data.grant.moderation))
      setMediaUpload(Boolean(data.grant.mediaUpload))
      setJobActions(data.grant.jobActions ?? [])
      setAllowedActions(data.grant.editorialActions ?? [])
      setReview(false)
      retry.current = null
      setStatus('Staff dashboard permission saved.')
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Unable to save. Retry or reload.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section
      className="surface-card p-4 space-y-3 min-w-0"
      aria-label="Staff mobile dashboard access"
    >
      <h2 className="text-lg font-semibold">Staff mobile dashboard access</h2>
      <p>
        Only explicit access to this app and site permits the selected actions. Publishing requires
        owner or administrator access and a new passkey confirmation for each revision. Changing the
        app version requires reapproval.
      </p>
      {!canWrite ? (
        <p>Only the site owner can change mobile access.</p>
      ) : (
        <>
          <label className="block">
            Operator user ID (from Users)
            <input
              className="block w-full"
              value={actor}
              onChange={(e) => {
                setActor(e.target.value)
                setGrant(null)
                setReview(false)
                retry.current = null
              }}
              disabled={busy}
              maxLength={36}
            />
          </label>
          <button
            type="button"
            disabled={busy || !online || !actor.trim()}
            onClick={() => void load()}
          >
            Load current access
          </button>
          {grant && (
            <>
              <p>
                Permission revision: {grant.permissionRevision}.{' '}
                {grant.dashboard ? 'Dashboard allowed.' : 'Dashboard denied.'}
              </p>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={allow}
                  disabled={busy || (!grant.eligible && !allow)}
                  onChange={(e) => {
                    setAllow(e.target.checked)
                    setReview(false)
                    retry.current = null
                  }}
                />{' '}
                Allow dashboard draft counts
              </label>
              {features.includes('media-upload') && (
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={mediaUpload}
                    disabled={busy || (!grant.eligible && !mediaUpload)}
                    onChange={(e) => {
                      setMediaUpload(e.target.checked)
                      setReview(false)
                      retry.current = null
                    }}
                  />
                  Upload and resume media within current site access
                </label>
              )}
              {features.includes('job-actions') &&
                jobChoices.map((action) => (
                  <label key={action.key} className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={jobActions.includes(action.key)}
                      disabled={busy || (!grant.eligible && !jobActions.includes(action.key))}
                      onChange={(e) => {
                        setJobActions((old) =>
                          e.target.checked
                            ? [...old, action.key]
                            : old.filter((k) => k !== action.key),
                        )
                        setReview(false)
                        retry.current = null
                      }}
                    />
                    {action.label}
                  </label>
                ))}
              {features.includes('moderation') && (
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={moderation}
                    disabled={busy || (!grant.eligible && !moderation)}
                    onChange={(e) => {
                      setModeration(e.target.checked)
                      setReview(false)
                      retry.current = null
                    }}
                  />
                  Moderate only rooms the operator already manages (reason required)
                </label>
              )}
              {actions
                .filter((a) =>
                  features.includes(
                    a.key === 'publish'
                      ? 'publishing'
                      : a.key === 'approve' || a.key === 'proposal-decide'
                        ? 'approvals'
                        : 'drafts',
                  ),
                )
                .map((a) => (
                  <label key={a.key} className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={allowedActions.includes(a.key)}
                      disabled={
                        busy ||
                        ((!grant.eligible || (a.key === 'publish' && !grant.publisherEligible)) &&
                          !allowedActions.includes(a.key))
                      }
                      onChange={(e) => {
                        setAllowedActions((old) =>
                          e.target.checked ? [...old, a.key] : old.filter((k) => k !== a.key),
                        )
                        setReview(false)
                        retry.current = null
                      }}
                    />
                    {a.label}
                  </label>
                ))}
              <p>Review actions also require draft read access and current editorial authority.</p>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={review}
                  disabled={busy || !dirty}
                  onChange={(e) => setReview(e.target.checked)}
                />{' '}
                I reviewed this operator and intend to change their mobile access for this site.
              </label>
              <button
                type="button"
                disabled={busy || !online || !review || !dirty}
                onClick={() => void save()}
              >
                Save mobile access
              </button>
            </>
          )}
        </>
      )}
      {!online && <p>Offline. Changes require a connection.</p>}
      <p ref={statusRef} role="status" aria-live="polite" tabIndex={-1}>
        {status}
      </p>
    </section>
  )
}
