'use client'

import { useState } from 'react'

/**
 * ACQ-01E — reusable share component (charter §8).
 *
 * Mounted by the server only on eligible public content (see
 * `share.ts`); it shares the page's own canonical same-site path,
 * resolved against the current origin in the browser, so it can
 * never carry a private URL or a member identifier. Native
 * `navigator.share` is used from the visitor's explicit tap when
 * available; copy-link and copy-text are the accessible fallbacks
 * everywhere else. A resolved or cancelled share sheet is not
 * counted as anything — there is no analytics call here at all.
 */
export function ShareButton({ title, path, text }: { title: string; path: string; text?: string }) {
  const [status, setStatus] = useState('')
  const url = () => new URL(path, window.location.origin).toString()
  async function share() {
    const shareData = { title, text: text ?? title, url: url() }
    if (typeof navigator !== 'undefined' && 'share' in navigator) {
      try {
        await navigator.share(shareData)
        setStatus('Thanks for sharing.')
        return
      } catch (error) {
        // A cancelled share sheet is the visitor's choice, not an
        // error to report; anything else falls through to copy.
        if (error instanceof DOMException && error.name === 'AbortError') return
      }
    }
    await copy(url(), 'Link copied.')
  }
  async function copy(value: string, message: string) {
    try {
      await navigator.clipboard.writeText(value)
      setStatus(message)
    } catch {
      setStatus(`Copy this link: ${value}`)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2" aria-label={`Share ${title}`}>
      <button type="button" className="btn" onClick={() => void share()}>
        Share
      </button>
      <button type="button" className="btn" onClick={() => void copy(url(), 'Link copied.')}>
        Copy link
      </button>
      <button
        type="button"
        className="btn"
        onClick={() => void copy(`${title} — ${url()}`, 'Share text copied.')}
      >
        Copy share text
      </button>
      {status ? (
        <span role="status" className="text-sm">
          {status}
        </span>
      ) : null}
    </div>
  )
}
