/* eslint-disable @typescript-eslint/no-explicit-any -- Payload documents are runtime-shaped at this boundary. */
/**
 * CSI-04 — recurring community digests (charter §3 item 4, §10
 * A11). A digest is a scheduled roundup of a site's public
 * community activity, produced as a social draft through the
 * CSI-01 enqueue contract (`community-digest` adapter in
 * `./source-adapters.ts`) — never a send, never an approval.
 *
 * The window discipline is the A11 contract:
 *
 * - Windows are computed in the rule's time zone with `Intl` zone
 *   math, so a window spanning a DST transition is 167/169 hours,
 *   never a fixed 168 (daily windows are 23/25 hours likewise).
 * - Only CLOSED windows are digested: at any instant the digest
 *   covers yesterday (daily) or last week (weekly, ISO weeks
 *   starting Monday) in the rule's zone. A window's contents are
 *   therefore final when its digest is produced — digests do not
 *   chase a moving window.
 * - The cadence is the frequency cap: the deterministic intent
 *   key (source + site + window + content revision) makes a
 *   second intent for the same window impossible, so repeated
 *   task ticks converge and create nothing — no counter to drift.
 * - A window whose contents change after its digest was enqueued
 *   (a late edit) resolves to a new revision and therefore a new
 *   intent at review; nothing already drafted is silently mutated.
 *
 * Rules are automation definitions
 * (`{ type: 'community-event', event: 'community-digest',
 * cadence: 'daily'|'weekly', timeZone, accountIds? }`) under the
 * same active + approved discipline as every distribution rule
 * (`./distribution-triggers.ts`). The `social-digest` task runs
 * the runner on an hourly tick.
 */
import {
  AUTOMATION_DEFINITIONS_COLLECTION,
  COMMUNITY_DIGEST_EVENT,
  COMMUNITY_EVENT_TRIGGER,
  distributionRuleFromDefinition,
  type DistributionRule,
} from './distribution-triggers'
import { enqueueSocialDistribution, type EnqueueSocialDistributionResult } from './enqueue'
import { digestWindowSourceId, type SocialSourceStore } from './source-adapters'

export const COMMUNITY_DIGEST_SOURCE_TYPE = 'community-digest'

export type DigestCadence = 'daily' | 'weekly'

export type DigestWindow = { start: Date; end: Date; key: string }

const WEEKDAY_INDEX: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
}

function zonedCivilDate(
  instant: Date,
  timeZone: string,
): { year: number; month: number; day: number; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).formatToParts(instant)
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    weekday: WEEKDAY_INDEX[get('weekday')] ?? 0,
  }
}

function shiftCivilDate(
  civil: { year: number; month: number; day: number },
  days: number,
): { year: number; month: number; day: number } {
  const shifted = new Date(Date.UTC(civil.year, civil.month - 1, civil.day + days))
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  }
}

/**
 * The UTC instant of local midnight for a civil date in a zone.
 * Derived from the zone offset observed at the guess instant,
 * corrected twice — a DST transition inside the correction span
 * settles on the second pass.
 */
function zonedMidnightToUtc(
  timeZone: string,
  civil: { year: number; month: number; day: number },
): Date {
  const wallAsUtc = Date.UTC(civil.year, civil.month - 1, civil.day)
  let utc = wallAsUtc
  for (let pass = 0; pass < 2; pass++) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(utc))
    const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0)
    const wall = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      get('second'),
    )
    const next = wallAsUtc - (wall - utc)
    if (next === utc) break
    utc = next
  }
  return new Date(utc)
}

/**
 * The most recent CLOSED digest window for a cadence at an
 * instant: daily → yesterday (rule-zone local); weekly → last
 * ISO week (Monday-start, rule-zone local).
 */
export function digestWindowFor(cadence: DigestCadence, timeZone: string, at: Date): DigestWindow {
  const today = zonedCivilDate(at, timeZone)
  let startCivil: { year: number; month: number; day: number }
  let endCivil: { year: number; month: number; day: number }
  if (cadence === 'daily') {
    endCivil = today
    startCivil = shiftCivilDate(today, -1)
  } else {
    endCivil = shiftCivilDate(today, -today.weekday)
    startCivil = shiftCivilDate(endCivil, -7)
  }
  const start = zonedMidnightToUtc(timeZone, startCivil)
  const end = zonedMidnightToUtc(timeZone, endCivil)
  return { start, end, key: digestWindowSourceId({ start, end }) }
}

/** Enqueue one site's digest for its current closed window. */
export async function enqueueCommunityDigest(
  store: SocialSourceStore,
  input: {
    siteId: string
    cadence?: DigestCadence
    timeZone?: string
    at?: Date
    accountIds?: string[]
    createdById?: string
  },
): Promise<{ window: DigestWindow; result: EnqueueSocialDistributionResult }> {
  const window = digestWindowFor(
    input.cadence ?? 'weekly',
    input.timeZone ?? 'UTC',
    input.at ?? new Date(),
  )
  const result = await enqueueSocialDistribution(store, {
    sourceType: COMMUNITY_DIGEST_SOURCE_TYPE,
    sourceId: window.key,
    siteId: input.siteId,
    accountIds: input.accountIds,
    createdById: input.createdById,
  })
  return { window, result }
}

export type CommunityDigestTriggerOutcome = {
  siteId: string
  rule: DistributionRule
  window?: DigestWindow
  result?: EnqueueSocialDistributionResult
  error?: string
}

/**
 * The digest runner the `social-digest` task ticks: every active,
 * approved digest rule enqueues its site's current closed window.
 * Idempotent by construction — a tick inside the same window
 * converges on the existing intent and creates nothing.
 */
export async function runCommunityDigestTriggers(
  store: SocialSourceStore,
  input: { at?: Date } = {},
): Promise<CommunityDigestTriggerOutcome[]> {
  const found = await store
    .find({
      collection: AUTOMATION_DEFINITIONS_COLLECTION,
      where: { status: { equals: 'active' } },
      limit: 500,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => ({ docs: [] as any[] }))
  const outcomes: CommunityDigestTriggerOutcome[] = []
  for (const def of found.docs as any[]) {
    const rule = distributionRuleFromDefinition(def)
    if (
      !rule ||
      rule.triggerType !== COMMUNITY_EVENT_TRIGGER ||
      rule.event !== COMMUNITY_DIGEST_EVENT
    )
      continue
    const outcome: CommunityDigestTriggerOutcome = { siteId: rule.siteId, rule }
    try {
      const { window, result } = await enqueueCommunityDigest(store, {
        siteId: rule.siteId,
        cadence: rule.cadence === 'daily' ? 'daily' : 'weekly',
        timeZone: rule.timeZone ?? 'UTC',
        at: input.at,
        accountIds: rule.accountIds,
      })
      outcome.window = window
      outcome.result = result
    } catch (error) {
      outcome.error = error instanceof Error ? error.message : String(error)
    }
    outcomes.push(outcome)
  }
  return outcomes
}
