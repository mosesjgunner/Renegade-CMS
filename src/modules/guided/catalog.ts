/**
 * SITE-02 PX-14 — guided acquisition catalog contracts and model.
 *
 * ONE catalog model for the guided path (draft §8 PX-14): the entry a
 * visitor previews is the entry that installs. Two install kinds exist
 * at HEAD and the model keeps them distinct and honest:
 *
 * - `full-site` — a complete `StarterDefinition` installed through the
 *   existing starter plan/install machinery (`starters/service.ts`).
 * - `draft-design` — a starter recipe saved as one draft page through
 *   the existing `/api/layouts` recipe path. The recipe id used for
 *   the preview (`previewRecipe`) is the id posted for install, by
 *   construction — this module is the single place that pairing is
 *   declared, and the PX-14 fixtures pin it.
 *
 * Nothing here invents an installer, a plan, or a price. Module
 * dependencies are derived from what a starter actually contains
 * (products / a donation campaign imply the commerce module), never
 * from marketing copy. Catalog breadth (more starters) is PX-13's
 * packet; this module models whatever the substrate honestly has.
 */
import type { StarterDefinition } from '../starters/contracts'
import type { StarterRecipe } from '../public/page-builder'

export type GuidedCatalogEntry = Readonly<{
  key: string
  kind: 'full-site' | 'draft-design'
  name: string
  /** Use-case group id from CATALOG_GROUPS. */
  group: string
  blurb: string
  includes: readonly string[]
  /** Modules the entry's own content needs, derived from its data. */
  requiresModules: readonly string[]
  themeId: string
  install:
    | Readonly<{ type: 'full-starter'; starterId: string }>
    | Readonly<{ type: 'draft-design'; recipeId: string; goal: string }>
}>

export type CatalogGroup = Readonly<{ id: string; label: string; blurb: string }>

/** Use-case taxonomy for browsing. Order is display order. */
export const CATALOG_GROUPS: readonly CatalogGroup[] = [
  { id: 'publishing', label: 'Publishing & writing', blurb: 'Newsletters, magazines, and blogs.' },
  { id: 'community', label: 'Community', blurb: 'Forums and member spaces.' },
  { id: 'creator', label: 'Creator & portfolio', blurb: 'Show your work and build an audience.' },
  { id: 'media', label: 'Podcast & media', blurb: 'Shows, episodes, and media outlets.' },
  {
    id: 'nonprofit-civic',
    label: 'Nonprofit & civic',
    blurb: 'Campaigns, causes, and community projects.',
  },
  { id: 'local-business', label: 'Local business', blurb: 'Services, shops, and organizations.' },
  {
    id: 'commerce',
    label: 'Commerce & support',
    blurb: 'Stores, memberships, and supporter pages.',
  },
]

const GOAL_GROUPS: Readonly<Record<string, string>> = {
  'independent-publication': 'publishing',
  'community-forum': 'community',
  'creator-portfolio': 'creator',
  'podcast-media-outlet': 'media',
  'nonprofit-campaign': 'nonprofit-civic',
  'local-business': 'local-business',
  'research-civic-project': 'nonprofit-civic',
  'store-supporter-site': 'commerce',
}

const STARTER_GROUPS: Readonly<Record<string, string>> = {
  'publication-community': 'publishing',
  'campaign-commerce': 'commerce',
}

/**
 * Full-starter entries, built from the real definitions. The caller
 * injects `starterDefinitions` so client bundles never import the
 * (large) definitions module; the guided-setup API route builds these
 * server-side and the page renders what it is given.
 */
export function buildFullStarterEntries(
  definitions: Readonly<Record<string, StarterDefinition>>,
): GuidedCatalogEntry[] {
  return Object.values(definitions).map((definition) => {
    const requiresModules: string[] = []
    if ((definition.products?.length ?? 0) > 0 || definition.donationCampaign) {
      requiresModules.push('commerce')
    }
    return {
      key: `starter:${definition.id}`,
      kind: 'full-site' as const,
      name: definition.name,
      group: STARTER_GROUPS[definition.id] ?? 'publishing',
      blurb: definition.description,
      includes: definition.features,
      requiresModules,
      themeId: definition.themeId,
      install: { type: 'full-starter' as const, starterId: definition.id },
    }
  })
}

/**
 * Draft-design entries from the recipe substrate. `guided` is the
 * goal → recipe pairing the guided page has always used; the entry's
 * install recipeId is exactly the recipe the preview renders.
 */
export function buildRecipeEntries(
  recipes: readonly StarterRecipe[],
  guided: readonly (readonly [goal: string, recipeId: string])[],
): GuidedCatalogEntry[] {
  const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]))
  const entries: GuidedCatalogEntry[] = []
  for (const [goal, recipeId] of guided) {
    const recipe = byId.get(recipeId)
    if (!recipe) continue
    entries.push({
      key: `recipe:${goal}`,
      kind: 'draft-design',
      name: recipe.label,
      group: GOAL_GROUPS[goal] ?? 'publishing',
      blurb: 'A starter design saved as one draft page you can personalize and publish.',
      includes: recipe.capabilities,
      requiresModules: [],
      themeId: recipe.themeId,
      install: { type: 'draft-design', recipeId: recipe.id, goal },
    })
  }
  return entries
}

/** Group entries for browsing; empty groups are omitted. */
export function groupCatalog(
  entries: readonly GuidedCatalogEntry[],
): Array<{ group: CatalogGroup; entries: GuidedCatalogEntry[] }> {
  return CATALOG_GROUPS.map((group) => ({
    group,
    entries: entries.filter((entry) => entry.group === group.id),
  })).filter((bucket) => bucket.entries.length > 0)
}
