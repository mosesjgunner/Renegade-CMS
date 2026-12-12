import type { Payload, Where } from 'payload'
import { paidOrder, reportRows } from './operator-report'
import { reportableAnalyticsRows } from './reporting'
import {
  isCanonicalStepType,
  parseGoalDefinition,
  GOAL_PRESETS,
  type GoalDefinition,
} from './goals'

type Row = Record<string, unknown>
const object = (value: unknown): Row => (value && typeof value === 'object' ? (value as Row) : {})

/**
 * Goal funnels over the analytics domain's one event store
 * (SITE-02 PX-10). The loader reads through the operator report's own
 * helpers — same window and retention filters, same current-consent
 * reporting filter, same canonical verification (a form step counts
 * only form submissions that exist as canonical records in the
 * window; a payment step only paid, receipted orders) — so a goal
 * funnel can never disagree with the operator report about what a
 * conversion is. There is no second counting path.
 */
export type FunnelEventRow = Readonly<{
  eventType?: unknown
  occurredAt?: unknown
  anonymousHash?: unknown
  trusted?: unknown
  context?: unknown
  properties?: unknown
  dedupeKey?: unknown
  eventId?: unknown
}>

export type FunnelStepResult = Readonly<{
  eventType: string
  contentId?: string
  /** Canonical steps close on verified records; observation steps never do. */
  canonical: boolean
  /** Deduped eligible events matching this step among linked subjects. */
  events: number
  /** Subjects who reached this step in order. */
  reachedSubjects: number
  /**
   * The subjects who reached the PREVIOUS step — the people who
   * actually had the chance to take this one. Step 1's denominator is
   * its own reached count (entrants). Never a raw audience total.
   */
  denominator: number
  fromPreviousRate: string | null
  fromEntryRate: string | null
  dropOff: number
}>

export type GoalFunnelResult = Readonly<{
  key: string
  name: string
  definition: string
  steps: readonly FunnelStepResult[]
  entrants: number
  completions: number
  completionRate: string | null
  /** Eligible step events carrying no subject hash: counted, never attributed. */
  unlinkedEvents: number
}>

const pct = (numerator: number, denominator: number): string | null =>
  denominator ? ((100 * numerator) / denominator).toFixed(1) : null

const dedupeKeyOf = (row: FunnelEventRow): string => String(row.dedupeKey ?? row.eventId ?? '')

const sourceEventIdOf = (row: FunnelEventRow): string =>
  String(object(row.context).sourceEventId ?? '')

const matchesStep = (
  row: FunnelEventRow,
  step: GoalDefinition['steps'][number],
  verifiedCanonicalSources: ReadonlySet<string>,
): boolean => {
  if (String(row.eventType ?? '') !== step.eventType) return false
  if (
    step.contentId !== undefined &&
    String(object(row.context).contentId ?? '') !== step.contentId
  )
    return false
  if (isCanonicalStepType(step.eventType)) {
    // A canonical step accepts only the trusted, canonically verified
    // event — a browser observation of the same type counts nothing.
    if (row.trusted !== true) return false
    if (!verifiedCanonicalSources.has(sourceEventIdOf(row))) return false
  }
  return true
}

/**
 * Ordered funnel over deduped, consent-eligible rows. A subject
 * reaches step k only through an event at or after the event that
 * reached step k-1, so a later step can never claim a subject who
 * skipped an earlier one, and every step's denominator is the
 * previous step's reached subjects.
 */
export function computeGoalFunnel(
  goal: GoalDefinition,
  rows: readonly FunnelEventRow[],
  verifiedCanonicalSources: ReadonlySet<string>,
): GoalFunnelResult {
  const seen = new Set<string>()
  const deduped: FunnelEventRow[] = []
  for (const row of rows) {
    const key = dedupeKeyOf(row)
    if (key) {
      if (seen.has(key)) continue
      seen.add(key)
    }
    deduped.push(row)
  }
  const stepTypes: ReadonlySet<string> = new Set(goal.steps.map((step) => step.eventType))
  const bySubject = new Map<string, FunnelEventRow[]>()
  let unlinkedEvents = 0
  for (const row of deduped) {
    if (!stepTypes.has(String(row.eventType ?? ''))) continue
    const subject =
      typeof row.anonymousHash === 'string' && row.anonymousHash ? row.anonymousHash : null
    if (!subject) {
      unlinkedEvents++
      continue
    }
    const list = bySubject.get(subject) ?? []
    list.push(row)
    bySubject.set(subject, list)
  }
  const reached: number[] = goal.steps.map(() => 0)
  const eventCounts: number[] = goal.steps.map(() => 0)
  for (const events of bySubject.values()) {
    const sorted = [...events].sort((a, b) =>
      String(a.occurredAt ?? '').localeCompare(String(b.occurredAt ?? '')),
    )
    goal.steps.forEach((step, index) => {
      eventCounts[index] += sorted.filter((row) =>
        matchesStep(row, step, verifiedCanonicalSources),
      ).length
    })
    let cursor = -1
    for (let index = 0; index < goal.steps.length; index++) {
      const step = goal.steps[index]
      const hitIndex = sorted.findIndex(
        (row, position) => position > cursor && matchesStep(row, step, verifiedCanonicalSources),
      )
      if (hitIndex === -1) break
      reached[index]++
      cursor = hitIndex
    }
  }
  const steps: FunnelStepResult[] = goal.steps.map((step, index) => {
    const denominator = index === 0 ? reached[0] : reached[index - 1]
    return {
      eventType: step.eventType,
      ...(step.contentId !== undefined ? { contentId: step.contentId } : {}),
      canonical: isCanonicalStepType(step.eventType),
      events: eventCounts[index],
      reachedSubjects: reached[index],
      denominator,
      fromPreviousRate: index === 0 ? null : pct(reached[index], denominator),
      fromEntryRate: pct(reached[index], reached[0]),
      dropOff: index === 0 ? 0 : denominator - reached[index],
    }
  })
  return {
    key: goal.key,
    name: goal.name,
    definition: goal.definition,
    steps,
    entrants: reached[0] ?? 0,
    completions: reached[reached.length - 1] ?? 0,
    completionRate: pct(reached[reached.length - 1] ?? 0, reached[0] ?? 0),
    unlinkedEvents,
  }
}

export async function loadGoalFunnels(
  payload: Payload,
  siteId: string,
  window: { start: string; end: string },
) {
  const between = (field: string): Where => ({
    and: [
      { [field]: { greater_than_equal: window.start } },
      { [field]: { less_than: window.end } },
    ],
  })
  const [raw, orders, submissions, goalRows] = await Promise.all([
    reportRows(payload, 'analytics-events', siteId, {
      and: [
        between('occurredAt'),
        { retentionExpiresAt: { greater_than: new Date().toISOString() } },
      ],
    }),
    reportRows(payload, 'orders', siteId, between('createdAt')),
    reportRows(payload, 'form-submissions', siteId, between('createdAt')),
    reportRows(payload, 'analytics-goals', siteId, {}),
  ])
  const events = (await reportableAnalyticsRows(payload, siteId, raw)) as FunnelEventRow[]
  // Canonical verification, identical in shape to loadOperatorReport:
  // a trusted outcome event counts only when its canonical record
  // exists in the window (paid + receipted for orders).
  const paidOrderIds = new Set(orders.filter(paidOrder).map((row) => String(row.id)))
  const submissionIds = new Set(submissions.map((row) => String(row.id)))
  const verifiedCanonicalSources = new Set<string>()
  for (const row of events) {
    if (row.trusted !== true) continue
    const outcomeId = String(object(row.properties).canonicalOutcomeId ?? '')
    const source = sourceEventIdOf(row)
    if (
      String(row.eventType ?? '') === 'form_submit' &&
      submissionIds.has(outcomeId) &&
      source === `form-submissions:${outcomeId}`
    )
      verifiedCanonicalSources.add(source)
    if (
      String(row.eventType ?? '') === 'payment_completed' &&
      paidOrderIds.has(outcomeId) &&
      source === `orders:${outcomeId}`
    )
      verifiedCanonicalSources.add(source)
  }
  const definitions: GoalDefinition[] = []
  const invalid: { key: string; reasons: readonly string[] }[] = []
  const funnels: GoalFunnelResult[] = []
  for (const row of goalRows) {
    const parsed = parseGoalDefinition(row)
    if (!parsed.ok) {
      invalid.push({ key: parsed.key, reasons: parsed.reasons })
      continue
    }
    definitions.push(parsed.goal)
    if (parsed.goal.enabled)
      funnels.push(computeGoalFunnel(parsed.goal, events, verifiedCanonicalSources))
  }
  return {
    definitions,
    funnels,
    invalid,
    presets: GOAL_PRESETS,
    definitionsText: {
      steps:
        'Ordered steps per consent subject: a subject reaches a step only at or after the event that reached the previous step. Each step rate divides by the subjects who reached the previous step, never by raw page views or total audience.',
      conversions:
        'Canonical steps (form submit, payment completed) count only trusted events verified against the canonical record in the window — the operator report rule. Browser observations open and advance steps; they never close one.',
      consent:
        'Only retained events whose subject holds current analytics consent are eligible. Withdrawn, expired and unlinked traffic is unknown and reported as such, never attributed.',
      identity:
        'Subjects are site-scoped consent hashes, not people; the same person on two browsers is two subjects.',
    },
  }
}
