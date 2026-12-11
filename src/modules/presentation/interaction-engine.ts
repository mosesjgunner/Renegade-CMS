import type { BlockInteraction, LayoutBlock } from '../public/page-builder'

/**
 * The revision-R1 interaction compiler (SITE-02 PX-06): the pure,
 * server-side half of the motion/interaction engine. It turns a
 * block's validated `interactions` declarations into the compact JSON
 * payload the public runtime (`InteractionRuntime`) executes, and it
 * owns the closed recipe registry the runtime maps to CSS.
 *
 * The vocabulary itself is frozen by CAT-01 R1.2 and validated by
 * `validateLayout` (closed trigger/action sets, target is 'self' or
 * an in-layout block id, recipe a bounded identifier, duration on the
 * motion token scale, at most 4 per block). This module never widens
 * it: a recipe id outside the registry below is *valid data* whose
 * execution is a safe no-op — the draft §3.3 safe-fallback rule — so
 * an author can declare a recipe this runtime does not know without
 * breaking the page.
 */

/** Recipes the PX-06 runtime executes for the `animate` action. */
export const INTERACTION_RECIPES = {
  'fade-in': 'Fade in',
  'slide-up': 'Slide up',
  'slide-down': 'Slide down',
  'scale-in': 'Scale in',
  reveal: 'Reveal (fade + rise)',
  stagger: 'Stagger children',
  progress: 'Scroll progress',
} as const

export type InteractionRecipeId = keyof typeof INTERACTION_RECIPES

export const isKnownRecipe = (recipe: string | undefined): recipe is InteractionRecipeId =>
  recipe !== undefined && Object.hasOwn(INTERACTION_RECIPES, recipe)

/** The recipe applied when an `animate` declaration names none. */
export const DEFAULT_INTERACTION_RECIPE: InteractionRecipeId = 'fade-in'

/** Duration used when a declaration names none (motion token scale). */
export const DEFAULT_INTERACTION_DURATION = '200ms'

export type CompiledInteraction = {
  trigger: BlockInteraction['trigger']
  action: BlockInteraction['action']
  target: string
  recipe?: string
  duration?: string
}

/**
 * Serialize a block's declarations for the runtime. Returns undefined
 * when the block declares none, so the renderer's zero-change rule
 * (no wrapper, byte-identical output) keys off the same condition the
 * compiler does. The output is deterministic: declaration order is
 * preserved and keys are emitted in vocabulary order.
 */
export function compileBlockInteractions(block: LayoutBlock): string | undefined {
  if (!block.interactions || block.interactions.length === 0) return undefined
  const compiled: CompiledInteraction[] = block.interactions.map((interaction) => {
    const entry: CompiledInteraction = {
      trigger: interaction.trigger,
      action: interaction.action,
      target: interaction.target,
    }
    if (interaction.recipe !== undefined) entry.recipe = interaction.recipe
    if (interaction.duration !== undefined) entry.duration = interaction.duration
    return entry
  })
  return JSON.stringify(compiled)
}

/** Parse a compiled payload back into declarations (runtime side).
 * Malformed payloads yield no declarations — never a throw — because
 * the runtime must not be able to break a page it merely enhances. */
export function parseCompiledInteractions(
  payload: string | null | undefined,
): CompiledInteraction[] {
  if (!payload) return []
  try {
    const parsed: unknown = JSON.parse(payload)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry): entry is CompiledInteraction =>
        !!entry &&
        typeof entry === 'object' &&
        typeof (entry as CompiledInteraction).trigger === 'string' &&
        typeof (entry as CompiledInteraction).action === 'string' &&
        typeof (entry as CompiledInteraction).target === 'string',
    )
  } catch {
    return []
  }
}

/** Every block id a set of declarations can touch: the sources plus
 * every named target ('self' resolves to the source). The renderer
 * uses this to decide which blocks need an addressable wrapper. */
export function interactionAddressableIds(blocks: readonly LayoutBlock[]): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const block of blocks) {
    if (!block.interactions || block.interactions.length === 0) continue
    ids.add(block.id)
    for (const interaction of block.interactions)
      ids.add(interaction.target === 'self' ? block.id : interaction.target)
  }
  return ids
}
