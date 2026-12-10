import type { MediaAssetSummary } from './command-center'

/**
 * PERF-08: media command-center asset filtering.
 *
 * The filter used to run in the component's render body: every
 * keystroke (and every unrelated state change) re-ran it over up to
 * 1,000 assets, and the search branch re-lowercased four fields of
 * every asset on every pass (`toLowerCase().includes()` × 4 × N).
 * The index form lowercases each asset's searchable fields ONCE per
 * assets array; a filter pass then costs one lowercase of the query
 * plus pre-lowered substring checks. Semantics are unchanged: the
 * same fields, the same per-field substring rule, the same order.
 */
export type MediaAssetFilters = {
  typeFilter: string
  stateFilter: string
  usageFilter: string
  searchQuery: string
}

export type MediaAssetSearchEntry = {
  asset: MediaAssetSummary
  /** [title, altText, creatorCredit, mimeType], each pre-lowercased. */
  fields: readonly [string, string, string, string]
}

export function buildMediaAssetSearchIndex(
  assets: readonly MediaAssetSummary[],
): MediaAssetSearchEntry[] {
  return assets.map((asset) => ({
    asset,
    fields: [
      asset.title.toLowerCase(),
      asset.altText.toLowerCase(),
      asset.creatorCredit.toLowerCase(),
      asset.mimeType.toLowerCase(),
    ] as const,
  }))
}

export function filterMediaAssetIndex(
  index: readonly MediaAssetSearchEntry[],
  filters: MediaAssetFilters,
): MediaAssetSummary[] {
  const query = filters.searchQuery.toLowerCase()
  const matches: MediaAssetSummary[] = []
  for (const { asset, fields } of index) {
    if (filters.typeFilter !== 'all' && asset.kind !== filters.typeFilter) continue
    if (filters.stateFilter !== 'all' && asset.honestState !== filters.stateFilter) continue
    if (filters.usageFilter === 'public' && asset.usagesCount === 0) continue
    if (filters.usageFilter === 'orphan' && !asset.isOrphan) continue
    if (query && !fields.some((field) => field.includes(query))) continue
    matches.push(asset)
  }
  return matches
}

export function filterMediaAssets(
  assets: readonly MediaAssetSummary[],
  filters: MediaAssetFilters,
): MediaAssetSummary[] {
  return filterMediaAssetIndex(buildMediaAssetSearchIndex(assets), filters)
}
