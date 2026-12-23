'use client'

import { useState } from 'react'

import type { PickableMedia } from './MediaPicker'

type OpenMediaProviderName = 'openverse' | 'wikimedia'

type OpenMediaResultItem = {
  provider: OpenMediaProviderName
  providerId: string
  title: string
  creator: string
  license: string
  thumbnailUrl: string
  selection: string | null
  importUnavailable: string | null
}

type Props = {
  siteId: string
  onSelect: (media: PickableMedia) => void
}

/**
 * WS-7: "Open library" panel — search Openverse / Wikimedia Commons and
 * import openly-licensed images into the DAM. The browser only talks to
 * the CMS route; all provider traffic and the file download happen
 * server-side, and a successful import is selected like a normal pick.
 */
export function OpenMediaPanel({ siteId, onSelect }: Props) {
  const [provider, setProvider] = useState<OpenMediaProviderName>('openverse')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<OpenMediaResultItem[]>([])
  const [error, setError] = useState('')
  const [searching, setSearching] = useState(false)
  const [importingId, setImportingId] = useState('')

  const search = async () => {
    if (!query.trim()) return
    setSearching(true)
    setError('')
    try {
      const params = new URLSearchParams({ siteId, provider, q: query.trim(), type: 'image' })
      const response = await fetch(`/api/media/open-library?${params.toString()}`)
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Open library search failed.')
      setResults(body.results ?? [])
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Open library search failed.')
      setResults([])
    } finally {
      setSearching(false)
    }
  }

  const importResult = async (result: OpenMediaResultItem) => {
    if (!result.selection || importingId) return
    const key = `${result.provider}:${result.providerId}`
    setImportingId(key)
    setError('')
    try {
      const response = await fetch('/api/media/open-library', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId, selection: result.selection }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Import failed.')
      if (body.media) onSelect(body.media as PickableMedia)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Import failed.')
    } finally {
      setImportingId('')
    }
  }

  return (
    <div data-testid="open-media-panel">
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' }}>
        <select
          data-testid="open-media-provider"
          aria-label="Open library provider"
          value={provider}
          onChange={(event) => setProvider(event.target.value as OpenMediaProviderName)}
        >
          <option value="openverse">Openverse</option>
          <option value="wikimedia">Wikimedia Commons</option>
        </select>
        <input
          type="search"
          data-testid="open-media-search-input"
          aria-label="Search open library"
          placeholder="Search openly-licensed images..."
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void search()
          }}
        />
        <button
          type="button"
          data-testid="open-media-search-button"
          disabled={searching}
          onClick={() => void search()}
        >
          {searching ? 'Searching…' : 'Search'}
        </button>
      </div>
      {error ? <p role="alert">{error}</p> : null}
      <ul aria-label="Open library results" style={{ listStyle: 'none', padding: 0 }}>
        {results.map((result) => {
          const key = `${result.provider}:${result.providerId}`
          return (
            <li
              key={key}
              data-testid={`open-media-result-${result.providerId}`}
              style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '6px' }}
            >
              {result.thumbnailUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={result.thumbnailUrl}
                  alt=""
                  width={48}
                  height={48}
                  style={{ objectFit: 'cover' }}
                />
              ) : null}
              <span>
                {result.title}
                {result.creator ? ` — ${result.creator}` : ''}
                {result.license ? ` (${result.license})` : ''}
                {result.importUnavailable ? (
                  <small style={{ display: 'block' }}>{result.importUnavailable}</small>
                ) : null}
              </span>
              <button
                type="button"
                data-testid={`open-media-import-${result.providerId}`}
                disabled={Boolean(importingId) || !result.selection}
                onClick={() => void importResult(result)}
              >
                {importingId === key ? 'Importing…' : 'Import'}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
