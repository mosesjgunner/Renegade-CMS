import { editConflict, editHash, type EditSnapshot } from '../media-edit-projects'
import { newClip, recipeSchema } from '../media-edit-recipe'

export const stillConverterVersion = 'still-recipe-v1.1'
const rate = { num: 30, den: 1 }
const landscape = { width: 1280, height: 720 }
const portrait = { width: 720, height: 1280 }
const presets = [
  { id: 'landscape-720p', name: 'Landscape', container: 'mp4', rate, ...landscape },
  { id: 'vertical-720p', name: 'Vertical', container: 'mp4', rate, ...portrait },
] as const
export const unsupportedRecipe = (revision: number, message: string) =>
  editConflict(`Version ${revision}: ${message} The original recipe is unchanged.`)

export function mapStillRecipe(input: EditSnapshot, sourceProjectId: string, version: number) {
  const fail = (message: string): never => {
    throw unsupportedRecipe(version, message)
  }
  const parsed = recipeSchema.safeParse(input?.recipe)
  if (
    !parsed.success ||
    !Array.isArray(input.dependencies) ||
    editHash({ recipe: parsed.data, dependencies: input.dependencies }) !== input.hash
  )
    return fail('The saved recipe could not be verified.')
  const recipe = parsed.data
  if (recipe.layers.length || recipe.captions.length || recipe.voiceover || recipe.chapters.length)
    return fail('Layers, captions, chapters and voiceover are not supported by this converter yet.')
  if (recipe.thumbnailAsset || recipe.thumbnailAt !== 0)
    return fail('A custom poster is not supported by this converter yet.')
  if (recipe.clips.length > 12) return fail('This converter supports at most 12 still clips.')
  const sources = new Map(input.dependencies.map((dependency) => [dependency.id, dependency]))
  const mediaByAsset = new Map<string, string>()
  let elapsed = 0
  let boundary = 0
  const clips = recipe.clips.map((clip, index) => {
    const dep = sources.get(clip.asset)
    if (!dep || !['image/png', 'image/jpeg', 'image/webp'].includes(dep.mimeType))
      return fail(`Clip ${index + 1} is not a supported still image.`)
    if (editHash(clip) !== editHash(newClip(clip.asset, clip.out)))
      return fail(`Clip ${index + 1} has source offsets, effects, transforms or audio settings.`)
    // Compatibility boundary: the v1 renderer rounds each cumulative
    // boundary, not each individual duration. Keep its 30 fps grid exactly.
    elapsed += clip.out - clip.in
    const end = Math.round(elapsed * 30)
    const duration = end - boundary
    if (duration <= 0 || end > 240) return fail('This converter supports at most 240 frames.')
    const mediaId = mediaByAsset.get(clip.asset) ?? `still-${clip.asset}`
    mediaByAsset.set(clip.asset, mediaId)
    const converted = {
      id: `clip-${input.hash.slice(0, 24)}-${index}`,
      timelineStartFrame: boundary,
      durationFrames: duration,
      mediaRef: { mediaId, sourceInFrame: 0, sourceOutFrame: duration },
    }
    boundary = end
    return converted
  })
  if (mediaByAsset.size !== input.dependencies.length)
    return fail('The saved recipe has unexpected source pins.')
  const report = {
    scope: 'plain-still-images',
    frames: boundary,
    clips: clips.length,
    preserved: [
      'clip order',
      '30 fps frame boundaries',
      'source pins',
      'title',
      'default poster setting',
      'export presets',
    ],
    availableExport: 'landscape-720p',
    unavailableExports: ['vertical-720p'],
  }
  return {
    schema: 'renegade.videoProject',
    schemaVersion: 2,
    title: recipe.title,
    activeSequenceId: 'main',
    origin: {
      kind: 'recipe-v1-converted',
      sourceProjectId,
      sourceRecipeHash: input.hash,
      converterVersion: stillConverterVersion,
    },
    metadata: { thumbnailAtFrame: 0, mappingReport: report },
    media: [...mediaByAsset].map(([assetId, mediaId]) => ({
      assetId,
      mediaId,
      kind: 'image',
      blobId: sources.get(assetId)!.blob,
      checksum: sources.get(assetId)!.checksum,
    })),
    sequences: [
      {
        id: 'main',
        name: recipe.title,
        rate,
        ...landscape,
        tracks: [{ id: 'video', kind: 'video', clips }],
      },
    ],
    renderPresets: presets,
  }
}
