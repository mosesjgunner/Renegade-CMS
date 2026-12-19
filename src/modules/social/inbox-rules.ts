/**
 * SOI-05 — pure inbox rules (charter §7 SOI-05; pre-clear defaults
 * adopted 2026-12-18). Everything in this module is a decision the
 * inbox must make identically in the service, the API route and
 * the UI, so each rule lives exactly once, here, with unit tests:
 *
 *   - previews never carry private content (pre-clear #3: DM
 *     content never appears in notifications, search or list
 *     previews — the list shows who and when, never what);
 *   - staff notes are never rendered or previewed as provider
 *     content (CONTRACTS §4 note direction);
 *   - unread is per staff and distinct from unresolved (A18);
 *   - a new inbound item reopens resolved and snoozed
 *     conversations (explicit reopen rule, CONTRACTS §4 as
 *     extended by SOI-05 for snooze);
 *   - an expired snooze reads as open;
 *   - bulk actions are assign / tag / resolve with explicit
 *     selection ONLY — bulk external send does not exist in the
 *     whitelist, so no caller can reach it (pre-clear #4);
 *   - export withholds private bodies and staff notes unless the
 *     actor is a global owner who explicitly asked (A19).
 */

export type InboxFilters = {
  siteId?: string
  accountId?: string
  network?: string
  channelType?: string
  status?: string
  assigneeId?: string
  unassigned?: boolean
  priority?: string
  tag?: string
  unreadOnly?: boolean
  unresolvedOnly?: boolean
  search?: string
}

const STRING_FILTERS = [
  'siteId',
  'accountId',
  'network',
  'channelType',
  'status',
  'assigneeId',
  'priority',
  'tag',
  'search',
] as const

/** Normalize an untrusted filter value (saved view JSON or query params). */
export function normalizeInboxFilters(value: unknown): InboxFilters {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const source = value as Record<string, unknown>
  const filters: InboxFilters = {}
  for (const key of STRING_FILTERS) {
    const raw = source[key]
    if (typeof raw === 'string' && raw.trim()) filters[key] = raw.trim()
  }
  if (source.unassigned === true) filters.unassigned = true
  if (source.unreadOnly === true) filters.unreadOnly = true
  if (source.unresolvedOnly === true) filters.unresolvedOnly = true
  return filters
}

type ConversationLike = {
  channelType?: string | null
  status?: string | null
  snoozedUntil?: string | null
}

type ItemLike = {
  direction?: string | null
  visibility?: string | null
  body?: string | null
  remoteAt?: string | null
  deleted?: boolean | null
}

/** Direct conversations are private end to end (SOI-04). */
export const isPrivateConversation = (conversation: ConversationLike): boolean =>
  conversation.channelType === 'direct'

/**
 * The list preview for a conversation: the latest non-note item's
 * body, truncated — or null whenever showing it could leak private
 * content. Null means "no preview", and callers render who/when
 * only.
 */
export function previewForConversation(
  conversation: ConversationLike,
  latestItem: ItemLike | null | undefined,
): string | null {
  if (isPrivateConversation(conversation)) return null
  if (!latestItem) return null
  if (latestItem.direction === 'note') return null
  if (latestItem.visibility === 'private') return null
  if (latestItem.deleted) return null
  const body = (latestItem.body ?? '').trim()
  if (!body) return null
  return body.length > 140 ? `${body.slice(0, 137)}…` : body
}

/** Per-staff unread: any live inbound item newer than the read marker. */
export function computeUnread(
  items: ItemLike[],
  readState: { readThroughAt?: string | null; markedUnread?: boolean | null } | null | undefined,
): boolean {
  if (readState?.markedUnread) return true
  const readThroughMs = readState?.readThroughAt ? Date.parse(readState.readThroughAt) : null
  return items.some((item) => {
    if (item.direction !== 'inbound' || item.deleted) return false
    if (!item.remoteAt) return false
    if (readThroughMs === null) return true
    return Date.parse(item.remoteAt) > readThroughMs
  })
}

/**
 * The explicit reopen rule: a new inbound item reopens a resolved
 * conversation (SOI-02 projection, CONTRACTS §4) and a snoozed one
 * (SOI-05 extension — the counterparty acted; the message wins
 * over the snooze). Every other state is untouched by inbound
 * arrivals.
 */
export function reopenDecision(currentStatus: string | null | undefined): 'open' | null {
  if (currentStatus === 'resolved' || currentStatus === 'snoozed') return 'open'
  return null
}

/** Display-effective status: an expired snooze reads as open. */
export function effectiveStatus(conversation: ConversationLike, nowMs: number): string {
  const status = conversation.status ?? 'new'
  if (status === 'snoozed' && conversation.snoozedUntil) {
    if (Date.parse(conversation.snoozedUntil) <= nowMs) return 'open'
  }
  return status
}

export const UNRESOLVED_STATUSES = ['new', 'assigned', 'open', 'pending', 'snoozed'] as const

export const isUnresolved = (conversation: ConversationLike, nowMs: number): boolean =>
  (UNRESOLVED_STATUSES as readonly string[]).includes(effectiveStatus(conversation, nowMs))

/**
 * The bulk-action whitelist. `reply`, `send`, `dm` and every other
 * external-effect action are absent by construction: bulk external
 * send is prohibited (pre-clear #4, anti-spam doctrine), with no
 * toggle and no caller-side way around this list.
 */
export const BULK_ACTIONS = ['assign', 'tag', 'resolve'] as const
export type BulkAction = (typeof BULK_ACTIONS)[number]

export const isBulkActionAllowed = (action: string): action is BulkAction =>
  (BULK_ACTIONS as readonly string[]).includes(action)

export const BULK_SELECTION_LIMIT = 100

/**
 * Export rule (A19): conversation metadata and public content are
 * exportable by any authorized operator; private item bodies and
 * staff notes are included only for a global owner who explicitly
 * requested them. The export itself is audited by the service.
 */
export function exportIncludesPrivate(input: {
  isGlobalOwner: boolean
  includePrivateRequested: boolean
}): boolean {
  return input.isGlobalOwner && input.includePrivateRequested
}

const DUPE_WINDOW_MS = 10 * 60_000

export const normalizeBodyForDupe = (body: string | null | undefined): string =>
  (body ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

type DupeCandidate = {
  conversationId: string
  participantId?: string | null
  body?: string | null
  remoteAt?: string | null
}

/**
 * Possible-duplicate detection: the same participant posting the
 * same normalized body in a different conversation on the same
 * account within the window. Advisory only — it flags for a human,
 * it never merges or hides anything.
 */
export function findPossibleDuplicates(
  subject: DupeCandidate,
  candidates: DupeCandidate[],
): DupeCandidate[] {
  const subjectBody = normalizeBodyForDupe(subject.body)
  if (!subjectBody || !subject.participantId || !subject.remoteAt) return []
  const subjectMs = Date.parse(subject.remoteAt)
  return candidates.filter((candidate) => {
    if (candidate.conversationId === subject.conversationId) return false
    if (!candidate.participantId || candidate.participantId !== subject.participantId) return false
    if (normalizeBodyForDupe(candidate.body) !== subjectBody) return false
    if (!candidate.remoteAt) return false
    return Math.abs(Date.parse(candidate.remoteAt) - subjectMs) <= DUPE_WINDOW_MS
  })
}
