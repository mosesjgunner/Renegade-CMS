'use client'

import { useEffect } from 'react'

const CHUNK_RELOAD_KEY = 'renegade-chunk-reload-attempted'

/**
 * Last-resort error page (SITE-02 PX-13, closing the gap named in
 * the SITE-01 error-pages ruling): when the ROOT layout itself
 * fails, no per-site data can be trusted — the site may not even be
 * resolvable — so this page is deliberately product-branded rather
 * than site-branded. It defines its own document (global-error
 * replaces the root layout) and carries no global styles, so the
 * copy is styled inline. The PERF-07 stale-chunk guard from the
 * segment error boundary is preserved verbatim in behavior: a chunk
 * failure gets exactly one guarded full reload.
 */
function isChunkLoadError(error: Error): boolean {
  const text = `${error.name}: ${error.message}`
  return /ChunkLoadError|Loading chunk \S+ failed|Failed to fetch dynamically loaded module|Importing a module script failed/i.test(
    text,
  )
}

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  const chunkFailure = isChunkLoadError(error)

  useEffect(() => {
    if (!chunkFailure) return
    try {
      if (!sessionStorage.getItem(CHUNK_RELOAD_KEY)) {
        sessionStorage.setItem(CHUNK_RELOAD_KEY, '1')
        window.location.reload()
      }
    } catch {
      // Storage unavailable: the button below performs a full reload.
    }
  }, [chunkFailure])

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          fontFamily: 'system-ui, sans-serif',
          background: '#fafaf9',
          color: '#1c1917',
        }}
      >
        <title>Something went wrong</title>
        <main
          style={{
            margin: '0 auto',
            maxWidth: '42rem',
            padding: '6rem 1.5rem',
            textAlign: 'center',
          }}
        >
          <h1 style={{ fontSize: '1.875rem', fontWeight: 700 }}>This site could not be loaded.</h1>
          <p style={{ marginTop: '1rem', color: '#57534e' }}>
            The failure happened before the page could be prepared, so no unpublished content has
            been shown. Reloading usually clears it — a stale copy of the site is the most common
            cause.
          </p>
          <button
            type="button"
            onClick={() => {
              if (chunkFailure) window.location.reload()
              else reset()
            }}
            style={{
              marginTop: '2rem',
              borderRadius: '0.375rem',
              background: '#b91c1c',
              padding: '0.5rem 1rem',
              fontWeight: 600,
              color: '#ffffff',
              border: 'none',
              cursor: 'pointer',
            }}
          >
            Reload the site
          </button>
        </main>
      </body>
    </html>
  )
}
