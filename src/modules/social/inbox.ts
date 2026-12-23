/* eslint-disable @typescript-eslint/no-explicit-any -- Payload relationship normalization at the runtime boundary */
import { randomUUID } from 'node:crypto'

import type { Payload } from 'payload'

import { sanitizeInboundBody } from './inbound'
import { maskPhoneNumber } from './whatsapp-rules'
import { assessSla, type BusinessSchedule, type SlaPolicy } from './inbox-sla'
import {
  BULK_SELECTION_LIMIT,
  computeUnread,
  effectiveStatus,
  exportIncludesPrivate,
  findPossibleDuplicates,
  isBulkActionAllowed,
  isUnresolved,
  normalizeInboxFilters,
  previewForConversation,
  type InboxFilters,
} from './inbox-rules'

/**
 * SOI-05 — the unified operations inbox service (charter §7
 * SOI-05; acceptance A16–A19; pre-clear defaults adopted
 * 2026-12-18).
 *
 * The inbox is a staff workflow layer over what SOI-02 projected
 * and SOI-03/04 act on. It owns no transport and sends nothing:
 * outbound replies still go through the §5 action-intent record
 * (create → approve → queue → execute), so approval, capability
 * re-evaluation and honest receipts are inherited, not re-built.
 *
 * The discipline:
 *   - every read is scoped to the operator's authorized sites,
 *     resolved by the route from the operator grant — a filter or
 *     saved view can narrow scope, never widen it (A18);
 *   - queue transitions are compare-and-set on the conversation
 *     version: two agents acting on the same version cannot both
 *     win, and the loser gets a conflict, not a silent overwrite
 *     (A17);
 *   - unread is per staff (social-inbox-read-states), distinct
 *     from the team's unresolved state (A18);
 *   - staff notes are interaction items with direction `note`,
 *     created only here, always private, and never rendered or
 *     exported as provider content;
 *   - list previews and search never carry private content:
 *     direct conversations preview as who/when only, and search
 *     matches participant identity and thread metadata, never
 *     message bodies (pre-clear #3);
 *   - bulk actions are the inbox-rules whitelist (assign / tag /
 *     resolve) over an explicit selection — bulk external send
 *     does not exist in this service (pre-clear #4);
 *   - team furniture (SLA, business hours, routing, escalation)
 *     is computed only when the site's settings enable it
 *     (pre-clear #1): solo installs see a plain queue;
 *   - member linking is explicit and provenance-bearing; nothing
 *     here creates a member or a subscriber (A19);
 *   - every staff action writes the append-only audit.
 */

export class InboxConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InboxConflictError'
  }
}

const id = (value: any): string => String(value?.id ?? value ?? '')
const record = (value: unknown): Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {}

export type InboxScope = {
  actorId: string
  isGlobalOwner: boolean
  /** Site ids the operator may see; empty + not global owner = nothing. */
  authorizedSiteIds: string[]
}

const siteScopeWhere = (scope: InboxScope): Record<string, any> | null => {
  if (scope.isGlobalOwner) return {}
  if (scope.authorizedSiteIds.length === 0) return null
  return { site: { in: scope.authorizedSiteIds } }
}

const findById = async (payload: Payload, collection: string, rowId: string): Promise<any> =>
  payload.findByID({ collection: collection as never, id: rowId, depth: 0, overrideAccess: true })

export async function loadConversation(payload: Payload, conversationId: string): Promise<any> {
  const conversation = await findById(payload, 'social-conversations', conversationId).catch(
    () => null,
  )
  if (!conversation) throw new Error('Conversation not found.')
  return conversation
}

export async function assertConversationInScope(
  payload: Payload,
  scope: InboxScope,
  conversation: any,
): Promise<void> {
  if (scope.isGlobalOwner) return
  const account = await findById(payload, 'social-accounts', id(conversation.account)).catch(
    () => null,
  )
  const siteId = id(account?.site)
  if (!siteId || !scope.authorizedSiteIds.includes(siteId))
    throw new Error('Forbidden. You do not have operator access to this conversation.')
}

export async function writeAudit(
  payload: Payload,
  input: {
    siteId: string
    conversationId?: string | null
    actorId: string
    action: string
    detail?: Record<string, unknown>
  },
): Promise<void> {
  await payload.create({
    collection: 'social-inbox-audit',
    data: {
      site: input.siteId,
      conversation: input.conversationId ?? undefined,
      actor: input.actorId,
      action: input.action,
      detail: input.detail ?? {},
    } as never,
    overrideAccess: true,
  })
}

export async function conversationItems(
  payload: Payload,
  conversationId: string,
  limit = 200,
): Promise<any[]> {
  const result = await payload.find({
    collection: 'social-interaction-items',
    where: { conversation: { equals: conversationId } },
    limit,
    depth: 0,
    sort: 'remoteAt',
    overrideAccess: true,
  })
  return result.docs as any[]
}

async function readStateFor(
  payload: Payload,
  actorId: string,
  conversationId: string,
): Promise<any | null> {
  const result = await payload.find({
    collection: 'social-inbox-read-states',
    where: {
      and: [{ user: { equals: actorId } }, { conversation: { equals: conversationId } }],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return (result.docs as any[])[0] ?? null
}

export async function getInboxSettings(payload: Payload, siteId: string): Promise<any> {
  const result = await payload.find({
    collection: 'social-inbox-settings',
    where: { site: { equals: siteId } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const settings = (result.docs as any[])[0]
  if (settings) return settings
  return {
    id: null,
    site: siteId,
    teamFeaturesEnabled: false,
    businessHours: null,
    slaPolicy: null,
    routing: null,
    escalation: null,
    aiAssist: null,
  }
}

export async function updateInboxSettings(
  payload: Payload,
  scope: InboxScope,
  input: {
    siteId: string
    teamFeaturesEnabled?: boolean
    businessHours?: BusinessSchedule | null
    slaPolicy?: SlaPolicy | null
    routing?: Record<string, unknown> | null
    escalation?: Record<string, unknown> | null
    aiAssist?: Record<string, unknown> | null
  },
): Promise<any> {
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(input.siteId))
    throw new Error('Forbidden. You do not have operator access to this site.')
  const existing = await getInboxSettings(payload, input.siteId)
  const data: Record<string, unknown> = {}
  if (input.teamFeaturesEnabled !== undefined) data.teamFeaturesEnabled = input.teamFeaturesEnabled
  if (input.businessHours !== undefined) data.businessHours = input.businessHours
  if (input.slaPolicy !== undefined) data.slaPolicy = input.slaPolicy
  if (input.routing !== undefined) data.routing = input.routing
  if (input.escalation !== undefined) data.escalation = input.escalation
  if (input.aiAssist !== undefined) data.aiAssist = input.aiAssist
  let saved: any
  if (existing.id) {
    saved = await payload.update({
      collection: 'social-inbox-settings',
      id: existing.id,
      data: data as never,
      overrideAccess: true,
    })
  } else {
    saved = await payload.create({
      collection: 'social-inbox-settings',
      data: { site: input.siteId, ...data } as never,
      overrideAccess: true,
    })
  }
  await writeAudit(payload, {
    siteId: input.siteId,
    actorId: scope.actorId,
    action: 'settings',
    detail: { fields: Object.keys(data) },
  })
  return saved
}

export type InboxListRow = {
  id: string
  siteId: string
  accountId: string
  network: string | null
  channelType: string
  status: string
  storedStatus: string
  assigneeId: string | null
  priority: string
  tags: string[]
  lastInboundAt: string | null
  lastOutboundAt: string | null
  policyExpiresAt: string | null
  snoozedUntil: string | null
  version: number
  unread: boolean
  unresolved: boolean
  private: boolean
  preview: string | null
  participantName: string | null
  participantHandle: string | null
  sla: ReturnType<typeof assessSla> | null
}

export async function listInboxConversations(
  payload: Payload,
  scope: InboxScope,
  rawFilters: unknown,
  options: { limit?: number } = {},
): Promise<{ rows: InboxListRow[]; total: number }> {
  const filters: InboxFilters = normalizeInboxFilters(rawFilters)
  const scopeWhere = siteScopeWhere(scope)
  if (scopeWhere === null) return { rows: [], total: 0 }
  const and: Record<string, any>[] = []
  if (scopeWhere.site) and.push(scopeWhere)
  if (filters.siteId) {
    if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(filters.siteId))
      return { rows: [], total: 0 }
    and.push({ site: { equals: filters.siteId } })
  }
  if (filters.accountId) and.push({ account: { equals: filters.accountId } })
  if (filters.network) {
    const accounts = await payload.find({
      collection: 'social-accounts',
      where: { network: { equals: filters.network } },
      limit: 200,
      depth: 0,
      overrideAccess: true,
    })
    const accountIds = (accounts.docs as any[]).map((account) => id(account))
    if (accountIds.length === 0) return { rows: [], total: 0 }
    and.push({ account: { in: accountIds } })
  }
  if (filters.channelType) and.push({ channelType: { equals: filters.channelType } })
  if (filters.status) and.push({ status: { equals: filters.status } })
  if (filters.unassigned) and.push({ assignee: { exists: false } })
  else if (filters.assigneeId) and.push({ assignee: { equals: filters.assigneeId } })
  if (filters.priority) and.push({ priority: { equals: filters.priority } })

  const fetchLimit = Math.min(Math.max(options.limit ?? 50, 1), 200)
  const result = await payload.find({
    collection: 'social-conversations',
    where: and.length ? { and } : undefined,
    limit: 500,
    depth: 1,
    sort: '-lastInboundAt',
    overrideAccess: true,
  })
  let conversations = result.docs as any[]

  // Search matches participant identity + thread metadata only —
  // never message bodies (a body match would leak private content
  // by existence, gate A18 / pre-clear #3).
  if (filters.search) {
    const needle = filters.search.toLowerCase()
    const participants = await payload.find({
      collection: 'social-external-participants',
      where: {
        or: [{ displayName: { like: filters.search } }, { handle: { like: filters.search } }],
      },
      limit: 200,
      depth: 0,
      overrideAccess: true,
    })
    const participantIds = new Set((participants.docs as any[]).map((p) => id(p)))
    const items = participantIds.size
      ? await payload.find({
          collection: 'social-interaction-items',
          where: { participant: { in: [...participantIds] } },
          limit: 500,
          depth: 0,
          overrideAccess: true,
        })
      : { docs: [] as any[] }
    const conversationIds = new Set((items.docs as any[]).map((item) => id(item.conversation)))
    conversations = conversations.filter(
      (conversation) =>
        conversationIds.has(id(conversation)) ||
        String(conversation.threadRemoteId ?? '')
          .toLowerCase()
          .includes(needle) ||
        String(conversation.remoteUrl ?? '')
          .toLowerCase()
          .includes(needle),
    )
  }
  if (filters.tag)
    conversations = conversations.filter(
      (conversation) =>
        Array.isArray(conversation.tags) && conversation.tags.includes(filters.tag as string),
    )

  const nowMs = Date.now()
  const settingsBySite = new Map<string, any>()
  const participantCache = new Map<string, any>()
  const resolveParticipant = async (participantValue: unknown): Promise<any | null> => {
    const participantId = id(participantValue as any)
    if (!participantId) return null
    if (typeof participantValue === 'object' && participantValue !== null)
      return participantValue as any
    if (!participantCache.has(participantId)) {
      participantCache.set(
        participantId,
        await findById(payload, 'social-external-participants', participantId).catch(() => null),
      )
    }
    return participantCache.get(participantId)
  }
  const rows: InboxListRow[] = []
  for (const conversation of conversations) {
    const items = await conversationItems(payload, id(conversation), 100)
    const readState = await readStateFor(payload, scope.actorId, id(conversation))
    const unread = computeUnread(items, readState)
    if (filters.unreadOnly && !unread) continue
    const unresolved = isUnresolved(conversation, nowMs)
    if (filters.unresolvedOnly && !unresolved) continue
    const nonNoteItems = items.filter((item) => item.direction !== 'note')
    const latestItem = nonNoteItems[nonNoteItems.length - 1] ?? null
    const latestParticipantItem = [...items]
      .reverse()
      .find((item) => item.direction === 'inbound' && item.participant)
    const latestParticipant = latestParticipantItem
      ? await resolveParticipant(latestParticipantItem.participant)
      : null
    const siteId = id(conversation.site)
    if (!settingsBySite.has(siteId))
      settingsBySite.set(siteId, await getInboxSettings(payload, siteId))
    const settings = settingsBySite.get(siteId)
    let sla: InboxListRow['sla'] = null
    if (settings?.teamFeaturesEnabled) {
      const firstInboundAt = conversation.lastInboundAt
        ? Date.parse(conversation.lastInboundAt)
        : null
      const firstOutbound = items.find(
        (item) =>
          item.direction === 'outbound' &&
          firstInboundAt !== null &&
          Date.parse(item.remoteAt) >= firstInboundAt,
      )
      sla = assessSla(record(settings.businessHours) as any, record(settings.slaPolicy) as any, {
        priority: conversation.priority ?? 'normal',
        firstInboundAt,
        firstOutboundAt: firstOutbound ? Date.parse(firstOutbound.remoteAt) : null,
        resolvedAt:
          conversation.status === 'resolved' && conversation.updatedAt
            ? Date.parse(conversation.updatedAt)
            : null,
        nowMs,
      })
    }
    const account = record(conversation.account)
    rows.push({
      id: id(conversation),
      siteId: id(conversation.site),
      accountId: id(conversation.account),
      network: typeof account.network === 'string' ? account.network : null,
      channelType: conversation.channelType,
      status: effectiveStatus(conversation, nowMs),
      storedStatus: conversation.status,
      assigneeId: conversation.assignee ? id(conversation.assignee) : null,
      priority: conversation.priority ?? 'normal',
      tags: Array.isArray(conversation.tags) ? conversation.tags : [],
      lastInboundAt: conversation.lastInboundAt ?? null,
      lastOutboundAt: conversation.lastOutboundAt ?? null,
      policyExpiresAt: conversation.policyExpiresAt ?? null,
      snoozedUntil: conversation.snoozedUntil ?? null,
      version: Number(conversation.version ?? 1),
      unread,
      unresolved,
      private: conversation.channelType === 'direct',
      preview: previewForConversation(conversation, latestItem),
      participantName: latestParticipant?.displayName ?? null,
      participantHandle: latestParticipant?.handle ?? null,
      sla,
    })
    if (rows.length >= fetchLimit) break
  }
  return { rows, total: rows.length }
}

export async function getInboxConversation(
  payload: Payload,
  scope: InboxScope,
  conversationId: string,
): Promise<any> {
  const conversation = await loadConversation(payload, conversationId)
  await assertConversationInScope(payload, scope, conversation)
  const items = await conversationItems(payload, conversationId, 300)
  const intents = await payload.find({
    collection: 'social-action-intents',
    where: { conversation: { equals: conversationId } },
    limit: 50,
    depth: 0,
    sort: '-updatedAt',
    overrideAccess: true,
  })
  const readState = await readStateFor(payload, scope.actorId, conversationId)
  const nowMs = Date.now()
  const settings = await getInboxSettings(payload, id(conversation.site))
  // Advisory duplicate detection over the latest inbound item.
  const latestInbound = [...items].reverse().find((item) => item.direction === 'inbound')
  let possibleDuplicates: any[] = []
  if (latestInbound?.participant) {
    const siblings = await payload.find({
      collection: 'social-interaction-items',
      where: {
        and: [
          { account: { equals: id(conversation.account) } },
          { participant: { equals: id(latestInbound.participant) } },
        ],
      },
      limit: 50,
      depth: 0,
      sort: '-remoteAt',
      overrideAccess: true,
    })
    possibleDuplicates = findPossibleDuplicates(
      {
        conversationId,
        participantId: id(latestInbound.participant),
        body: latestInbound.body,
        remoteAt: latestInbound.remoteAt,
      },
      (siblings.docs as any[]).map((item) => ({
        conversationId: id(item.conversation),
        participantId: id(item.participant),
        body: item.body,
        remoteAt: item.remoteAt,
      })),
    )
  }
  const participants: Record<string, any> = {}
  for (const item of items) {
    const participantId = id(item.participant)
    if (participantId && !participants[participantId]) {
      participants[participantId] = await findById(
        payload,
        'social-external-participants',
        participantId,
      ).catch(() => null)
    }
  }
  // WhatsApp slice privacy (pre-clear #9): a WhatsApp
  // participant's remote id IS their phone number — PII. The
  // thread payload carries only the masked form; the full
  // number stays server-side (the send target is resolved from
  // the stored record at execution time, never from this view).
  for (const participant of Object.values(participants)) {
    if (participant && String(participant.network) === 'whatsapp' && participant.remoteId)
      participant.remoteId = maskPhoneNumber(String(participant.remoteId))
  }
  return {
    conversation: {
      ...conversation,
      effectiveStatus: effectiveStatus(conversation, nowMs),
      teamFeaturesEnabled: Boolean(settings?.teamFeaturesEnabled),
    },
    items,
    participants,
    intents: intents.docs,
    unread: computeUnread(items, readState),
    possibleDuplicates,
  }
}

/**
 * Compare-and-set queue transition. The update only lands when
 * the stored version still equals `expectedVersion`; a lost race
 * is an InboxConflictError, never a silent overwrite (A17).
 */
export async function transitionConversation(
  payload: Payload,
  scope: InboxScope,
  input: {
    conversationId: string
    expectedVersion: number
    action: 'assign' | 'unassign' | 'open' | 'pending' | 'snooze' | 'resolve' | 'reopen'
    assigneeId?: string | null
    snoozeUntil?: string | null
    resolutionReason?: string | null
  },
): Promise<any> {
  const conversation = await loadConversation(payload, input.conversationId)
  await assertConversationInScope(payload, scope, conversation)
  const data: Record<string, unknown> = {}
  switch (input.action) {
    case 'assign': {
      if (!input.assigneeId) throw new Error('assigneeId is required for assign.')
      data.assignee = input.assigneeId
      if (conversation.status === 'new') data.status = 'assigned'
      break
    }
    case 'unassign': {
      data.assignee = null
      if (conversation.status === 'assigned') data.status = 'open'
      break
    }
    case 'open':
    case 'reopen': {
      data.status = 'open'
      data.snoozedUntil = null
      if (input.action === 'reopen') data.resolutionReason = null
      break
    }
    case 'pending': {
      data.status = 'pending'
      break
    }
    case 'snooze': {
      if (!input.snoozeUntil || Date.parse(input.snoozeUntil) <= Date.now())
        throw new Error('snooze requires a snoozeUntil in the future.')
      data.status = 'snoozed'
      data.snoozedUntil = input.snoozeUntil
      break
    }
    case 'resolve': {
      data.status = 'resolved'
      data.snoozedUntil = null
      if (input.resolutionReason !== undefined) data.resolutionReason = input.resolutionReason
      break
    }
  }
  const result = await payload.update({
    collection: 'social-conversations',
    where: {
      and: [
        { id: { equals: input.conversationId } },
        { version: { equals: input.expectedVersion } },
      ],
    },
    data: { ...data, version: input.expectedVersion + 1 } as never,
    depth: 0,
    overrideAccess: true,
  })
  const updated = (result.docs as any[])[0]
  if (!updated)
    throw new InboxConflictError(
      'This conversation changed since you loaded it. Reload before acting — your action was not applied.',
    )
  await writeAudit(payload, {
    siteId: id(conversation.site),
    conversationId: input.conversationId,
    actorId: scope.actorId,
    action: input.action,
    detail: { fromVersion: input.expectedVersion, ...data } as Record<string, unknown>,
  })
  return updated
}

export async function setConversationTags(
  payload: Payload,
  scope: InboxScope,
  input: { conversationId: string; expectedVersion: number; tags: string[] },
): Promise<any> {
  const conversation = await loadConversation(payload, input.conversationId)
  await assertConversationInScope(payload, scope, conversation)
  const tags = [...new Set(input.tags.map((tag) => tag.trim()).filter(Boolean))].slice(0, 25)
  const result = await payload.update({
    collection: 'social-conversations',
    where: {
      and: [
        { id: { equals: input.conversationId } },
        { version: { equals: input.expectedVersion } },
      ],
    },
    data: { tags, version: input.expectedVersion + 1 } as never,
    depth: 0,
    overrideAccess: true,
  })
  const updated = (result.docs as any[])[0]
  if (!updated)
    throw new InboxConflictError(
      'This conversation changed since you loaded it. Reload before acting — your action was not applied.',
    )
  await writeAudit(payload, {
    siteId: id(conversation.site),
    conversationId: input.conversationId,
    actorId: scope.actorId,
    action: 'tag',
    detail: { tags },
  })
  return updated
}

export async function setConversationPriority(
  payload: Payload,
  scope: InboxScope,
  input: { conversationId: string; expectedVersion: number; priority: string },
): Promise<any> {
  if (!['low', 'normal', 'high'].includes(input.priority))
    throw new Error('priority must be low, normal or high.')
  const conversation = await loadConversation(payload, input.conversationId)
  await assertConversationInScope(payload, scope, conversation)
  const result = await payload.update({
    collection: 'social-conversations',
    where: {
      and: [
        { id: { equals: input.conversationId } },
        { version: { equals: input.expectedVersion } },
      ],
    },
    data: { priority: input.priority, version: input.expectedVersion + 1 } as never,
    depth: 0,
    overrideAccess: true,
  })
  const updated = (result.docs as any[])[0]
  if (!updated)
    throw new InboxConflictError(
      'This conversation changed since you loaded it. Reload before acting — your action was not applied.',
    )
  await writeAudit(payload, {
    siteId: id(conversation.site),
    conversationId: input.conversationId,
    actorId: scope.actorId,
    action: 'priority',
    detail: { priority: input.priority },
  })
  return updated
}

/**
 * Staff-only note: an interaction item with direction `note`,
 * always private, authored by the signed-in staff user. Notes are
 * distinguished at the type level and never rendered, previewed
 * or exported as provider content.
 */
export async function addConversationNote(
  payload: Payload,
  scope: InboxScope,
  input: { conversationId: string; body: string },
): Promise<any> {
  const conversation = await loadConversation(payload, input.conversationId)
  await assertConversationInScope(payload, scope, conversation)
  const body = sanitizeInboundBody(input.body)
  if (!body) throw new Error('A note needs text.')
  const noteKey = randomUUID()
  const note = await payload.create({
    collection: 'social-interaction-items',
    data: {
      site: id(conversation.site),
      account: id(conversation.account),
      conversation: input.conversationId,
      canonicalKey: `local-note:${noteKey}`,
      direction: 'note',
      remoteId: `note:${noteKey}`,
      body,
      visibility: 'private',
      remoteAt: new Date().toISOString(),
      retentionCategory: 'interaction',
    } as never,
    overrideAccess: true,
  })
  await writeAudit(payload, {
    siteId: id(conversation.site),
    conversationId: input.conversationId,
    actorId: scope.actorId,
    action: 'note',
    detail: { itemId: id(note) },
  })
  return note
}

export async function markConversationRead(
  payload: Payload,
  scope: InboxScope,
  input: { conversationId: string; unread?: boolean },
): Promise<any> {
  const conversation = await loadConversation(payload, input.conversationId)
  await assertConversationInScope(payload, scope, conversation)
  const existing = await readStateFor(payload, scope.actorId, input.conversationId)
  let data: Record<string, unknown>
  if (input.unread) {
    data = { markedUnread: true }
  } else {
    const items = await conversationItems(payload, input.conversationId, 100)
    const latestInbound = items
      .filter((item) => item.direction === 'inbound' && item.remoteAt)
      .map((item) => item.remoteAt as string)
      .sort()
      .pop()
    data = {
      markedUnread: false,
      readThroughAt: latestInbound ?? new Date().toISOString(),
    }
  }
  let saved: any
  if (existing) {
    saved = await payload.update({
      collection: 'social-inbox-read-states',
      id: existing.id,
      data: data as never,
      overrideAccess: true,
    })
  } else {
    saved = await payload.create({
      collection: 'social-inbox-read-states',
      data: {
        site: id(conversation.site),
        user: scope.actorId,
        conversation: input.conversationId,
        ...data,
      } as never,
      overrideAccess: true,
    })
  }
  await writeAudit(payload, {
    siteId: id(conversation.site),
    conversationId: input.conversationId,
    actorId: scope.actorId,
    action: input.unread ? 'mark-unread' : 'mark-read',
    detail: {},
  })
  return saved
}

/**
 * Bulk assign / tag / resolve over an explicit selection. The
 * action is validated against the inbox-rules whitelist — there
 * is no bulk send path in this service at all (pre-clear #4).
 * Each row is CAS-transitioned at its current version; conflicts
 * are reported per row, never silently forced.
 */
export async function bulkInboxAction(
  payload: Payload,
  scope: InboxScope,
  input: {
    conversationIds: string[]
    action: string
    assigneeId?: string | null
    tag?: string
  },
): Promise<{ applied: string[]; conflicts: string[]; failed: Record<string, string> }> {
  if (!isBulkActionAllowed(input.action))
    throw new Error(
      `Bulk action "${input.action}" is not available. Bulk external send is prohibited; bulk supports assign, tag and resolve only.`,
    )
  const selection = [...new Set(input.conversationIds)].slice(0, BULK_SELECTION_LIMIT)
  if (selection.length === 0) throw new Error('Select at least one conversation.')
  const applied: string[] = []
  const conflicts: string[] = []
  const failed: Record<string, string> = {}
  for (const conversationId of selection) {
    try {
      const conversation = await loadConversation(payload, conversationId)
      await assertConversationInScope(payload, scope, conversation)
      const version = Number(conversation.version ?? 1)
      if (input.action === 'assign' || input.action === 'resolve') {
        await transitionConversation(payload, scope, {
          conversationId,
          expectedVersion: version,
          action: input.action,
          assigneeId: input.assigneeId,
        })
      } else {
        const tags = Array.isArray(conversation.tags) ? (conversation.tags as string[]) : []
        const next = input.tag && !tags.includes(input.tag) ? [...tags, input.tag] : tags
        await setConversationTags(payload, scope, {
          conversationId,
          expectedVersion: version,
          tags: next,
        })
      }
      applied.push(conversationId)
    } catch (error) {
      if (error instanceof InboxConflictError) conflicts.push(conversationId)
      else failed[conversationId] = error instanceof Error ? error.message : 'Failed.'
    }
  }
  return { applied, conflicts, failed }
}

/**
 * Round-robin suggestion (team furniture): the eligible user
 * with the fewest unresolved assignments on the site. Advisory —
 * it proposes, a human assigns.
 */
export async function nextRoundRobinAssignee(
  payload: Payload,
  scope: InboxScope,
  siteId: string,
): Promise<string | null> {
  const settings = await getInboxSettings(payload, siteId)
  if (!settings?.teamFeaturesEnabled) return null
  const routing = record(settings.routing)
  if (routing.mode !== 'round-robin') return null
  const skills = Array.isArray(routing.skills) ? routing.skills : []
  const candidates = [
    ...new Set(
      skills.flatMap((skill: any) => (Array.isArray(skill?.userIds) ? skill.userIds : [])),
    ),
  ].filter((value): value is string => typeof value === 'string' && Boolean(value))
  if (candidates.length === 0) return null
  const capacity =
    typeof routing.capacityPerUser === 'number' ? routing.capacityPerUser : Number.POSITIVE_INFINITY
  let best: string | null = null
  let bestLoad = Number.POSITIVE_INFINITY
  for (const candidate of candidates) {
    const open = await payload.find({
      collection: 'social-conversations',
      where: {
        and: [
          { site: { equals: siteId } },
          { assignee: { equals: candidate } },
          { status: { in: [...UNRESOLVED_FOR_LOAD] } },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    if (open.totalDocs < bestLoad && open.totalDocs < capacity) {
      best = candidate
      bestLoad = open.totalDocs
    }
  }
  return best
}

const UNRESOLVED_FOR_LOAD = ['new', 'assigned', 'open', 'pending', 'snoozed']

export async function listSavedReplies(
  payload: Payload,
  scope: InboxScope,
  siteId: string,
): Promise<any[]> {
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(siteId)) return []
  const result = await payload.find({
    collection: 'social-saved-replies',
    where: { site: { equals: siteId } },
    limit: 200,
    depth: 0,
    sort: 'title',
    overrideAccess: true,
  })
  // Signatures are personal: only their author's are returned.
  return (result.docs as any[]).filter(
    (row) => row.kind !== 'signature' || id(row.createdBy) === scope.actorId,
  )
}

export async function createSavedReply(
  payload: Payload,
  scope: InboxScope,
  input: {
    siteId: string
    kind: 'reply' | 'signature'
    title: string
    body: string
    accountId?: string | null
  },
): Promise<any> {
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(input.siteId))
    throw new Error('Forbidden. You do not have operator access to this site.')
  const body = sanitizeInboundBody(input.body)
  if (!input.title.trim() || !body) throw new Error('A saved reply needs a title and text.')
  return payload.create({
    collection: 'social-saved-replies',
    data: {
      site: input.siteId,
      kind: input.kind,
      title: input.title.trim(),
      body,
      account: input.accountId ?? undefined,
      createdBy: scope.actorId,
    } as never,
    overrideAccess: true,
  })
}

export async function deleteSavedReply(
  payload: Payload,
  scope: InboxScope,
  replyId: string,
): Promise<void> {
  const row = await findById(payload, 'social-saved-replies', replyId).catch(() => null)
  if (!row) throw new Error('Saved reply not found.')
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(id(row.site)))
    throw new Error('Forbidden. You do not have operator access to this site.')
  if (row.kind === 'signature' && id(row.createdBy) !== scope.actorId && !scope.isGlobalOwner)
    throw new Error('Only the author can delete their signature.')
  await payload.delete({
    collection: 'social-saved-replies',
    id: replyId,
    overrideAccess: true,
  })
}

export async function listInboxViews(payload: Payload, scope: InboxScope, siteId: string) {
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(siteId)) return []
  const result = await payload.find({
    collection: 'social-inbox-views',
    where: {
      and: [
        { site: { equals: siteId } },
        { or: [{ createdBy: { equals: scope.actorId } }, { shared: { equals: true } }] },
      ],
    },
    limit: 100,
    depth: 0,
    sort: 'name',
    overrideAccess: true,
  })
  return result.docs as any[]
}

export async function createInboxView(
  payload: Payload,
  scope: InboxScope,
  input: { siteId: string; name: string; filters: unknown; shared?: boolean },
): Promise<any> {
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(input.siteId))
    throw new Error('Forbidden. You do not have operator access to this site.')
  if (!input.name.trim()) throw new Error('A view needs a name.')
  return payload.create({
    collection: 'social-inbox-views',
    data: {
      site: input.siteId,
      name: input.name.trim(),
      filters: normalizeInboxFilters(input.filters),
      createdBy: scope.actorId,
      shared: Boolean(input.shared),
    } as never,
    overrideAccess: true,
  })
}

export async function deleteInboxView(
  payload: Payload,
  scope: InboxScope,
  viewId: string,
): Promise<void> {
  const row = await findById(payload, 'social-inbox-views', viewId).catch(() => null)
  if (!row) throw new Error('View not found.')
  if (id(row.createdBy) !== scope.actorId && !scope.isGlobalOwner)
    throw new Error('Only the view owner can delete it.')
  await payload.delete({ collection: 'social-inbox-views', id: viewId, overrideAccess: true })
}

/**
 * Explicit, consented member linking (A19). Records provenance
 * on the participant; never creates a member or a subscription,
 * and a participant can never authenticate as the member.
 */
export async function linkParticipantToMember(
  payload: Payload,
  scope: InboxScope,
  input: { participantId: string; memberId: string; basis: string; note?: string },
): Promise<any> {
  if (!input.basis?.trim())
    throw new Error(
      'Linking requires a stated consent basis (for example, the participant confirmed the link in the native channel).',
    )
  const participant = await findById(
    payload,
    'social-external-participants',
    input.participantId,
  ).catch(() => null)
  if (!participant) throw new Error('Participant not found.')
  const account = await findById(payload, 'social-accounts', id(participant.account)).catch(
    () => null,
  )
  const siteId = id(account?.site)
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(siteId))
    throw new Error('Forbidden. You do not have operator access to this participant.')
  const member = await findById(payload, 'members', input.memberId).catch(() => null)
  if (!member) throw new Error('Member not found. Linking never creates a member.')
  const updated = await payload.update({
    collection: 'social-external-participants',
    id: input.participantId,
    data: {
      linkedMember: input.memberId,
      linkProvenance: {
        linkedBy: scope.actorId,
        linkedAt: new Date().toISOString(),
        basis: input.basis.trim(),
        note: input.note?.trim() ?? null,
      },
    } as never,
    overrideAccess: true,
  })
  await writeAudit(payload, {
    siteId,
    actorId: scope.actorId,
    action: 'link',
    detail: { participantId: input.participantId, memberId: input.memberId },
  })
  return updated
}

export async function unlinkParticipant(
  payload: Payload,
  scope: InboxScope,
  participantId: string,
): Promise<any> {
  const participant = await findById(payload, 'social-external-participants', participantId).catch(
    () => null,
  )
  if (!participant) throw new Error('Participant not found.')
  const account = await findById(payload, 'social-accounts', id(participant.account)).catch(
    () => null,
  )
  const siteId = id(account?.site)
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(siteId))
    throw new Error('Forbidden. You do not have operator access to this participant.')
  const updated = await payload.update({
    collection: 'social-external-participants',
    id: participantId,
    data: { linkedMember: null, linkProvenance: null } as never,
    overrideAccess: true,
  })
  await writeAudit(payload, {
    siteId,
    actorId: scope.actorId,
    action: 'unlink',
    detail: { participantId },
  })
  return updated
}

/**
 * Export (A19): metadata + public content for any authorized
 * operator; private bodies and staff notes only when the
 * inbox-rules export rule allows (global owner + explicit
 * request). The export itself is audited.
 */
export async function exportInbox(
  payload: Payload,
  scope: InboxScope,
  input: { filters: unknown; includePrivateRequested: boolean },
): Promise<any> {
  const includePrivate = exportIncludesPrivate({
    isGlobalOwner: scope.isGlobalOwner,
    includePrivateRequested: input.includePrivateRequested,
  })
  const { rows } = await listInboxConversations(payload, scope, input.filters, { limit: 200 })
  const exported: any[] = []
  for (const row of rows) {
    const items = await conversationItems(payload, row.id, 300)
    exported.push({
      conversation: {
        id: row.id,
        network: row.network,
        channelType: row.channelType,
        status: row.status,
        priority: row.priority,
        tags: row.tags,
        lastInboundAt: row.lastInboundAt,
        lastOutboundAt: row.lastOutboundAt,
      },
      items: items.map((item) => {
        const withheld =
          !includePrivate && (item.visibility === 'private' || item.direction === 'note')
        return {
          direction: item.direction,
          remoteAt: item.remoteAt,
          body: withheld ? null : (item.body ?? null),
          withheld,
        }
      }),
    })
  }
  const siteId = normalizeInboxFilters(input.filters).siteId ?? scope.authorizedSiteIds[0]
  if (siteId)
    await writeAudit(payload, {
      siteId,
      actorId: scope.actorId,
      action: 'export',
      detail: { conversations: exported.length, includePrivate },
    })
  return { includePrivate, conversations: exported }
}
