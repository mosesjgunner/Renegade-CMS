import { createHash } from 'node:crypto'
import { assertTranscriptSegments } from './transcript-validation'
export { assertTranscriptSegments } from './transcript-validation'

export type ExternalMediaIdentity = { provider: string; externalId: string; scopeId: string }
export type TranscriptSegment = {
  id: string
  startSeconds: number
  endSeconds: number
  text: string
  speaker?: string
  confidence?: number
}
export type TranscriptRevision = {
  id: string
  mediaAssetId: string
  version: number
  source: 'provider' | 'manual' | 'ai-cleanup'
  sourceRevisionId?: string
  segments: readonly TranscriptSegment[]
  immutable: true
}
export type GraphicEdit =
  | { type: 'crop'; x: number; y: number; width: number; height: number; rotation?: number }
  | { type: 'text'; value: string; x: number; y: number; font: string; color: string }
  | {
      type: 'shape'
      shape: 'rectangle' | 'circle' | 'line'
      x: number
      y: number
      width: number
      height: number
      color: string
    }
  | { type: 'brand-overlay'; brandKitId: string; assetId: string; opacity: number }
  | {
      type: 'adjust'
      exposure?: number
      contrast?: number
      saturation?: number
      filter?: string
      blur?: number
    }
  | { type: 'redaction'; x: number; y: number; width: number; height: number }
export type EditRecipe = { version: 1; edits: readonly GraphicEdit[] }
export type GraphicLayer = {
  id: string
  name: string
  opacity: number
  hidden?: boolean
  mask?: EditRecipe | null
  recipe: EditRecipe
}
export type GraphicDocument = {
  id: string
  sourceMediaAssetId: string
  sourceRevision: string
  layers: readonly GraphicLayer[]
}
export type GraphicPreset =
  | 'hero'
  | 'og'
  | 'square'
  | 'portrait'
  | 'story'
  | 'newsletter'
  | 'thumbnail'
export type MediaUse = {
  id: string
  derivativeId: string
  target: 'article' | 'social-draft'
  targetId: string
  approved: boolean
}

export const externalIdentityKey = (identity: ExternalMediaIdentity) =>
  `${identity.provider}:${identity.scopeId}:${identity.externalId}`
export const transcriptChecksum = (segments: readonly TranscriptSegment[]) =>
  createHash('sha256').update(JSON.stringify(segments)).digest('hex')
export const deriveTranscriptRevision = (input: {
  source: TranscriptRevision
  sourceKind: 'manual' | 'ai-cleanup'
  segments: readonly TranscriptSegment[]
}): TranscriptRevision => {
  assertTranscriptSegments(input.segments)
  return {
    id: `${input.source.id}:${input.source.version + 1}`,
    mediaAssetId: input.source.mediaAssetId,
    version: input.source.version + 1,
    source: input.sourceKind,
    sourceRevisionId: input.source.id,
    segments: input.segments,
    immutable: true,
  }
}
export const createArticleDraftFromTranscript = (input: {
  transcript: TranscriptRevision
  title: string
  contentId: string
}) => ({
  contentId: input.contentId,
  lifecycle: 'draft' as const,
  provenance: {
    transcriptRevisionId: input.transcript.id,
    checksum: transcriptChecksum(input.transcript.segments),
  },
  plainText: input.transcript.segments.map((segment) => segment.text).join('\n\n'),
  title: input.title,
})
/** Deterministic boundaries for idempotent adapter fixtures and live adapters alike. */
export const providerSyncOperation = (identity: ExternalMediaIdentity, observedAt: string) => ({
  identityKey: externalIdentityKey(identity),
  operation: 'upsert' as const,
  observedAt,
})
export const bookNavigation = <
  T extends { id: string; displayOrder: number; releaseAt?: string | null },
>(
  chapters: readonly T[],
  currentId: string,
  now = new Date(),
) => {
  const visible = [...chapters]
    .filter((chapter) => !chapter.releaseAt || new Date(chapter.releaseAt) <= now)
    .sort((a, b) => a.displayOrder - b.displayOrder)
  const index = visible.findIndex((chapter) => chapter.id === currentId)
  if (index < 0) throw new Error('Chapter is not released or does not belong to this book.')
  return { previous: visible[index - 1] ?? null, next: visible[index + 1] ?? null }
}
export const chunkTtsText = (text: string, limit = 2800) => {
  if (limit < 100) throw new Error('TTS chunk limit is unsafe.')
  const words = text.trim().split(/\s+/).filter(Boolean)
  const chunks: string[] = []
  let current = ''
  for (const word of words) {
    const next = current ? `${current} ${word}` : word
    if (next.length > limit && current) {
      chunks.push(current)
      current = word
    } else current = next
  }
  if (current) chunks.push(current)
  return chunks
}
export const ttsIdempotencyKey = (contentRevisionId: string, voiceSettings: unknown) =>
  `tts:${contentRevisionId}:${createHash('sha256').update(JSON.stringify(voiceSettings)).digest('hex')}`
/**
 * RC4-06 WS-1 — hardened graphic-document validation.
 *
 * Until now the only caller built layers server-side, so presence checks
 * were enough. The Graphics Studio API now accepts client-supplied layers,
 * so every layer, recipe and edit is shape-checked with bounded sizes:
 * a malformed document is denied with a precise error before it can be
 * persisted or rendered. Documents the existing services produce (and the
 * shapes media-contracts.test.ts pins) keep passing unchanged.
 */
export const GRAPHIC_LIMITS = {
  maxLayers: 50,
  maxEditsPerRecipe: 50,
  maxIdentifierLength: 200,
  maxLayerNameLength: 120,
  maxTextLength: 2000,
  maxFontLength: 120,
  maxColorLength: 64,
  maxFilterLength: 64,
  maxCoordinate: 100_000,
  maxDimension: 100_000,
} as const

const graphicEditTypes: ReadonlySet<string> = new Set([
  'crop',
  'text',
  'shape',
  'brand-overlay',
  'adjust',
  'redaction',
])
const graphicShapes: ReadonlySet<string> = new Set(['rectangle', 'circle', 'line'])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const boundedString = (value: unknown, label: string, maxLength: number): string => {
  if (typeof value !== 'string' || !value.trim())
    throw new Error(`${label} must be a non-empty string.`)
  if (value.length > maxLength) throw new Error(`${label} exceeds ${maxLength} characters.`)
  return value
}

const boundedNumber = (
  value: unknown,
  label: string,
  min: number,
  max: number,
  exclusiveMin = false,
): number => {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error(`${label} must be a finite number.`)
  if (exclusiveMin ? value <= min || value > max : value < min || value > max)
    throw new Error(
      `${label} must be ${exclusiveMin ? 'greater than' : 'at least'} ${min} and at most ${max}.`,
    )
  return value
}

const assertGraphicEdit = (edit: unknown, label: string) => {
  if (!isRecord(edit)) throw new Error(`${label} must be an object.`)
  if (typeof edit.type !== 'string' || !graphicEditTypes.has(edit.type))
    throw new Error(`${label} has an unknown edit type: ${String(edit.type)}.`)
  const coordinate = (value: unknown, name: string) =>
    boundedNumber(
      value,
      `${label} ${name}`,
      -GRAPHIC_LIMITS.maxCoordinate,
      GRAPHIC_LIMITS.maxCoordinate,
    )
  const dimension = (value: unknown, name: string) =>
    boundedNumber(value, `${label} ${name}`, 0, GRAPHIC_LIMITS.maxDimension, true)
  switch (edit.type) {
    case 'crop':
      coordinate(edit.x, 'x')
      coordinate(edit.y, 'y')
      dimension(edit.width, 'width')
      dimension(edit.height, 'height')
      if (edit.rotation !== undefined) boundedNumber(edit.rotation, `${label} rotation`, -360, 360)
      break
    case 'text':
      boundedString(edit.value, `${label} text value`, GRAPHIC_LIMITS.maxTextLength)
      coordinate(edit.x, 'x')
      coordinate(edit.y, 'y')
      boundedString(edit.font, `${label} font`, GRAPHIC_LIMITS.maxFontLength)
      boundedString(edit.color, `${label} color`, GRAPHIC_LIMITS.maxColorLength)
      break
    case 'shape':
      if (typeof edit.shape !== 'string' || !graphicShapes.has(edit.shape))
        throw new Error(`${label} shape must be one of: rectangle, circle, line.`)
      coordinate(edit.x, 'x')
      coordinate(edit.y, 'y')
      dimension(edit.width, 'width')
      dimension(edit.height, 'height')
      boundedString(edit.color, `${label} color`, GRAPHIC_LIMITS.maxColorLength)
      break
    case 'brand-overlay':
      boundedString(edit.brandKitId, `${label} brandKitId`, GRAPHIC_LIMITS.maxIdentifierLength)
      boundedString(edit.assetId, `${label} assetId`, GRAPHIC_LIMITS.maxIdentifierLength)
      boundedNumber(edit.opacity, `${label} opacity`, 0, 1)
      break
    case 'adjust':
      for (const field of ['exposure', 'contrast', 'saturation'] as const)
        if (edit[field] !== undefined) boundedNumber(edit[field], `${label} ${field}`, -1000, 1000)
      if (edit.blur !== undefined) boundedNumber(edit.blur, `${label} blur`, 0, 1000)
      if (edit.filter !== undefined)
        boundedString(edit.filter, `${label} filter`, GRAPHIC_LIMITS.maxFilterLength)
      break
    case 'redaction':
      coordinate(edit.x, 'x')
      coordinate(edit.y, 'y')
      dimension(edit.width, 'width')
      dimension(edit.height, 'height')
      break
  }
}

const assertEditRecipe = (recipe: unknown, label: string) => {
  if (!isRecord(recipe)) throw new Error(`${label} must be an object.`)
  if (recipe.version !== 1) throw new Error(`${label} version must be 1.`)
  if (!Array.isArray(recipe.edits)) throw new Error(`${label} edits must be an array.`)
  if (recipe.edits.length > GRAPHIC_LIMITS.maxEditsPerRecipe)
    throw new Error(`${label} may contain at most ${GRAPHIC_LIMITS.maxEditsPerRecipe} edits.`)
  recipe.edits.forEach((edit, index) => assertGraphicEdit(edit, `${label} edit ${index + 1}`))
}

export const assertGraphicDocument = (document: GraphicDocument) => {
  if (!isRecord(document)) throw new Error('A graphic document must be an object.')
  boundedString(
    document.sourceMediaAssetId,
    'Graphic document sourceMediaAssetId',
    GRAPHIC_LIMITS.maxIdentifierLength,
  )
  boundedString(
    document.sourceRevision,
    'Graphic document sourceRevision',
    GRAPHIC_LIMITS.maxIdentifierLength,
  )
  if (!Array.isArray(document.layers) || !document.layers.length)
    throw new Error('A graphic document needs an immutable source and at least one layer.')
  if (document.layers.length > GRAPHIC_LIMITS.maxLayers)
    throw new Error(`A graphic document may contain at most ${GRAPHIC_LIMITS.maxLayers} layers.`)
  document.layers.forEach((layer, index) => {
    const label = `Graphic layer ${index + 1}`
    if (!isRecord(layer)) throw new Error(`${label} must be an object.`)
    boundedString(layer.id, `${label} id`, GRAPHIC_LIMITS.maxIdentifierLength)
    boundedString(layer.name, `${label} name`, GRAPHIC_LIMITS.maxLayerNameLength)
    boundedNumber(layer.opacity, `${label} opacity`, 0, 1)
    if (layer.hidden !== undefined && typeof layer.hidden !== 'boolean')
      throw new Error(`${label} hidden must be a boolean.`)
    assertEditRecipe(layer.recipe, `${label} recipe`)
    if (layer.mask !== undefined && layer.mask !== null)
      assertEditRecipe(layer.mask, `${label} mask recipe`)
  })
}
export const forkApprovedUse = (use: MediaUse, newDerivativeId: string): MediaUse => ({
  ...use,
  id: `${use.id}:fork`,
  derivativeId: newDerivativeId,
  approved: false,
})
export const updateAllApprovedUses = (
  uses: readonly MediaUse[],
  previousDerivativeId: string,
  nextDerivativeId: string,
) =>
  uses.map((use) =>
    use.derivativeId === previousDerivativeId && use.approved
      ? { ...use, derivativeId: nextDerivativeId }
      : use,
  )
export const resolveOfflineMutation = (
  state: 'queued' | 'synced' | 'conflict',
  serverRevisionMatches: boolean,
) => (state === 'queued' ? (serverRevisionMatches ? 'synced' : 'conflict') : state)
