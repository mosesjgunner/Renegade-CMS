'use client'

import {
  useDocumentInfo,
  useForm,
  useFormFields,
  useFormInitializing,
  useFormModified,
  useFormProcessing,
} from '@payloadcms/ui'
import { useCallback, useEffect, useRef, useState } from 'react'

/** Live/public statuses, matching PublisherDashboard and the audience service. */
const LIVE_STATUSES = ['published', 'updated']

/**
 * UXF-032: a real Publish button for the content editor. Publishing is
 * the SAME transition + save path as the Status select + Save: dispatch
 * the native form's `status` field to 'published', then submit through
 * the native form, so validation, site policy, locks and canonical
 * revisions all apply exactly as they do for a manual save. No direct
 * API calls, no parallel publish logic.
 */
export function PublishAction() {
  const { id } = useDocumentInfo()
  const { submit } = useForm()
  const modified = useFormModified()
  const processing = useFormProcessing()
  const initializing = useFormInitializing()
  const status = useFormFields(([fields]) => fields.status?.value)
  const dispatch = useFormFields(([, dispatchFields]) => dispatchFields)
  const [pendingPublish, setPendingPublish] = useState(false)
  const [justPublished, setJustPublished] = useState(false)
  const [error, setError] = useState(false)
  const publishing = useRef(false)

  const statusValue = typeof status === 'string' ? status : ''
  const isLive = LIVE_STATUSES.includes(statusValue)
  // Only a publish this component started counts as "in flight" for the
  // status line — the form's processing flag also fires for autosave.
  const inFlight = pendingPublish

  // A stale "live now" confirmation must not survive edits or a move to
  // a different document: once the form diverges from the saved live
  // record, the button (not the confirmation) is what shows.
  useEffect(() => {
    setJustPublished(false)
  }, [id])
  useEffect(() => {
    if (modified) setJustPublished(false)
  }, [modified])

  const doPublish = useCallback(async () => {
    if (publishing.current) return
    publishing.current = true
    setError(false)
    try {
      const result = await submit({ disableSuccessStatus: true })
      if (!result?.res?.ok) throw new Error('Publishing did not finish. Your edits are still here.')
      setJustPublished(true)
    } catch {
      setError(true)
    } finally {
      publishing.current = false
      setPendingPublish(false)
    }
  }, [submit])

  // Dispatch → submit timing can race React state, so the submit waits
  // until the form state actually shows status 'published' (mirroring
  // DraftAutosave's saving-ref guard and result check in doPublish).
  useEffect(() => {
    if (!pendingPublish || statusValue !== 'published' || publishing.current) return
    void doPublish()
  }, [pendingPublish, statusValue, doPublish])

  const requestPublish = () => {
    if (pendingPublish || publishing.current || processing || initializing) return
    setError(false)
    setJustPublished(false)
    dispatch({ type: 'UPDATE', path: 'status', value: 'published' })
    setPendingPublish(true)
  }

  const label = isLive ? 'Publish changes' : statusValue === 'scheduled' ? 'Publish now' : 'Publish'
  const statusLine = error
    ? ''
    : inFlight
      ? 'Publishing...'
      : isLive && !modified
        ? justPublished
          ? 'Published — live now.'
          : 'Published — this page is live.'
        : ''

  return (
    <section aria-label="Publish" style={{ marginBlock: 12 }}>
      {error && (
        <p role="alert">
          Publishing did not finish. Your edits are still here — check the highlighted fields and
          try again.
        </p>
      )}
      {statusLine && <p role="status">{statusLine}</p>}
      {!(isLive && !modified) && (
        <button
          type="button"
          disabled={processing || initializing || pendingPublish}
          onClick={requestPublish}
        >
          {label}
        </button>
      )}
    </section>
  )
}
