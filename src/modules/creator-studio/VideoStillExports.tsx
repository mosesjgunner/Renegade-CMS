'use client'

import { useEffect, useState } from 'react'
import { captureRequest } from './capture-sync'

type ExportRow = {
  id: string
  revision: number
  state: 'pending' | 'queued' | 'rendering' | 'ready' | 'failed'
  error?: string
}

const active = ({ state }: ExportRow) =>
  state === 'pending' || state === 'queued' || state === 'rendering'
const label: Record<ExportRow['state'], string> = {
  pending: 'Waiting for worker',
  queued: 'Queued',
  rendering: 'Rendering',
  ready: 'Ready',
  failed: 'Failed',
}

export function VideoStillExports({
  url,
  revision,
  disabled,
  buttonClass,
  moving = false,
  pictureInPicture = false,
}: {
  url: string
  revision: number
  disabled: boolean
  buttonClass: string
  moving?: boolean
  pictureInPicture?: boolean
}) {
  const [rows, setRows] = useState<ExportRow[]>()
  const [refresh, setRefresh] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [submitError, setSubmitError] = useState('')

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    const load = async () => {
      try {
        const next = await captureRequest<ExportRow[]>(url + '&exports=1')
        if (stopped) return
        setRows(next)
        setLoadError('')
        if (next.some(active) && ++attempts < 30) timer = setTimeout(load, 4000)
      } catch {
        if (!stopped) setLoadError('Could not check exports. Refresh to try again.')
      }
    }
    void load()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [url, refresh])

  async function submit() {
    if (disabled || submitting || rows?.some((row) => row.revision === revision && active(row)))
      return
    setSubmitting(true)
    setSubmitError('')
    try {
      const row = await captureRequest<ExportRow>(url, 'POST', {
        action: 'export',
        revision,
        profile: 'native-still-v2',
      })
      setRows((previous) => [row, ...(previous ?? []).filter(({ id }) => id !== row.id)])
      setRefresh((value) => value + 1)
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : 'Could not queue this export.')
    } finally {
      setSubmitting(false)
    }
  }

  const current = rows?.find((row) => row.revision === revision)
  const regionLabel = moving ? 'Private video export' : 'Private still exports'
  return (
    <section aria-label={regionLabel} className="space-y-2">
      <h2 className="font-semibold">{regionLabel}</h2>
      <p className="text-sm">
        {pictureInPicture
          ? 'Export both saved video layers together. In-editor playback of both layers is not available yet.'
          : moving
            ? 'Export up to two short image or MP4 clips on one track, up to 240 output frames.'
            : 'Export a saved timeline of up to 12 still images and 240 frames as a private MP4.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={buttonClass}
          disabled={
            disabled ||
            submitting ||
            Boolean(current && (active(current) || current.state === 'ready'))
          }
          onClick={() => void submit()}
        >
          {submitting
            ? 'Queuing…'
            : current?.state === 'failed'
              ? moving
                ? 'Retry video MP4'
                : 'Retry still MP4'
              : moving
                ? 'Export saved video MP4'
                : 'Export saved still MP4'}
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={submitting}
          onClick={() => setRefresh((value) => value + 1)}
        >
          Refresh exports
        </button>
      </div>
      <div role="status" aria-live="polite">
        {rows?.length ? (
          <ul className="space-y-1">
            {rows.map((row) => (
              <li key={row.id}>
                Revision {row.revision}: {label[row.state]}
                {row.state === 'failed' && row.error ? `. ${row.error}` : null}
                {row.state === 'ready' && (
                  <>
                    {' · '}
                    <a
                      className="underline"
                      href={url + '&exportDownload=' + encodeURIComponent(row.id)}
                    >
                      Download revision {row.revision} MP4
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : !rows && !loadError ? (
          <p>Checking exports…</p>
        ) : null}
      </div>
      {(submitError || loadError) && <p role="alert">{submitError || loadError}</p>}
    </section>
  )
}
