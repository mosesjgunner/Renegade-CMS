/* eslint-disable @typescript-eslint/no-explicit-any -- Payload relationship normalization at the service boundary */
/**
 * SOI-13A.3/.4/.5/.6 — the assisted workbench services.
 *
 * Everything here operates on records the social system already owns:
 * outbound assisted work rides the existing manual-handoff queue
 * items (the executor parks them; `completeManualHandoff` remains the
 * ONLY writer of operator-reported external posts), inbound manual
 * work rides `social-work-items`, listening rides
 * `social-saved-queries`, and direct-api spend rides
 * `social-api-spend`. No second scheduler, inbox or receipt writer is
 * introduced.
 *
 * Evidence discipline (F12): assisted states and log entries are
 * operator-reported. Opening an intent, a share promise resolving, a
 * window closing — none of these are delivery. The only outbound
 * completion record is the one `completeManualHandoff` writes, with
 * `deliveryMethod: 'manual-handoff'` and `verification:
 * 'operator-reported'`.
 */
import type { Payload } from 'payload'
import { assertMediaIdsPublishable } from '../media/workflow'
import { socialHash } from './contracts'
import {
  buildXPostIntent,
  buildXSearchIntent,
  extractXPostUrl,
  normalizeXPostUrl,
  validatePublicDestination,
  type NormalizedXPostUrl,
} from './assisted-intents'
import { buildSharePackage, type SharePackage } from './assisted-share-package'
import {
  estimateXApiCost,
  resolveTransport,
  type AssistedAction,
  type TransportBudget,
  type TransportRoute,
  type XCostEstimate,
} from './assisted-transport'
import { completeManualHandoff } from './tasks'

const id = (value: any): string => String(value?.id ?? value ?? '')

// ---------------------------------------------------------------------------
// Assisted session state machine (pure)
// ---------------------------------------------------------------------------

export const ASSISTED_STATES = [
  'ready',
  'opened',
  'deferred',
  'reported-scheduled',
  'reported-published',
  'reported-canceled',
  'needs-review',
] as const
export type AssistedState = (typeof ASSISTED_STATES)[number]

const ASSISTED_TRANSITIONS: Readonly<Record<AssistedState, readonly AssistedState[]>> = {
  ready: ['opened', 'deferred', 'needs-review'],
  opened: [
    'reported-scheduled',
    'reported-published',
    'reported-canceled',
    'deferred',
    'needs-review',
  ],
  deferred: ['ready', 'opened', 'needs-review'],
  'reported-scheduled': ['reported-published', 'reported-canceled', 'needs-review'],
  'reported-published': [],
  'reported-canceled': [],
  'needs-review': ['ready', 'deferred', 'reported-canceled'],
}

export const canTransitionAssisted = (from: AssistedState, to: AssistedState): boolean =>
  ASSISTED_TRANSITIONS[from]?.includes(to) ?? false

export type AssistedLogEntry = {
  at: string
  actorId: string
  action: string
  detail?: Record<string, unknown>
}

export type AssistedSession = {
  transport: 'assisted'
  network: string
  state: AssistedState
  package: SharePackage | null
  intentUrl: string
  requestedScheduleFor: string | null
  reportedScheduleFor: string | null
  log: AssistedLogEntry[]
}

const appendLog = (
  session: AssistedSession,
  actorId: string,
  action: string,
  detail?: Record<string, unknown>,
): AssistedSession => ({
  ...session,
  log: [
    ...session.log,
    { at: new Date().toISOString(), actorId, action, ...(detail ? { detail } : {}) },
  ],
})

/** Dual-time display (13A.3): the requested slot in the item's own
 * timezone and in UTC. Formatting only — X's native scheduler owns
 * the actual remote time. */
export function formatDualTime(iso: string, timeZone: string): { local: string; utc: string } {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return { local: iso, utc: iso }
  const local = new Intl.DateTimeFormat('en-US', {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)
  const utc = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)
  return { local: `${local} (${timeZone})`, utc: `${utc} (UTC)` }
}

// ---------------------------------------------------------------------------
// 13A.3 — prepare + record assisted handoff on an existing queue item
// ---------------------------------------------------------------------------

async function loadHandoffContext(payload: Payload, queueItemId: string) {
  const queue: any = await payload.findByID({
    collection: 'social-queue-items',
    id: queueItemId,
    depth: 0,
    overrideAccess: true,
  })
  if (!queue) throw new Error('Social queue item not found.')
  const variant: any = await payload.findByID({
    collection: 'social-network-variants',
    id: id(queue.variant),
    depth: 0,
    overrideAccess: true,
  })
  const account: any = await payload.findByID({
    collection: 'social-accounts',
    id: id(queue.account),
    depth: 0,
    overrideAccess: true,
  })
  const draft: any = await payload.findByID({
    collection: 'social-drafts',
    id: id(variant.draft),
    depth: 0,
    overrideAccess: true,
  })
  return { queue, variant, account, draft }
}

/** Recheck the approval binding exactly as the executor does: the
 * live variant content must still hash to its approval, and the draft
 * must not have been withdrawn or cancelled after handoff. */
function assertApprovalCurrent(variant: any, draft: any) {
  const attachments = (variant.attachments ?? []).map((value: any) => ({
    mediaAssetId: id(value),
    role: 'image' as const,
  }))
  const hash = socialHash({
    network: variant.network,
    text: variant.text,
    linkUrl: variant.linkUrl,
    attachments,
  })
  if (!variant.approvalHash || hash !== variant.approvalHash)
    throw new Error('Approved content changed after handoff; re-review before any assisted action.')
  if (['cancelled', 'draft', 'review'].includes(draft.status))
    throw new Error(
      'The source draft was withdrawn or returned to review; assisted action refused.',
    )
}

export async function prepareAssistedHandoff(
  payload: Payload,
  input: { queueItemId: string; actorId: string },
): Promise<{ state: AssistedState; intentUrl: string; pkg: SharePackage | null }> {
  const { queue, variant, account, draft } = await loadHandoffContext(payload, input.queueItemId)
  if (queue.status !== 'manual-handoff')
    throw new Error('Only a manual-handoff item can be prepared for assisted delivery.')
  if (variant.network !== 'x')
    throw new Error('SOI-13A assisted preparation covers X in this pass.')
  if (id(draft.site) !== id(account.site))
    throw new Error('Queue account, site or approved content no longer matches its authorization.')
  assertApprovalCurrent(variant, draft)

  const attachmentIds = (variant.attachments ?? []).map((value: any) => id(value))
  await assertMediaIdsPublishable(payload, attachmentIds)
  const assets = []
  for (const mediaId of attachmentIds) {
    const asset: any = await payload.findByID({
      collection: 'media-assets',
      id: mediaId,
      depth: 0,
      overrideAccess: true,
    })
    if (id(asset.site) !== id(account.site)) throw new Error('Media belongs to another site.')
    assets.push({
      mediaId,
      mime: String(asset.mimeType ?? ''),
      filename: String(asset.originalFilename ?? asset.title ?? mediaId),
      ...(asset.altText ? { altText: String(asset.altText) } : {}),
      checksum: String(asset.checksum ?? ''),
      ...(asset.sizeBytes != null ? { sizeBytes: Number(asset.sizeBytes) } : {}),
    })
  }

  const destination = variant.linkUrl ?? draft.canonicalUrl ?? null
  let pkg: SharePackage | null = null
  if (destination) {
    const built = buildSharePackage({
      variantId: id(variant),
      approvedRevision: String(variant.approvalHash),
      text: String(variant.text ?? ''),
      destinationUrl: String(destination),
      assets,
    })
    if (!built.ok) throw new Error(`Share package refused: ${built.reasons.join(' ')}`)
    pkg = built.pkg
  } else if (assets.length) {
    throw new Error(
      'This variant carries media but no destination link; the assisted package requires the clickable destination (SOI-13A-M1). Add the link and reapprove.',
    )
  }

  const intent = buildXPostIntent({
    text: pkg ? pkg.caption || pkg.completeText : String(variant.text ?? ''),
    url: pkg?.destinationUrl ?? null,
  })
  if (!intent.ok) throw new Error(`Intent refused: ${intent.reason}`)

  const previous = (queue.assisted ?? null) as AssistedSession | null
  let session: AssistedSession = {
    transport: 'assisted',
    network: 'x',
    state: 'ready',
    package: pkg,
    intentUrl: intent.url,
    requestedScheduleFor: queue.scheduledFor ?? null,
    reportedScheduleFor: previous?.reportedScheduleFor ?? null,
    log: previous?.log ?? [],
  }
  session = appendLog(session, input.actorId, 'prepared', {
    weightedLength: pkg?.weightedLength,
    assetCount: assets.length,
    hasDestination: Boolean(pkg),
  })
  await payload.update({
    collection: 'social-queue-items',
    id: queue.id,
    data: { assisted: session },
    overrideAccess: true,
  })
  return { state: session.state, intentUrl: session.intentUrl, pkg }
}

export type AssistedRecordAction =
  | 'opened'
  | 'deferred'
  | 'reported-scheduled'
  | 'reported-published'
  | 'reported-canceled'
  | 'needs-review'

export async function recordAssistedAction(
  payload: Payload,
  input: {
    queueItemId: string
    actorId: string
    action: AssistedRecordAction
    remoteUrl?: string
    reportedScheduleFor?: string
    note?: string
    /** SOI-13A-U2/U07: optimistic concurrency — the queue row's
     * updatedAt as rendered when the operator began. A mismatch means
     * another tab/session recorded first; refuse rather than clobber. */
    expectedUpdatedAt?: string
  },
): Promise<{ state: AssistedState }> {
  const { queue, variant, account, draft } = await loadHandoffContext(payload, input.queueItemId)
  const session = (queue.assisted ?? null) as AssistedSession | null
  if (!session) throw new Error('Prepare the assisted handoff before recording actions.')
  if (
    input.expectedUpdatedAt &&
    queue.updatedAt &&
    String(queue.updatedAt) !== String(input.expectedUpdatedAt)
  )
    throw new Error(
      'This item changed in another tab or session. Reload before recording an outcome — the newer record was not overwritten.',
    )

  const target: AssistedState =
    input.action === 'opened'
      ? 'opened'
      : input.action === 'deferred'
        ? 'deferred'
        : input.action === 'reported-scheduled'
          ? 'reported-scheduled'
          : input.action === 'reported-published'
            ? 'reported-published'
            : input.action === 'reported-canceled'
              ? 'reported-canceled'
              : 'needs-review'
  if (!canTransitionAssisted(session.state, target))
    throw new Error(`Assisted work cannot move from ${session.state} to ${target}.`)

  // Rechecks at the time of action (13A.3): approval, withdrawal and
  // the link destination are all revalidated; a stale item is parked
  // in needs-review rather than silently proceeding.
  try {
    assertApprovalCurrent(variant, draft)
    if (session.package) {
      const destination = validatePublicDestination(session.package.destinationUrl)
      if (!destination.ok) throw new Error(`Destination no longer valid: ${destination.reason}`)
    }
  } catch (error) {
    const parked: AssistedSession = appendLog(
      { ...session, state: 'needs-review' },
      input.actorId,
      'needs-review',
      { reason: error instanceof Error ? error.message : String(error) },
    )
    await payload.update({
      collection: 'social-queue-items',
      id: queue.id,
      data: { assisted: parked },
      overrideAccess: true,
    })
    throw error
  }

  if (input.action === 'reported-published') {
    if (!input.remoteUrl) throw new Error('The live post URL is required to report publication.')
    const normalized: NormalizedXPostUrl | null = normalizeXPostUrl(input.remoteUrl)
    if (!normalized)
      throw new Error('The reported URL is not a canonical public X post URL; refused.')
    // The single writer of operator-reported completions: this writes
    // the external-posts row as manual-handoff / operator-reported and
    // settles the queue item exactly like a hand-posted completion.
    await completeManualHandoff(payload, {
      queueItemId: queue.id,
      remoteUrl: normalized.canonicalUrl,
      remoteId: normalized.postId,
      note: input.note,
    })
    const settled: AssistedSession = appendLog(
      { ...session, state: 'reported-published' },
      input.actorId,
      'reported-published',
      { remoteUrl: normalized.canonicalUrl, remoteId: normalized.postId },
    )
    await payload.update({
      collection: 'social-queue-items',
      id: queue.id,
      data: { assisted: settled },
      overrideAccess: true,
    })
    return { state: settled.state }
  }

  let next: AssistedSession = { ...session, state: target }
  if (input.action === 'reported-scheduled') {
    if (!input.reportedScheduleFor || Number.isNaN(Date.parse(input.reportedScheduleFor)))
      throw new Error('The operator-reported schedule time is required.')
    // F06: requested (Renegade) and reported (actual, in X) schedules
    // are distinct fields and are never merged.
    next = { ...next, reportedScheduleFor: new Date(input.reportedScheduleFor).toISOString() }
  }
  next = appendLog(next, input.actorId, input.action, {
    ...(input.note ? { note: input.note } : {}),
    ...(input.action === 'opened' ? { outcome: 'handoff_opened' } : {}),
  })
  await payload.update({
    collection: 'social-queue-items',
    id: queue.id,
    data: { assisted: next },
    overrideAccess: true,
  })
  return { state: next.state }
}

// ---------------------------------------------------------------------------
// 13A.4 — manual capture work items
// ---------------------------------------------------------------------------

export const workItemDedupeKey = (input: {
  siteId: string
  accountId?: string | null
  postId: string
  kind: string
  suffix?: string | null
}): string =>
  `capture:${input.siteId}:${input.accountId ?? 'unassigned'}:${input.postId}:${input.kind}${input.suffix ? `:${input.suffix}` : ''}`

const WORK_ITEM_TRANSITIONS: Readonly<Record<string, readonly string[]>> = {
  new: ['assigned', 'open', 'resolved'],
  assigned: ['open', 'pending', 'snoozed', 'resolved'],
  open: ['pending', 'snoozed', 'resolved', 'assigned'],
  pending: ['open', 'resolved'],
  snoozed: ['open', 'resolved'],
  resolved: ['open'],
}

export const canTransitionWorkItem = (from: string, to: string): boolean =>
  from === to || (WORK_ITEM_TRANSITIONS[from]?.includes(to) ?? false)

export async function captureWorkItem(
  payload: Payload,
  input: {
    siteId: string
    actorId: string
    /** Pasted URL or shared text containing one. */
    source: string
    accountId?: string | null
    kind?: 'captured-post' | 'reply-task'
    note?: string
    /** Deliberate separate task: operator-chosen suffix defeats the
     * dedupe key without overwriting the existing item. */
    dedupeSuffix?: string | null
  },
): Promise<{ created: boolean; item: any; normalized: NormalizedXPostUrl }> {
  const normalized = extractXPostUrl(input.source)
  if (!normalized)
    throw new Error(
      'Only a public X post URL (x.com/<handle>/status/<id>) can be captured. Nothing was fetched or imported.',
    )
  const kind = input.kind ?? 'captured-post'
  if (input.accountId) {
    const account: any = await payload.findByID({
      collection: 'social-accounts',
      id: input.accountId,
      depth: 0,
      overrideAccess: true,
    })
    if (!account || id(account.site) !== input.siteId)
      throw new Error('The intended account belongs to another site.')
  }
  const dedupeKey = workItemDedupeKey({
    siteId: input.siteId,
    accountId: input.accountId,
    postId: normalized.postId,
    kind,
    suffix: input.dedupeSuffix,
  })
  const existing = await payload.find({
    collection: 'social-work-items',
    where: { dedupeKey: { equals: dedupeKey } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs.length) return { created: false, item: existing.docs[0], normalized }
  const item = await payload.create({
    collection: 'social-work-items',
    data: {
      site: input.siteId,
      ...(input.accountId ? { account: input.accountId } : {}),
      kind,
      network: 'x',
      sourceUrl: normalized.canonicalUrl,
      remoteId: normalized.postId,
      ...(normalized.handle ? { intendedHandle: normalized.handle } : {}),
      status: 'new',
      priority: 'normal',
      ...(input.note ? { operatorNote: input.note } : {}),
      dedupeKey,
      provenance: 'manual-capture',
      evidenceLevel: 'operator-reported',
      capturedBy: input.actorId,
    },
    overrideAccess: true,
  })
  return { created: true, item, normalized }
}

export async function updateWorkItem(
  payload: Payload,
  input: {
    itemId: string
    actorId: string
    status?: string
    assigneeId?: string | null
    priority?: string
    snoozedUntil?: string | null
    replyDraft?: string
    operatorNote?: string
    campaignId?: string | null
  },
): Promise<any> {
  const item: any = await payload.findByID({
    collection: 'social-work-items',
    id: input.itemId,
    depth: 0,
    overrideAccess: true,
  })
  if (!item) throw new Error('Work item not found.')
  if (input.campaignId) {
    const campaign: any = await payload.findByID({
      collection: 'campaigns',
      id: input.campaignId,
      depth: 0,
      overrideAccess: true,
    })
    if (!campaign || id(campaign.site) !== id(item.site))
      throw new Error('The campaign belongs to another site.')
  }
  const data: Record<string, unknown> = {}
  if (input.status && input.status !== item.status) {
    if (!canTransitionWorkItem(String(item.status), input.status))
      throw new Error(`Work item cannot move from ${item.status} to ${input.status}.`)
    data.status = input.status
    if (input.status === 'resolved') data.resolvedAt = new Date().toISOString()
    if (input.status === 'open' && item.status === 'resolved') data.resolvedAt = null
  }
  if (input.assigneeId !== undefined) {
    data.assignee = input.assigneeId
    if (input.assigneeId && item.status === 'new' && !input.status) data.status = 'assigned'
  }
  if (input.priority) data.priority = input.priority
  if (input.snoozedUntil !== undefined) data.snoozedUntil = input.snoozedUntil
  if (input.replyDraft !== undefined) data.replyDraft = input.replyDraft
  if (input.operatorNote !== undefined) data.operatorNote = input.operatorNote
  if (input.campaignId !== undefined) data.campaign = input.campaignId
  return payload.update({
    collection: 'social-work-items',
    id: input.itemId,
    data,
    overrideAccess: true,
  })
}

// ---------------------------------------------------------------------------
// 13A.5 — saved searches (launchers only; nothing is fetched)
// ---------------------------------------------------------------------------

export async function createSavedQuery(
  payload: Payload,
  input: {
    siteId: string
    actorId: string
    label: string
    kind: 'mentions' | 'account-replies' | 'brand-phrase' | 'topic' | 'list' | 'profile'
    query: string
    accountId?: string | null
    cadence?: string
    operatorNotes?: string
  },
): Promise<any> {
  const probe = buildXSearchIntent({ query: input.query })
  if (!probe.ok) throw new Error(probe.reason)
  if (input.accountId) {
    const account: any = await payload.findByID({
      collection: 'social-accounts',
      id: input.accountId,
      depth: 0,
      overrideAccess: true,
    })
    if (!account || id(account.site) !== input.siteId)
      throw new Error('The account belongs to another site.')
  }
  return payload.create({
    collection: 'social-saved-queries',
    data: {
      site: input.siteId,
      ...(input.accountId ? { account: input.accountId } : {}),
      label: input.label,
      network: 'x',
      kind: input.kind,
      query: input.query.trim(),
      ...(input.cadence ? { cadence: input.cadence } : {}),
      ...(input.operatorNotes ? { operatorNotes: input.operatorNotes } : {}),
    },
    overrideAccess: true,
  })
}

/** Returns the launcher URL for an explicit operator click and stamps
 * the open. The search itself happens in X, in the operator's
 * browser; Renegade collects nothing from it (F10). */
export async function openSavedQuery(
  payload: Payload,
  input: { queryId: string; latest?: boolean },
): Promise<{ url: string }> {
  const saved: any = await payload.findByID({
    collection: 'social-saved-queries',
    id: input.queryId,
    depth: 0,
    overrideAccess: true,
  })
  if (!saved) throw new Error('Saved query not found.')
  const intent = buildXSearchIntent({ query: String(saved.query), latest: input.latest })
  if (!intent.ok) throw new Error(intent.reason)
  await payload.update({
    collection: 'social-saved-queries',
    id: input.queryId,
    data: { lastOpenedAt: new Date().toISOString() },
    overrideAccess: true,
  })
  return { url: intent.url }
}

// ---------------------------------------------------------------------------
// 13A.6 — direct-api spend ledger + routing surface
// ---------------------------------------------------------------------------

export async function monthSpentUsd(
  payload: Payload,
  accountId: string,
  now = new Date(),
): Promise<number> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
  const rows = await payload.find({
    collection: 'social-api-spend',
    where: {
      and: [
        { account: { equals: accountId } },
        { createdAt: { greater_than_equal: monthStart } },
        { status: { in: ['reserved', 'settled', 'unknown'] } },
      ],
    },
    pagination: false,
    limit: 0,
    depth: 0,
    overrideAccess: true,
  })
  return rows.docs.reduce(
    (sum: number, row: any) => sum + Number(row.actualUsd ?? row.estimatedUsd ?? 0),
    0,
  )
}

export async function reserveDirectSpend(
  payload: Payload,
  input: {
    siteId: string
    accountId: string
    intentKey: string
    actionCategory: 'post' | 'link-post' | 'read' | 'search' | 'other'
    estimate: XCostEstimate
  },
): Promise<{ created: boolean; row: any }> {
  const existing = await payload.find({
    collection: 'social-api-spend',
    where: { intentKey: { equals: input.intentKey } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs.length) return { created: false, row: existing.docs[0] }
  const row = await payload.create({
    collection: 'social-api-spend',
    data: {
      site: input.siteId,
      account: input.accountId,
      network: 'x',
      actionCategory: input.actionCategory,
      transport: 'direct-api',
      intentKey: input.intentKey,
      estimatedUsd: input.estimate.estimatedUsd,
      status: 'reserved',
      pricingAsOf: input.estimate.pricingAsOf,
      note: input.estimate.basis,
    },
    overrideAccess: true,
  })
  return { created: true, row }
}

export async function settleDirectSpend(
  payload: Payload,
  input: { intentKey: string; actualUsd?: number; status: 'settled' | 'unknown' | 'waived' },
): Promise<any> {
  const existing = await payload.find({
    collection: 'social-api-spend',
    where: { intentKey: { equals: input.intentKey } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const row = existing.docs[0]
  if (!row) throw new Error('No spend reservation exists for this intent key.')
  // social-api-spend is system-written (collection access denies
  // direct updates); settlement goes through the same overrideAccess
  // service path as every other social system record.
  return payload.update({
    collection: 'social-api-spend',
    id: row.id,
    data: {
      status: input.status,
      ...(input.actualUsd != null ? { actualUsd: input.actualUsd } : {}),
    },
    overrideAccess: true,
  })
}

/** The 13A.6 routing surface: assembles the account's transport
 * posture (preference, consent, budget, ledger sum) into a routing
 * decision with a cost preview. Assisted decisions are made without
 * resolving credentials — this function reads only the account row
 * and, for direct requests, the ledger. */
export async function routeForAccount(
  payload: Payload,
  input: {
    accountId: string
    action: AssistedAction
    override?: 'assisted' | 'direct-api' | 'managed-api'
    hasUrl?: boolean
    sourcePolicyBlocked?: boolean
    connectionEarnedLive?: boolean
  },
): Promise<TransportRoute> {
  const account: any = await payload.findByID({
    collection: 'social-accounts',
    id: input.accountId,
    depth: 0,
    overrideAccess: true,
  })
  if (!account) throw new Error('Social account not found.')
  const requested = input.override ?? account.deliveryTransport ?? 'assisted'
  const estimate =
    requested === 'direct-api' && input.action === 'publish'
      ? estimateXApiCost({ action: 'post', hasUrl: input.hasUrl })
      : requested === 'direct-api' && input.action === 'read-replies'
        ? estimateXApiCost({ action: 'read' })
        : null
  const spent = requested === 'direct-api' ? await monthSpentUsd(payload, input.accountId) : 0
  return resolveTransport({
    network: account.network,
    action: input.action,
    accountTransport: account.deliveryTransport ?? 'assisted',
    override: input.override,
    sourcePolicyBlocked: input.sourcePolicyBlocked,
    connectionEarnedLive: input.connectionEarnedLive,
    directConsent: Boolean(account.directConsentAt),
    budget: (account.transportBudget ?? null) as TransportBudget | null,
    monthSpentUsd: spent,
    estimate,
  })
}

// ---------------------------------------------------------------------------
// 13A.5 — first-party outcome summary (evidence-honest)
// ---------------------------------------------------------------------------

/**
 * Counts only what Renegade's own records prove, each under its own
 * evidence label. X impressions/reach are `null` (unavailable in
 * assisted mode) — never zero, never estimated. First-party
 * conversions (site visits, signups, activations) are evidenced by
 * the analytics module's trusted events and the ACQ campaign record,
 * not by anything in this module; they are reported by ACQ-01F's
 * surface, so this summary names them as a separate source instead of
 * re-counting them here.
 */
export async function assistedOutcomeSummary(
  payload: Payload,
  input: { accountIds: readonly string[] },
): Promise<{
  handoffOpened: number
  operatorReportedPublished: number
  reportedScheduled: number
  workItemsResolved: number
  xImpressions: null
  xReach: null
  firstPartyConversions: 'see-acq-attribution'
}> {
  if (!input.accountIds.length)
    return {
      handoffOpened: 0,
      operatorReportedPublished: 0,
      reportedScheduled: 0,
      workItemsResolved: 0,
      xImpressions: null,
      xReach: null,
      firstPartyConversions: 'see-acq-attribution',
    }
  const queues = await payload.find({
    collection: 'social-queue-items',
    where: { account: { in: [...input.accountIds] } },
    pagination: false,
    limit: 0,
    depth: 0,
    overrideAccess: true,
  })
  let handoffOpened = 0
  let reportedScheduled = 0
  for (const queue of queues.docs as any[]) {
    const session = queue.assisted as AssistedSession | null
    if (!session?.log) continue
    if (session.log.some((entry) => entry.action === 'opened')) handoffOpened++
    if (session.state === 'reported-scheduled') reportedScheduled++
  }
  const published = await payload.count({
    collection: 'external-posts',
    where: {
      and: [
        { account: { in: [...input.accountIds] } },
        { deliveryMethod: { equals: 'manual-handoff' } },
      ],
    },
    overrideAccess: true,
  })

  const resolved = await payload.count({
    collection: 'social-work-items',
    where: {
      and: [{ account: { in: [...input.accountIds] } }, { status: { equals: 'resolved' } }],
    },
    overrideAccess: true,
  })
  return {
    handoffOpened,
    operatorReportedPublished: published.totalDocs,
    reportedScheduled,
    workItemsResolved: resolved.totalDocs,
    xImpressions: null,
    xReach: null,
    firstPartyConversions: 'see-acq-attribution',
  }
}

// ---------------------------------------------------------------------------
// SOI-13A-U — QuickPublish: weekly workbench, slots, session, reminders
// ---------------------------------------------------------------------------

export type BucketItem = {
  id: string
  state: AssistedState | null
  requestedTime: string | null
  reportedScheduleFor: string | null
}

export type WeeklyBuckets = {
  today: string[]
  thisWeek: string[]
  overdue: string[]
  needsReview: string[]
  /** Reported-scheduled items whose reported time has arrived: due
   * for optional operator confirmation — never auto-published (U3). */
  dueForConfirmation: string[]
}

const TERMINAL_ASSISTED: readonly string[] = ['reported-published', 'reported-canceled']

/**
 * The four workbench views (U2). Pure classification over durable
 * queue state — the cursor and buckets are derived, never a second
 * store. A reported-scheduled item whose reported time has passed is
 * due for confirmation and surfaces in Needs Review; time alone never
 * publishes anything (U06).
 */
export function weeklyBuckets(
  items: readonly BucketItem[],
  input: { now: Date; todayStart: Date; weekEnd: Date },
): WeeklyBuckets {
  const out: WeeklyBuckets = {
    today: [],
    thisWeek: [],
    overdue: [],
    needsReview: [],
    dueForConfirmation: [],
  }
  for (const item of items) {
    const state = item.state ?? 'ready'
    if (state === 'needs-review') out.needsReview.push(item.id)
    if (
      state === 'reported-scheduled' &&
      item.reportedScheduleFor &&
      Date.parse(item.reportedScheduleFor) <= input.now.getTime()
    ) {
      out.dueForConfirmation.push(item.id)
      out.needsReview.push(item.id)
      continue
    }
    if (TERMINAL_ASSISTED.includes(state)) continue
    const when = item.requestedTime ? Date.parse(item.requestedTime) : NaN
    if (Number.isNaN(when)) {
      out.today.push(item.id)
      continue
    }
    if (when < input.todayStart.getTime()) out.overdue.push(item.id)
    else if (when < input.todayStart.getTime() + 86_400_000) out.today.push(item.id)
    else if (when <= input.weekEnd.getTime()) out.thisWeek.push(item.id)
  }
  return out
}

/**
 * Guided-session cursor (U2): the actionable order is derived from
 * durable state (ready, then deferred, by requested time), so a
 * refresh or a second device derives the same cursor. Opened items
 * are mid-handoff and are worked from their card, not the cursor.
 */
export function sessionCursor(items: readonly BucketItem[]): {
  actionableIds: string[]
  currentId: string | null
  total: number
} {
  const rank = (state: AssistedState | null): number =>
    state === 'ready' || state === null ? 0 : state === 'deferred' ? 1 : 99
  const actionable = items
    .filter((item) => rank(item.state) < 99)
    .sort((a, b) => {
      const byRank = rank(a.state) - rank(b.state)
      if (byRank !== 0) return byRank
      const at = a.requestedTime ? Date.parse(a.requestedTime) : 0
      const bt = b.requestedTime ? Date.parse(b.requestedTime) : 0
      return at - bt
    })
    .map((item) => item.id)
  return { actionableIds: actionable, currentId: actionable[0] ?? null, total: actionable.length }
}

// --- Zoned local time resolution (DST-explicit, U2) ------------------------

export type ZonedResolution = 'exact' | 'gap-shifted' | 'ambiguous-first'

const zoneParts = (
  timeZone: string,
  instant: Date,
): { year: number; month: number; day: number; hour: number; minute: number } => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? '0')
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
  }
}

const wallAsUtcMs = (w: {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}): number => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute)

const zoneOffsetMs = (timeZone: string, instant: Date): number =>
  wallAsUtcMs(zoneParts(timeZone, instant)) - Math.floor(instant.getTime() / 60_000) * 60_000

/**
 * Resolve a local wall time in an IANA zone to an absolute instant,
 * naming what DST did to it: a spring-forward gap shifts forward to
 * the first valid instant; a fall-back ambiguity resolves to the
 * FIRST occurrence and says so. Nothing is silently approximated.
 */
export function resolveZonedLocalTime(input: { date: string; time: string; timeZone: string }): {
  instant: Date
  resolution: ZonedResolution
  wallTime: string
} {
  const [year, month, day] = input.date.split('-').map(Number)
  const [hour, minute] = input.time.split(':').map(Number)
  const wall = { year, month, day, hour, minute }
  const wallMs = wallAsUtcMs(wall)
  const offset1 = zoneOffsetMs(input.timeZone, new Date(wallMs))
  let instant = new Date(wallMs - offset1)
  const offset2 = zoneOffsetMs(input.timeZone, instant)
  if (offset2 !== offset1) instant = new Date(wallMs - offset2)
  const back = zoneParts(input.timeZone, instant)
  if (wallAsUtcMs(back) === wallMs) {
    // Exact — but check for a later twin (fall-back ambiguity): when
    // the same wall time occurs again after the clocks go back, this
    // instant is the FIRST occurrence and the result says so.
    const later = new Date(instant.getTime() + 3_600_000)
    if (wallAsUtcMs(zoneParts(input.timeZone, later)) === wallMs)
      return { instant, resolution: 'ambiguous-first', wallTime: input.time }
    return { instant, resolution: 'exact', wallTime: input.time }
  }
  // Gap: the wall time never occurred. Shift forward past the gap.
  const shifted = new Date(instant.getTime() + Math.abs(offset2 - offset1))
  const shiftedParts = zoneParts(input.timeZone, shifted)
  const wallTime = `${String(shiftedParts.hour).padStart(2, '0')}:${String(shiftedParts.minute).padStart(2, '0')}`
  return { instant: shifted, resolution: 'gap-shifted', wallTime }
}

// --- Weekly slot presets + bulk local assignment (U2) ----------------------

export type WeeklySlotPreset = {
  id: string
  label: string
  /** ISO weekdays (1 = Monday) with local times. */
  slots: readonly { weekday: number; time: string }[]
}

export const WEEKLY_SLOT_PRESETS: readonly WeeklySlotPreset[] = [
  {
    id: 'mwf-1000',
    label: 'Mon / Wed / Fri · 10:00',
    slots: [
      { weekday: 1, time: '10:00' },
      { weekday: 3, time: '10:00' },
      { weekday: 5, time: '10:00' },
    ],
  },
  {
    id: 'tuth-0900',
    label: 'Tue / Thu · 09:00',
    slots: [
      { weekday: 2, time: '09:00' },
      { weekday: 4, time: '09:00' },
    ],
  },
  {
    id: 'weekday-1200',
    label: 'Weekdays · 12:00',
    slots: [
      { weekday: 1, time: '12:00' },
      { weekday: 2, time: '12:00' },
      { weekday: 3, time: '12:00' },
      { weekday: 4, time: '12:00' },
      { weekday: 5, time: '12:00' },
    ],
  },
]

export type SlotAssignment = {
  queueItemId: string
  date: string
  time: string
  timeZone: string
  instant: string
  resolution: ZonedResolution
}

/**
 * Preview a bulk slot assignment (pure): items take preset slots in
 * order starting the week of `weekStart` (a Monday, YYYY-MM-DD),
 * rolling into the next week when slots run out. These are LOCAL
 * target times — never provider-confirmed schedule claims (U2).
 */
export function previewWeeklySlotAssignment(input: {
  queueItemIds: readonly string[]
  preset: WeeklySlotPreset
  weekStart: string
  timeZone: string
}): SlotAssignment[] {
  const [y, m, d] = input.weekStart.split('-').map(Number)
  const monday = Date.UTC(y, m - 1, d)
  return input.queueItemIds.map((queueItemId, index) => {
    const slot = input.preset.slots[index % input.preset.slots.length]
    const weekOffset = Math.floor(index / input.preset.slots.length) * 7
    const dayMs = monday + (slot.weekday - 1 + weekOffset) * 86_400_000
    const date = new Date(dayMs).toISOString().slice(0, 10)
    const resolved = resolveZonedLocalTime({ date, time: slot.time, timeZone: input.timeZone })
    return {
      queueItemId,
      date,
      time: slot.time,
      timeZone: input.timeZone,
      instant: resolved.instant.toISOString(),
      resolution: resolved.resolution,
    }
  })
}

/**
 * Save a previewed assignment. Only unsent local items are retimed
 * (no session yet, or ready/deferred); handed-off, in-flight and
 * terminal items are refused per-item and reported, never silently
 * moved (U07).
 */
export async function assignWeeklySlots(
  payload: Payload,
  input: { siteId: string; assignments: readonly SlotAssignment[] },
): Promise<{ updated: string[]; refused: { queueItemId: string; reason: string }[] }> {
  const updated: string[] = []
  const refused: { queueItemId: string; reason: string }[] = []
  for (const assignment of input.assignments) {
    const queue = await payload
      .findByID({
        collection: 'social-queue-items',
        id: assignment.queueItemId,
        depth: 0,
        overrideAccess: true,
      })
      .catch(() => null)
    const account = queue
      ? await payload
          .findByID({
            collection: 'social-accounts',
            id: id((queue as any).account),
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)
      : null
    if (!queue || !account || id((account as any).site) !== input.siteId) {
      refused.push({ queueItemId: assignment.queueItemId, reason: 'Item not found on this site.' })
      continue
    }
    const session = ((queue as any).assisted ?? null) as AssistedSession | null
    const state = session?.state ?? 'ready'
    if (!['ready', 'deferred'].includes(state)) {
      refused.push({
        queueItemId: assignment.queueItemId,
        reason: `Item is ${state}; only unsent local items can be retimed.`,
      })
      continue
    }
    await payload.update({
      collection: 'social-queue-items',
      id: assignment.queueItemId,
      data: { scheduledFor: assignment.instant },
      overrideAccess: true,
    })
    updated.push(assignment.queueItemId)
  }
  return { updated, refused }
}

// --- Transport change preview (U1) ------------------------------------------

export type TransportChangePreview = {
  unsent: number
  inFlightOrUnknown: number
  externallyScheduled: number
  terminal: number
  /** True when confirmation is required before the change applies. */
  requiresConfirmation: boolean
  note: string
}

const previewFromSessions = (states: readonly (AssistedState | null)[]): TransportChangePreview => {
  let unsent = 0
  let inFlightOrUnknown = 0
  let externallyScheduled = 0
  let terminal = 0
  for (const state of states) {
    if (state === null || state === 'ready' || state === 'deferred') unsent++
    else if (state === 'opened' || state === 'needs-review') inFlightOrUnknown++
    else if (state === 'reported-scheduled') externallyScheduled++
    else terminal++
  }
  const requiresConfirmation = inFlightOrUnknown + externallyScheduled > 0
  return {
    unsent,
    inFlightOrUnknown,
    externallyScheduled,
    terminal,
    requiresConfirmation,
    note: requiresConfirmation
      ? 'In-flight/unknown and already-scheduled-in-X items keep their recorded path; the change applies to future dispatch only and needs explicit confirmation.'
      : 'The change applies to future dispatch; no in-flight or externally scheduled items are affected.',
  }
}

export async function previewTransportChange(
  payload: Payload,
  input: { accountId: string },
): Promise<TransportChangePreview> {
  const queues = await payload.find({
    collection: 'social-queue-items',
    where: { account: { equals: input.accountId } },
    pagination: false,
    limit: 0,
    depth: 0,
    overrideAccess: true,
  })
  return previewFromSessions(
    (queues.docs as any[]).map((doc) => (doc.assisted?.state ?? null) as AssistedState | null),
  )
}

// --- Reminders (U4): deterministic planner over existing state ---------------

export type AssistedReminder = {
  /** Deterministic idempotency key — a worker restart or a second
   * planner run produces the same key, never a duplicate send. */
  key: string
  queueItemId: string
  kind: 'prep' | 'due' | 'verify'
  fireAt: string
  timeZone: string
}

/**
 * Plan reminders from durable queue state (U4). Pure and
 * deterministic: consent is the caller's gate (opt-in only), terminal
 * and already-reported items are suppressed, quiet hours shift a
 * fire time to the end of the quiet window, and every key is stable
 * across restarts. Delivery rides the existing notification/digest
 * infrastructure; this planner introduces no new sender or store.
 */
export function planAssistedReminders(
  items: readonly BucketItem[],
  input: {
    now: Date
    timeZone: string
    optIn: boolean
    quietHours?: { start: string; end: string }
  },
): AssistedReminder[] {
  if (!input.optIn) return []
  const quiet = input.quietHours ?? { start: '22:00', end: '07:00' }
  const inQuiet = (date: Date): boolean => {
    const parts = zoneParts(input.timeZone, date)
    const minutes = parts.hour * 60 + parts.minute
    const [sh, sm] = quiet.start.split(':').map(Number)
    const [eh, em] = quiet.end.split(':').map(Number)
    const start = sh * 60 + sm
    const end = eh * 60 + em
    return start > end ? minutes >= start || minutes < end : minutes >= start && minutes < end
  }
  const shiftOutOfQuiet = (date: Date): Date => {
    if (!inQuiet(date)) return date
    const parts = zoneParts(input.timeZone, date)
    const dateStr = `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
    const endToday = resolveZonedLocalTime({
      date: dateStr,
      time: quiet.end,
      timeZone: input.timeZone,
    })
    if (endToday.instant.getTime() > date.getTime()) return endToday.instant
    const next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day) + 86_400_000)
    const nextStr = next.toISOString().slice(0, 10)
    return resolveZonedLocalTime({ date: nextStr, time: quiet.end, timeZone: input.timeZone })
      .instant
  }
  const out: AssistedReminder[] = []
  for (const item of items) {
    const state = item.state ?? 'ready'
    if (TERMINAL_ASSISTED.includes(state)) continue
    if (item.requestedTime) {
      const requested = new Date(item.requestedTime)
      if (requested.getTime() > input.now.getTime()) {
        const prepAt = shiftOutOfQuiet(new Date(requested.getTime() - 86_400_000))
        if (prepAt.getTime() > input.now.getTime())
          out.push({
            key: `assisted-reminder:${item.id}:prep:${item.requestedTime}`,
            queueItemId: item.id,
            kind: 'prep',
            fireAt: prepAt.toISOString(),
            timeZone: input.timeZone,
          })
        out.push({
          key: `assisted-reminder:${item.id}:due:${item.requestedTime}`,
          queueItemId: item.id,
          kind: 'due',
          fireAt: shiftOutOfQuiet(requested).toISOString(),
          timeZone: input.timeZone,
        })
      }
    }
    if (state === 'needs-review' || state === 'opened')
      out.push({
        key: `assisted-reminder:${item.id}:verify:${item.requestedTime ?? 'unscheduled'}`,
        queueItemId: item.id,
        kind: 'verify',
        fireAt: shiftOutOfQuiet(input.now).toISOString(),
        timeZone: input.timeZone,
      })
  }
  return out.sort((a, b) => a.fireAt.localeCompare(b.fireAt))
}

// --- Session summary: illustrative fees avoided (U5) --------------------------

/**
 * What the same posts WOULD have cost on direct-api at current
 * pricing — illustrative only, labeled as such wherever displayed;
 * never a verified saving, an invoice or a billing claim (U2 step 5).
 */
export function assistedFeesAvoided(input: { posts: readonly { hasUrl: boolean }[] }): {
  microUsd: number
  label: string
} {
  let microUsd = 0
  for (const post of input.posts)
    microUsd += estimateXApiCost({ action: 'post', hasUrl: post.hasUrl }).estimatedMicroUsd
  return {
    microUsd,
    label: 'Illustrative estimate at current X pay-per-use pricing — not a verified saving.',
  }
}

// --- Batch export manifest (U2) -----------------------------------------------

export type BatchExportEntry = {
  queueItemId: string
  intendedHandle: string | null
  requestedTime: string | null
  timeZone: string
  pkg: SharePackage
}

/**
 * The local batch-export manifest: numbered caption/alt files and
 * media entries with checksums, intended local time/zone/account and
 * the package revision evidence. Contains no secrets — packages
 * already refuse credential-shaped destinations at build time (M03).
 */
export function buildBatchExportManifest(entries: readonly BatchExportEntry[]): {
  version: 1
  kind: 'soi-13a-assisted-batch'
  items: {
    n: number
    queueItemId: string
    intendedHandle: string | null
    intendedLocalTime: string | null
    timeZone: string
    captionFile: string
    caption: string
    destinationUrl: string | null
    media: {
      file: string
      filename: string
      mimeType: string
      checksum: string | null
      altText: string
    }[]
  }[]
} {
  return {
    version: 1,
    kind: 'soi-13a-assisted-batch',
    items: entries.map((entry, index) => {
      const n = index + 1
      const stem = String(n).padStart(2, '0')
      return {
        n,
        queueItemId: entry.queueItemId,
        intendedHandle: entry.intendedHandle,
        intendedLocalTime: entry.requestedTime,
        timeZone: entry.timeZone,
        captionFile: `${stem}-caption.txt`,
        caption: entry.pkg.completeText,
        destinationUrl: entry.pkg.destinationUrl,
        media: entry.pkg.assets.map((asset) => ({
          file: `${stem}-${asset.filename}`,
          filename: asset.filename,
          mimeType: asset.mime,
          checksum: asset.checksum,
          altText: asset.altText ?? '',
        })),
      }
    }),
  }
}
