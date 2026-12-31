export type VariantFit = 'cover' | 'contain' | 'inside'
export type VariantFormat = 'webp' | 'avif' | 'jpeg' | 'png'

/**
 * CARP-04 derivative demand classification. Every registered recipe is
 * classified by WHEN its renditions are demanded:
 *
 * - `publication`: required before an asset can be treated as
 *   publication-ready (the hero rendition a published page leads with and
 *   the social/OG card). Queued by media intake itself.
 * - `editorial`: demanded when an editor actually puts the asset into
 *   content (attach) or works with it in the library. Queued at the point
 *   of editorial use, never by a public request.
 * - `optional`: layout-specific renditions generated only on an explicit
 *   operator request naming the recipe.
 *
 * Demand is scheduling metadata only. It is deliberately NOT part of
 * `recipeFingerprint` (see variants.ts): reclassifying a recipe must
 * never invalidate already-generated renditions or their URLs.
 */
export type DerivativeDemand = 'publication' | 'editorial' | 'optional'

export type VariantRecipe = {
  readonly key: string
  readonly label: string
  readonly kind: 'thumbnail' | 'poster' | 'transcode' | 'caption' | 'social' | 'other'
  readonly version: number
  readonly width: number
  readonly height?: number
  readonly aspectRatio?: { width: number; height: number }
  readonly fit: VariantFit
  readonly formats: readonly VariantFormat[]
  readonly quality: number
  readonly priority?: 'eager' | 'lazy'
  readonly demand: DerivativeDemand
}

export type FocalPoint = { x: number; y: number }
export type CropRectangle = { x: number; y: number; width: number; height: number }

export type ExtractedMetadata = {
  width: number
  height: number
  aspectRatio: number
  format: string
  mimeType: string
  orientation?: number
  dominantColor?: string
  colorPalette?: Array<{ r: number; g: number; b: number }>
  hasAlpha?: boolean
  channels?: number
  artist?: string
  copyright?: string
}

export type VariantGenerationResult = {
  recipeKey: string
  label: string
  format: VariantFormat
  mimeType: string
  width: number
  height: number
  sizeBytes: number
  checksum: string
  storageKey: string
  bytesSaved: number
  percentSaved: number
}

/** Standard approved recipe catalog for Renegade CMoS. */
export const standardRecipes: Record<string, VariantRecipe> = {
  thumbnail: {
    key: 'thumbnail',
    label: 'Thumbnail',
    kind: 'thumbnail',
    version: 1,
    width: 400,
    height: 300,
    aspectRatio: { width: 4, height: 3 },
    fit: 'cover',
    formats: ['webp', 'avif', 'jpeg'],
    quality: 80,
    priority: 'lazy',
    demand: 'editorial',
  },
  inline: {
    key: 'inline',
    label: 'Inline Content',
    kind: 'other',
    version: 1,
    width: 960,
    height: 640,
    fit: 'inside',
    formats: ['webp', 'avif', 'jpeg'],
    quality: 82,
    priority: 'lazy',
    demand: 'editorial',
  },
  hero: {
    key: 'hero',
    label: 'Hero',
    kind: 'other',
    version: 1,
    width: 1600,
    height: 900,
    aspectRatio: { width: 16, height: 9 },
    fit: 'cover',
    formats: ['webp', 'avif', 'jpeg'],
    quality: 85,
    priority: 'eager',
    demand: 'publication',
  },
  og: {
    key: 'og',
    label: 'Open Graph & Social',
    kind: 'social',
    version: 1,
    width: 1200,
    height: 630,
    aspectRatio: { width: 1200, height: 630 },
    fit: 'cover',
    formats: ['jpeg', 'webp'],
    quality: 85,
    priority: 'eager',
    demand: 'publication',
  },
  square: {
    key: 'square',
    label: 'Square (1:1)',
    kind: 'other',
    version: 1,
    width: 800,
    height: 800,
    aspectRatio: { width: 1, height: 1 },
    fit: 'cover',
    formats: ['webp', 'avif', 'jpeg'],
    quality: 82,
    priority: 'lazy',
    demand: 'optional',
  },
  portrait: {
    key: 'portrait',
    label: 'Portrait (3:4)',
    kind: 'other',
    version: 1,
    width: 800,
    height: 1067,
    aspectRatio: { width: 3, height: 4 },
    fit: 'cover',
    formats: ['webp', 'avif', 'jpeg'],
    quality: 82,
    priority: 'lazy',
    demand: 'optional',
  },
  wide: {
    key: 'wide',
    label: 'Wide (16:9)',
    kind: 'other',
    version: 1,
    width: 1280,
    height: 720,
    aspectRatio: { width: 16, height: 9 },
    fit: 'cover',
    formats: ['webp', 'avif', 'jpeg'],
    quality: 82,
    priority: 'lazy',
    demand: 'optional',
  },
}

export const formatMimeTypes: Record<VariantFormat, string> = {
  webp: 'image/webp',
  avif: 'image/avif',
  jpeg: 'image/jpeg',
  png: 'image/png',
}

export function mediaVariantUrl(assetId: string, recipeKey: string, format: VariantFormat): string {
  const recipe = standardRecipes[recipeKey]
  if (!recipe) throw new Error('Unregistered variant recipe.')
  return `/media/${assetId}?variant=${encodeURIComponent(recipeKey)}&format=${format}&v=${recipe.version}`
}

/** CARP-04: the frozen derivative contract version B06 consumes. */
export const MEDIA_DERIVATIVE_CONTRACT_VERSION = 1

/** Recipe keys whose demand class is `demand`, in catalog order. */
export function recipesForDemand(demand: DerivativeDemand): string[] {
  return Object.values(standardRecipes)
    .filter((recipe) => recipe.demand === demand)
    .map((recipe) => recipe.key)
    .sort()
}

/** Renditions media intake queues itself: required before publication. */
export const publicationRecipeKeys: readonly string[] = recipesForDemand('publication')

/** Renditions demanded when an editor puts the asset into content. */
export const editorialRecipeKeys: readonly string[] = recipesForDemand('editorial')

/** Publication + editorial: everything an asset in content can demand. */
export const contentRecipeKeys: readonly string[] = [
  ...publicationRecipeKeys,
  ...editorialRecipeKeys,
].sort()

export type DerivativeRecipeState = 'ready' | 'processing' | 'failed' | 'missing'

export type DerivativeStatusSummary = {
  contractVersion: number
  recipes: Array<{
    key: string
    demand: DerivativeDemand
    state: DerivativeRecipeState
    readyFormats: string[]
  }>
  /** True only when every publication-class recipe has a ready rendition. */
  publicationReady: boolean
  /** Publication-class recipes with no ready rendition yet. */
  missingPublication: string[]
  /**
   * Recipes with no rendition record at all: generation was never
   * requested, or its queueing was deferred by admission. This is the
   * user-visible signal that a derivative is outstanding; the public
   * delivery route never encodes to fill it (it answers 503).
   */
  deferred: string[]
}

/**
 * Derives the per-recipe derivative status from media-variants records.
 * Pure and record-shape tolerant so the admin status surface, tests and
 * B06 all read the same vocabulary. A recipe is `ready` when any of its
 * records is ready (last-known-good semantics: a failed regeneration
 * never un-readies a serving rendition).
 */
export function summarizeDerivativeStatus(
  records: ReadonlyArray<{
    recipeKey?: unknown
    format?: unknown
    processingState?: unknown
  }>,
): DerivativeStatusSummary {
  const recipes = Object.values(standardRecipes).map((recipe) => {
    const own = records.filter((record) => String(record.recipeKey ?? '') === recipe.key)
    const readyFormats = [
      ...new Set(
        own
          .filter((record) => String(record.processingState ?? '') === 'ready')
          .map((record) => String(record.format ?? ''))
          .filter(Boolean),
      ),
    ].sort()
    const state: DerivativeRecipeState = readyFormats.length
      ? 'ready'
      : own.some((record) =>
            ['processing', 'pending', 'queued'].includes(String(record.processingState ?? '')),
          )
        ? 'processing'
        : own.length
          ? 'failed'
          : 'missing'
    return { key: recipe.key, demand: recipe.demand, state, readyFormats }
  })
  const missingPublication = recipes
    .filter((entry) => entry.demand === 'publication' && entry.state !== 'ready')
    .map((entry) => entry.key)
  return {
    contractVersion: MEDIA_DERIVATIVE_CONTRACT_VERSION,
    recipes,
    publicationReady: missingPublication.length === 0,
    missingPublication,
    deferred: recipes.filter((entry) => entry.state === 'missing').map((entry) => entry.key),
  }
}
