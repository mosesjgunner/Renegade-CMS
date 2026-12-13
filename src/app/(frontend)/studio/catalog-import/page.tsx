'use client'

import { useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import type { CatalogClassification } from '@/modules/creator-catalog/contracts'
import {
  MAX_CATALOG_MANIFEST_BYTES,
  MAX_CATALOG_MANIFEST_WORKS,
} from '@/modules/creator-catalog/intake-limits'
import { captureRequest } from '@/modules/creator-studio/capture-sync'
import { StudioSignInLink } from '@/modules/creator-studio/StudioSignInLink'

const endpoint = '/api/creator-studio/catalog-import'
type Report = { runId: string; replayed: boolean; classification: CatalogClassification }

export default function CatalogImportPage() {
  const [allowed, setAllowed] = useState(false)
  const [accessFailed, setAccessFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('Checking catalog import access…')
  const [report, setReport] = useState<Report>()
  useEffect(() => {
    let active = true
    void captureRequest<void>(endpoint)
      .then(() => {
        if (!active) return
        setAllowed(true)
        setMessage('')
      })
      .catch((error: unknown) => {
        if (!active) return
        setAccessFailed(true)
        setMessage(error instanceof Error ? error.message : 'Catalog access unavailable.')
      })
    return () => {
      active = false
    }
  }, [])

  async function stage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setReport(undefined)
    const file = new FormData(event.currentTarget).get('manifest')
    if (!(file instanceof File) || file.size < 1 || file.size > MAX_CATALOG_MANIFEST_BYTES) {
      setMessage('Choose a nonempty catalog JSON file up to 512 KB.')
      return
    }
    setBusy(true)
    setMessage('Reviewing catalog…')
    try {
      const result = await captureRequest<Report>(endpoint, 'POST', file)
      setReport(result)
      setMessage(result.replayed ? 'Existing review loaded.' : 'Catalog staged for review.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Catalog review failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="mx-auto max-w-3xl space-y-5 p-6">
      <Link className="underline" href="/studio">
        Creator Studio
      </Link>
      <h1 className="text-3xl font-bold">Review a catalog import</h1>
      <p>Staging checks your file. It does not publish works, grant access, or send messages.</p>
      <p role="status">{message}</p>
      {accessFailed && !allowed && (
        <p>
          <StudioSignInLink /> with an account that has catalog import access on this site.
        </p>
      )}
      {allowed && (
        <form onSubmit={stage} className="space-y-3">
          <fieldset disabled={busy} className="space-y-3">
            <label className="block">
              Version 1 catalog JSON
              <input
                className="block"
                required
                name="manifest"
                type="file"
                accept="application/json,.json"
                onChange={() => {
                  setReport(undefined)
                  setMessage('')
                }}
              />
            </label>
            <p>Up to {MAX_CATALOG_MANIFEST_WORKS} works or 512 KB per file.</p>
            <button type="submit" className="btn btn-primary">
              Stage for review
            </button>
          </fieldset>
        </form>
      )}
      {report && (
        <section className="space-y-3" aria-labelledby="catalog-report-heading">
          <h2 id="catalog-report-heading" className="text-xl font-semibold">
            Catalog review
          </h2>
          <p>Review ID: {report.runId}</p>
          <p>
            {report.classification.counts.ready} ready for import,{' '}
            {report.classification.counts.review} need review,{' '}
            {report.classification.counts.blocked} blocked.
          </p>
          <details>
            <summary>Review series and works</summary>
            <ul className="space-y-2">
              {report.classification.series.map((series, index) => (
                <li key={index}>
                  {series.title || 'Untitled series'}: {series.state}
                  {series.reasons.length > 0 && `: ${series.reasons.join('; ')}`}
                </li>
              ))}
              {report.classification.items.map((item, index) => (
                <li key={`work-${index}`}>
                  {item.title || 'Untitled work'}: {item.state}
                  {item.reasons.length > 0 && `: ${item.reasons.join('; ')}`}
                </li>
              ))}
            </ul>
          </details>
        </section>
      )}
    </main>
  )
}
