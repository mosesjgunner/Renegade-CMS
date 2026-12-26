'use client'

import { useEffect, useRef, useState } from 'react'
import type { ThemeReferenceResult } from '../packages/theme-references'

/** Only a metadata preview. No provider requests, installation or checkout. */
export function ThemeReferencesPanel({ site }: { site: string }) {
  const [file, setFile] = useState<File | null>(null)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<ThemeReferenceResult | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  function clear() {
    pending.current?.abort()
    pending.current = null
    setBusy(false)
    setResult(null)
    setError('')
  }

  async function inspect() {
    clear()
    if (!file) return
    if (file.size > 1024 * 1024) {
      setError('Choose a local JSON file no larger than 1 MiB.')
      return
    }
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    try {
      const params = new URLSearchParams({ site, query, mode: 'inspect-references' })
      const response = await fetch('/api/admin/themes?' + params, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: file,
        signal: controller.signal,
        credentials: 'same-origin',
      })
      const payload = await response.json()
      if (pending.current !== controller || controller.signal.aborted) return
      if (!response.ok)
        throw new Error(payload.error || 'Directory reference inspection unavailable.')
      setResult(payload)
    } catch (cause) {
      if (pending.current === controller && !controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : 'Directory reference inspection unavailable.',
        )
    } finally {
      if (pending.current === controller) {
        pending.current = null
        setBusy(false)
      }
    }
  }

  return (
    <section aria-label="External theme references">
      <h3>External theme references</h3>
      <p>
        Live catalog search is disabled. Inspect a local WordPress directory response or browse the
        directory yourself. These are references, not Renegade packages. No entitlement, license or
        compatibility is verified.
      </p>
      <p>
        <a href="https://wordpress.org/themes/" target="_blank" rel="noopener noreferrer">
          Browse WordPress theme directory (external)
        </a>
        . Envato discovery is unavailable; no purchase or download is supported here.
      </p>
      <p>
        To use a design, choose a compatible native package or convert content you are authorized to
        use. Never install a WordPress PHP theme as executable code in Renegade.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void inspect()
        }}
      >
        <label>
          Local directory JSON
          <input
            type="file"
            accept=".json,application/json"
            onChange={(event) => {
              clear()
              setFile(event.target.files?.[0] ?? null)
            }}
          />
        </label>
        <label>
          Filter references
          <input
            type="search"
            maxLength={100}
            value={query}
            onChange={(event) => {
              clear()
              setQuery(event.target.value)
            }}
          />
        </label>
        <button type="submit" disabled={!file || busy}>
          {busy ? 'Inspecting…' : 'Inspect references'}
        </button>
        {busy ? (
          <button type="button" onClick={clear}>
            Cancel inspection
          </button>
        ) : null}
      </form>
      {error ? (
        <p role="alert">{error} Native starter and theme packages remain available.</p>
      ) : null}
      {result ? (
        <div>
          <p role="status">
            {result.matched} matching references; showing {result.references.length}.{' '}
            {result.omitted} invalid or duplicate rows omitted. No changes saved.
          </p>
          {!result.references.length ? (
            <p>No matching references. Try another filter or choose a native package.</p>
          ) : null}
          <ul>
            {result.references.map((reference) => (
              <li key={reference.slug}>
                <strong>{reference.title}</strong>{' '}
                {reference.versionClaim ? (
                  <span>Version claim: {reference.versionClaim}. </span>
                ) : null}
                {reference.authorClaim ? (
                  <span>Author claim: {reference.authorClaim}. </span>
                ) : null}
                <span>
                  License claim: {reference.licenseClaim ?? 'not supplied'}. Rights and entitlement
                  not verified; Renegade compatibility unknown. Reference only.{' '}
                </span>
                <a href={reference.pageUrl} target="_blank" rel="noopener noreferrer">
                  View {reference.title} on WordPress.org
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
