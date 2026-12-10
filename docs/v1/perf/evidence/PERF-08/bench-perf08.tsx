/**
 * PERF-08 A/B bench: pre-PERF-08 algorithms (copied verbatim from
 * the components as they were on the lane base) vs the PERF-08
 * replacements. Run with:
 *   npx tsx docs/v1/perf/evidence/PERF-08/bench-perf08.tsx
 * Prints a JSON summary; medians of repeated runs after warmup.
 */
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { fieldChangeSignature } from '../../../../../src/modules/admin/draft-autosave-signature'
import { buildQueueRowLookups } from '../../../../../src/modules/admin/social-queue-lookups'
import { buildDayBuckets, dayKeyInZone } from '../../../../../src/modules/calendar/day-keys'
import {
  buildMediaAssetSearchIndex,
  filterMediaAssetIndex,
  type MediaAssetFilters,
} from '../../../../../src/modules/media/asset-filter'
import type { MediaAssetSummary } from '../../../../../src/modules/media/command-center'
import { MediaResultList, type PickableMedia } from '../../../../../src/modules/media/MediaPicker'
import {
  newClip,
  recipeSchema,
  type EditRecipe,
} from '../../../../../src/modules/creator-studio/media-edit-recipe'

// Deterministic fixture generator (LCG) so runs are reproducible.
function lcg(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

function timeMedian(fn: () => void, runs = 5): number {
  fn() // warmup
  const times: number[] = []
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    fn()
    times.push(performance.now() - start)
  }
  return median(times)
}

// ------------------------------------------------------------------
// 1. CalendarCenter grid: legacy per-cell filter (one Intl formatter
//    construction per entry per cell) vs bucketed lookup.
// ------------------------------------------------------------------
function legacyDayKeyInZone(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(iso))
  } catch {
    return iso.slice(0, 10)
  }
}

function calendarBench() {
  const rand = lcg(42)
  const zone = 'America/Chicago'
  const entries = Array.from({ length: 200 }, (_, i) => ({
    id: `entry-${i}`,
    startsAt: new Date(
      Date.UTC(2026, 2, 1 + Math.floor(rand() * 31), Math.floor(rand() * 24)),
    ).toISOString(),
  }))
  const cells = Array.from({ length: 42 }, (_, i) =>
    new Date(Date.UTC(2026, 1, 22 + i)).toISOString().slice(0, 10),
  )
  const legacy = () => {
    for (const dateStr of cells) {
      void entries.filter((e) => legacyDayKeyInZone(e.startsAt, zone) === dateStr)
    }
  }
  const bucketed = () => {
    const buckets = buildDayBuckets(entries, zone)
    for (const dateStr of cells) void buckets.get(dateStr)
  }
  // Parity: identical per-cell results.
  const buckets = buildDayBuckets(entries, zone)
  for (const dateStr of cells) {
    const a = entries.filter((e) => legacyDayKeyInZone(e.startsAt, zone) === dateStr)
    const b = buckets.get(dateStr) ?? []
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('calendar parity failed')
  }
  void dayKeyInZone // (used inside buildDayBuckets)
  return {
    entries: entries.length,
    cells: cells.length,
    legacyFormatterConstructionsPerRender: entries.length * cells.length,
    legacyMs: timeMedian(legacy),
    bucketedMs: timeMedian(bucketed),
  }
}

// ------------------------------------------------------------------
// 2. MediaCommandCenter filter: legacy render-body filter (four
//    lowercase+includes per asset per pass) vs pre-lowercased index.
// ------------------------------------------------------------------
function legacyAssetFilter(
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

function assetBench() {
  const words = ['sunset', 'harbor', 'studio', 'launch', 'draft', 'final', 'bay', 'press']
  const rand = lcg(7)
  const pick = () => words[Math.floor(rand() * words.length)]
  const assets: MediaAssetSummary[] = Array.from({ length: 1000 }, (_, i) => ({
    id: `asset-${i}`,
    title: `${pick()} ${pick()} ${i}`,
    kind: (['image', 'audio', 'video', 'document'] as const)[i % 4],
    mimeType: ['image/png', 'audio/mpeg', 'video/mp4', 'application/pdf'][i % 4],
    sizeBytes: 1000 + i,
    checksum: `sum-${i}`,
    honestState: i % 5 === 0 ? 'ready' : 'uploaded',
    processingState: 'done',
    altText: i % 3 === 0 ? `${pick()} over ${pick()}` : '',
    caption: '',
    creatorCredit: i % 7 === 0 ? `${pick()} studios` : '',
    source: 'upload',
    licenseType: 'owned',
    rightsExpiresAt: null,
    usagesCount: i % 4,
    isOrphan: i % 4 === 0,
    hasVariants: false,
    url: `/media/${i}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }))
  const filters: MediaAssetFilters = {
    typeFilter: 'all',
    stateFilter: 'all',
    usageFilter: 'all',
    searchQuery: 'sunset',
  }
  const index = buildMediaAssetSearchIndex(assets)
  const a = legacyAssetFilter(assets, filters).map((x) => x.id)
  const b = filterMediaAssetIndex(index, filters).map((x) => x.id)
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('asset parity failed')
  const indexBuildMs = timeMedian(() => void buildMediaAssetSearchIndex(assets))
  return {
    assets: assets.length,
    matches: a.length,
    legacyPerPassMs: timeMedian(() => void legacyAssetFilter(assets, filters)),
    indexedPerPassMs: timeMedian(() => void filterMediaAssetIndex(index, filters)),
    indexBuildMsOncePerAssetSet: indexBuildMs,
  }
}

// ------------------------------------------------------------------
// 3. DraftAutosave signature: legacy JSON.stringify over the whole
//    fields map per keystroke vs the shallow identity signature.
// ------------------------------------------------------------------
function autosaveBench(paragraphs = 1200) {
  const richText = {
    root: {
      children: Array.from({ length: paragraphs }, (_, i) => ({
        type: 'paragraph',
        children: [{ type: 'text', text: `Paragraph ${i} with some representative copy.` }],
      })),
    },
  }
  const fields: Record<string, { value?: unknown }> = {}
  for (let i = 0; i < 120; i++) fields[`field_${i}`] = { value: `value ${i}` }
  fields.body = { value: richText }
  const legacy = () =>
    JSON.stringify(Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.value])))
  const signed = () => fieldChangeSignature(fields)
  // Apply one keystroke the way Payload does — an immutable
  // replacement of the edited values — OUTSIDE the timed region:
  // that state update happens in both the old and new worlds. What
  // differs (and what is timed) is the per-render cost of computing
  // the change signature itself, which both versions pay on every
  // render of the autosave component.
  fields.title = { value: 'edited title' }
  fields.body = { value: structuredClone(richText) }
  const legacyMs = timeMedian(() => void legacy())
  const signedMs = timeMedian(() => void signed())
  return {
    fieldCount: Object.keys(fields).length,
    legacySerializedBytes: legacy().length,
    legacyPerRenderMs: legacyMs,
    signaturePerRenderMs: signedMs,
  }
}

// ------------------------------------------------------------------
// 4. Social queue rows: legacy per-row Array.find scans (one render
//    of the persisted queue table) vs the indexed lookups.
// ------------------------------------------------------------------
function queueBench() {
  const rand = lcg(99)
  const posts = Array.from({ length: 200 }, (_, i) => ({
    variant: `v-${Math.floor(rand() * 120)}`,
    queueItem: `q-${i}`,
  }))
  const attempts = Array.from({ length: 200 }, (_, i) => ({ queueItem: `q-${i}` }))
  const rows = Array.from({ length: 100 }, (_, i) => ({
    id: `q-${Math.floor(rand() * 200)}`,
    variant: `v-${Math.floor(rand() * 120)}`,
  }))
  const legacy = () => {
    for (const item of rows) {
      const variantId = String(item.variant)
      void posts.find(
        (p) =>
          String(p.variant) === variantId ||
          String(p.queueItem) === String(item.id) ||
          String((p.queueItem as unknown as { id?: unknown })?.id) === String(item.id),
      )
      void attempts.find(
        (a) =>
          String((a.queueItem as unknown as { id?: unknown })?.id || a.queueItem) ===
          String(item.id),
      )
    }
  }
  const lookups = buildQueueRowLookups(posts, attempts)
  const indexed = () => {
    for (const item of rows) {
      void lookups.externalPostFor(item)
      void lookups.latestAttemptFor(item)
    }
  }
  const buildMs = timeMedian(() => void buildQueueRowLookups(posts, attempts))
  return {
    rows: rows.length,
    posts: posts.length,
    attempts: attempts.length,
    legacyPerRenderMs: timeMedian(legacy),
    indexedPerRenderMs: timeMedian(indexed),
    indexBuildMsOncePerSourceChange: buildMs,
  }
}

// ------------------------------------------------------------------
// 5. Media picker list render: all 5,000 rows (pre-PERF-08) vs the
//    60-row revealed window, via static markup of the real list.
// ------------------------------------------------------------------
function mediaListBench() {
  const media: PickableMedia[] = Array.from({ length: 5000 }, (_, i) => ({
    id: `media-${i}`,
    title: `Asset ${i}`,
    altText: '',
    caption: '',
    mimeType: 'image/png',
    sizeBytes: 1024,
    processingState: 'ready',
    url: `/media/${i}.png`,
  }))
  const render = (visibleCount: number) => () =>
    renderToStaticMarkup(
      <MediaResultList media={media} visibleCount={visibleCount} onSelect={() => {}} />,
    )
  const fullHtml = render(5000)()
  const windowHtml = render(60)()
  const countItems = (html: string) => (html.match(/data-testid="media-card-/g) ?? []).length
  return {
    totalItems: media.length,
    fullRenderMs: timeMedian(render(5000), 3),
    fullHtmlBytes: fullHtml.length,
    fullItems: countItems(fullHtml),
    windowRenderMs: timeMedian(render(60), 3),
    windowHtmlBytes: windowHtml.length,
    windowItems: countItems(windowHtml),
  }
}

// ------------------------------------------------------------------
// 6. MediaEditWorkspace recipe validation (audit B-F8): a full
//    recipeSchema.safeParse ran in the render body on every render
//    while dirty AND again in the autosave effect — at least two
//    parses per keystroke. PERF-08 computes it once per recipe
//    change and shares the result; renders with an unchanged
//    recipe pay zero parses.
// ------------------------------------------------------------------
function recipeBench() {
  const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` as const
  const recipe: EditRecipe = {
    version: 1,
    title: 'Bench edit',
    clips: Array.from({ length: 16 }, (_, i) => newClip(uuid(i + 1), 7)),
    voiceover: null,
    layers: Array.from({ length: 12 }, (_, i) => ({
      kind: 'text' as const,
      start: i * 9,
      end: i * 9 + 5,
      x: 0.1,
      y: 0.1,
      text: `Layer ${i}`,
      color: '#ffffff',
    })),
    captions: Array.from({ length: 150 }, (_, i) => ({
      start: i * 0.7,
      end: i * 0.7 + 0.5,
      text: `Caption ${i}`,
    })),
    chapters: [],
    thumbnailAt: 0,
    thumbnailAsset: null,
  }
  const parsed = recipeSchema.safeParse(recipe)
  if (!parsed.success) throw new Error('bench recipe fixture must be valid')
  const oneParse = () => void recipeSchema.safeParse(recipe)
  const legacyPerKeystroke = () => {
    oneParse() // render body
    oneParse() // autosave effect gate
  }
  return {
    clips: recipe.clips.length,
    captions: recipe.captions.length,
    layers: recipe.layers.length,
    oneParseMs: timeMedian(oneParse),
    legacyParsesPerKeystroke: 2,
    legacyPerKeystrokeMs: timeMedian(legacyPerKeystroke),
    perf08ParsesPerRecipeChange: 1,
    perf08ParsesPerUnchangedRender: 0,
  }
}

const results = {
  calendar: calendarBench(),
  mediaAssetFilter: assetBench(),
  autosaveSignature: autosaveBench(),
  autosaveSignatureLargeDocument: autosaveBench(12000),
  socialQueueLookups: queueBench(),
  mediaPickerList: mediaListBench(),
  recipeValidation: recipeBench(),
}
console.log(JSON.stringify(results, null, 2))
