import type { Payload, Where } from 'payload'
import { reportableAnalyticsRows } from './reporting'
import { isRegisteredCollection } from '../public/registered-collections'

type Row = Record<string, unknown>
const object = (value: unknown): Row => (value && typeof value === 'object' ? (value as Row) : {})

/** Explicit offset timestamps prevent server-local timezone and inclusive-end ambiguity. */
export function reportWindow(params: URLSearchParams, now = new Date()) {
  const parse = (key: string, fallback: Date) => {
    const value = params.get(key)
    if (!value) return fallback.toISOString()
    if (
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
      !Number.isFinite(Date.parse(value))
    )
      throw new Error('Dates require ISO timestamps with an explicit timezone offset.')
    return new Date(value).toISOString()
  }
  const end = parse('endDate', now)
  const start = parse('startDate', new Date(Date.parse(end) - 30 * 86400000))
  if (start >= end) throw new Error('startDate must precede endDate.')
  return { start, end, timezone: 'UTC', boundaries: '[start, end)' }
}

export function campaignParameters(path: string) {
  const url = new URL(path, 'https://analytics.invalid')
  const utm: Record<string, string> = {}
  // ACQ-01F: utm_content/utm_term join the captured set — ACQ-01C's
  // tracked links have emitted them since the link hub landed, and
  // the variant-level attribution join reads them. Same label-only
  // discipline: campaign labels, never arbitrary query strings.
  for (const key of ['utm_campaign', 'utm_source', 'utm_medium', 'utm_content', 'utm_term']) {
    const value = url.searchParams.get(key)
    // Campaign labels only, never retain arbitrary query strings, email addresses or URLs.
    if (value && /^[a-zA-Z0-9_.-]{1,100}$/.test(value)) utm[key] = value
  }
  return utm
}

export async function reportRows(
  payload: Payload,
  collection: string,
  siteId: string,
  where: Where = {},
) {
  if (!isRegisteredCollection(payload, collection)) return []
  const result = await payload.find({
    collection: collection as never,
    where: {
      and: [
        { [collection === 'discussion-posts' ? 'discussion.site' : 'site']: { equals: siteId } },
        where,
      ],
    },
    pagination: false,
    limit: 0,
    depth: 0,
    overrideAccess: true,
  })
  return result.docs as unknown as Row[]
}

const paidStates = new Set(['paid', 'fulfilling', 'fulfilled'])
export function paidOrder(row: Row) {
  return (
    paidStates.has(String(row.state)) &&
    Boolean(object(row.receipt).receiptNumber) &&
    /^\d+$/.test(String(row.amountMinor)) &&
    /^[A-Z]{3}$/.test(String(row.currency))
  )
}

export function summarizeOperatorEvents(events: Row[], orders: Row[]) {
  const eligibleOrders = orders.filter(paidOrder)
  const byId = new Map(eligibleOrders.map((row) => [String(row.id), row]))
  const currencies = new Map<string, { amount: bigint; count: number }>()
  for (const row of eligibleOrders) {
    const currency = String(row.currency)
    const item = currencies.get(currency) ?? { amount: 0n, count: 0 }
    item.amount += BigInt(String(row.amountMinor))
    item.count++
    currencies.set(currency, item)
  }
  // RC4-08 truthfulness: nothing in this report compares local orders
  // against a provider statement, so nothing is "reconciled". The earlier
  // shape reported reconciled = gross at a 100% rate — a tautology dressed
  // as a measurement. Gross is real; reconciliation is unmeasured (null)
  // until a provider report is actually compared.
  const financialSummary = [...currencies].map(([currency, item]) => ({
    currency,
    grossMinor: String(item.amount),
    grossFormatted: `${item.amount} minor units`,
    feeFormatted: 'Unknown',
    netFormatted: 'Unknown',
    reconciledMinor: null,
    unreconciledMinor: String(item.amount),
    providerReportedMinor: null,
    estimatedMinor: '0',
    orderCount: item.count,
    reconciliationRatePct: null,
  }))
  const subjects = (rows: Row[]) =>
    new Set(rows.map((row) => row.anonymousHash).filter(Boolean)).size
  const campaignOf = (row: Row) => String(object(object(row.context).utm).utm_campaign ?? '')
  const touches = events.filter((row) => row.eventType === 'page_view' && campaignOf(row))
  const conversions = events.filter(
    (row) =>
      row.trusted === true &&
      // ACQ-01F: signup outcomes (member joins, newsletter
      // confirmations) are conversions of the same canonical kind —
      // trusted, server-recorded and reconciled against the members /
      // subscribers records by loadOperatorReport before this runs.
      ['form_submit', 'payment_completed', 'signup'].includes(String(row.eventType)),
  )
  const canonicalSources = new Set<string>()
  const attributed = new Map<string, { event: Row; first: Row; last: Row; order?: Row }>()
  for (const event of conversions) {
    const source = String(object(event.context).sourceEventId ?? '')
    const outcomeId = String(object(event.properties).canonicalOutcomeId ?? '')
    const isPayment = event.eventType === 'payment_completed'
    const isSignup = event.eventType === 'signup'
    const signupCollection = String(object(event.properties).source ?? '')
    const collection = isPayment ? 'orders' : isSignup ? signupCollection : 'form-submissions'
    if (isSignup && collection !== 'members' && collection !== 'subscribers') continue
    const order = isPayment ? byId.get(outcomeId) : undefined
    // Forms are matched to their scoped canonical submissions by loadOperatorReport.
    // Count only one outcome per canonical source, even without an attribution touch.
    if (!outcomeId || source !== `${collection}:${outcomeId}` || (isPayment && !order)) continue
    canonicalSources.add(source)
    if (typeof event.anonymousHash !== 'string' || !event.anonymousHash) continue
    const journey = touches
      .filter(
        (touch) =>
          touch.anonymousHash === event.anonymousHash &&
          String(touch.occurredAt) <= String(event.occurredAt),
      )
      .sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt)))
    if (journey.length && !attributed.has(source))
      attributed.set(source, { event, first: journey[0], last: journey[journey.length - 1], order })
  }
  const campaignFunnels = [...new Set(touches.map(campaignOf))].map((campaign) => {
    const landings = touches.filter((row) => campaignOf(row) === campaign)
    const credited = [...attributed.values()].filter((row) => campaignOf(row.last) === campaign)
    const amounts: Record<string, string> = {}
    for (const row of credited)
      if (row.order) {
        const currency = String(row.order.currency)
        amounts[currency] = String(
          BigInt(amounts[currency] ?? '0') + BigInt(String(row.order.amountMinor)),
        )
      }
    const convertedSubjects = subjects(credited.map((row) => row.event))
    const uniqueLandings = subjects(landings)
    return {
      campaign,
      // RC4-08 truthfulness: there is no impression source — a campaign
      // landing IS the first observed stage. The old shape duplicated the
      // landing count into an "impressions" stage, inventing a 100% step.
      landings: landings.length,
      uniqueVisitors: uniqueLandings,
      engagements: events.filter(
        (row) =>
          ['read_depth', 'click_internal'].includes(String(row.eventType)) &&
          landings.some(
            (touch) =>
              touch.anonymousHash === row.anonymousHash &&
              String(touch.occurredAt) <= String(row.occurredAt),
          ),
      ).length,
      conversions: credited.length,
      convertedSubjects,
      conversionRate: uniqueLandings
        ? ((100 * convertedSubjects) / uniqueLandings).toFixed(1)
        : null,
      disclosedLinksCount: landings.length,
      conversionAmounts: amounts,
      channelsBreakdown: Object.fromEntries(
        [
          ...new Set(
            landings.map((row) => String(object(object(row.context).utm).utm_medium ?? 'unknown')),
          ),
        ].map((channel) => [
          channel,
          landings.filter(
            (row) => String(object(object(row.context).utm).utm_medium ?? 'unknown') === channel,
          ).length,
        ]),
      ),
      attributionSample: null,
      attribution: credited.map((row) => ({
        source: object(row.event.context).sourceEventId,
        firstTouch: campaignOf(row.first),
        lastNonDirect: campaignOf(row.last),
      })),
    }
  })
  return {
    financialSummary,
    campaignFunnels,
    unattributedConversions: canonicalSources.size - attributed.size,
  }
}

export async function loadOperatorReport(
  payload: Payload,
  siteId: string,
  window: ReturnType<typeof reportWindow>,
) {
  const between = (field: string): Where => ({
    and: [
      { [field]: { greater_than_equal: window.start } },
      { [field]: { less_than: window.end } },
    ],
  })
  const [raw, orders, submissions, subscribers, posts, discussions] = await Promise.all([
    reportRows(payload, 'analytics-events', siteId, {
      and: [
        between('occurredAt'),
        { retentionExpiresAt: { greater_than: new Date().toISOString() } },
      ],
    }),
    reportRows(payload, 'orders', siteId, between('createdAt')),
    reportRows(payload, 'form-submissions', siteId, between('createdAt')),
    reportRows(payload, 'subscribers', siteId, between('createdAt')),
    reportRows(payload, 'discussion-posts', siteId, between('createdAt')),
    reportRows(payload, 'discussions', siteId, between('createdAt')),
  ])
  // Members are installation-wide (one identity, per-site standing),
  // so they carry no site field for reportRows to scope by; the
  // signup verification below matches on canonical ids only.
  const members = isRegisteredCollection(payload, 'members')
    ? ((
        await payload
          .find({
            collection: 'members' as never,
            where: between('createdAt'),
            pagination: false,
            limit: 0,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => ({ docs: [] as unknown[] }))
      ).docs as unknown as Row[])
    : []
  const events = await reportableAnalyticsRows(payload, siteId, raw)
  const verified: Row[] = []
  for (const row of events) {
    if (row.eventType === 'form_submit') {
      const source = String(object(row.properties).canonicalOutcomeId ?? '')
      if (!submissions.some((submission) => String(submission.id) === source)) continue
    }
    if (row.eventType === 'signup') {
      // ACQ-01F: a trusted signup outcome counts only when its
      // canonical member/subscriber record exists — the same rule
      // form submissions have always had.
      const outcomeId = String(object(row.properties).canonicalOutcomeId ?? '')
      const collection = String(object(row.properties).source ?? '')
      const pool =
        collection === 'members' ? members : collection === 'subscribers' ? subscribers : null
      if (!pool || !pool.some((record) => String(record.id) === outcomeId)) continue
    }
    verified.push(row)
  }
  const content = new Map<string, number>()
  for (const event of verified.filter((row) => row.eventType === 'page_view')) {
    const path = String(object(event.context).path ?? '/')
    content.set(path, (content.get(path) ?? 0) + 1)
  }
  return {
    sourceStatus: Object.fromEntries(
      [
        'analytics-events',
        'orders',
        'form-submissions',
        'subscribers',
        'discussion-posts',
        'discussions',
      ].map((collection) => [
        collection,
        isRegisteredCollection(payload, collection) ? 'available' : 'unavailable: module disabled',
      ]),
    ),
    ...summarizeOperatorEvents(verified, orders),
    events: verified,
    sourceFreshnessByCollection: Object.fromEntries(
      [
        ['analytics-events', verified],
        ['orders', orders],
        ['form-submissions', submissions],
        ['subscribers', subscribers],
        ['discussion-posts', posts],
        ['discussions', discussions],
      ].map(([collection, rows]) => {
        const records = rows as Row[]
        return [
          String(collection),
          {
            recordsInWindow: records.length,
            latestTimestamp:
              records
                .map((row) => String(row.receivedAt ?? row.createdAt ?? ''))
                .sort()
                .at(-1) ?? null,
          },
        ]
      }),
    ),
    domainMetrics: {
      acquisition: Object.fromEntries(
        [
          ...new Set(
            verified
              .filter((row) => row.eventType === 'page_view')
              .map((row) =>
                String(object(object(row.context).utm).utm_source ?? 'direct-or-unknown'),
              ),
          ),
        ].map((source) => [
          source,
          verified.filter(
            (row) =>
              row.eventType === 'page_view' &&
              String(object(object(row.context).utm).utm_source ?? 'direct-or-unknown') === source,
          ).length,
        ]),
      ),
      contentViews: [...content].map(([path, views]) => ({ path, views })),
      audience: { newSubscribers: subscribers.length, formSubmissions: submissions.length },
      community: { newPosts: posts.length, newDiscussions: discussions.length },
      commerce: { createdOrders: orders.length, paidOrders: orders.filter(paidOrder).length },
    },
    definitions: {
      window:
        'UTC instants, start inclusive and end exclusive; canonical outcomes by creation time.',
      unique:
        'Distinct current-consent site subject hashes, never people, email or member identities.',
      attribution:
        'Within selected window, same consent subject and earlier observed campaign landing; last non-direct credit, first-touch comparison. Labels are self-reported, not proof of an external dispatch or causation. One canonical outcome counts once.',
      finance:
        'Paid/fulfilling/fulfilled orders with receipt; gross presentment amountMinor by currency. No snapshot addition, FX, provider payout, fees or net claim; refunds excluded.',
      freshness: 'Latest eligible receivedAt in selected window; not a pipeline uptime guarantee.',
      uncertainty:
        'Unconsented, withdrawn, expired, blocked and unlinked traffic is unknown. No identity inference. Empty arrays mean no eligible records in this window.',
    },
  }
}
