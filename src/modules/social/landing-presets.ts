/**
 * ACQ-01C — native campaign landing presets (charter §6.2).
 *
 * A preset is a named starting composition on the EXISTING page
 * builder: a hero, the canonical object’s own surface, and one
 * conversion block — nothing here is a second page system, a second
 * registration system, or a new store. `buildLandingPresetLayout`
 * produces the portable PageLayout IR the `page-layouts` collection
 * already validates and serves; `materializeLandingPreset` writes it
 * as a DRAFT layout on the operator’s site. Publishing stays the
 * operator’s act in the existing editor, where the preset’s blocks
 * are edited like any other page.
 *
 * The six presets are the charter’s six: episode + related
 * discussion, article + optional join, public event + registration,
 * membership invitation, newsletter signup, product/booking. Each
 * matches the source’s message with a visible primary action and a
 * secondary browse path (the content blocks themselves); public
 * content access is never gated by the preset — the join/newsletter
 * block is an invitation, not a wall.
 */
import type { Payload } from 'payload'

import type { PageLayout } from '../public/page-builder'

export type LandingPreset = {
  id: string
  label: string
  /** The ACQ-01A destination type this preset serves. */
  destinationType: 'landing-page'
  blocks: readonly string[]
  nextActions: readonly string[]
}

export const LANDING_PRESETS: readonly LandingPreset[] = [
  {
    id: 'episode-discussion',
    label: 'Episode + related discussion',
    destinationType: 'landing-page',
    blocks: ['publisher.hero', 'publisher.forum-activity', 'publisher.newsletter-cta'],
    nextActions: ['Point the hero at the episode', 'Check the discussion block', 'Publish'],
  },
  {
    id: 'article-join',
    label: 'Article + optional join',
    destinationType: 'landing-page',
    blocks: ['publisher.hero', 'publisher.article-list', 'publisher.newsletter-cta'],
    nextActions: ['Point the hero at the article', 'Choose the join invitation', 'Publish'],
  },
  {
    id: 'event-registration',
    label: 'Public event + registration',
    destinationType: 'landing-page',
    blocks: ['publisher.hero', 'publisher.event-list', 'publisher.newsletter-cta'],
    nextActions: ['Point the hero at the event', 'Confirm registration details', 'Publish'],
  },
  {
    id: 'membership-invitation',
    label: 'Membership invitation',
    destinationType: 'landing-page',
    blocks: ['publisher.hero', 'publisher.profile-status-and-links', 'publisher.newsletter-cta'],
    nextActions: ['Write the invitation', 'Check the member links block', 'Publish'],
  },
  {
    id: 'newsletter-signup',
    label: 'Newsletter signup',
    destinationType: 'landing-page',
    blocks: ['publisher.hero', 'publisher.newsletter-cta'],
    nextActions: ['Write the signup invitation', 'Confirm the list and consent copy', 'Publish'],
  },
  {
    id: 'product-showcase',
    label: 'Product / booking',
    destinationType: 'landing-page',
    blocks: ['publisher.hero', 'publisher.album-and-gallery', 'publisher.newsletter-cta'],
    nextActions: ['Point the hero at the product', 'Add the gallery media', 'Publish'],
  },
] as const

export const landingPresetById = (id: unknown): LandingPreset | null =>
  LANDING_PRESETS.find((preset) => preset.id === id) ?? null

/**
 * Build the draft PageLayout IR for a preset. Pure: the same inputs
 * always produce the same layout, and the result passes the page
 * builder’s own `validateLayout` (proven in the ACQ-01C unit suite).
 */
export function buildLandingPresetLayout(
  preset: LandingPreset,
  input: { siteId: string; path: string; title: string; themeId?: string },
): PageLayout {
  return {
    version: 1,
    id: `acq-landing:${preset.id}`,
    siteId: input.siteId,
    name: input.title,
    path: input.path,
    status: 'draft',
    themeId: (input.themeId ?? 'neutral-starter') as PageLayout['themeId'],
    surface: 'page',
    slot: 'main',
    revision: 1,
    blocks: preset.blocks.map((component, index) => ({
      id: `${preset.id}-${index + 1}`,
      component,
      componentVersion: 1,
      props: { title: index === 0 ? input.title : preset.label },
    })),
  }
}

/**
 * Materialize a preset as a draft `page-layouts` document on the
 * site. The collection’s own beforeChange hook re-validates the
 * layout, so an invalid composition can never land silently. The
 * layout is a draft: nothing is public until the operator publishes
 * it in the existing editor.
 */
export async function materializeLandingPreset(
  payload: Payload,
  input: { siteId: string; presetId: string; path: string; title: string; themeId?: string },
): Promise<{ id: string; path: string; presetId: string }> {
  const preset = landingPresetById(input.presetId)
  if (!preset) {
    throw new Error(`Unknown landing preset '${input.presetId}'.`)
  }
  const layout = buildLandingPresetLayout(preset, input)
  const created = await payload.create({
    collection: 'page-layouts',
    data: {
      site: input.siteId,
      name: layout.name,
      path: layout.path,
      themeId: layout.themeId,
      surface: 'page',
      slot: 'main',
      layoutVersion: 1,
      status: 'draft',
      visibility: 'public',
      blocks: layout.blocks,
      unknownBlocks: [],
      revision: 1,
    } as never,
    overrideAccess: true,
  })
  return { id: String(created.id), path: input.path, presetId: preset.id }
}
