'use client'

import { useEffect, useState } from 'react'

import { useProgressiveReveal } from '@/hooks/useProgressiveReveal'
import { OpenMediaPanel } from './OpenMediaPanel'
import { StockMediaPanel } from './StockMediaPanel'

export type PickableMedia = {
  id: string
  title: string
  originalFilename?: string
  kind?: string
  altText: string
  caption: string
  mimeType: string
  sizeBytes: number
  processingState: string
  retentionMode?: string
  tombstoneLabel?: string | null
  replaceGloballyWith?: string | null
  usageCount?: number
  referenced?: boolean
  usages?: Array<{
    id: string
    targetType: string
    targetId: string
    field: string
    purpose: string
    lifecycle: string
  }>
  versionCount?: number
  versions?: Array<{
    id: string
    assetId: string
    replacesAssetId: string
    versionLabel: string
    mode: string
    reason: string | null
    impactCount: number
    createdAt: string | null
  }>
  url: string
}

type Props = {
  siteId: string
  onSelect: (media: PickableMedia) => void
  selectedId?: string
  refreshKey?: number
}

/**
 * PERF-08: the result list is its own component so the reveal window
 * is a pure function of (media, visibleCount): the library endpoint
 * can return up to 5,000 assets, and rendering all of them into the
 * DOM made opening the picker scale with the whole library. Only the
 * first `visibleCount` items are rendered; item identity (keys) and
 * order are unchanged.
 */
export function MediaResultList({
  media,
  visibleCount,
  selectedId,
  onSelect,
}: {
  media: PickableMedia[]
  visibleCount: number
  selectedId?: string
  onSelect: (media: PickableMedia) => void
}) {
  return (
    <ul aria-label="Media library assets">
      {media.slice(0, visibleCount).map((item) => (
        <li key={item.id}>
          <button
            type="button"
            data-testid={`media-card-${item.id}`}
            aria-pressed={selectedId === item.id}
            onClick={() => onSelect(item)}
          >
            {item.title} ({item.mimeType || 'unknown type'})
            {item.originalFilename ? ` — ${item.originalFilename}` : ''}
            {typeof item.usageCount === 'number' ? ` · ${item.usageCount} use(s)` : ''}
            {typeof item.versionCount === 'number' && item.versionCount > 0
              ? ` · ${item.versionCount} ver`
              : ''}
            {item.retentionMode === 'tombstone' ? ' [TOMBSTONE]' : ''}
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Reusable canonical-media picker for hero, inline, logo, and social fields. */
export function MediaPicker({ siteId, onSelect, selectedId, refreshKey = 0 }: Props) {
  const [result, setResult] = useState<
    | { key: string; media: PickableMedia[]; error?: undefined }
    | { key: string; error: string; media?: undefined }
  >()
  const [retry, setRetry] = useState(0)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('all')
  const [usageFilter, setUsageFilter] = useState('all')
  const [retentionFilter, setRetentionFilter] = useState('active')
  const [tab, setTab] = useState<'library' | 'open-library' | 'stock-library'>('library')
  const params = new URLSearchParams({ siteId })
  if (query.trim()) params.set('q', query.trim())
  if (kind !== 'all') params.set('kind', kind)
  if (usageFilter !== 'all') params.set('usage', usageFilter)
  if (retentionFilter) params.set('retentionMode', retentionFilter)
  const url = `/api/media?${params.toString()}`
  const key = `${url}:${refreshKey}:${retry}`
  const current = result?.key === key ? result : undefined
  // PERF-08: progressive reveal over the (up to 5,000-item) result
  // set; the window restarts whenever the request key changes.
  const reveal = useProgressiveReveal(key, current?.media?.length ?? 0, 60)
  useEffect(() => {
    if (tab !== 'library') return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void fetch(url, { signal: controller.signal })
        .then(async (response) => {
          const body = await response.json()
          if (!response.ok) throw new Error(body.error || 'Could not load media.')
          if (!controller.signal.aborted) setResult({ key, media: body.media })
        })
        .catch((reason: unknown) => {
          if (!controller.signal.aborted)
            setResult({
              key,
              error: reason instanceof Error ? reason.message : 'Could not load media.',
            })
        })
    }, 180)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [key, tab, url])
  return (
    <div data-testid="media-picker">
      <div style={{ display: 'flex', gap: '8px', marginBottom: '8px' }}>
        <button
          type="button"
          data-testid="media-tab-library"
          aria-pressed={tab === 'library'}
          onClick={() => setTab('library')}
        >
          Library
        </button>
        <button
          type="button"
          data-testid="media-tab-open-library"
          aria-pressed={tab === 'open-library'}
          onClick={() => setTab('open-library')}
        >
          Open library
        </button>
        <button
          type="button"
          data-testid="media-tab-stock-library"
          aria-pressed={tab === 'stock-library'}
          onClick={() => setTab('stock-library')}
        >
          Stock media
        </button>
      </div>
      {tab === 'stock-library' ? <StockMediaPanel key={siteId} siteId={siteId} /> : null}
      {tab === 'open-library' ? <OpenMediaPanel siteId={siteId} onSelect={onSelect} /> : null}
      {tab === 'library' ? (
        <div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' }}>
            <input
              type="search"
              data-testid="media-search-input"
              aria-label="Search media picker"
              placeholder="Search title, filename, caption..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <select
              data-testid="media-filter-kind"
              aria-label="Filter media picker by kind"
              value={kind}
              onChange={(event) => setKind(event.target.value)}
            >
              <option value="all">All types</option>
              <option value="image">Image</option>
              <option value="document">Document</option>
              <option value="audio">Audio</option>
              <option value="video">Video</option>
            </select>
            <select
              data-testid="media-filter-usage"
              aria-label="Filter media picker by reference state"
              value={usageFilter}
              onChange={(event) => setUsageFilter(event.target.value)}
            >
              <option value="all">All reference states</option>
              <option value="referenced">Referenced only</option>
              <option value="orphan">Unreferenced (orphan)</option>
            </select>
            <select
              data-testid="media-filter-retention"
              aria-label="Filter media picker by retention"
              value={retentionFilter}
              onChange={(event) => setRetentionFilter(event.target.value)}
            >
              <option value="active">Active assets</option>
              <option value="tombstone">Tombstoned assets</option>
              <option value="all">All retention states</option>
            </select>
          </div>
          {!current && (
            <p role="status" aria-label="Media picker results">
              Loading media…
            </p>
          )}
          {current?.error && (
            <div>
              <p role="alert">{current.error}</p>
              <button type="button" onClick={() => setRetry((count) => count + 1)}>
                Retry media search
              </button>
            </div>
          )}
          {current?.media?.length === 0 && (
            <p role="status" aria-label="Media picker results">
              No media matches these filters.
            </p>
          )}
          {current?.media && current.media.length > 0 && (
            <>
              <MediaResultList
                media={current.media}
                visibleCount={reveal.visibleCount}
                selectedId={selectedId}
                onSelect={onSelect}
              />
              <p role="status" aria-label="Media picker results">
                Showing {Math.min(reveal.visibleCount, current.media.length)} of{' '}
                {current.media.length} assets.
                {reveal.hasMore && (
                  <>
                    {' '}
                    <button type="button" onClick={reveal.showMore}>
                      Show more assets
                    </button>
                  </>
                )}
              </p>
            </>
          )}
        </div>
      ) : null}
    </div>
  )
}
