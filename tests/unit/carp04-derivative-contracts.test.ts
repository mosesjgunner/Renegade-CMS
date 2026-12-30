import { afterEach, describe, expect, it } from 'vitest'

import {
  MEDIA_DERIVATIVE_CONTRACT_VERSION,
  contentRecipeKeys,
  editorialRecipeKeys,
  publicationRecipeKeys,
  recipesForDemand,
  standardRecipes,
  summarizeDerivativeStatus,
  type VariantRecipe,
} from '../../src/modules/media/variant-contracts'
import {
  contentRecipeKeysForDemand,
  derivativeDemandDrivenEnabled,
  intakeRecipeKeys,
  recipeFingerprint,
} from '../../src/modules/media/variants'
import {
  MEDIA_INTAKE_CONTRACT_VERSION,
  mediaIntakeContract,
  uploadChunkLimit,
  uploadChunkSize,
  uploadLifetimeMs,
} from '../../src/modules/media/upload-staging'

describe('CARP-04 derivative demand classification', () => {
  it('classifies every registered recipe exactly once', () => {
    const keys = Object.keys(standardRecipes).sort()
    const classified = [
      ...recipesForDemand('publication'),
      ...recipesForDemand('editorial'),
      ...recipesForDemand('optional'),
    ].sort()
    expect(classified).toEqual(keys)
    for (const recipe of Object.values(standardRecipes)) {
      expect(['publication', 'editorial', 'optional']).toContain(recipe.demand)
    }
  })

  it('freezes the demand split B06 consumes', () => {
    expect([...publicationRecipeKeys]).toEqual(['hero', 'og'])
    expect([...editorialRecipeKeys]).toEqual(['inline', 'thumbnail'])
    expect([...contentRecipeKeys]).toEqual(['hero', 'inline', 'og', 'thumbnail'])
    expect(recipesForDemand('optional')).toEqual(['portrait', 'square', 'wide'])
    expect(MEDIA_DERIVATIVE_CONTRACT_VERSION).toBe(1)
  })

  it('keeps demand out of the recipe fingerprint, so reclassification never invalidates a rendition', () => {
    for (const recipe of Object.values(standardRecipes)) {
      const reclassified = { ...recipe, demand: 'optional' } as VariantRecipe
      expect(recipeFingerprint(reclassified)).toBe(recipeFingerprint(recipe))
    }
  })
})

describe('CARP-04 demand-driven scheduling flag', () => {
  afterEach(() => {
    delete process.env.CARP_MEDIA_DEMAND_DRIVEN
  })

  it('parses the opt-in values and defaults off', () => {
    expect(derivativeDemandDrivenEnabled({})).toBe(false)
    expect(derivativeDemandDrivenEnabled({ CARP_MEDIA_DEMAND_DRIVEN: 'off' })).toBe(false)
    expect(derivativeDemandDrivenEnabled({ CARP_MEDIA_DEMAND_DRIVEN: 'on' })).toBe(true)
    expect(derivativeDemandDrivenEnabled({ CARP_MEDIA_DEMAND_DRIVEN: '1' })).toBe(true)
    expect(derivativeDemandDrivenEnabled({ CARP_MEDIA_DEMAND_DRIVEN: ' TRUE ' })).toBe(true)
  })

  it('returns the legacy all-recipes signal when off and the demand sets when on', () => {
    delete process.env.CARP_MEDIA_DEMAND_DRIVEN
    expect(intakeRecipeKeys()).toBeUndefined()
    expect(contentRecipeKeysForDemand()).toBeUndefined()

    process.env.CARP_MEDIA_DEMAND_DRIVEN = 'on'
    expect(intakeRecipeKeys()).toEqual(['hero', 'og'])
    expect(contentRecipeKeysForDemand()).toEqual(['hero', 'inline', 'og', 'thumbnail'])
  })
})

describe('CARP-04 derivative status summary', () => {
  it('reports every recipe as deferred when nothing was ever generated', () => {
    const summary = summarizeDerivativeStatus([])
    expect(summary.contractVersion).toBe(1)
    expect(summary.publicationReady).toBe(false)
    expect(summary.missingPublication).toEqual(['hero', 'og'])
    expect([...summary.deferred].sort()).toEqual(Object.keys(standardRecipes).sort())
    expect(summary.recipes.every((entry) => entry.state === 'missing')).toBe(true)
  })

  it('marks publication ready only when every publication recipe has a ready rendition', () => {
    const partial = summarizeDerivativeStatus([
      { recipeKey: 'hero', format: 'webp', processingState: 'ready' },
    ])
    expect(partial.publicationReady).toBe(false)
    expect(partial.missingPublication).toEqual(['og'])

    const full = summarizeDerivativeStatus([
      { recipeKey: 'hero', format: 'webp', processingState: 'ready' },
      { recipeKey: 'hero', format: 'jpeg', processingState: 'ready' },
      { recipeKey: 'og', format: 'jpeg', processingState: 'ready' },
      { recipeKey: 'thumbnail', format: 'webp', processingState: 'processing' },
      { recipeKey: 'square', format: 'webp', processingState: 'failed' },
    ])
    expect(full.publicationReady).toBe(true)
    expect(full.missingPublication).toEqual([])
    const byKey = Object.fromEntries(full.recipes.map((entry) => [entry.key, entry]))
    expect(byKey.hero?.state).toBe('ready')
    expect(byKey.hero?.readyFormats).toEqual(['jpeg', 'webp'])
    expect(byKey.hero?.demand).toBe('publication')
    expect(byKey.thumbnail?.state).toBe('processing')
    expect(byKey.square?.state).toBe('failed')
    expect(full.deferred).toEqual(['inline', 'portrait', 'wide'])
  })

  it('keeps a recipe ready when a later regeneration failed (last-known-good)', () => {
    const summary = summarizeDerivativeStatus([
      { recipeKey: 'hero', format: 'webp', processingState: 'ready' },
      { recipeKey: 'hero', format: 'webp', processingState: 'failed' },
      { recipeKey: 'og', format: 'jpeg', processingState: 'ready' },
    ])
    expect(summary.publicationReady).toBe(true)
  })

  it('ignores records for unregistered recipes', () => {
    const summary = summarizeDerivativeStatus([
      { recipeKey: 'custom', format: 'webp', processingState: 'ready' },
    ])
    expect(summary.recipes.map((entry) => entry.key).sort()).toEqual(
      Object.keys(standardRecipes).sort(),
    )
    expect(summary.publicationReady).toBe(false)
  })
})

describe('CARP-04 media intake contract (frozen for CARP-06)', () => {
  it('publishes version 1 with the staging bounds it names', () => {
    expect(MEDIA_INTAKE_CONTRACT_VERSION).toBe(1)
    expect(mediaIntakeContract.version).toBe(1)
    expect(mediaIntakeContract.chunkLimitBytes).toBe(uploadChunkLimit)
    expect(mediaIntakeContract.chunkLimitBytes).toBe(8 * 1024 * 1024)
    expect(mediaIntakeContract.sessionLifetimeMs).toBe(uploadLifetimeMs)
    expect(mediaIntakeContract.sessionLifetimeMs).toBe(24 * 60 * 60 * 1000)
    expect(mediaIntakeContract.routes.finalizeSession).toBe('POST /api/media/sessions/[id]')
    expect(Object.isFrozen(mediaIntakeContract)).toBe(true)
  })

  it('bounds the session chunk size between 256 KiB and the 8 MiB chunk limit', () => {
    expect(uploadChunkSize(1)).toBe(256 * 1024)
    expect(uploadChunkSize(1024 * 1024)).toBe(256 * 1024)
    expect(uploadChunkSize(100 * 1024 * 1024)).toBe(1024 * 1024)
    expect(uploadChunkSize(1024 * 1024 * 1024)).toBe(uploadChunkLimit)
  })
})
