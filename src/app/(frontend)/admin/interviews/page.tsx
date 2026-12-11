'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ConfirmDestructive } from '@/modules/admin/confirmation'

const endpoint = '/api/admin/interviews'
type Interview = {
  id: string
  title: string
  status: string
  updatedAt: string
  guestCount: number
  hasConsent: boolean
  hasTranscript: boolean
}
type ReviewPage = { site: string; interviews: Interview[]; hasNextPage: boolean }

export default function InterviewReview() {
  const [page, setPage] = useState(1)
  const [version, setVersion] = useState(0)
  const [review, setReview] = useState<ReviewPage>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [download, setDownload] = useState<string>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    void fetch(`${endpoint}?page=${page}`, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        const data = await response.json()
        if (!response.ok) throw new Error(data.error ?? 'Interview review is unavailable.')
        if (!controller.signal.aborted) setReview(data as ReviewPage)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : 'Interview review is unavailable.')
      })
    return () => controller.abort()
  }, [page, version])
  useEffect(
    () => () => {
      if (download) URL.revokeObjectURL(download)
    },
    [download],
  )

  function refresh(nextPage = page) {
    setReview(undefined)
    setError('')
    setPage(nextPage)
    setVersion((current) => current + 1)
  }

  async function run(action: 'publish' | 'export', interview: Interview) {
    setBusy(true)
    setNotice('')
    setDownload(undefined)
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action,
          interviewId: interview.id,
          updatedAt: interview.updatedAt,
          confirmed: true,
        }),
      })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data.error ?? 'The interview action did not complete.')
      }
      if (action === 'export') {
        setDownload(URL.createObjectURL(await response.blob()))
      } else {
        setNotice('Interview published. Private export is now available.')
        refresh()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="mx-auto max-w-4xl space-y-5 p-6">
      <h1 className="text-3xl font-bold">Interview review</h1>
      <p>
        Check consent before publishing. An export may contain transcripts and consent records. Keep
        it private.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!error && !review && <p role="status">Loading interview reviews…</p>}
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => refresh()}>
        Refresh reviews
      </button>
      {download && (
        <p role="status">
          <a className="underline" href={download} download="interview-export.json">
            Download private interview JSON
          </a>{' '}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setDownload(undefined)}
          >
            Close download
          </button>
        </p>
      )}
      {review && (
        <>
          <h2 className="text-xl font-semibold">Interviews for {review.site}</h2>
          <Link href="/admin/collections/interviews" className="underline">
            Open interview drafts
          </Link>
          {review.interviews.length === 0 && <p>No interviews on this page.</p>}
          <ul className="space-y-4">
            {review.interviews.map((interview) => (
              <li key={interview.id} className="space-y-2 rounded border border-current/30 p-4">
                <h3 className="font-semibold">{interview.title}</h3>
                <p>
                  {interview.status} · {interview.guestCount} guest(s) ·{' '}
                  {interview.hasTranscript ? 'Transcript linked' : 'No transcript linked'}
                </p>
                {!interview.hasConsent && (
                  <p>Record publication and export consent for every guest before continuing.</p>
                )}
                {interview.hasConsent && interview.status === 'draft' && (
                  <ConfirmDestructive
                    triggerLabel="Review publication"
                    scope={`${interview.title} on ${review.site}`}
                    consequence="This marks the interview published and unlocks its private export. It does not submit the interview to a podcast directory."
                    confirmLabel="Publish and approve export"
                    disabled={busy}
                    onConfirm={() => run('publish', interview)}
                  />
                )}
                {interview.hasConsent && interview.status === 'published' && (
                  <ConfirmDestructive
                    triggerLabel="Review private export"
                    scope={`${interview.title} on ${review.site}`}
                    consequence="This creates a private JSON document with the interview and any attached transcript and consent records."
                    confirmLabel="Create private export"
                    disabled={busy || Boolean(download)}
                    onConfirm={() => run('export', interview)}
                  />
                )}
              </li>
            ))}
          </ul>
          <div className="flex gap-3">
            {page > 1 && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => refresh(page - 1)}
              >
                Previous page
              </button>
            )}
            {review.hasNextPage && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => refresh(page + 1)}
              >
                Next page
              </button>
            )}
          </div>
        </>
      )}
    </main>
  )
}
