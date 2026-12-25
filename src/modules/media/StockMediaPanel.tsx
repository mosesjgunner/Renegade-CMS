'use client'

import { useEffect, useRef, useState } from 'react'

type Connection = { id: string; providerKey: 'stock.pexels' | 'stock.pixabay'; label: string }
type Result = {
  providerId: string
  provider: 'pexels' | 'pixabay'
  kind: 'image' | 'video'
  title: string
  creator: string
  sourcePageUrl: string
}
const route = '/api/media/stock-library'

/** No browser provider transport. Search requires an explicit click and a
 * verified, site-scoped connection. Acquisition is not available yet. */
export function StockMediaPanel({ siteId }: { siteId: string }) {
  const [connections, setConnections] = useState<Connection[] | null>(null)
  const [connectionId, setConnectionId] = useState('')
  const [kind, setKind] = useState<'image' | 'video'>('image')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Result[] | null>(null)
  const [error, setError] = useState('')
  const [searching, setSearching] = useState(false)
  const request = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void fetch(`${route}?siteId=${encodeURIComponent(siteId)}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(
            'Stock-media search is unavailable. Check Connections and installation settings.',
          )
        const body = await response.json()
        if (controller.signal.aborted) return
        const rows = Array.isArray(body.connections) ? body.connections : []
        setConnections(rows)
        setConnectionId(rows[0]?.id ?? '')
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : 'Stock-media search is unavailable.')
      })
    return () => {
      controller.abort()
      request.current?.abort()
    }
  }, [siteId])

  async function search() {
    const connection = connections?.find((item) => item.id === connectionId)
    if (!connection || !query.trim() || request.current) return
    const controller = new AbortController()
    request.current = controller
    setSearching(true)
    setResults(null)
    setError('')
    try {
      const response = await fetch(route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          siteId,
          connectionId,
          provider: connection.providerKey === 'stock.pexels' ? 'pexels' : 'pixabay',
          kind,
          query: query.trim(),
        }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Stock-media search failed.')
      if (!controller.signal.aborted) setResults(Array.isArray(body.results) ? body.results : [])
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : 'Stock-media search failed.')
    } finally {
      if (!controller.signal.aborted) setSearching(false)
      if (request.current === controller) request.current = null
    }
  }

  return (
    <div data-testid="stock-media-panel">
      {error && <p role="alert">{error}</p>}
      {connections === null && !error && <p role="status">Loading stock connections…</p>}
      {connections?.length === 0 && (
        <p role="status">
          No verified stock-provider connections. Ask your site administrator to configure and test
          a provider.
        </p>
      )}
      {connections && connections.length > 0 && (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void search()
            }}
          >
            <label>
              Stock provider
              <select
                aria-label="Stock provider"
                value={connectionId}
                disabled={searching}
                onChange={(event) => {
                  setConnectionId(event.target.value)
                  setResults(null)
                  setError('')
                }}
              >
                {connections.map((connection) => (
                  <option key={connection.id} value={connection.id}>
                    {connection.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Media type
              <select
                aria-label="Stock media type"
                value={kind}
                disabled={searching}
                onChange={(event) => {
                  setKind(event.target.value === 'video' ? 'video' : 'image')
                  setResults(null)
                  setError('')
                }}
              >
                <option value="image">Images</option>
                <option value="video">Videos</option>
              </select>
            </label>
            <label>
              Search stock media
              <input
                type="search"
                maxLength={100}
                required
                value={query}
                disabled={searching}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <button type="submit" disabled={searching || !query.trim()}>
              {searching ? 'Searching…' : 'Search stock media'}
            </button>
          </form>
          {results && (
            <>
              <p role="status">
                {results.length
                  ? 'Search results · Import is not available yet.'
                  : 'No stock media matched your search.'}
              </p>
              <ul aria-label="Stock media results">
                {results.map((result) => (
                  <li key={`${result.provider}:${result.providerId}`}>
                    {result.title} {result.creator ? `— ${result.creator}` : ''}{' '}
                    <a href={result.sourcePageUrl} target="_blank" rel="noopener noreferrer">
                      View source
                    </a>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  )
}
