import type { Payload, Where } from 'payload'
import { paidOrder, reportRows } from './operator-report'
import { reportableAnalyticsRows } from './reporting'
import { isRegisteredCollection } from '../public/registered-collections'

/**
 * ACQ-01F — acquisition intelligence and honest attribution.
 *
 * This module is the production join the ACQ-01A baseline promised:
 * campaign → source → variant → network/account/placement → delivery
 * telemetry → measured first-party arrivals → verified conversions →
 * activation and retention cohorts, computed over the analytics
 * domain's ONE event store and the social domain's delivery records.
 * There is no second counting path and no parallel reporting surface:
 * `loadOperatorReport` attaches this module's output as its
 * `acquisition` section, and the telemetry dashboard serves it.
 *
 * Honesty rules (charter §9, owner ruling 2026-12-16):
 * - Attribution lookback is bounded at 30 days (owner-ruled Q1). A
 *   touch older than the lookback, or after the conversion, never
 *   credits. Raw events purge at 90 days, so the bound is always
 *   inside the evidence that can exist.
 * - A conversion counts only when a trusted server-recorded outcome
 *   event reconciles against its canonical record (member, subscriber,
 *   form submission, paid order) — the operator report's rule, extended
 *   to the signup outcomes ACQ-01F wires. Client claims, share-sheet
 *   completions and untrusted events of the same type count nothing.
 * - First-touch and last-non-direct are separate views of the same
 *   conversions. A conversion is credited at most once per model, and
 *   totals across models are never added.
 * - Subjects are site-scoped consent hashes, never people. Arrivals
 *   without a campaign key are untagged/direct; conversions that
 *   cannot be matched are unattributed or unknown — never estimated,
 *   never presented as zero when they are merely unmeasured.
 * - Provider impressions/clicks are not site arrivals and are never
 *   mixed into this report; delivery counts are operational telemetry
 *   from the queue/delivery records themselves.
 */

type Row = Record<string, unknown>
const object = (value: unknown): Row => (value && typeof value === 'object' ? (value as Row) : {})
const relationId = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : String((value as { id?: string } | null | undefined)?.id ?? '')

export const ATTRIBUTION_LOOKBACK_DAYS = 30
export const ACTIVATION_WINDOW_DAYS = 7
/** Window-based retention: any return activity in [join+N-1d, join+N+1d). */
export const RETENTION_WINDOWS = [
  { key: 'd7', days: 7 },
  { key: 'd30', days: 30 },
] as const
/** Timing buckets under this sample are reported as insufficient, never as advice. */
export const TIMING_MIN_SAMPLE = 20
/** Trusted canonical outcome types that evidence activation (a substantive act, not a return visit). */
export const ACTIVATION_EVENT_TYPES = ['form_submit', 'payment_completed', 'event_registration']

export const ACQUISITION_ATTRIBUTION_POLICY = {
  lookbackDays: ATTRIBUTION_LOOKBACK_DAYS,
  models: ['first-touch', 'last-non-direct'],
  precedence:
    'Within one model a conversion credits exactly one campaign: the campaign of its earliest (first-touch) or latest (last-non-direct) campaign touch inside the lookback. Models are reported side by side and never summed.',
  identity:
    'Site-scoped consent subject hashes only. No cross-site identity, no IP fingerprinting, no person inferred from browser counts.',
  consent:
    'Only retained events whose subject holds current analytics consent are eligible. Unconsented outcomes are unmeasured, not zero.',
} as const

/** One external-post row: a delivery that actually reached a provider (or an operator's hands). */
export type AcquisitionDelivery = Readonly<{
  campaignKey: string | null
  network: string
  placement?: string | null
  deliveredApi: boolean
  assisted: boolean
}>
/** One queue row: an approved variant that entered the canonical queue. */
export type AcquisitionQueueEntry = Readonly<{
  campaignKey: string | null
  network: string
  scheduledFor?: string | null
  timeZone?: string | null
  /** True when an external post exists for this entry's variant (it actually delivered). */
  delivered: boolean
}>
/** One variant row, for the approved stage of the funnel. */
export type AcquisitionVariant = Readonly<{
  campaignKey: string | null
  approved: boolean
}>

export type VerifiedConversion = Readonly<{
  eventId: string
  goal: 'member-signup' | 'newsletter-confirmation' | 'lead-submission' | 'commerce-completion'
  occurredAt: string
  subject: string | null
  source: string
}>

const utmOf = (row: Row) => object(object(row.context).utm)
const campaignOf = (row: Row) => String(utmOf(row).utm_campaign ?? '')
const subjectOf = (row: Row) =>
  typeof row.anonymousHash === 'string' && row.anonymousHash ? row.anonymousHash : null

/** Classify a trusted event row as a conversion candidate; canonical verification happens in the loader. */
export function classifyOutcome(row: Row): VerifiedConversion | null {
  if (row.trusted !== true) return null
  const properties = object(row.properties)
  const outcomeId = String(properties.canonicalOutcomeId ?? '')
  const source = String(object(row.context).sourceEventId ?? '')
  if (!outcomeId) return null
  const eventType = String(row.eventType ?? '')
  const base = {
    eventId: String(row.eventId ?? row.id ?? ''),
    occurredAt: String(row.occurredAt ?? ''),
    subject: subjectOf(row),
    source,
  }
  if (eventType === 'signup') {
    const collection = String(properties.source ?? '')
    if (collection !== 'members' && collection !== 'subscribers') return null
    if (source !== `${collection}:${outcomeId}`) return null
    return { ...base, goal: collection === 'members' ? 'member-signup' : 'newsletter-confirmation' }
  }
  if (eventType === 'form_submit' && source === `form-submissions:${outcomeId}`)
    return { ...base, goal: 'lead-submission' }
  if (eventType === 'payment_completed' && source === `orders:${outcomeId}`)
    return { ...base, goal: 'commerce-completion' }
  return null
}

const DAY = 86_400_000
const withinLookback = (touchAt: string, conversionAt: string) => {
  const delta = Date.parse(conversionAt) - Date.parse(touchAt)
  return delta >= 0 && delta <= ATTRIBUTION_LOOKBACK_DAYS * DAY
}

export type AcquisitionSummaryInput = Readonly<{
  /** Reportable (current-consent) event rows across [window.start - lookback, window.end). */
  events: readonly Row[]
  /** Trusted outcome events already reconciled against canonical records, inside the window. */
  conversions: readonly VerifiedConversion[]
  campaigns: readonly Row[]
  deliveries: readonly AcquisitionDelivery[]
  queue: readonly AcquisitionQueueEntry[]
  variants: readonly AcquisitionVariant[]
  /** member-invite-joins rows inside the window (the canonical invite ledger). */
  inviteJoins: readonly Row[]
  window: { start: string; end: string }
  now: Date
}>

export function summarizeAcquisitionAttribution(input: AcquisitionSummaryInput) {
  const { events, conversions, campaigns, deliveries, queue, variants, inviteJoins, window, now } =
    input
  const inWindow = (row: Row) => {
    const at = String(row.occurredAt ?? '')
    return at >= window.start && at < window.end
  }
  const touches = events.filter((row) => String(row.eventType) === 'page_view')
  const windowTouches = touches.filter(inWindow)
  const campaignKeys = new Set(
    campaigns.map((row) => String(row.acquisitionKey ?? '')).filter(Boolean),
  )

  // --- Arrivals -------------------------------------------------------
  type ArrivalBucket = {
    touches: number
    subjects: Set<string>
    bySource: Map<string, number>
    byContent: Map<string, number>
    byMedium: Map<string, number>
  }
  const newArrivalBucket = (): ArrivalBucket => ({
    touches: 0,
    subjects: new Set<string>(),
    bySource: new Map<string, number>(),
    byContent: new Map<string, number>(),
    byMedium: new Map<string, number>(),
  })
  const arrivalsByCampaign = new Map<string, ArrivalBucket>()
  let directArrivals = 0
  const directSubjects = new Set<string>()
  for (const touch of windowTouches) {
    const key = campaignOf(touch)
    const subject = subjectOf(touch)
    if (!key || !campaignKeys.has(key)) {
      // A page view with no campaign key — or a key no campaign on this
      // site owns — is untagged/direct for acquisition purposes. It is
      // never silently credited to a campaign that happens to share a
      // label.
      directArrivals++
      if (subject) directSubjects.add(subject)
      continue
    }
    const bucket = arrivalsByCampaign.get(key) ?? newArrivalBucket()
    bucket.touches++
    if (subject) bucket.subjects.add(subject)
    const bump = (map: Map<string, number>, label: string) =>
      map.set(label, (map.get(label) ?? 0) + 1)
    bump(bucket.bySource, String(utmOf(touch).utm_source ?? 'unknown'))
    bump(bucket.byContent, String(utmOf(touch).utm_content ?? 'unknown'))
    bump(bucket.byMedium, String(utmOf(touch).utm_medium ?? 'unknown'))
    arrivalsByCampaign.set(key, bucket)
  }

  // --- Attribution ------------------------------------------------------
  type Credit = {
    firstTouch: number
    lastNonDirect: number
    joinsFirstTouch: number
    joinsLastNonDirect: number
  }
  const credits = new Map<string, Credit>()
  const creditFor = (key: string): Credit => {
    const existing = credits.get(key)
    if (existing) return existing
    const fresh: Credit = {
      firstTouch: 0,
      lastNonDirect: 0,
      joinsFirstTouch: 0,
      joinsLastNonDirect: 0,
    }
    credits.set(key, fresh)
    return fresh
  }
  let unattributedConversions = 0
  let unknownConversions = 0
  const touchesBySubject = new Map<string, Row[]>()
  for (const touch of touches) {
    const subject = subjectOf(touch)
    if (!subject) continue
    const list = touchesBySubject.get(subject) ?? []
    list.push(touch)
    touchesBySubject.set(subject, list)
  }
  for (const list of touchesBySubject.values())
    list.sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt)))
  for (const conversion of conversions) {
    if (!conversion.subject) {
      unknownConversions++
      continue
    }
    const journey = (touchesBySubject.get(conversion.subject) ?? []).filter(
      (touch) =>
        campaignKeys.has(campaignOf(touch)) &&
        withinLookback(String(touch.occurredAt), conversion.occurredAt),
    )
    if (!journey.length) {
      unattributedConversions++
      continue
    }
    const first = creditFor(campaignOf(journey[0]))
    first.firstTouch++
    if (conversion.goal === 'member-signup') first.joinsFirstTouch++
    const last = creditFor(campaignOf(journey[journey.length - 1]))
    last.lastNonDirect++
    if (conversion.goal === 'member-signup') last.joinsLastNonDirect++
  }

  // --- Delivery stages ----------------------------------------------------
  type DeliveryBucket = {
    approved: number
    enqueued: number
    deliveredApi: number
    assisted: number
    byNetwork: Map<string, { deliveredApi: number; assisted: number }>
  }
  const deliveriesByCampaign = new Map<string, DeliveryBucket>()
  const deliveryBucket = (key: string): DeliveryBucket => {
    const existing = deliveriesByCampaign.get(key)
    if (existing) return existing
    const fresh: DeliveryBucket = {
      approved: 0,
      enqueued: 0,
      deliveredApi: 0,
      assisted: 0,
      byNetwork: new Map(),
    }
    deliveriesByCampaign.set(key, fresh)
    return fresh
  }
  let unlinkedDeliveries = 0
  const linkedKey = (key: string | null) => (key && campaignKeys.has(key) ? key : null)
  for (const variant of variants) {
    const key = linkedKey(variant.campaignKey)
    if (!key) {
      unlinkedDeliveries++
      continue
    }
    if (variant.approved) deliveryBucket(key).approved++
  }
  for (const entry of queue) {
    const key = linkedKey(entry.campaignKey)
    if (!key) continue
    deliveryBucket(key).enqueued++
  }
  for (const delivery of deliveries) {
    const key = linkedKey(delivery.campaignKey)
    if (!key) continue
    const bucket = deliveryBucket(key)
    if (delivery.deliveredApi) bucket.deliveredApi++
    if (delivery.assisted) bucket.assisted++
    const net = bucket.byNetwork.get(delivery.network) ?? { deliveredApi: 0, assisted: 0 }
    if (delivery.deliveredApi) net.deliveredApi++
    if (delivery.assisted) net.assisted++
    bucket.byNetwork.set(delivery.network, net)
  }

  // --- Per-campaign funnel rows -------------------------------------------
  const conversionsByGoal = (goal: VerifiedConversion['goal']) =>
    conversions.filter((conversion) => conversion.goal === goal).length
  const campaignRows = campaigns
    .filter((row) => String(row.acquisitionKey ?? ''))
    .map((row) => {
      const key = String(row.acquisitionKey)
      const arrivals = arrivalsByCampaign.get(key)
      const delivery = deliveriesByCampaign.get(key)
      const credit = credits.get(key) ?? {
        firstTouch: 0,
        lastNonDirect: 0,
        joinsFirstTouch: 0,
        joinsLastNonDirect: 0,
      }
      const arrivalSubjects = arrivals?.subjects.size ?? 0
      return {
        campaign: key,
        campaignId: String(row.id),
        title: String(row.title ?? ''),
        goalKind: String(row.goalKind ?? '') || null,
        deliveries: {
          approved: delivery?.approved ?? 0,
          enqueued: delivery?.enqueued ?? 0,
          deliveredApi: delivery?.deliveredApi ?? 0,
          assisted: delivery?.assisted ?? 0,
          byNetwork: Object.fromEntries(delivery?.byNetwork ?? []),
        },
        arrivals: {
          touches: arrivals?.touches ?? 0,
          distinctSubjects: arrivalSubjects,
          bySource: Object.fromEntries(arrivals?.bySource ?? []),
          byContent: Object.fromEntries(arrivals?.byContent ?? []),
          byMedium: Object.fromEntries(arrivals?.byMedium ?? []),
        },
        attributedConversions: {
          firstTouch: credit.firstTouch,
          lastNonDirect: credit.lastNonDirect,
        },
        attributedJoins: {
          firstTouch: credit.joinsFirstTouch,
          lastNonDirect: credit.joinsLastNonDirect,
        },
        // Matched-cohort rate: the numerator is only joins whose own
        // subject arrived through this campaign inside the lookback,
        // so numerator and denominator describe the same cohort. A
        // zero denominator is unavailable, never 0%.
        joinConversionRate:
          arrivalSubjects > 0
            ? ((100 * credit.joinsLastNonDirect) / arrivalSubjects).toFixed(1)
            : null,
      }
    })
    .sort((a, b) => b.arrivals.touches - a.arrivals.touches)

  // --- Cohorts: activation + retention --------------------------------------
  const joins = conversions.filter(
    (conversion): conversion is VerifiedConversion & { subject: string } =>
      conversion.goal === 'member-signup' && Boolean(conversion.subject),
  )
  const eventsBySubject = new Map<string, Row[]>()
  for (const event of events) {
    const subject = subjectOf(event)
    if (!subject) continue
    const list = eventsBySubject.get(subject) ?? []
    list.push(event)
    eventsBySubject.set(subject, list)
  }
  const nowMs = now.getTime()
  let maturedJoins = 0
  let activatedJoins = 0
  for (const join of joins) {
    const joinedMs = Date.parse(join.occurredAt)
    if (joinedMs + ACTIVATION_WINDOW_DAYS * DAY > nowMs) continue
    maturedJoins++
    const activated = (eventsBySubject.get(join.subject) ?? []).some((event) => {
      if (event.trusted !== true) return false
      if (!ACTIVATION_EVENT_TYPES.includes(String(event.eventType))) return false
      const at = Date.parse(String(event.occurredAt))
      return at > joinedMs && at <= joinedMs + ACTIVATION_WINDOW_DAYS * DAY
    })
    if (activated) activatedJoins++
  }
  const retention = RETENTION_WINDOWS.map(({ key, days }) => {
    let matured = 0
    let retained = 0
    for (const join of joins) {
      const joinedMs = Date.parse(join.occurredAt)
      if (joinedMs + (days + 1) * DAY > nowMs) continue
      matured++
      const returned = (eventsBySubject.get(join.subject) ?? []).some((event) => {
        const at = Date.parse(String(event.occurredAt))
        return at >= joinedMs + (days - 1) * DAY && at < joinedMs + (days + 1) * DAY
      })
      if (returned) retained++
    }
    return {
      key,
      days,
      maturedCohort: matured,
      retained,
      rate: matured ? ((100 * retained) / matured).toFixed(1) : null,
    }
  })

  // --- Timing evidence (ACQ-01D's data source) --------------------------------
  const timingBuckets = new Map<string, number>()
  let timingSample = 0
  for (const entry of queue) {
    if (!entry.delivered || !entry.scheduledFor) continue
    const when = new Date(entry.scheduledFor)
    if (!Number.isFinite(when.getTime())) continue
    let hour = when.getUTCHours()
    let weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][when.getUTCDay()]
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: entry.timeZone || 'UTC',
        hour: 'numeric',
        hourCycle: 'h23',
        weekday: 'short',
      }).formatToParts(when)
      hour = Number(parts.find((part) => part.type === 'hour')?.value ?? hour)
      weekday = parts.find((part) => part.type === 'weekday')?.value ?? weekday
    } catch {
      // Unknown timezone label: fall back to UTC, which the basis states.
    }
    const label = `${entry.network}:${weekday}:${String(hour).padStart(2, '0')}`
    timingBuckets.set(label, (timingBuckets.get(label) ?? 0) + 1)
    timingSample++
  }

  const consentedSubjects = new Set(events.map(subjectOf).filter(Boolean))
  return {
    policy: ACQUISITION_ATTRIBUTION_POLICY,
    window,
    campaigns: campaignRows,
    totals: {
      measuredArrivals: windowTouches.length - directArrivals,
      directArrivals,
      directSubjects: directSubjects.size,
      conversions: {
        joins: conversionsByGoal('member-signup'),
        subscribers: conversionsByGoal('newsletter-confirmation'),
        leads: conversionsByGoal('lead-submission'),
        purchases: conversionsByGoal('commerce-completion'),
        total: conversions.length,
      },
      unattributedConversions,
      unknownConversions,
      unlinkedDeliveries,
      // No campaign-linked verified cost store exists (social-api-spend
      // is per-action API spend, not acquisition cost), so cost per
      // member is unavailable — never zero, never estimated.
      costPerAcquiredMember: null,
      costPerAcquiredMemberStatus:
        'unavailable: no verified campaign cost records exist to divide by matched joins',
    },
    cohorts: {
      activation: {
        windowDays: ACTIVATION_WINDOW_DAYS,
        joins: joins.length,
        maturedJoins,
        immatureJoins: joins.length - maturedJoins,
        activatedJoins,
        rate: maturedJoins ? ((100 * activatedJoins) / maturedJoins).toFixed(1) : null,
        basis:
          'A join activates when the same consent subject records a trusted form, payment or registration outcome within 7 days. Cohorts that have not had 7 days to mature are excluded from the rate, never counted as failures.',
      },
      retention,
    },
    referralJoins: {
      joins: inviteJoins.length,
      distinctInvites: new Set(inviteJoins.map((row) => relationId(row.invite))).size,
      basis:
        'Canonical member-invite-joins ledger rows in the window: confirmed new members whose registration carried a live invite. Invites carry no campaign key, so referral joins are reported at site level and never folded into a campaign funnel.',
    },
    timing: {
      basis:
        'Queue entries that actually delivered, bucketed by their scheduled local time (queue item timezone, UTC fallback). Descriptive delivery evidence only — not a causal recommendation.',
      minSample: TIMING_MIN_SAMPLE,
      sampleSize: timingSample,
      sufficient: timingSample >= TIMING_MIN_SAMPLE,
      buckets: [...timingBuckets.entries()]
        .map(([bucket, count]) => ({ bucket, count }))
        .sort((a, b) => b.count - a.count),
    },
    coverage: {
      consentedSubjects: consentedSubjects.size,
      measuredConversions: conversions.length,
      statement:
        'Only retained events whose subject holds current analytics consent are measured. Outcomes completed without analytics consent are unmeasured and excluded from every numerator and denominator; nothing here estimates them.',
    },
    definitions: {
      arrivals:
        'Consented page-view landings in the window carrying a campaign key a campaign on this site owns. Provider impressions and clicks are not arrivals.',
      attribution: `First-touch and last-non-direct credit over campaign touches within ${ATTRIBUTION_LOOKBACK_DAYS} days before the conversion, same consent subject. One credit per conversion per model; models never summed.`,
      joins:
        'Trusted signup outcomes reconciled against canonical member records; pending approvals and existing-member sign-ins are not joins.',
      subscribers:
        'Trusted signup outcomes reconciled against canonical subscriber records — emitted only at double opt-in confirmation, never at signup request.',
    },
  }
}

export type AcquisitionSummary = ReturnType<typeof summarizeAcquisitionAttribution>

/** Aggregate CSV export. Formula-cell hardening: any cell that a spreadsheet could read as a formula is quoted as text. */
export function acquisitionCsv(summary: AcquisitionSummary): string {
  const cell = (value: unknown): string => {
    let text = value === null || value === undefined ? '' : String(value)
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  const header = [
    'campaign',
    'goal_kind',
    'approved',
    'enqueued',
    'delivered_api',
    'assisted',
    'arrivals',
    'arrival_subjects',
    'attributed_conversions_first_touch',
    'attributed_conversions_last_non_direct',
    'attributed_joins_first_touch',
    'attributed_joins_last_non_direct',
    'join_conversion_rate_pct',
  ]
  const lines = [header.join(',')]
  for (const row of summary.campaigns)
    lines.push(
      [
        row.campaign,
        row.goalKind ?? '',
        row.deliveries.approved,
        row.deliveries.enqueued,
        row.deliveries.deliveredApi,
        row.deliveries.assisted,
        row.arrivals.touches,
        row.arrivals.distinctSubjects,
        row.attributedConversions.firstTouch,
        row.attributedConversions.lastNonDirect,
        row.attributedJoins.firstTouch,
        row.attributedJoins.lastNonDirect,
        row.joinConversionRate ?? '',
      ]
        .map(cell)
        .join(','),
    )
  return lines.join('\n') + '\n'
}

/** Direct find for collections the operator report's site-scoped helper does not fit (no `site` field, or site reached through a relationship chain). */
async function findRows(payload: Payload, collection: string, where: Where): Promise<Row[]> {
  if (!isRegisteredCollection(payload, collection)) return []
  const result = await payload.find({
    collection: collection as never,
    where,
    pagination: false,
    limit: 0,
    depth: 0,
    overrideAccess: true,
  })
  return result.docs as unknown as Row[]
}

/**
 * Loader: assemble the acquisition section for one site and window.
 * Events load across [start - lookback, end) so a conversion early in
 * the window can still be credited by a touch that precedes it;
 * conversions themselves count only inside the window.
 */
export async function loadAcquisitionReport(
  payload: Payload,
  siteId: string,
  window: { start: string; end: string },
): Promise<AcquisitionSummary> {
  const wideStart = new Date(
    Date.parse(window.start) - ATTRIBUTION_LOOKBACK_DAYS * DAY,
  ).toISOString()
  const between = (field: string, start: string, end: string): Where => ({
    and: [{ [field]: { greater_than_equal: start } }, { [field]: { less_than: end } }],
  })
  const rawEvents = isRegisteredCollection(payload, 'analytics-events')
    ? await reportRows(payload, 'analytics-events', siteId, {
        and: [
          between('occurredAt', wideStart, window.end),
          { retentionExpiresAt: { greater_than: new Date().toISOString() } },
        ],
      })
    : []
  const events = (await reportableAnalyticsRows(payload, siteId, rawEvents)) as Row[]

  // Canonical verification, the operator report's rule extended to the
  // signup outcomes this pass wires: a trusted outcome counts only
  // when its canonical record exists.
  const candidates = events.map(classifyOutcome).filter(Boolean) as VerifiedConversion[]
  const outcomeIds = (goal: VerifiedConversion['goal']) =>
    new Set(
      candidates
        .filter((candidate) => candidate.goal === goal)
        .map((candidate) => candidate.source.split(':')[1]),
    )
  // Canonical ids in this schema are UUIDs. An outcome naming any
  // other shape cannot resolve to a record; filtering it out here
  // also keeps a malformed id from reaching the UUID column query.
  const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const verifyByIds = async (collection: string, ids: Set<string>): Promise<Set<string>> => {
    const queryable = [...ids].filter((id) => UUID_SHAPE.test(id))
    if (!queryable.length) return new Set()
    const rows = await findRows(payload, collection, { id: { in: queryable } } as Where)
    return new Set(rows.map((row) => String(row.id)))
  }
  const [memberIds, subscriberIds, submissionIds, orderRows] = await Promise.all([
    verifyByIds('members', outcomeIds('member-signup')),
    verifyByIds('subscribers', outcomeIds('newsletter-confirmation')),
    verifyByIds('form-submissions', outcomeIds('lead-submission')),
    verifyByIds('orders', outcomeIds('commerce-completion')).then((paidCandidates) =>
      paidCandidates.size
        ? findRows(payload, 'orders', { id: { in: [...paidCandidates] } } as Where)
        : ([] as Row[]),
    ),
  ])
  const paidIds = new Set(orderRows.filter(paidOrder).map((row) => String(row.id)))
  const verifiedSet: Record<VerifiedConversion['goal'], Set<string>> = {
    'member-signup': memberIds,
    'newsletter-confirmation': subscriberIds,
    'lead-submission': submissionIds,
    'commerce-completion': paidIds,
  }
  const conversions = candidates.filter(
    (candidate) =>
      candidate.occurredAt >= window.start &&
      candidate.occurredAt < window.end &&
      verifiedSet[candidate.goal].has(candidate.source.split(':')[1]),
  )

  const campaigns = isRegisteredCollection(payload, 'campaigns')
    ? await reportRows(payload, 'campaigns', siteId, {})
    : []

  // Delivery assembly: queue items and external posts reach a campaign
  // only through variant → draft → campaign. Every hop is read
  // explicitly; a row whose chain is broken is unlinked, never guessed.
  const deliveries: AcquisitionDelivery[] = []
  const queue: AcquisitionQueueEntry[] = []
  const variantSummaries: AcquisitionVariant[] = []
  if (isRegisteredCollection(payload, 'social-accounts')) {
    const accounts = await reportRows(payload, 'social-accounts', siteId, {})
    const accountIds = accounts.map((row) => String(row.id))
    if (accountIds.length) {
      const byAccount = { account: { in: accountIds } } as Where
      const [queueItems, externalPosts] = await Promise.all([
        findRows(payload, 'social-queue-items', byAccount),
        findRows(payload, 'external-posts', byAccount),
      ])
      const variantIds = [
        ...new Set(
          [...queueItems, ...externalPosts].map((row) => relationId(row.variant)).filter(Boolean),
        ),
      ]
      const variantsById = variantIds.length
        ? await findRows(payload, 'social-network-variants', {
            id: { in: variantIds },
          } as Where)
        : []
      // Approved variants that were never queued are part of the
      // funnel's approved stage too: walk campaigns → drafts → variants
      // as well, and union the two reaches.
      const campaignIds = campaigns.map((row) => String(row.id))
      const draftsByCampaign = campaignIds.length
        ? await findRows(payload, 'social-drafts', {
            campaign: { in: campaignIds },
          } as Where)
        : []
      const draftIds = [
        ...new Set(
          [
            ...variantsById.map((row) => relationId(row.draft)),
            ...draftsByCampaign.map((row) => String(row.id)),
          ].filter(Boolean),
        ),
      ]
      const draftRowsById = draftIds.length
        ? await findRows(payload, 'social-drafts', { id: { in: draftIds } } as Where)
        : []
      const draftRows = [
        ...new Map(
          [...draftsByCampaign, ...draftRowsById].map((row) => [String(row.id), row]),
        ).values(),
      ]
      const variantsByDraft = draftIds.length
        ? await findRows(payload, 'social-network-variants', {
            draft: { in: draftIds },
          } as Where)
        : []
      const variantRows = [
        ...new Map(
          [...variantsById, ...variantsByDraft].map((row) => [String(row.id), row]),
        ).values(),
      ]
      const campaignKeyById = new Map(
        campaigns.map((row) => [String(row.id), String(row.acquisitionKey ?? '') || null]),
      )
      const campaignKeyByDraft = new Map(
        draftRows.map((row) => [
          String(row.id),
          campaignKeyById.get(relationId(row.campaign)) ?? null,
        ]),
      )
      const variantById = new Map(variantRows.map((row) => [String(row.id), row]))
      const keyForVariant = (variantId: string) =>
        campaignKeyByDraft.get(relationId(variantById.get(variantId)?.draft)) ?? null
      const deliveredVariantIds = new Set(
        externalPosts.map((row) => relationId(row.variant)).filter(Boolean),
      )
      for (const variant of variantRows)
        variantSummaries.push({
          campaignKey: keyForVariant(String(variant.id)),
          approved: Boolean(variant.approvedAt),
        })
      for (const post of externalPosts) {
        const variant = variantById.get(relationId(post.variant))
        deliveries.push({
          campaignKey: keyForVariant(relationId(post.variant)),
          network: String(variant?.network ?? 'unknown'),
          placement: (variant?.placement as string | null) ?? null,
          deliveredApi: String(post.deliveryMethod ?? '') === 'provider-api',
          assisted: String(post.deliveryMethod ?? '') === 'manual-handoff',
        })
      }
      for (const item of queueItems) {
        const variant = variantById.get(relationId(item.variant))
        queue.push({
          campaignKey: keyForVariant(relationId(item.variant)),
          network: String(variant?.network ?? 'unknown'),
          scheduledFor: (item.scheduledFor as string | null) ?? null,
          timeZone: (item.timeZone as string | null) ?? null,
          delivered: deliveredVariantIds.has(relationId(item.variant)),
        })
      }
    }
  }

  let inviteJoins: Row[] = []
  if (
    isRegisteredCollection(payload, 'member-invites') &&
    isRegisteredCollection(payload, 'member-invite-joins')
  ) {
    const invites = await reportRows(payload, 'member-invites', siteId, {})
    const inviteIds = invites.map((row) => String(row.id))
    if (inviteIds.length)
      inviteJoins = await findRows(payload, 'member-invite-joins', {
        and: [{ invite: { in: inviteIds } }, between('joinedAt', window.start, window.end)],
      } as Where)
  }

  return summarizeAcquisitionAttribution({
    events,
    conversions,
    campaigns,
    deliveries,
    queue,
    variants: variantSummaries,
    inviteJoins,
    window,
    now: new Date(window.end),
  })
}
