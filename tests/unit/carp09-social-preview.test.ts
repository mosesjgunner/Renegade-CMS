/**
 * CARP-09 — social adaptation: kind-aware planning + preview.
 *
 * Two pinned behaviours:
 * 1. `planMediaAdaptation` plans video against the video rules (the
 *    prep fixtures' mis-plan — a TikTok-legal MP4 planning as
 *    "convert to image/jpeg" — is gone), while image plans are
 *    byte-identical to the pre-fix references.
 * 2. `previewSocialAdaptation` reuses an existing ready CARP-04
 *    derivative when the network accepts it, names exactly one
 *    recipe when generation is required, and never resolves a video
 *    to an image derivative.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import type { SocialNetwork } from '../../src/modules/social/contracts'
import {
  planMediaAdaptation,
  validateMediaForNetwork,
  type MediaAdaptationPlan,
  type MediaAssetMetadata,
} from '../../src/modules/social/media-pipeline'
import { previewSocialAdaptation } from '../../src/modules/social/adaptation-preview'

const fixtureDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/carp-0911-prep',
)

type SocialCase = { id: string; network: SocialNetwork; asset: MediaAssetMetadata }

const loadCases = async (): Promise<SocialCase[]> =>
  JSON.parse(
    (await readFile(path.join(fixtureDir, 'social/cases.json'))).toString('utf8'),
  ) as SocialCase[]

describe('CARP-09 planMediaAdaptation — video plans against video rules', () => {
  it('a TikTok-legal vertical MP4 needs no work at all', async () => {
    const cases = await loadCases()
    const entry = cases.find((c) => c.id === 'vertical-video-tiktok')!
    const plan = planMediaAdaptation(entry.asset, entry.network)
    expect(plan).toMatchObject({
      needsFormatConversion: false,
      needsCompression: false,
      needsResize: false,
      targetMimeType: 'video/mp4',
      maxFileSizeBytes: 4 * 1024 * 1024 * 1024,
      actionSummary: [],
    })
  })

  it('a landscape MP4 for TikTok plans only the aspect change', async () => {
    const cases = await loadCases()
    const entry = cases.find((c) => c.id === 'landscape-video-tiktok-resize')!
    const plan = planMediaAdaptation(entry.asset, entry.network)
    expect(plan.needsResize).toBe(true)
    expect(plan.needsFormatConversion).toBe(false)
    expect(plan.needsCompression).toBe(false)
    expect(plan.actionSummary).toEqual([
      'Adjust aspect ratio 1.78 to fall within tiktok bounds [0.5..0.6]',
    ])
  })

  it('an over-long X video plans a shortening, not a fake transcode', async () => {
    const cases = await loadCases()
    const entry = cases.find((c) => c.id === 'long-video-x-blocker')!
    const plan = planMediaAdaptation(entry.asset, entry.network)
    expect(plan.needsFormatConversion).toBe(false)
    expect(plan.needsCompression).toBe(false)
    expect(plan.maxFileSizeBytes).toBe(512 * 1024 * 1024)
    expect(plan.actionSummary).toEqual(["Shorten video from 200s to satisfy x's limit of 140s"])
    // Validation still blocks it — the plan names work, it does not
    // launder a blocker into a pass.
    expect(validateMediaForNetwork(entry.asset, entry.network).isValid).toBe(false)
  })

  it('a video in a format the network rejects converts to video/mp4, never to an image', async () => {
    const plan = planMediaAdaptation(
      {
        id: 'avi-1',
        fileName: 'clip.avi',
        mimeType: 'video/x-msvideo',
        fileSizeBytes: 10_000_000,
        width: 1280,
        height: 720,
        aspectRatio: 1280 / 720,
        durationSeconds: 30,
      },
      'mastodon',
    )
    expect(plan.needsFormatConversion).toBe(true)
    expect(plan.targetMimeType).toBe('video/mp4')
    expect(plan.actionSummary[0]).toBe('Convert video/x-msvideo to video/mp4 for mastodon')
  })

  it('every image case still matches the regenerated reference plan exactly', async () => {
    const cases = await loadCases()
    const references = JSON.parse(
      (await readFile(path.join(fixtureDir, 'social/reference-plans.json'))).toString('utf8'),
    ) as Array<{ caseId: string; plan: MediaAdaptationPlan }>
    for (const entry of cases) {
      const reference = references.find((r) => r.caseId === entry.id)
      expect(planMediaAdaptation(entry.asset, entry.network), entry.id).toEqual(reference?.plan)
    }
  })
})

describe('CARP-09 previewSocialAdaptation — reuse before generate', () => {
  const pngForInstagram: MediaAssetMetadata = {
    id: 'asset-png',
    fileName: 'square.png',
    mimeType: 'image/png',
    fileSizeBytes: 2_000_000,
    width: 1080,
    height: 1080,
    aspectRatio: 1,
  }

  it('an in-bounds asset resolves to the original', async () => {
    const cases = await loadCases()
    const entry = cases.find((c) => c.id === 'in-bounds-jpeg-bluesky')!
    const preview = previewSocialAdaptation(entry.asset, entry.network, [])
    expect(preview.rendition.source).toBe('original')
    expect(preview.validation.isValid).toBe(true)
  })

  it('reuses a ready og rendition the network accepts — no re-encode', () => {
    const preview = previewSocialAdaptation(pngForInstagram, 'instagram', [
      { recipeKey: 'og', format: 'jpeg', processingState: 'ready' },
    ])
    expect(preview.rendition).toMatchObject({
      source: 'existing-derivative',
      recipeKey: 'og',
      format: 'jpeg',
    })
  })

  it('names exactly one recipe to generate when no ready rendition exists', () => {
    const preview = previewSocialAdaptation(pngForInstagram, 'instagram', [])
    expect(preview.rendition).toMatchObject({ source: 'generate', recipeKey: 'og' })
    expect(preview.derivatives.publicationReady).toBe(false)
  })

  it('a ready rendition in a format the network rejects does not count as reuse', () => {
    // Instagram accepts only image/jpeg; a ready og webp is not reuse.
    const preview = previewSocialAdaptation(pngForInstagram, 'instagram', [
      { recipeKey: 'og', format: 'webp', processingState: 'ready' },
    ])
    expect(preview.rendition).toMatchObject({ source: 'generate', recipeKey: 'og' })
  })

  it('video never resolves to an image derivative', async () => {
    const cases = await loadCases()
    const entry = cases.find((c) => c.id === 'landscape-video-tiktok-resize')!
    const preview = previewSocialAdaptation(entry.asset, entry.network, [
      { recipeKey: 'og', format: 'jpeg', processingState: 'ready' },
    ])
    expect(preview.rendition.source).toBe('video-pipeline')
  })

  it('blockers stay visible in the preview instead of being planned away', async () => {
    const cases = await loadCases()
    const entry = cases.find((c) => c.id === 'long-video-x-blocker')!
    const preview = previewSocialAdaptation(entry.asset, entry.network, [])
    expect(preview.validation.isValid).toBe(false)
    expect(preview.validation.blockers.join(' ')).toMatch(/duration/i)
  })
})
