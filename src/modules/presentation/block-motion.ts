import type { BlockInteraction } from '../public/page-builder'

export const MAX_INTERACTIONS_PER_BLOCK = 4

export const motionRecipes = ['reveal', 'fade', 'slide', 'scale'] as const
export type MotionRecipe = (typeof motionRecipes)[number]
const durations = { '0ms': 0, '50ms': 50, '100ms': 100, '150ms': 150, '200ms': 200 } as const
export type BlockMotion = { recipe: MotionRecipe; trigger: 'load' | 'viewport-enter'; ms: number }

function readMotion(value: unknown): BlockMotion | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const rule = value as Partial<BlockInteraction>
  if (
    Object.keys(rule).some(
      (key) => !['target', 'trigger', 'action', 'recipe', 'duration'].includes(key),
    ) ||
    rule.target !== 'self' ||
    rule.action !== 'animate' ||
    (rule.trigger !== 'viewport-enter' && rule.trigger !== 'load') ||
    !motionRecipes.includes(rule.recipe as MotionRecipe) ||
    (rule.duration !== undefined && !Object.hasOwn(durations, rule.duration))
  )
    return
  return {
    recipe: rule.recipe as MotionRecipe,
    trigger: rule.trigger,
    ms: rule.duration === undefined ? 150 : durations[rule.duration],
  }
}

/** Only the first supported self-animation executes. Other R1 rules stay inert. */
export function resolveBlockMotion(value: unknown): BlockMotion | undefined {
  if (!Array.isArray(value) || value.length > MAX_INTERACTIONS_PER_BLOCK) return
  return value.map(readMotion).find(Boolean)
}

/** Edit only the supported rule; preserve other rules as authored. */
export function setBlockMotion(
  previous: readonly BlockInteraction[] | undefined,
  recipe: MotionRecipe | '',
): readonly BlockInteraction[] | undefined {
  const rules = Array.isArray(previous) ? [...previous] : []
  if (rules.length > MAX_INTERACTIONS_PER_BLOCK) return previous
  const index = rules.findIndex((rule) => Boolean(readMotion(rule)))
  if (!recipe) {
    const preserved = rules.filter((rule) => !readMotion(rule))
    return preserved.length ? preserved : undefined
  }
  if (!motionRecipes.includes(recipe)) return previous
  if (index >= 0) rules[index] = { ...rules[index], recipe }
  else if (rules.length < MAX_INTERACTIONS_PER_BLOCK)
    rules.push({
      trigger: 'viewport-enter',
      action: 'animate',
      target: 'self',
      recipe,
      duration: '150ms',
    })
  return rules.length ? rules : undefined
}
