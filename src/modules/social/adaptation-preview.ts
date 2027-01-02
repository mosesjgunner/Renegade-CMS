/**
 * CARP-09 — social adaptation preview.
 *
 * The composer-side answer to "what will actually be sent to this
 * network?", built from the existing rule dictionary
 * (`PLATFORM_MEDIA_RULES`) and the CARP-04 derivative contract:
 *
 * - The plan comes from `planMediaAdaptation` and the blockers from
 *   `validateMediaForNetwork` — one dictionary, no second source of
 *   truth, and scheduled posts keep using the same functions
 *   server-side. Provider credentials never appear here; this module
 *   is pure and client-safe.
 * - The rendition decision reuses before it generates: when the plan
 *   needs a transform, exactly ONE approved recipe is named — the
 *   standard recipe whose aspect is closest to the network's target —
 *   and if that recipe already has a ready rendition in a format the
 *   network accepts, the preview names the existing derivative. Only
 *   when no ready rendition exists does the preview say `generate`,
 *   and only ever for that single platform-required recipe (never N
 *   speculative conversions).
 * - Video assets never resolve to an image derivative: their
 *   renditions belong to the video pipeline, and the preview says so.
 */

import {
  formatMimeTypes,
  standardRecipes,
  summarizeDerivativeStatus,
  type DerivativeStatusSummary,
} from '../media/variant-contracts'
import type { SocialNetwork } from './contracts'
import {
  PLATFORM_MEDIA_RULES,
  planMediaAdaptation,
  validateMediaForNetwork,
  type MediaAdaptationPlan,
  type MediaAssetMetadata,
} from './media-pipeline'

export type SocialAdaptationRendition =
  | { source: 'original'; reason: string }
  | { source: 'existing-derivative'; recipeKey: string; format: string; reason: string }
  | { source: 'generate'; recipeKey: string; reason: string }
  | { source: 'video-pipeline'; reason: string }

export type SocialAdaptationPreview = {
  network: SocialNetwork
  plan: MediaAdaptationPlan
  validation: { isValid: boolean; blockers: string[]; warnings: string[] }
  rendition: SocialAdaptationRendition
  derivatives: DerivativeStatusSummary
}

const PREFERRED_RATIOS: Record<string, number> = {
  VERTICAL_9_16: 9 / 16,
  SQUARE_1_1: 1,
  PORTRAIT_4_5: 4 / 5,
  LANDSCAPE_16_9: 16 / 9,
  VERTICAL_2_3: 2 / 3,
}

const recipeRatio = (key: string): number | null => {
  const recipe = standardRecipes[key]
  if (!recipe) return null
  if (recipe.aspectRatio) return recipe.aspectRatio.width / recipe.aspectRatio.height
  if (recipe.height) return recipe.width / recipe.height
  return null
}

/**
 * The single approved recipe a plan's transform maps to. A plan that
 * needs no resize is a format/size adaptation, and the canonical
 * social rendition for that is the `og` recipe (the same recipe the
 * discovery layer already serves as every social card). A plan that
 * needs a resize maps to the standard recipe closest (in log space,
 * so 2:1 and 1:2 are equidistant) to the ratio the network wants —
 * its preferred ratio when it names one, otherwise the asset's ratio
 * clamped into the network's bounds.
 */
export function recipeKeyForPlan(asset: MediaAssetMetadata, plan: MediaAdaptationPlan): string {
  if (!plan.needsResize) return 'og'
  const bounds = plan.targetAspectRatio ?? { min: 0.2, max: 5 }
  const preferred = bounds.preferred ? PREFERRED_RATIOS[bounds.preferred] : undefined
  const current =
    asset.aspectRatio ?? (asset.width && asset.height ? asset.width / asset.height : undefined)
  const desired =
    preferred ?? (current !== undefined ? Math.min(bounds.max, Math.max(bounds.min, current)) : 1)
  let best: string | null = null
  let bestDistance = Infinity
  for (const key of Object.keys(standardRecipes)) {
    const ratio = recipeRatio(key)
    if (ratio === null) continue
    const distance = Math.abs(Math.log(ratio) - Math.log(desired))
    if (distance < bestDistance) {
      bestDistance = distance
      best = key
    }
  }
  return best ?? 'og'
}

export function previewSocialAdaptation(
  asset: MediaAssetMetadata,
  targetNetwork: SocialNetwork,
  derivativeRecords: ReadonlyArray<{
    recipeKey?: unknown
    format?: unknown
    processingState?: unknown
  }> = [],
): SocialAdaptationPreview {
  const plan = planMediaAdaptation(asset, targetNetwork)
  const validation = validateMediaForNetwork(asset, targetNetwork)
  const derivatives = summarizeDerivativeStatus(derivativeRecords)
  const rules = PLATFORM_MEDIA_RULES[targetNetwork] || PLATFORM_MEDIA_RULES.manual
  const isVideo = asset.mimeType.startsWith('video/')
  const needsTransform = plan.needsResize || plan.needsFormatConversion || plan.needsCompression

  let rendition: SocialAdaptationRendition
  if (!needsTransform) {
    rendition = {
      source: 'original',
      reason: 'The original asset already satisfies this network; no rendition is generated.',
    }
  } else if (isVideo) {
    rendition = {
      source: 'video-pipeline',
      reason:
        'Video renditions are produced by the video pipeline, not the image derivative recipes; the plan above is what it must satisfy.',
    }
  } else {
    const recipeKey = recipeKeyForPlan(asset, plan)
    const summary = derivatives.recipes.find((entry) => entry.key === recipeKey)
    const acceptedFormat = summary?.readyFormats.find((format) =>
      rules.allowedImageMimes.includes(
        formatMimeTypes[format as keyof typeof formatMimeTypes] ?? '',
      ),
    )
    rendition =
      summary?.state === 'ready' && acceptedFormat
        ? {
            source: 'existing-derivative',
            recipeKey,
            format: acceptedFormat,
            reason: `A ready ${recipeKey} rendition (${acceptedFormat}) already exists and this network accepts it; it is reused, not re-encoded.`,
          }
        : {
            source: 'generate',
            recipeKey,
            reason: `Only the platform-required ${recipeKey} rendition is generated; no other conversions are created speculatively.`,
          }
  }

  return { network: targetNetwork, plan, validation, rendition, derivatives }
}
