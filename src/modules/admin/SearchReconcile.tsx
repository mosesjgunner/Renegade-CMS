'use client'
import { useCallback, useEffect, useState } from 'react'

import {
  classifySurfaceFailure,
  SurfaceHttpError,
  SurfaceStatePanel,
  type SurfaceFailure,
} from './forms'

export default function SearchReconcile() {
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  // UX2-02: a failed rebuild is a shared surface state whose retry is
  // this same reconcile action — not a bare status line.
  const [failure, setFailure] = useState<SurfaceFailure | null>(null)
  useEffect(() => setReady(true), [])

  const reconcile = useCallback(async () => {
    setBusy(true)
    setFailure(null)
    try {
      const response = await fetch('/api/admin/indexing/search/reconcile', { method: 'POST' })
      const data = await response.json()
      if (!response.ok) {
        throw new SurfaceHttpError(response.status, data.error || 'Rebuild failed.')
      }
      setMessage(`Search rebuilt: ${data.result.processed} records processed.`)
    } catch (cause) {
      setFailure(
        classifySurfaceFailure(cause, {
          online: typeof navigator === 'undefined' ? true : navigator.onLine,
        }),
      )
      setMessage('')
    } finally {
      setBusy(false)
    }
  }, [])

  return (
    <div>
      <button disabled={busy || !ready} onClick={() => void reconcile()}>
        {busy ? 'Rebuilding search…' : 'Reconcile search projection'}
      </button>
      {message ? <p role="status">{message}</p> : null}
      {failure ? (
        <SurfaceStatePanel
          kind={failure.kind}
          message={`${failure.message} The previous search index is unchanged.`}
          requiresSignIn={failure.requiresSignIn}
          onRetry={() => void reconcile()}
          retryLabel="Retry the search rebuild"
          testId="search-reconcile-error"
        />
      ) : null}
    </div>
  )
}
