'use client'

import { useEffect, useRef, useState } from 'react'
import { renderLayout } from '../public/page-builder'
import type { FigmaHandoffPreview } from '../portability/designer-handoff'

type ResponseBody = { preview?: FigmaHandoffPreview; error?: string; baseRevision?: number }
const MAX_BYTES = 1_048_576

/** Local read-only handoff; no draft mutation, provider login or asset fetch. */
export function DesignerHandoffPanel({
  layoutId,
  revision,
}: {
  layoutId: string
  revision: number
}) {
  const [file, setFile] = useState<File | null>(null)
  const [frame, setFrame] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<FigmaHandoffPreview | null>(null)
  const [viewport, setViewport] = useState<'mobile' | 'tablet' | 'desktop'>('mobile')
  const pending = useRef<AbortController | null>(null)

  useEffect(() => {
    pending.current?.abort()
    pending.current = null
    return () => pending.current?.abort()
  }, [layoutId, revision])

  function clearPreview() {
    pending.current?.abort()
    pending.current = null
    setPreview(null)
    setBusy(false)
    setError('')
  }

  async function loadPreview() {
    if (!file || !frame.trim()) return
    clearPreview()
    if (file.size > MAX_BYTES) {
      setError('Choose a JSON export no larger than 1 MiB.')
      return
    }
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    try {
      const query = new URLSearchParams({ frameId: frame.trim(), revision: String(revision) })
      const response = await fetch(
        `/api/layouts/${encodeURIComponent(layoutId)}/design-preview?${query}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: file,
          signal: controller.signal,
        },
      )
      const result = (await response.json()) as ResponseBody
      if (controller.signal.aborted || pending.current !== controller) return
      if (!response.ok || !result.preview || result.baseRevision !== revision)
        throw new Error(result.error || 'Design preview unavailable. Try again.')
      setPreview(result.preview)
    } catch (caught) {
      if (!controller.signal.aborted && pending.current === controller)
        setError(caught instanceof Error ? caught.message : 'Design preview unavailable.')
    } finally {
      if (pending.current === controller) {
        pending.current = null
        setBusy(false)
      }
    }
  }

  return (
    <details className="px-6 py-3">
      <summary>Designer handoff (local Figma JSON)</summary>
      <div className="space-y-3 pt-3">
        <p className="text-sm">
          Preview one frame from a Figma file JSON export that you are authorized to use. This is a
          native structural preview, not pixel-perfect conversion. Your draft, published page and
          theme settings are not changed.
        </p>
        <label className="block">
          Local Figma JSON file
          <input
            className="block"
            type="file"
            accept=".json,application/json"
            onChange={(event) => {
              clearPreview()
              setFile(event.target.files?.[0] ?? null)
            }}
          />
        </label>
        <label className="block">
          Frame node ID (from the JSON)
          <input
            className="form-input block"
            value={frame}
            onChange={(event) => {
              clearPreview()
              setFrame(event.target.value)
            }}
            maxLength={120}
            placeholder="1:23"
          />
        </label>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={loadPreview}
          disabled={busy || !file || !frame.trim()}
        >
          {busy ? 'Checking local design…' : 'Preview design'}
        </button>
        {busy ? (
          <button type="button" className="btn btn-secondary" onClick={clearPreview}>
            Cancel preview
          </button>
        ) : null}
        {error ? <p role="alert">{error}</p> : null}
        {preview ? (
          <section aria-label="Design mapping result" className="space-y-3">
            <p role="status">
              {preview.coverage.total} source layers reviewed: {preview.coverage.mapped} mapped,{' '}
              {preview.coverage.approximated} approximated, {preview.coverage.unsupported}{' '}
              unsupported, {preview.coverage.excluded} hidden. No changes saved.
            </p>
            <label className="block">
              Preview device
              <select
                className="form-input"
                value={viewport}
                onChange={(event) => setViewport(event.target.value as typeof viewport)}
              >
                <option value="mobile">Mobile</option>
                <option value="tablet">Tablet</option>
                <option value="desktop">Desktop</option>
              </select>
            </label>
            <div
              aria-label="Native layout preview"
              style={{
                width: viewport === 'mobile' ? 390 : viewport === 'tablet' ? 768 : 1280,
                maxWidth: '100%',
                overflowWrap: 'anywhere',
              }}
            >
              {renderLayout(preview.layout, viewport)}
            </div>
            <details>
              <summary>Mapping report (all source layers)</summary>
              <ul className="space-y-2">
                {preview.report.map((row) => (
                  <li key={row.sourceId} className="text-sm">
                    <strong>
                      {row.sourceId} · {row.sourceType} · {row.outcome}
                    </strong>
                    : {row.reason}
                  </li>
                ))}
              </ul>
            </details>
            <details>
              <summary>Proposed theme tokens (not applied)</summary>
              <ul>
                {Object.entries(preview.proposedTokens).map(([key, value]) => (
                  <li key={key}>
                    {key}: {value}
                  </li>
                ))}
                {preview.tokenNotes.map((note, index) => (
                  <li key={index}>{note}</li>
                ))}
              </ul>
            </details>
          </section>
        ) : null}
      </div>
    </details>
  )
}
