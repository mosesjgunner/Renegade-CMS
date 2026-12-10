'use client'

import { useEffect } from 'react'

const CHUNK_RELOAD_KEY = 'renegade-chunk-reload-attempted'

/**
 * A stale page (kept open across a deployment) can request JavaScript
 * chunks the new build no longer ships. The error boundary's reset()
 * only re-renders against the same stale document, so chunk failures
 * need one full reload to pick up the current build — guarded by a
 * session flag so a genuinely missing chunk cannot loop the reload.
 */
export function isChunkLoadError(error: Error): boolean {
  const text = `${error.name}: ${error.message}`
  return /ChunkLoadError|Loading chunk \S+ failed|Failed to fetch dynamically loaded module|Importing a module script failed/i.test(
    text,
  )
}

export default function PublicError({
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
      // Storage unavailable (private mode, blocked cookies): fall through
      // to the manual retry below, which also performs a full reload.
    }
  }, [chunkFailure])

  return (
    <main className="mx-auto max-w-2xl px-6 py-24 text-center">
      <h1 className="text-3xl font-bold">We could not load this page.</h1>
      <p className="mt-4 text-stone-600 dark:text-stone-300">
        No unpublished content has been shown. Please try again.
      </p>
      <button
        type="button"
        onClick={() => {
          if (chunkFailure) window.location.reload()
          else reset()
        }}
        className="mt-8 rounded bg-red-700 px-4 py-2 font-semibold text-white"
      >
        Try again
      </button>
    </main>
  )
}
