'use client'

import { useEffect, useRef, useState } from 'react'
import { EditProxyFrameScrubber } from './EditProxyFrameScrubber'
import { captureRequest } from './capture-sync'

type CopyState = 'missing' | 'queued' | 'failed' | 'ready'
type CopyStatus = {
  state: CopyState
  sourceStartFrame: number
  timelineStartFrame: number
  frames: number
}
const button = 'min-h-10 rounded border border-current px-3 disabled:opacity-50'

/** The copy is a source-clip monitor, never the composition or export input. */
export function StudioEditCopyPreview({
  projectUrl,
  revision,
  clipId,
}: {
  projectUrl: string
  revision: number
  clipId: string
}) {
  const [status, setStatus] = useState<CopyStatus>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [exact, setExact] = useState(false)
  const active = useRef<AbortController>(null)
  const selection = projectUrl + '&revision=' + revision + '&clip=' + encodeURIComponent(clipId)

  useEffect(() => {
    const controller = new AbortController()
    active.current = controller
    async function initialize() {
      try {
        const result = await captureRequest<CopyStatus>(
          selection + '&editCopy=status',
          'GET',
          undefined,
          undefined,
          controller.signal,
        )
        if (!controller.signal.aborted) setStatus(result)
      } catch {
        if (!controller.signal.aborted)
          setError('Could not check this edit copy. Reopen the preview to try again.')
      } finally {
        if (!controller.signal.aborted) setBusy(false)
      }
    }
    // Defer one tick so development-mode effect replay cannot issue two reads.
    const timer = setTimeout(() => void initialize(), 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
      active.current?.abort()
    }
  }, [selection])

  async function refresh(prepare: boolean) {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError('')
    try {
      if (prepare)
        await captureRequest(
          projectUrl,
          'POST',
          { action: 'edit-copy.prepare', revision, clipId },
          undefined,
          controller.signal,
        )
      const result = await captureRequest<CopyStatus>(
        selection + '&editCopy=status',
        'GET',
        undefined,
        undefined,
        controller.signal,
      )
      if (!controller.signal.aborted) setStatus(result)
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : 'Could not load this editing copy.')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <section aria-label="Lightweight clip preview" className="space-y-2" aria-busy={busy}>
      <p className="text-sm">
        This lightweight preview is for short, silent MP4 clips. Your original stays unchanged.
      </p>
      {busy && <p role="status">Checking editing copy…</p>}
      {error && <p role="alert">{error}</p>}
      {status?.state === 'missing' && (
        <button type="button" className={button} disabled={busy} onClick={() => void refresh(true)}>
          Prepare editing copy
        </button>
      )}
      {status?.state === 'queued' && (
        <>
          <p role="status">Editing copy queued. Check again once the media worker has run.</p>
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => void refresh(false)}
          >
            Check editing copy
          </button>
        </>
      )}
      {status?.state === 'failed' && (
        <p role="status">This copy could not be prepared. The original is unchanged.</p>
      )}
      {status?.state === 'ready' && (
        <>
          <p role="status">
            Editing copy ready. Source frames {status.sourceStartFrame} to{' '}
            {status.sourceStartFrame + status.frames - 1}.
          </p>
          <button
            type="button"
            className={button}
            aria-expanded={exact}
            onClick={() => {
              setError('')
              setExact(!exact)
            }}
          >
            {exact ? 'Close frame view' : 'Scrub by frame'}
          </button>
          {exact ? (
            <EditProxyFrameScrubber
              selection={selection}
              revision={revision}
              sourceStart={status.sourceStartFrame}
              frames={status.frames}
            />
          ) : (
            <video
              aria-label="Lightweight saved clip"
              className="aspect-video w-full max-w-xl rounded bg-black object-contain"
              controls
              muted
              playsInline
              preload="metadata"
              src={selection + '&editCopy=video'}
              onError={() =>
                setError('The editing copy could not be played. Your original is unchanged.')
              }
            />
          )}
        </>
      )}
    </section>
  )
}
