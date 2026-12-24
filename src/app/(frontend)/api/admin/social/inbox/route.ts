import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import {
  InboxConflictError,
  addConversationNote,
  bulkInboxAction,
  createInboxView,
  createSavedReply,
  deleteInboxView,
  deleteSavedReply,
  exportInbox,
  getInboxConversation,
  getInboxSettings,
  linkParticipantToMember,
  listInboxConversations,
  listInboxViews,
  listSavedReplies,
  markConversationRead,
  nextRoundRobinAssignee,
  setConversationPriority,
  setConversationTags,
  transitionConversation,
  unlinkParticipant,
  updateInboxSettings,
  type InboxScope,
} from '@/modules/social/inbox'
import {
  decideInboxAiSuggestion,
  listConversationAiSuggestions,
  requestInboxAiSuggestion,
} from '@/modules/social/inbox-ai'

/**
 * SOI-05 — the operations inbox API (charter §7 SOI-05; gates
 * A16–A19).
 *
 * GET `?conversationId=` returns one thread (items, participants,
 * action intents, unread, advisory duplicates). GET without an id
 * returns the queue list for the operator's authorized sites,
 * plus — when `siteId` names one authorized site — that site's
 * saved views, saved replies/signatures and inbox settings.
 * Filters arrive as query params and are normalized by the inbox
 * service; a filter can narrow the grant scope, never widen it.
 *
 * POST dispatches the staff actions. Queue transitions are
 * compare-and-set on the conversation version (a lost race is a
 * 409, never a silent overwrite). Replies are NOT sent from this
 * route: outbound goes through the action-intent family on
 * /api/admin/social/inbound, so approval and honest receipts stay
 * in one place. Bulk actions are the assign/tag/resolve whitelist
 * — bulk external send does not exist here.
 *
 * SOI-08 adds the assist actions (ai-draft / ai-triage /
 * ai-suggestion-decide): they create and decide suggestion
 * records only. Accepting a suggestion has no send or queue side
 * effect on this route either.
 */

async function buildScope(request: Request): Promise<InboxScope | NextResponse> {
  const payload = await getPayload({ config: configPromise })
  const auth = await payload.auth({ headers: request.headers })
  const grant = await resolveOperatorGrantContext(payload, auth?.user)
  if (!grant.authorized || !auth?.user)
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })
  return {
    actorId: String(auth.user.id),
    isGlobalOwner: Boolean(grant.isGlobalOwner),
    authorizedSiteIds: grant.authorizedSiteIds ?? [],
  }
}

const errorResponse = (error: unknown) => {
  if (error instanceof InboxConflictError)
    return NextResponse.json({ error: error.message, conflict: true }, { status: 409 })
  const message = error instanceof Error ? error.message : 'Inbox action failed.'
  if (message.startsWith('Forbidden')) return NextResponse.json({ error: message }, { status: 403 })
  if (message.includes('not found')) return NextResponse.json({ error: message }, { status: 404 })
  return NextResponse.json({ error: message }, { status: 400 })
}

export async function GET(request: Request) {
  try {
    const scope = await buildScope(request)
    if (scope instanceof NextResponse) return scope
    const payload = await getPayload({ config: configPromise })
    const { searchParams } = new URL(request.url)
    const conversationId = searchParams.get('conversationId')
    if (conversationId) {
      const detail = await getInboxConversation(payload, scope, conversationId)
      // SOI-08: the thread view carries its AI-assist suggestions
      // (pending and decided) alongside the items and intents.
      const aiSuggestions = await listConversationAiSuggestions(payload, scope, conversationId)
      return NextResponse.json({ ...detail, aiSuggestions })
    }
    const filters: Record<string, unknown> = {}
    for (const key of [
      'siteId',
      'accountId',
      'network',
      'channelType',
      'status',
      'assigneeId',
      'priority',
      'tag',
      'search',
    ]) {
      const value = searchParams.get(key)
      if (value) filters[key] = value
    }
    if (searchParams.get('unassigned') === 'true') filters.unassigned = true
    if (searchParams.get('unreadOnly') === 'true') filters.unreadOnly = true
    if (searchParams.get('unresolvedOnly') === 'true') filters.unresolvedOnly = true
    const { rows, total } = await listInboxConversations(payload, scope, filters)
    const siteId = searchParams.get('siteId')
    const siteExtras =
      siteId && (scope.isGlobalOwner || scope.authorizedSiteIds.includes(siteId))
        ? {
            views: await listInboxViews(payload, scope, siteId),
            savedReplies: await listSavedReplies(payload, scope, siteId),
            settings: await getInboxSettings(payload, siteId),
          }
        : { views: [], savedReplies: [], settings: null }
    return NextResponse.json({ rows, total, ...siteExtras })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const scope = await buildScope(request)
    if (scope instanceof NextResponse) return scope
    const payload = await getPayload({ config: configPromise })
    const body = (await request.json().catch(() => null)) as Record<string, any> | null
    if (!body?.action) return NextResponse.json({ error: 'action is required.' }, { status: 400 })

    switch (body.action) {
      case 'transition': {
        if (!body.conversationId || typeof body.expectedVersion !== 'number' || !body.transition)
          return NextResponse.json(
            { error: 'conversationId, expectedVersion and transition are required.' },
            { status: 400 },
          )
        const updated = await transitionConversation(payload, scope, {
          conversationId: body.conversationId,
          expectedVersion: body.expectedVersion,
          action: body.transition,
          assigneeId: body.assigneeId,
          snoozeUntil: body.snoozeUntil,
          resolutionReason: body.resolutionReason,
        })
        return NextResponse.json({ conversation: updated })
      }
      case 'tags': {
        if (
          !body.conversationId ||
          typeof body.expectedVersion !== 'number' ||
          !Array.isArray(body.tags)
        )
          return NextResponse.json(
            { error: 'conversationId, expectedVersion and tags are required.' },
            { status: 400 },
          )
        const updated = await setConversationTags(payload, scope, {
          conversationId: body.conversationId,
          expectedVersion: body.expectedVersion,
          tags: body.tags,
        })
        return NextResponse.json({ conversation: updated })
      }
      case 'priority': {
        if (!body.conversationId || typeof body.expectedVersion !== 'number' || !body.priority)
          return NextResponse.json(
            { error: 'conversationId, expectedVersion and priority are required.' },
            { status: 400 },
          )
        const updated = await setConversationPriority(payload, scope, {
          conversationId: body.conversationId,
          expectedVersion: body.expectedVersion,
          priority: body.priority,
        })
        return NextResponse.json({ conversation: updated })
      }
      case 'note': {
        if (!body.conversationId || !body.body)
          return NextResponse.json(
            { error: 'conversationId and body are required.' },
            { status: 400 },
          )
        const note = await addConversationNote(payload, scope, {
          conversationId: body.conversationId,
          body: body.body,
        })
        return NextResponse.json({ note })
      }
      case 'mark-read': {
        if (!body.conversationId)
          return NextResponse.json({ error: 'conversationId is required.' }, { status: 400 })
        const state = await markConversationRead(payload, scope, {
          conversationId: body.conversationId,
          unread: body.unread === true,
        })
        return NextResponse.json({ state })
      }
      case 'bulk': {
        if (!Array.isArray(body.conversationIds) || !body.bulkAction)
          return NextResponse.json(
            { error: 'conversationIds and bulkAction are required.' },
            { status: 400 },
          )
        const result = await bulkInboxAction(payload, scope, {
          conversationIds: body.conversationIds,
          action: body.bulkAction,
          assigneeId: body.assigneeId,
          tag: body.tag,
        })
        return NextResponse.json({ result })
      }
      case 'assign-next': {
        if (!body.siteId)
          return NextResponse.json({ error: 'siteId is required.' }, { status: 400 })
        const assigneeId = await nextRoundRobinAssignee(payload, scope, body.siteId)
        return NextResponse.json({ assigneeId })
      }
      case 'saved-reply-create': {
        if (!body.siteId || !body.title || !body.body)
          return NextResponse.json(
            { error: 'siteId, title and body are required.' },
            { status: 400 },
          )
        const saved = await createSavedReply(payload, scope, {
          siteId: body.siteId,
          kind: body.kind === 'signature' ? 'signature' : 'reply',
          title: body.title,
          body: body.body,
          accountId: body.accountId,
        })
        return NextResponse.json({ savedReply: saved })
      }
      case 'saved-reply-delete': {
        if (!body.savedReplyId)
          return NextResponse.json({ error: 'savedReplyId is required.' }, { status: 400 })
        await deleteSavedReply(payload, scope, body.savedReplyId)
        return NextResponse.json({ deleted: true })
      }
      case 'view-create': {
        if (!body.siteId || !body.name)
          return NextResponse.json({ error: 'siteId and name are required.' }, { status: 400 })
        const view = await createInboxView(payload, scope, {
          siteId: body.siteId,
          name: body.name,
          filters: body.filters ?? {},
          shared: body.shared === true,
        })
        return NextResponse.json({ view })
      }
      case 'view-delete': {
        if (!body.viewId)
          return NextResponse.json({ error: 'viewId is required.' }, { status: 400 })
        await deleteInboxView(payload, scope, body.viewId)
        return NextResponse.json({ deleted: true })
      }
      case 'settings-update': {
        if (!body.siteId)
          return NextResponse.json({ error: 'siteId is required.' }, { status: 400 })
        const settings = await updateInboxSettings(payload, scope, {
          siteId: body.siteId,
          teamFeaturesEnabled: body.teamFeaturesEnabled,
          businessHours: body.businessHours,
          slaPolicy: body.slaPolicy,
          routing: body.routing,
          escalation: body.escalation,
          aiAssist: body.aiAssist,
        })
        return NextResponse.json({ settings })
      }
      case 'ai-draft': {
        // SOI-08: produce a reply-draft suggestion. Gateway when
        // a provider is configured and privacy allows, the
        // deterministic local path otherwise. Never sends.
        if (!body.conversationId)
          return NextResponse.json({ error: 'conversationId is required.' }, { status: 400 })
        const suggestion = await requestInboxAiSuggestion(payload, scope, {
          conversationId: body.conversationId,
          kind: 'reply-draft',
        })
        return NextResponse.json({ suggestion })
      }
      case 'ai-triage': {
        if (!body.conversationId)
          return NextResponse.json({ error: 'conversationId is required.' }, { status: 400 })
        const suggestion = await requestInboxAiSuggestion(payload, scope, {
          conversationId: body.conversationId,
          kind: 'triage',
        })
        return NextResponse.json({ suggestion })
      }
      case 'ai-suggestion-decide': {
        if (!body.suggestionId || !['accepted', 'dismissed'].includes(body.decision))
          return NextResponse.json(
            { error: 'suggestionId and decision (accepted | dismissed) are required.' },
            { status: 400 },
          )
        const suggestion = await decideInboxAiSuggestion(payload, scope, {
          suggestionId: body.suggestionId,
          decision: body.decision,
        })
        return NextResponse.json({ suggestion })
      }
      case 'link-participant': {
        if (!body.participantId || !body.memberId || !body.basis)
          return NextResponse.json(
            { error: 'participantId, memberId and basis are required.' },
            { status: 400 },
          )
        const participant = await linkParticipantToMember(payload, scope, {
          participantId: body.participantId,
          memberId: body.memberId,
          basis: body.basis,
          note: body.note,
        })
        return NextResponse.json({ participant })
      }
      case 'unlink-participant': {
        if (!body.participantId)
          return NextResponse.json({ error: 'participantId is required.' }, { status: 400 })
        const participant = await unlinkParticipant(payload, scope, body.participantId)
        return NextResponse.json({ participant })
      }
      case 'export': {
        const result = await exportInbox(payload, scope, {
          filters: body.filters ?? {},
          includePrivateRequested: body.includePrivate === true,
        })
        return NextResponse.json({ export: result })
      }
      default:
        return NextResponse.json({ error: `Unknown action ${body.action}.` }, { status: 400 })
    }
  } catch (error) {
    return errorResponse(error)
  }
}
