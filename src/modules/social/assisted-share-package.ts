/**
 * SOI-13A-M1 — the canonical share package.
 *
 * One pure projection from an approved social variant: caption +
 * exactly one destination + authorized media. Every assisted surface
 * (Web Intent, native share shapes A/B, copy fallback, workbench
 * checklist) consumes this package — there is no second content
 * store and no surface is allowed to reassemble the post differently.
 *
 * Invariants (addendum M1/M01/M02):
 * - The destination is never silently dropped or truncated to fit a
 *   character limit. Oversized complete text is a validation failure
 *   that requires editing/reapproval — the URL is not the slack.
 * - The exact intended destination appears exactly once in
 *   `completeText`; an identical URL already inside the caption is
 *   the same destination, deduplicated by safe URL parsing. Unrelated
 *   URLs in the copy are preserved untouched.
 * - Weighted length uses the X provider-aware counter
 *   (`assisted-intents.ts`), URLs counting 23 via t.co.
 * - No private content, credentials or personal identifiers may ride
 *   in the destination (credential-shaped query parameters are
 *   refused outright).
 */
import {
  validatePublicDestination,
  xWeightedLength,
  X_PREMIUM_LIMIT,
  X_STANDARD_LIMIT,
} from './assisted-intents'

export type SharePackageAsset = {
  mediaId: string
  mime: string
  filename: string
  altText?: string
  checksum: string
  sizeBytes?: number
}

export type SharePackage = {
  variantId: string
  /** The variant approval hash the package was built from. Any
   * material edit changes the hash and invalidates the package. */
  approvedRevision: string
  destinationUrl: string
  /** Approved copy with the intended destination removed. */
  caption: string
  /** Caption + exactly one intended destination. */
  completeText: string
  assets: readonly SharePackageAsset[]
  weightedLength: number
  weightedLimit: number
}

export type SharePackageResult = { ok: true; pkg: SharePackage } | { ok: false; reasons: string[] }

const SENSITIVE_PARAM =
  /^(access_token|token|api_key|apikey|key|secret|password|passwd|session|auth|signature|sig)$/i

function destinationKey(url: string): string {
  const parsed = new URL(url)
  parsed.hash = ''
  return parsed.toString()
}

/** Remove occurrences of the exact destination URL from the caption
 * (the destination is re-appended once, canonically). Unrelated URLs
 * are left byte-identical. */
function stripDestination(caption: string, destination: string): string {
  const key = destinationKey(destination)
  return caption
    .replace(/https?:\/\/[^\s]+/g, (match) => {
      const core = match.replace(/[).,;!?]+$/, '')
      try {
        return destinationKey(core) === key ? '' : match
      } catch {
        return match
      }
    })
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function buildSharePackage(input: {
  variantId: string
  approvedRevision: string
  /** Approved variant text (may already contain the destination). */
  text: string
  /** The variant's link URL — the intended destination. */
  destinationUrl: string
  assets: readonly SharePackageAsset[]
  premium?: boolean
}): SharePackageResult {
  const reasons: string[] = []
  if (!input.variantId) reasons.push('A variant is required.')
  if (!input.approvedRevision) reasons.push('An approved revision (approval hash) is required.')
  if (typeof input.text !== 'string' || !input.text.trim())
    reasons.push('Approved copy is required.')

  const destination = validatePublicDestination(input.destinationUrl)
  if (!destination.ok) {
    reasons.push(`Destination refused: ${destination.reason}`)
    return { ok: false, reasons }
  }
  const parsedDestination = new URL(destination.url)
  for (const key of parsedDestination.searchParams.keys())
    if (SENSITIVE_PARAM.test(key))
      reasons.push(`Destination carries a credential-shaped parameter (${key}); refused.`)

  for (const asset of input.assets) {
    if (!asset.mediaId) reasons.push('An asset is missing its media id.')
    if (!asset.filename) reasons.push(`Asset ${asset.mediaId || '?'} is missing its filename.`)
    if (!asset.mime) reasons.push(`Asset ${asset.mediaId || '?'} is missing its MIME type.`)
    if (!asset.checksum) reasons.push(`Asset ${asset.mediaId || '?'} is missing its checksum.`)
    if (asset.mime && !/^(image|video)\//.test(asset.mime))
      reasons.push(
        `Asset ${asset.mediaId} is ${asset.mime}; X assisted handoff carries image/video only.`,
      )
  }
  if (reasons.length) return { ok: false, reasons }

  const caption = stripDestination(input.text, destination.url)
  const completeText = caption ? `${caption}\n${destination.url}` : destination.url
  const weightedLimit = input.premium ? X_PREMIUM_LIMIT : X_STANDARD_LIMIT
  const weightedLength = xWeightedLength(completeText)
  if (weightedLength > weightedLimit)
    return {
      ok: false,
      reasons: [
        `Complete text weighs ${weightedLength} of ${weightedLimit}; edit and reapprove the copy — the destination is never truncated or dropped to fit.`,
      ],
    }

  return {
    ok: true,
    pkg: {
      variantId: input.variantId,
      approvedRevision: input.approvedRevision,
      destinationUrl: destination.url,
      caption,
      completeText,
      assets: input.assets,
      weightedLength,
      weightedLimit,
    },
  }
}

/**
 * M2 payload shapes. The two shapes are mutually exclusive and the
 * URL appears in exactly one field of each: shape A carries the
 * complete text (URL inside the text) for targets that ignore the
 * separate url property; shape B carries the caption plus the
 * separate url field. Neither shape is ever retried as the other
 * automatically — the operator chooses (addendum M2).
 */
export type SharePayloadShape = 'A' | 'B'

export function sharePayloadFor(
  pkg: SharePackage,
  shape: SharePayloadShape,
): { text: string; url?: string; fileCount: number } {
  return shape === 'A'
    ? { text: pkg.completeText, fileCount: pkg.assets.length }
    : { text: pkg.caption, url: pkg.destinationUrl, fileCount: pkg.assets.length }
}

/** The M3.3 intent for a package: caption in `text`, destination in
 * the `url` field — the URL in one field only. */
export function packageIntentText(pkg: SharePackage): { text: string; url: string } {
  return { text: pkg.caption || pkg.completeText, url: pkg.destinationUrl }
}
