import { editConflict, editHash, type EditSnapshot } from '../media-edit-projects'
import { newClip, recipeSchema } from '../media-edit-recipe'

export const stillConverterVersion = 'still-recipe-v1.1'
export const stillChapterConverterVersion = 'still-recipe-v1.2'
export const stillCaptionConverterVersion = 'still-recipe-v1.3'

/** Plain SRT text for the bounded converted-still export. This must match
 * exactly; controls, markup and whitespace transformations are not admitted. */
export function canExportPlainStillCaptionCues(
  cues: readonly { startFrame: number; endFrame: number; text: string }[],
  frames: number,
) {
  if (!cues.length || cues.length > 240) return false
  let end = 0
  for (const cue of cues) {
    if (
      !Number.isSafeInteger(cue.startFrame) ||
      !Number.isSafeInteger(cue.endFrame) ||
      cue.startFrame < end ||
      cue.endFrame <= cue.startFrame ||
      cue.endFrame > frames ||
      !cue.text ||
      cue.text.length > 500 ||
      cue.text !== cue.text.trim() ||
      /[<>{}&\\]/u.test(cue.text) ||
      Array.from(cue.text).some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
    )
      return false
    end = cue.endFrame
  }
  return true
}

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
  if (recipe.layers.length || recipe.voiceover)
    return fail('Layers and voiceover are not supported by this converter yet.')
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
  const markers = recipe.chapters.map(({ at, title }, index) => {
    const startFrame = Math.round(at * rate.num)
    // v1 writes millisecond chapters. Only accept a frame mapping when it
    // preserves that exact millisecond, not simply the nearest frame.
    if (
      (index === 0 && startFrame !== 0) ||
      startFrame >= boundary ||
      Math.round((startFrame * 1000) / rate.num) !== Math.round(at * 1000) ||
      /[\r\n]/u.test(title) ||
      title.includes(String.fromCodePoint(0))
    )
      return fail(`Chapter ${index + 1} cannot be preserved on this 30 fps timeline.`)
    return { id: `chapter-${input.hash.slice(0, 24)}-${index}`, kind: 'chapter', startFrame, title }
  })
  const captionTrackId = 'legacy-captions'
  const cues = recipe.captions.map(({ start, end, text }, index) => {
    const startFrame = Math.round(start * rate.num)
    const endFrame = Math.round(end * rate.num)
    // The v1 SRT boundary is in milliseconds. Reject any cue that would
    // change that boundary or relies on markup outside this plain-text slice.
    if (
      endFrame <= startFrame ||
      endFrame > boundary ||
      Math.round((startFrame * 1000) / rate.num) !== Math.round(start * 1000) ||
      Math.round((endFrame * 1000) / rate.num) !== Math.round(end * 1000) ||
      /[<>{}&\\]/u.test(text)
    )
      return fail(`Caption ${index + 1} cannot be preserved as plain text on this 30 fps timeline.`)
    return { id: `cue-${input.hash.slice(0, 24)}-${index}`, startFrame, endFrame, text }
  })
  const captionExportBlocked = cues.length > 0 && !canExportPlainStillCaptionCues(cues, boundary)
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
      ...(markers.length ? ['chapter titles and millisecond timing'] : []),
      ...(cues.length ? ['caption text and millisecond timing'] : []),
    ],
    availableExport: captionExportBlocked ? null : 'landscape-720p',
    unavailableExports: captionExportBlocked
      ? ['landscape-720p', 'vertical-720p']
      : ['vertical-720p'],
    ...(cues.length
      ? { captionLanguageAssumption: 'en (legacy recipe has no language field)' }
      : {}),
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
      converterVersion: cues.length
        ? stillCaptionConverterVersion
        : markers.length
          ? stillChapterConverterVersion
          : stillConverterVersion,
    },
    metadata: { thumbnailAtFrame: 0, mappingReport: report },
    ...(cues.length
      ? { captionTracks: [{ id: captionTrackId, language: 'en', source: 'manual', cues }] }
      : {}),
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
        tracks: [
          { id: 'video', kind: 'video', clips },
          ...(cues.length
            ? [
                {
                  id: 'caption',
                  kind: 'caption',
                  clips: [
                    {
                      id: 'legacy-caption-span',
                      timelineStartFrame: 0,
                      durationFrames: boundary,
                      captionRef: { captionTrackId },
                    },
                  ],
                },
              ]
            : []),
        ],
        ...(markers.length ? { markers } : {}),
      },
    ],
    renderPresets: presets,
  }
}
