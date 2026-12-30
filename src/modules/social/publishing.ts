import { queueJobGuarded } from '../operations/job-admission'
/* eslint-disable @typescript-eslint/no-explicit-any -- Payload documents are runtime-shaped at this boundary. */
/**
 * SOI-06 — publishing parity services (charter A20–A22; pre-clear
 * adopted as written 2026-12-21).
 *
 * Everything here is gap-filling around the existing scheduler —
 * the drafts route (create/review/approve/schedule), the
 * social-publish executor in tasks.ts and the RC3-16 pause/resume
 * primitives stay the single pipeline. This module adds only what
 * the audit found missing:
 *
 * - Bulk CSV import: a small RFC-4180 parser, deterministic
 *   per-row idempotency keys, and an apply path that creates the
 *   same draft → variant → queue-item shape the drafts route
 *   creates (approval at confirm time, by the confirming
 *   operator, hash-bound like every other approval).
 * - Collision warnings: two items for one account at (nearly)
 *   the same instant are flagged before queueing — a warning,
 *   never a silent reroute or a hard block the operator did not
 *   ask for.
 * - Calendar projection helpers: local-day grouping in each
 *   item's own timezone with DST-correct Intl math. Timezones are
 *   shown, never guessed.
 * - Queue slots: an account's weekly posting slots resolve to
 *   the next free instant, DST-correctly.
 * - Evergreen end conditions: a series ends at its stop date or
 *   max occurrence count; the spawn decision is pure and tested.
 * - Emergency pause/resume by scope (site, account, campaign,
 *   series): one action holds every pending item in the scope;
 *   items are held in place, never rerouted.
 * - Approval binding: an approval snapshots its target account
 *   and placement; scheduling refuses a variant whose live
 *   target/visibility no longer matches its approval.
 */
import { createHash } from 'node:crypto'

import type { Payload } from 'payload'

import { socialHash, type SocialNetwork } from './contracts'
import { youtubeApprovedSettings } from './adapters/youtube'
import { localParts, localTimeToUtcMs } from './inbox-sla'

const id = (value: any): string => String(value?.id ?? value ?? '')

// ---------------------------------------------------------------------------
// Timezone helpers — the DST-correct Intl primitives live in
// inbox-sla.ts (SOI-05); publishing reuses them verbatim so the
// calendar, the slots and the SLA clocks all agree on what a
// wall-clock time means across a DST transition.
// ---------------------------------------------------------------------------

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

/** The UTC instant for a wall-clock time in `timeZone`. */
export function zonedTimeToUtc(
  wall: { year: number; month: number; day: number; hour: number; minute: number },
  timeZone: string,
): Date {
  return new Date(
    localTimeToUtcMs(timeZone, wall.year, wall.month, wall.day, wall.hour, wall.minute),
  )
}

/** 'YYYY-MM-DD' calendar date of `iso` in `timeZone`. */
export function localDateKey(iso: string, timeZone: string): string {
  const parts = localParts(timeZone, Date.parse(iso))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`
}

/** 'HH:MM' wall time of `iso` in `timeZone`. */
export function localTimeLabel(iso: string, timeZone: string): string {
  const parts = localParts(timeZone, Date.parse(iso))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(parts.hour)}:${pad(parts.minute)}`
}

/** Weekday (0 = Sunday) of `iso` in `timeZone`. */
export function localWeekday(iso: string, timeZone: string): number {
  return localParts(timeZone, Date.parse(iso)).weekday
}

// ---------------------------------------------------------------------------
// Schedule collisions (A21)
// ---------------------------------------------------------------------------

export interface SchedulableItem {
  id: string
  accountId: string
  scheduledFor: string
}

/**
 * Items for the same account scheduled within the same minute
 * collide. Returns a map from item id to a plain-language warning
 * naming the other item. Warnings only — the operator decides.
 */
export function detectScheduleCollisions(items: SchedulableItem[]): Map<string, string[]> {
  const warnings = new Map<string, string[]>()
  const byAccount = new Map<string, SchedulableItem[]>()
  for (const item of items) {
    const list = byAccount.get(item.accountId) ?? []
    list.push(item)
    byAccount.set(item.accountId, list)
  }
  for (const list of byAccount.values()) {
    const sorted = [...list].sort((a, b) => Date.parse(a.scheduledFor) - Date.parse(b.scheduledFor))
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const delta = Date.parse(sorted[j].scheduledFor) - Date.parse(sorted[i].scheduledFor)
        if (delta >= 60_000) break
        const note = (self: SchedulableItem, other: SchedulableItem) =>
          `Same account also has item ${other.id} scheduled at ${other.scheduledFor} — within a minute of this one.`
        warnings.set(sorted[i].id, [
          ...(warnings.get(sorted[i].id) ?? []),
          note(sorted[i], sorted[j]),
        ])
        warnings.set(sorted[j].id, [
          ...(warnings.get(sorted[j].id) ?? []),
          note(sorted[j], sorted[i]),
        ])
      }
    }
  }
  return warnings
}

// ---------------------------------------------------------------------------
// Queue slots (A20/A21)
// ---------------------------------------------------------------------------

export interface QueueSlot {
  weekday: number
  time: string
}

export interface QueueSlotConfig {
  timeZone: string
  slots: QueueSlot[]
}

/** Validate an account's stored `queueSlots` json; null when unusable. */
export function parseQueueSlotConfig(raw: unknown): QueueSlotConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as { timeZone?: unknown; slots?: unknown }
  if (typeof value.timeZone !== 'string' || !isValidTimeZone(value.timeZone)) return null
  if (!Array.isArray(value.slots) || !value.slots.length) return null
  const slots: QueueSlot[] = []
  for (const slot of value.slots as any[]) {
    if (
      !slot ||
      typeof slot.weekday !== 'number' ||
      slot.weekday < 0 ||
      slot.weekday > 6 ||
      typeof slot.time !== 'string' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(slot.time)
    ) {
      return null
    }
    slots.push({ weekday: Math.floor(slot.weekday), time: slot.time })
  }
  return { timeZone: value.timeZone, slots }
}

/**
 * The next slot instant strictly after `afterIso` that is not
 * already taken (same account, same minute). Scans at most a
 * year of days; null when the config yields nothing.
 */
export function nextQueueSlot(
  config: QueueSlotConfig,
  afterIso: string,
  takenIso: string[],
): string | null {
  const takenMinutes = new Set(takenIso.map((iso) => Math.floor(Date.parse(iso) / 60_000)))
  const afterMs = Date.parse(afterIso)
  // Walk local days in the config timezone starting from the local
  // date of `after`.
  const startKey = localDateKey(afterIso, config.timeZone)
  const [y, m, d] = startKey.split('-').map(Number)
  for (let dayOffset = 0; dayOffset < 370; dayOffset++) {
    const day = new Date(Date.UTC(y, m - 1, d + dayOffset))
    const weekday = day.getUTCDay()
    const todays = config.slots
      .filter((slot) => slot.weekday === weekday)
      .sort((a, b) => a.time.localeCompare(b.time))
    for (const slot of todays) {
      const [hour, minute] = slot.time.split(':').map(Number)
      const instant = zonedTimeToUtc(
        {
          year: day.getUTCFullYear(),
          month: day.getUTCMonth() + 1,
          day: day.getUTCDate(),
          hour,
          minute,
        },
        config.timeZone,
      )
      if (instant.getTime() <= afterMs) continue
      if (takenMinutes.has(Math.floor(instant.getTime() / 60_000))) continue
      return instant.toISOString()
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Evergreen end conditions (adopted pre-clear §4)
// ---------------------------------------------------------------------------

export interface EvergreenSpawnDecision {
  spawn: boolean
  reason?: 'stop-date' | 'max-occurrences'
  nextScheduledFor?: string
}

/**
 * Whether a published recurring slot spawns its next occurrence.
 * The next slot is anchored to the current slot's scheduled time
 * (cadence never drifts with publish latency — the RC3-16 rule),
 * and the series ends when the next occurrence would pass the
 * stop date or exceed the max occurrence count.
 */
export function evergreenSpawnDecision(queue: {
  scheduledFor: string
  recurrenceIntervalDays?: number | null
  recurrenceOccurrence?: number | null
  recurrenceStopAt?: string | null
  recurrenceMaxOccurrences?: number | null
}): EvergreenSpawnDecision {
  const interval = Number(queue.recurrenceIntervalDays ?? 0)
  if (!interval || interval <= 0) return { spawn: false }
  const nextScheduledFor = new Date(
    Date.parse(queue.scheduledFor) + interval * 86_400_000,
  ).toISOString()
  const nextOccurrence = Number(queue.recurrenceOccurrence ?? 1) + 1
  const max = Number(queue.recurrenceMaxOccurrences ?? 0)
  if (max > 0 && nextOccurrence > max) return { spawn: false, reason: 'max-occurrences' }
  if (queue.recurrenceStopAt && Date.parse(nextScheduledFor) > Date.parse(queue.recurrenceStopAt)) {
    return { spawn: false, reason: 'stop-date' }
  }
  return { spawn: true, nextScheduledFor }
}

// ---------------------------------------------------------------------------
// Bulk CSV (A20)
// ---------------------------------------------------------------------------

/**
 * Minimal RFC-4180 parser: quoted fields, embedded commas,
 * quotes escaped as "", CRLF or LF rows, optional BOM. Returns
 * rows of raw string cells; blank trailing lines are dropped.
 */
export function parseSocialCsv(csv: string): string[][] {
  const text = csv.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let fieldStarted = false
  const pushField = () => {
    row.push(field)
    field = ''
    fieldStarted = false
  }
  const pushRow = () => {
    pushField()
    rows.push(row)
    row = []
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"' && !fieldStarted) {
      inQuotes = true
      fieldStarted = true
      continue
    }
    if (ch === ',') {
      pushField()
      continue
    }
    if (ch === '\r') continue
    if (ch === '\n') {
      pushRow()
      continue
    }
    field += ch
    fieldStarted = true
  }
  if (fieldStarted || field.length || row.length) pushRow()
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ''))
}

export interface BulkImportRow {
  rowNumber: number
  accountRef: string
  scheduledFor: string
  timeZone: string
  text: string
  linkUrl?: string
  sourceContentId?: string
}

export const BULK_CSV_COLUMNS = [
  'account',
  'scheduled_for',
  'timezone',
  'text',
  'link_url',
  'source_content_id',
] as const

/**
 * Map parsed CSV rows to import rows using the header row.
 * Structural problems (missing header columns, wrong cell
 * counts) come back as file-level errors; per-cell problems are
 * the validator's job so one bad row never hides another.
 */
export function bulkRowsFromCsv(csv: string): {
  rows: BulkImportRow[]
  errors: string[]
} {
  const parsed = parseSocialCsv(csv)
  if (!parsed.length) return { rows: [], errors: ['The file is empty.'] }
  const header = parsed[0].map((cell) => cell.trim().toLowerCase())
  const errors: string[] = []
  for (const required of ['account', 'scheduled_for', 'text']) {
    if (!header.includes(required)) errors.push(`Missing required column: ${required}.`)
  }
  if (errors.length) return { rows: [], errors }
  const indexOf = (name: string) => header.indexOf(name)
  const rows: BulkImportRow[] = []
  parsed.slice(1).forEach((cells, i) => {
    const get = (name: string) => {
      const idx = indexOf(name)
      return idx >= 0 ? String(cells[idx] ?? '').trim() : ''
    }
    rows.push({
      rowNumber: i + 2,
      accountRef: get('account'),
      scheduledFor: get('scheduled_for'),
      timeZone: get('timezone') || 'UTC',
      text: get('text'),
      linkUrl: get('link_url') || undefined,
      sourceContentId: get('source_content_id') || undefined,
    })
  })
  return { rows, errors }
}

/** Deterministic identity for one import file: same file, same key. */
export function bulkBatchKey(csv: string): string {
  return `sha256:${createHash('sha256').update(csv).digest('hex')}`
}

/** The variant idempotency key for one row of one file. */
export function bulkVariantKey(batchKey: string, row: BulkImportRow): string {
  return `bulk:${batchKey.replace('sha256:', '')}:${row.rowNumber}:${row.accountRef}`
}

// ---------------------------------------------------------------------------
// Approval binding (adopted pre-clear §5)
// ---------------------------------------------------------------------------

/**
 * True when the variant's live target (account) and visibility
 * (placement) still match the snapshot its approval was granted
 * for. Variants approved before SOI-06 carry no snapshot; for
 * them the structural checks that already exist (queue/variant
 * account equality at dispatch) remain the binding, and the
 * snapshot starts with their next approval.
 */
export function approvalBindingCurrent(variant: any): boolean {
  if (!variant?.approvalHash) return false
  if (!variant.approvedAccountId) return true
  if (String(variant.approvedAccountId) !== id(variant.account)) return false
  const placement = variant.placement ?? null
  const approvedPlacement = variant.approvedPlacement ?? null
  return placement === approvedPlacement
}

// ---------------------------------------------------------------------------
// Store services (Payload-shaped, overrideAccess — callers gate)
// ---------------------------------------------------------------------------

export interface QueueScope {
  siteId: string
  kind: 'site' | 'account' | 'campaign' | 'series'
  accountId?: string
  campaignId?: string
  seriesKey?: string
}

async function queueItemsInScope(payload: Payload, scope: QueueScope): Promise<any[]> {
  if (scope.kind === 'series') {
    const found = await payload.find({
      collection: 'social-queue-items' as never,
      where: { recurrenceSeriesKey: { equals: scope.seriesKey ?? '' } },
      limit: 500,
      depth: 0,
      overrideAccess: true,
    } as never)
    return (found as any).docs as any[]
  }
  let variantIds: string[] | null = null
  if (scope.kind === 'campaign') {
    const drafts = await payload.find({
      collection: 'social-drafts' as never,
      where: {
        and: [{ site: { equals: scope.siteId } }, { campaign: { equals: scope.campaignId ?? '' } }],
      },
      limit: 500,
      depth: 0,
      overrideAccess: true,
    } as never)
    const draftIds = ((drafts as any).docs as any[]).map((draft) => String(draft.id))
    if (!draftIds.length) return []
    const variants = await payload.find({
      collection: 'social-network-variants' as never,
      where: { draft: { in: draftIds } },
      limit: 500,
      depth: 0,
      overrideAccess: true,
    } as never)
    variantIds = ((variants as any).docs as any[]).map((variant) => String(variant.id))
  }
  let accountIds: string[] | null = null
  if (scope.kind === 'account') {
    accountIds = scope.accountId ? [scope.accountId] : []
  } else {
    const accounts = await payload.find({
      collection: 'social-accounts' as never,
      where: { site: { equals: scope.siteId } },
      limit: 500,
      depth: 0,
      overrideAccess: true,
    } as never)
    accountIds = ((accounts as any).docs as any[]).map((account) => String(account.id))
  }
  if (!accountIds?.length) return []
  const where: any = { account: { in: accountIds } }
  if (variantIds) where.variant = { in: variantIds }
  const found = await payload.find({
    collection: 'social-queue-items' as never,
    where,
    limit: 500,
    depth: 0,
    overrideAccess: true,
  } as never)
  return (found as any).docs as any[]
}

/**
 * Emergency pause: hold every pending (scheduled/queued) item in
 * the scope in one action. Items stay exactly where they are —
 * held, never rerouted — and the executor skips paused items
 * even if a previously queued dispatch job fires late (RC3-16).
 */
export async function pauseSocialQueueScope(
  payload: Payload,
  scope: QueueScope,
): Promise<{ paused: number; itemIds: string[] }> {
  const items = await queueItemsInScope(payload, scope)
  const itemIds: string[] = []
  for (const item of items) {
    if (!['scheduled', 'queued'].includes(String(item.status))) continue
    await payload.update({
      collection: 'social-queue-items' as never,
      id: item.id,
      data: { status: 'paused' } as never,
      overrideAccess: true,
    })
    itemIds.push(String(item.id))
  }
  return { paused: itemIds.length, itemIds }
}

/** Resume a scope paused by {@link pauseSocialQueueScope}. */
export async function resumeSocialQueueScope(
  payload: Payload,
  scope: QueueScope,
): Promise<{ resumed: number; itemIds: string[] }> {
  const items = await queueItemsInScope(payload, scope)
  const itemIds: string[] = []
  for (const item of items) {
    if (String(item.status) !== 'paused') continue
    await payload.update({
      collection: 'social-queue-items' as never,
      id: item.id,
      data: { status: 'scheduled' } as never,
      overrideAccess: true,
    })
    await queueJobGuarded(payload, {
      task: 'social-publish',
      queue: 'operations',
      input: { queueItemId: String(item.id), workerId: 'social-resume', mode: 'dispatch' },
      waitUntil: new Date(item.scheduledFor),
    })
    itemIds.push(String(item.id))
  }
  return { resumed: itemIds.length, itemIds }
}

/**
 * Move one scheduled/paused item to a new instant and (when it is
 * live) queue a fresh dispatch job for the new time. The old job,
 * if it fires at the old time, finds the item not yet due and
 * skips — the executor's own guard makes the move safe.
 */
export async function moveSocialQueueItem(
  payload: Payload,
  input: { queueItemId: string; scheduledFor: string },
): Promise<{ item: any; warnings: string[] }> {
  const item: any = await payload.findByID({
    collection: 'social-queue-items' as never,
    id: input.queueItemId,
    depth: 0,
    overrideAccess: true,
  } as never)
  if (!item) throw new Error('Social queue item not found.')
  if (!['scheduled', 'paused'].includes(String(item.status))) {
    throw new Error(`Only scheduled or paused items can be moved. Current: ${item.status}`)
  }
  const updated = await payload.update({
    collection: 'social-queue-items' as never,
    id: item.id,
    data: { scheduledFor: input.scheduledFor } as never,
    overrideAccess: true,
  })
  if (String(item.status) === 'scheduled') {
    await queueJobGuarded(payload, {
      task: 'social-publish',
      queue: 'operations',
      input: { queueItemId: String(item.id), workerId: 'social-calendar-move', mode: 'dispatch' },
      waitUntil: new Date(input.scheduledFor),
    })
  }
  const siblings = await payload.find({
    collection: 'social-queue-items' as never,
    where: {
      and: [
        { account: { equals: id(item.account) } },
        { status: { in: ['scheduled', 'queued', 'paused'] } },
      ],
    },
    limit: 500,
    depth: 0,
    overrideAccess: true,
  } as never)
  const collisions = detectScheduleCollisions(
    ((siblings as any).docs as any[]).map((doc) => ({
      id: String(doc.id),
      accountId: id(doc.account),
      scheduledFor: String(doc.scheduledFor),
    })),
  )
  return { item: updated, warnings: collisions.get(String(item.id)) ?? [] }
}

/**
 * Schedule one approved variant — the drafts route's schedule
 * semantics for a single variant, shared by bulk confirm and
 * next-slot scheduling: deterministic queue key from the approval
 * hash (re-scheduling converges on the same item), approval
 * binding re-checked, dispatch job queued at the slot instant.
 */
export async function scheduleApprovedVariant(
  payload: Payload,
  input: {
    draft: any
    variant: any
    scheduledFor: string
    timeZone: string
    recurrence?: {
      intervalDays?: number | null
      stopAt?: string | null
      maxOccurrences?: number | null
    }
  },
): Promise<any> {
  const { draft, variant } = input
  if (!approvalBindingCurrent(variant)) {
    throw new Error(
      'This variant’s target account or placement changed after approval. Re-approve before scheduling.',
    )
  }
  const key = `scheduled:draft:${draft.id}:${variant.id}:${variant.approvalHash || 'approved'}`
  const existing = await payload.find({
    collection: 'social-queue-items' as never,
    where: { idempotencyKey: { equals: key } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  const recurrenceIntervalDays =
    typeof input.recurrence?.intervalDays === 'number' && input.recurrence.intervalDays > 0
      ? Math.floor(input.recurrence.intervalDays)
      : null
  let queueDoc: any
  if ((existing as any).docs.length > 0) {
    queueDoc = (existing as any).docs[0]
    await payload.update({
      collection: 'social-queue-items' as never,
      id: queueDoc.id,
      data: {
        scheduledFor: input.scheduledFor,
        timeZone: input.timeZone,
        status: 'scheduled',
      } as never,
      overrideAccess: true,
    })
  } else {
    queueDoc = await payload.create({
      collection: 'social-queue-items' as never,
      data: {
        variant: variant.id,
        account: id(variant.account),
        scheduledFor: input.scheduledFor,
        timeZone: input.timeZone,
        status: 'scheduled',
        idempotencyKey: key,
        ...(recurrenceIntervalDays
          ? {
              recurrenceIntervalDays,
              recurrenceSeriesKey: `draft:${draft.id}:variant:${variant.id}`,
              recurrenceOccurrence: 1,
              recurrenceStopAt: input.recurrence?.stopAt ?? undefined,
              recurrenceMaxOccurrences: input.recurrence?.maxOccurrences ?? undefined,
            }
          : {}),
      } as never,
      overrideAccess: true,
    })
  }
  await payload.update({
    collection: 'social-network-variants' as never,
    id: variant.id,
    data: { status: 'scheduled' } as never,
    overrideAccess: true,
  })
  await queueJobGuarded(payload, {
    task: 'social-publish',
    queue: 'operations',
    input: { queueItemId: String(queueDoc.id), workerId: 'social-scheduled', mode: 'dispatch' },
    waitUntil: new Date(input.scheduledFor),
  })
  return queueDoc
}

export interface BulkRowOutcome {
  rowNumber: number
  outcome: 'scheduled' | 'already-imported'
  draftId: string
  variantId: string
  queueItemId: string
}

/**
 * Apply validated bulk rows. Each row becomes one draft + one
 * variant, approved by the confirming operator (the confirm IS
 * the review act — the preview showed exactly what would queue,
 * where and when) and scheduled through
 * {@link scheduleApprovedVariant}. The deterministic variant key
 * makes re-importing the same file converge: existing rows are
 * reported, never duplicated.
 */
export async function applyBulkImport(
  payload: Payload,
  input: {
    siteId: string
    actorId?: string
    batchKey: string
    rows: Array<{ row: BulkImportRow; account: any }>
  },
): Promise<BulkRowOutcome[]> {
  const outcomes: BulkRowOutcome[] = []
  for (const { row, account } of input.rows) {
    const variantKey = bulkVariantKey(input.batchKey, row)
    const existing = await payload.find({
      collection: 'social-network-variants' as never,
      where: { idempotencyKey: { equals: variantKey } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
    if ((existing as any).docs.length) {
      const variant = (existing as any).docs[0]
      const queue = await payload.find({
        collection: 'social-queue-items' as never,
        where: { variant: { equals: variant.id } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
      outcomes.push({
        rowNumber: row.rowNumber,
        outcome: 'already-imported',
        draftId: id(variant.draft),
        variantId: String(variant.id),
        queueItemId: (queue as any).docs.length ? String((queue as any).docs[0].id) : '',
      })
      continue
    }

    const draft: any = await payload.create({
      collection: 'social-drafts' as never,
      data: {
        site: input.siteId,
        title: row.text.slice(0, 80) || `Bulk import row ${row.rowNumber}`,
        ...(row.sourceContentId ? { sourceContent: row.sourceContentId } : {}),
        ...(row.linkUrl ? { canonicalUrl: row.linkUrl } : {}),
        status: 'draft',
        requiresReview: true,
        ...(input.actorId ? { createdBy: input.actorId } : {}),
        provenance: {
          source: 'bulk-csv',
          batchKey: input.batchKey,
          rowNumber: row.rowNumber,
        },
      } as never,
      overrideAccess: true,
    })

    const hash = socialHash({
      network: String(account.network) as SocialNetwork,
      text: row.text,
      linkUrl: row.linkUrl ?? null,
      attachments: [],
      ...youtubeApprovedSettings(String(account.network), undefined),
    })
    const variant: any = await payload.create({
      collection: 'social-network-variants' as never,
      data: {
        draft: draft.id,
        account: account.id,
        label: `${String(account.network)} variant`,
        network: String(account.network),
        text: row.text,
        linkUrl: row.linkUrl || undefined,
        status: 'approved',
        approvalHash: hash,
        approvedAt: new Date().toISOString(),
        ...(input.actorId ? { approvedBy: input.actorId } : {}),
        approvedAccountId: String(account.id),
        approvedPlacement: null,
        idempotencyKey: variantKey,
      } as never,
      overrideAccess: true,
    })
    await payload.update({
      collection: 'social-drafts' as never,
      id: draft.id,
      data: { status: 'approved' } as never,
      overrideAccess: true,
    })

    const queueDoc = await scheduleApprovedVariant(payload, {
      draft,
      variant,
      scheduledFor: new Date(row.scheduledFor).toISOString(),
      timeZone: row.timeZone,
    })
    await payload.update({
      collection: 'social-drafts' as never,
      id: draft.id,
      data: { status: 'scheduled' } as never,
      overrideAccess: true,
    })
    outcomes.push({
      rowNumber: row.rowNumber,
      outcome: 'scheduled',
      draftId: String(draft.id),
      variantId: String(variant.id),
      queueItemId: String(queueDoc.id),
    })
  }
  return outcomes
}
