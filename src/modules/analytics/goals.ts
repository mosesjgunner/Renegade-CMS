import { EVENT_TYPES, type EventType } from './contracts'

/**
 * Goal definitions over the existing `analytics-goals` store
 * (SITE-02 PX-10). The collection has existed — site-scoped key, name,
 * `eventTypes` json, definition, enabled — since the analytics domain
 * landed, but nothing validated or evaluated it: a typo'd event type
 * produced a goal that silently never fired. This module is the one
 * contract both sides now share: the collection's field validation
 * refuses a malformed definition at write time, and the funnel loader
 * parses stored rows through the same function, surfacing invalid
 * rows with their reasons instead of counting them as zero.
 *
 * A goal is an ORDERED list of steps. A step is an event type,
 * optionally narrowed by `contentId` — the only target the recorded
 * events actually carry (a block id on overlay events, a product id
 * on product clicks). There is deliberately no per-form targeting:
 * canonical form events identify the submission, not the form, and a
 * goal must not claim a mapping the data does not support.
 */
export type GoalStep = Readonly<{ eventType: EventType; contentId?: string }>
export type GoalDefinition = Readonly<{
  key: string
  name: string
  steps: readonly GoalStep[]
  definition: string
  enabled: boolean
}>
export type GoalDefinitionParse =
  | { ok: true; goal: GoalDefinition }
  | { ok: false; key: string; reasons: readonly string[] }

export const MIN_GOAL_STEPS = 2
export const MAX_GOAL_STEPS = 8
const CONTENT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,100}$/

/**
 * Event types that close a funnel authoritatively. They are recorded
 * server-side by `recordBrowserOutcome` only after the canonical
 * record persists, and the funnel counts them solely from the
 * operator report's verified trusted set. Every other step is a
 * client observation: it can open or advance a funnel, never close
 * one. A client click is not purchase proof.
 */
export const CANONICAL_STEP_EVENT_TYPES: ReadonlySet<EventType> = new Set([
  'form_submit',
  'payment_completed',
])
export const isCanonicalStepType = (eventType: EventType): boolean =>
  CANONICAL_STEP_EVENT_TYPES.has(eventType)

const isEventType = (value: unknown): value is EventType =>
  typeof value === 'string' && (EVENT_TYPES as readonly string[]).includes(value)

export function parseGoalSteps(value: unknown): { steps: GoalStep[]; reasons: string[] } {
  const reasons: string[] = []
  if (!Array.isArray(value)) return { steps: [], reasons: ['Steps must be an ordered array.'] }
  if (value.length < MIN_GOAL_STEPS)
    reasons.push(`A goal needs at least ${MIN_GOAL_STEPS} steps to describe a funnel.`)
  if (value.length > MAX_GOAL_STEPS)
    reasons.push(`A goal may declare at most ${MAX_GOAL_STEPS} steps.`)
  const steps: GoalStep[] = []
  value.forEach((entry, index) => {
    const label = `Step ${index + 1}`
    if (typeof entry === 'string') {
      if (isEventType(entry)) steps.push({ eventType: entry })
      else reasons.push(`${label}: unknown event type "${entry}".`)
      return
    }
    if (entry && typeof entry === 'object') {
      const record = entry as { eventType?: unknown; contentId?: unknown }
      if (!isEventType(record.eventType)) {
        reasons.push(`${label}: unknown event type "${String(record.eventType)}".`)
        return
      }
      if (
        record.contentId !== undefined &&
        (typeof record.contentId !== 'string' || !CONTENT_ID_PATTERN.test(record.contentId))
      ) {
        reasons.push(`${label}: contentId must be 1-100 letters, digits, "_" or "-".`)
        return
      }
      steps.push({
        eventType: record.eventType,
        ...(typeof record.contentId === 'string' ? { contentId: record.contentId } : {}),
      })
      return
    }
    reasons.push(`${label}: a step is an event type name or { eventType, contentId }.`)
  })
  return { steps: reasons.length ? [] : steps, reasons }
}

/** Payload field validator for the `analytics-goals.eventTypes` field. */
export const validateGoalEventTypes = (value: unknown): true | string => {
  const { reasons } = parseGoalSteps(value)
  return reasons.length ? reasons.join(' ') : true
}

type Row = Record<string, unknown>
const object = (value: unknown): Row => (value && typeof value === 'object' ? (value as Row) : {})

/** Parse one stored `analytics-goals` row; never throws, never silently zeroes. */
export function parseGoalDefinition(row: unknown): GoalDefinitionParse {
  const record = object(row)
  const key = typeof record.key === 'string' && record.key ? record.key : '(missing key)'
  const { steps, reasons } = parseGoalSteps(record.eventTypes)
  if (typeof record.key !== 'string' || !record.key) reasons.push('A goal requires a key.')
  if (typeof record.name !== 'string' || !record.name) reasons.push('A goal requires a name.')
  if (reasons.length) return { ok: false, key, reasons }
  return {
    ok: true,
    goal: {
      key,
      name: String(record.name),
      steps,
      definition: typeof record.definition === 'string' ? record.definition : '',
      enabled: record.enabled !== false,
    },
  }
}

/**
 * Definitions an owner can copy verbatim into an `analytics-goals`
 * row. They are offered as data in the funnel report; they are never
 * evaluated as if the owner had chosen them.
 */
export const GOAL_PRESETS: readonly GoalDefinition[] = [
  {
    key: 'overlay-to-lead',
    name: 'Overlay to lead',
    steps: [
      { eventType: 'page_view' },
      { eventType: 'overlay_open' },
      { eventType: 'form_submit' },
    ],
    definition:
      'Consented subjects who viewed a page, opened a conversion overlay and submitted a form, in that order. The form step counts only verified canonical submissions.',
    enabled: true,
  },
  {
    key: 'product-purchase',
    name: 'Product purchase',
    steps: [
      { eventType: 'page_view' },
      { eventType: 'product_click' },
      { eventType: 'payment_completed' },
    ],
    definition:
      'Consented subjects who viewed a page, clicked a product in a product carousel and completed a payment, in that order. The payment step counts only verified canonical paid orders.',
    enabled: true,
  },
  {
    key: 'direct-lead',
    name: 'Direct lead',
    steps: [{ eventType: 'page_view' }, { eventType: 'form_submit' }],
    definition:
      'Consented subjects who viewed a page and submitted a form, in that order. The form step counts only verified canonical submissions.',
    enabled: true,
  },
]
