import { describe, expect, it } from 'vitest'

import type { MediaAssetSummary } from '@/modules/media/command-center'
import {
  buildMediaAssetSearchIndex,
  filterMediaAssetIndex,
  filterMediaAssets,
  type MediaAssetFilters,
} from '@/modules/media/asset-filter'

/**
 * PERF-08 characterization: the indexed filter must return exactly
 * what the pre-PERF-08 render-body filter returned (copied verbatim
 * below) for every fixture and filter combination.
 */
function legacyFilter(
  assets: MediaAssetSummary[],
  { typeFilter, stateFilter, usageFilter, searchQuery }: MediaAssetFilters,
): MediaAssetSummary[] {
  return assets.filter((asset) => {
    if (typeFilter !== 'all' && asset.kind !== typeFilter) return false
    if (stateFilter !== 'all' && asset.honestState !== stateFilter) return false
    if (usageFilter === 'public' && asset.usagesCount === 0) return false
    if (usageFilter === 'orphan' && !asset.isOrphan) return false
    if (searchQuery) {
      const query = searchQuery.toLowerCase()
      return (
        asset.title.toLowerCase().includes(query) ||
        asset.altText.toLowerCase().includes(query) ||
        asset.creatorCredit.toLowerCase().includes(query) ||
        asset.mimeType.toLowerCase().includes(query)
      )
    }
    return true
  })
}

function makeAsset(i: number, overrides: Partial<MediaAssetSummary> = {}): MediaAssetSummary {
  return {
    id: `asset-${i}`,
    title: `Asset ${i}`,
    kind: ['image', 'audio', 'video', 'document'][i % 4] as MediaAssetSummary['kind'],
    mimeType: ['image/png', 'audio/mpeg', 'video/mp4', 'application/pdf'][i % 4],
    sizeBytes: 1000 + i,
    checksum: `sum-${i}`,
    honestState: i % 5 === 0 ? 'ready' : 'uploaded',
    processingState: 'done',
    altText: i % 3 === 0 ? `Sunset over Bay ${i}` : '',
    caption: '',
    creatorCredit: i % 7 === 0 ? 'Harbor Studios' : '',
    source: 'upload',
    licenseType: 'owned',
    rightsExpiresAt: null,
    usagesCount: i % 4,
    isOrphan: i % 4 === 0,
    hasVariants: false,
    url: `/media/${i}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

const ASSETS = Array.from({ length: 240 }, (_, i) => makeAsset(i))
const FILTER_SETS: MediaAssetFilters[] = [
  { typeFilter: 'all', stateFilter: 'all', usageFilter: 'all', searchQuery: '' },
  { typeFilter: 'image', stateFilter: 'all', usageFilter: 'all', searchQuery: '' },
  { typeFilter: 'all', stateFilter: 'ready', usageFilter: 'all', searchQuery: '' },
  { typeFilter: 'all', stateFilter: 'all', usageFilter: 'public', searchQuery: '' },
  { typeFilter: 'all', stateFilter: 'all', usageFilter: 'orphan', searchQuery: '' },
  { typeFilter: 'all', stateFilter: 'all', usageFilter: 'all', searchQuery: 'sunset' },
  { typeFilter: 'all', stateFilter: 'all', usageFilter: 'all', searchQuery: 'SUNSET' },
  { typeFilter: 'audio', stateFilter: 'all', usageFilter: 'all', searchQuery: 'harbor' },
  { typeFilter: 'video', stateFilter: 'uploaded', usageFilter: 'orphan', searchQuery: 'asset 4' },
  { typeFilter: 'all', stateFilter: 'all', usageFilter: 'all', searchQuery: 'no-such-thing' },
  { typeFilter: 'all', stateFilter: 'all', usageFilter: 'all', searchQuery: 'image/png' },
]

describe('PERF-08 media asset filter', () => {
  it('matches the legacy render-body filter on every filter set', () => {
    for (const filters of FILTER_SETS) {
      expect(filterMediaAssets(ASSETS, filters).map((a) => a.id)).toEqual(
        legacyFilter(ASSETS, filters).map((a) => a.id),
      )
    }
  })

  it('a reused index gives identical results across repeated passes', () => {
    const index = buildMediaAssetSearchIndex(ASSETS)
    for (const filters of FILTER_SETS) {
      expect(filterMediaAssetIndex(index, filters).map((a) => a.id)).toEqual(
        legacyFilter(ASSETS, filters).map((a) => a.id),
      )
    }
  })

  it('preserves result order (stable, input order)', () => {
    const result = filterMediaAssets(ASSETS, FILTER_SETS[0])
    expect(result.map((a) => a.id)).toEqual(ASSETS.map((a) => a.id))
  })
})
