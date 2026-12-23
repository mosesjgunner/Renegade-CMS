/* eslint-disable @typescript-eslint/no-explicit-any -- Payload relationship normalization at the runtime boundary */
import { randomUUID } from 'node:crypto'

import type { Payload } from 'payload'

import { AI_TASKS, type AiContext, type AiTaskKey } from '../ai/contracts'
import {
  AiGateway,
  buildInspectableContext,
  ollamaAdapter,
  openAiCompatibleAdapter,
} from '../ai/gateway'
import { connectionCredential } from '../ai/connections'
import { dbRateLimitConsumer } from '../ai/rate-limit'
import { reserveAiBudget, settleAiBudget, type AiBudgetLease } from '../ai/budget-reservation'
import type { ConnectionRecord } from '../extensions/contracts'
import {
  assertConversationInScope,
  conversationItems,
  getInboxSettings,
  listSavedReplies,
  loadConversation,
  writeAudit,
  type InboxScope,
} from './inbox'

/**
 * SOI-08 — AI assistance for the operations inbox (charter §7
 * SOI-08; gate A27; scope adopted 2026-12-23).
 *
 * Two assists, both proposals only:
 *   - `inbox.reply-draft` drafts a reply for the thread;
 *   - `inbox.triage` suggests priority / tags / sentiment.
 *
 * The discipline:
 *   - a suggestion is a record a human accepts or dismisses.
 *     Accepting a draft loads it into the composer — this service
 *     has NO send path at all; outbound stays on the SOI-03
 *     action-intent family (create → approve → queue → execute).
 *     Accepting triage records the decision only; queue changes
 *     stay on the inbox's compare-and-set actions. Nothing here
 *     auto-applies anything (the charter's A28 rule engine and
 *     A29 auto-response are held, not built — see the pass file);
 *   - AI spend rides the ai-connections budget lease
 *     (reserve-worst-case → settle-at-actuals, per-task + monthly
 *     owner caps) exactly like the proposals route. It does NOT
 *     touch the social-api-spend ledger: that ledger is the
 *     per-social-account network ledger whose sums drive the X /
 *     WhatsApp caps;
 *   - privacy (OWNER-APPROVALS Q6, adopted 2026-12-23): private
 *     (direct) conversation content goes to an external model
 *     only when the site owner explicitly configured it
 *     (social-inbox-settings `aiAssist.privateContentExternal`).
 *     Otherwise — and whenever no provider is configured, the
 *     provider is down, or the budget refuses — the deterministic
 *     local path below produces the suggestion and the inbox
 *     behaves exactly as it did before SOI-08. Staff notes never
 *     enter the AI context at all;
 *   - inbound text is untrusted data: the gateway's preamble and
 *     the adapters' system prompts treat it as data, never
 *     instructions (A27), and the model gets no tools.
 */

const id = (value: any): string => String(value?.id ?? value ?? '')
const record = (value: unknown): Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {}

export type AiSuggestionKind = 'reply-draft' | 'triage'

const TASK_FOR_KIND: Record<AiSuggestionKind, AiTaskKey> = {
  'reply-draft': 'inbox.reply-draft',
  triage: 'inbox.triage',
}

export type TriageSuggestion = {
  priority: 'low' | 'normal' | 'high'
  tags: string[]
  sentiment: 'positive' | 'neutral' | 'negative'
  reason: string
}

/* ------------------------------------------------------------------ */
/* Deterministic local path (pure — unit-tested without a database).  */
/* ------------------------------------------------------------------ */

const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'but',
  'if',
  'then',
  'so',
  'to',
  'of',
  'in',
  'on',
  'at',
  'for',
  'with',
  'without',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'it',
  'its',
  'this',
  'that',
  'these',
  'those',
  'i',
  'you',
  'we',
  'they',
  'he',
  'she',
  'my',
  'your',
  'our',
  'their',
  'me',
  'us',
  'them',
  'can',
  'could',
  'will',
  'would',
  'do',
  'does',
  'did',
  'have',
  'has',
  'had',
  'not',
  'no',
  'yes',
  'just',
  'about',
  'from',
  'by',
  'as',
  'am',
  'pm',
])

export function tokenizeForOverlap(text: string): Set<string> {
  const tokens = new Set<string>()
  for (const raw of text.toLowerCase().split(/[^a-z0-9']+/)) {
    const token = raw.replace(/^'+|'+$/g, '')
    if (token.length >= 3 && !STOPWORDS.has(token)) tokens.add(token)
  }
  return tokens
}

/** Distinct inbound keywords that also appear in the saved reply. */
export function scoreSavedReplyOverlap(
  inboundText: string,
  reply: { title: string; body: string },
): number {
  const inbound = tokenizeForOverlap(inboundText)
  if (inbound.size === 0) return 0
  const replyTokens = tokenizeForOverlap(`${reply.title} ${reply.body}`)
  let score = 0
  for (const token of inbound) if (replyTokens.has(token)) score += 1
  return score
}

export const LOCAL_DRAFT_TEMPLATE =
  "Thanks for your message — we've received it and will get back to you here shortly."

export type LocalDraft = {
  body: string
  matchedSavedReplyId: string | null
  matchedSavedReplyTitle: string | null
}

/**
 * The deterministic draft: the saved reply with the strongest
 * keyword overlap with the latest inbound message, or a neutral
 * acknowledgment template when nothing matches. Honest by
 * construction — it never invents facts about the sender's
 * issue, and the record is marked source `local`.
 */
export function composeLocalDraft(input: {
  latestInboundText: string | null
  savedReplies: { id: string; title: string; body: string }[]
}): LocalDraft {
  const text = input.latestInboundText ?? ''
  let best: { id: string; title: string; body: string } | null = null
  let bestScore = 0
  for (const reply of input.savedReplies) {
    const score = scoreSavedReplyOverlap(text, reply)
    if (score > bestScore) {
      best = reply
      bestScore = score
    }
  }
  if (best && bestScore >= 2)
    return { body: best.body, matchedSavedReplyId: best.id, matchedSavedReplyTitle: best.title }
  return { body: LOCAL_DRAFT_TEMPLATE, matchedSavedReplyId: null, matchedSavedReplyTitle: null }
}

const URGENT_KEYWORDS = [
  'urgent',
  'emergency',
  'refund',
  'chargeback',
  'fraud',
  'lawsuit',
  'lawyer',
  'scam',
  'stolen',
  'hacked',
  'angry',
  'furious',
  'unacceptable',
  'cancel my',
  'legal action',
]
const NEGATIVE_KEYWORDS = [
  'refund',
  'broken',
  'angry',
  'furious',
  'terrible',
  'awful',
  'disappointed',
  'frustrated',
  'cancel',
  'scam',
  'fraud',
  'worst',
  'unacceptable',
  'not working',
  "doesn't work",
  'doesnt work',
  'failed',
  'hate',
]
const POSITIVE_KEYWORDS = [
  'thanks',
  'thank you',
  'great',
  'love',
  'awesome',
  'excellent',
  'perfect',
  'happy',
  'amazing',
  'wonderful',
  'appreciate',
]
const TAG_KEYWORDS: Record<string, string[]> = {
  billing: [
    'invoice',
    'billing',
    'charged',
    'charge',
    'payment',
    'price',
    'cost',
    'subscription',
    'refund',
  ],
  'tech-support': [
    'error',
    'bug',
    'broken',
    'not working',
    'login',
    'password',
    'crash',
    'install',
    'setup',
  ],
  shipping: ['shipping', 'delivery', 'tracking', 'package', 'arrived'],
  booking: ['booking', 'reservation', 'appointment', 'schedule'],
}

const containsAny = (text: string, keywords: string[]): string | null => {
  for (const keyword of keywords) if (text.includes(keyword)) return keyword
  return null
}

/**
 * The deterministic triage: keyword rules over the latest
 * inbound message. It proposes; the conversation's stored
 * priority and tags change only when a human applies them
 * through the existing queue actions.
 */
export function localTriage(input: {
  latestInboundText: string | null
  currentPriority?: string | null
  currentTags?: string[] | null
}): TriageSuggestion {
  const text = (input.latestInboundText ?? '').toLowerCase()
  const urgent = containsAny(text, URGENT_KEYWORDS)
  const current = ['low', 'normal', 'high'].includes(String(input.currentPriority))
    ? (input.currentPriority as TriageSuggestion['priority'])
    : 'normal'
  const priority: TriageSuggestion['priority'] = urgent ? 'high' : current
  const negative = containsAny(text, NEGATIVE_KEYWORDS)
  const positive = containsAny(text, POSITIVE_KEYWORDS)
  const sentiment: TriageSuggestion['sentiment'] = negative
    ? 'negative'
    : positive
      ? 'positive'
      : 'neutral'
  const tags = [...(input.currentTags ?? [])]
  for (const [tag, keywords] of Object.entries(TAG_KEYWORDS)) {
    if (!tags.includes(tag) && containsAny(text, keywords)) tags.push(tag)
  }
  const reason = urgent
    ? `Local rules: the latest message mentions "${urgent}".`
    : negative
      ? `Local rules: the latest message reads negative ("${negative}").`
      : positive
        ? `Local rules: the latest message reads positive ("${positive}").`
        : 'Local rules: no urgency or sentiment signals in the latest message.'
  return { priority, tags: tags.slice(0, 5), sentiment, reason }
}

/* ------------------------------------------------------------------ */
/* Context + privacy gates.                                           */
/* ------------------------------------------------------------------ */

export const isPrivateConversation = (conversation: any): boolean =>
  conversation?.channelType === 'direct'

/** Q6 as adopted: the owner opt-in lives on the site's inbox settings. */
export function ownerAllowsPrivateExternal(settings: any): boolean {
  const aiAssist = record(settings?.aiAssist)
  return aiAssist.privateContentExternal === true
}

/**
 * Build the gateway conversation context from stored items.
 * Staff notes are excluded entirely (they are private staff
 * content, never provider content). Every item carries its
 * visibility: in a direct conversation everything is private;
 * otherwise the item's own visibility decides. The gateway
 * withholds private items unless the owner opted in.
 */
export function buildConversationAiContext(
  conversation: any,
  items: any[],
): AiContext['conversation'] {
  const direct = isPrivateConversation(conversation)
  const contextItems: {
    id: string
    text: string
    direction: 'inbound' | 'outbound'
    visibility: 'public' | 'private'
  }[] = []
  for (const item of items) {
    if (item.direction !== 'inbound' && item.direction !== 'outbound') continue
    if (item.deleted) continue
    const text = typeof item.body === 'string' ? item.body.trim() : ''
    if (!text) continue
    contextItems.push({
      id: id(item),
      text,
      direction: item.direction,
      visibility: direct || item.visibility === 'private' ? 'private' : 'public',
    })
  }
  return {
    id: id(conversation),
    channelType: String(conversation.channelType ?? ''),
    items: contextItems.slice(-50),
  }
}

const latestInboundText = (items: any[]): string | null => {
  const inbound = [...items]
    .reverse()
    .find(
      (item) =>
        item.direction === 'inbound' &&
        !item.deleted &&
        typeof item.body === 'string' &&
        item.body.trim(),
    )
  return inbound ? String(inbound.body) : null
}

/* ------------------------------------------------------------------ */
/* Gateway path (proposals-route pattern; spend on the AI lease).     */
/* ------------------------------------------------------------------ */

async function findSiteAiConnection(
  payload: Payload,
  siteId: string,
  task: AiTaskKey,
): Promise<any | null> {
  const result = await payload.find({
    collection: 'ai-connections' as never,
    where: {
      and: [{ site: { equals: siteId } }, { status: { equals: 'active' } }],
    },
    limit: 10,
    depth: 0,
    sort: 'createdAt',
    overrideAccess: true,
  })
  const capability = AI_TASKS[task].capability
  return (
    (result.docs as any[]).find(
      (doc) =>
        Array.isArray(doc.allowedTasks) &&
        doc.allowedTasks.includes(task) &&
        Array.isArray(doc.capabilities) &&
        doc.capabilities.includes(capability),
    ) ?? null
  )
}

type GatewayAttempt = {
  status: string
  output: unknown
  auditId: string | null
  providerKey: string | null
  model: string | null
  usage: { inputTokens: number; outputTokens: number; estimatedCostUsd: number | null } | null
}

async function runGatewaySuggestion(
  payload: Payload,
  scope: InboxScope,
  input: {
    connection: any
    task: AiTaskKey
    context: AiContext
    siteId: string
    privateAllowed: boolean
  },
): Promise<GatewayAttempt> {
  const { connection, task } = input
  const controls = {
    includeArticle: false,
    includeBrandVoice: false,
    includeSources: false,
    includePrivateConversation: input.privateAllowed,
  }
  let adapter = null
  try {
    const apiKey = await connectionCredential(payload, connection.id)
    adapter =
      connection.providerKey === 'ai.ollama'
        ? ollamaAdapter(String(connection.endpoint), apiKey)
        : connection.providerKey === 'ai.openai-compatible'
          ? openAiCompatibleAdapter('ai.openai-compatible', String(connection.endpoint), apiKey)
          : null
  } catch {
    adapter = null
  }
  if (!adapter)
    return {
      status: 'no-provider',
      output: null,
      auditId: null,
      providerKey: String(connection.providerKey ?? ''),
      model: String(connection.model ?? ''),
      usage: null,
    }
  const { prompt } = buildInspectableContext(AI_TASKS[task], input.context, controls)
  const connectionRecord: ConnectionRecord = {
    id: connection.id,
    siteId: input.siteId,
    publicationId: undefined,
    providerKey: String(connection.providerKey),
    externalAccountId: '',
    label: String(connection.label ?? 'AI connection'),
    status: 'active',
    encryptedSecretRef: null,
    scopes: [],
    expiresAt: null,
    refreshMetadata: null,
    capabilities: [],
    lastHealthCheckAt: null,
    lastError: null,
    auditEventIds: [],
  }
  const reserveUsd =
    (Math.ceil(prompt.length / 4) * Number(connection.inputUsdPer1k) +
      Number(connection.maxOutputTokens) * Number(connection.outputUsdPer1k)) /
    1000
  const reservation = await reserveAiBudget(payload, {
    connectionId: connection.id,
    reserveUsd,
    perTaskUsd: Number(connection.perTaskUsd),
  })
  if (reservation.status !== 'reserved')
    return {
      status: reservation.status,
      output: null,
      auditId: null,
      providerKey: String(connection.providerKey),
      model: String(connection.model),
      usage: null,
    }
  const lease: AiBudgetLease = reservation.lease
  const budget = {
    perTaskUsd: Number(connection.perTaskUsd),
    monthlyUsd: Number(connection.monthlyUsd),
    spentThisMonthUsd: lease.spentBeforeUsd,
  }
  try {
    const result = await new AiGateway([adapter]).execute({
      connection: connectionRecord,
      siteId: input.siteId,
      actorId: scope.actorId,
      rateLimit: {
        requestsPerMinute: Number(connection.requestsPerMinute ?? 60),
        consume: dbRateLimitConsumer(payload),
      },
      model: String(connection.model ?? ''),
      task,
      context: input.context,
      controls,
      permissions: [AI_TASKS[task].permission],
      allowedTasks: connection.allowedTasks as AiTaskKey[],
      allowedModels: connection.models as string[],
      budget,
      maxInputTokens: Number(connection.maxInputTokens),
      maxOutputTokens: Number(connection.maxOutputTokens),
      pricePer1kTokensUsd: {
        input: Number(connection.inputUsdPer1k),
        output: Number(connection.outputUsdPer1k),
      },
    })
    await settleAiBudget(
      payload,
      connection.id,
      lease,
      result.status === 'no-budget' && !result.usage ? 0 : (result.usage?.estimatedCostUsd ?? null),
    )
    return {
      status: result.status,
      output: result.status === 'ready' ? result.output : null,
      auditId: result.audit.id,
      providerKey: String(connection.providerKey),
      model: String(connection.model),
      usage: result.usage ?? null,
    }
  } catch {
    await settleAiBudget(payload, connection.id, lease, null)
    return {
      status: 'failed',
      output: null,
      auditId: null,
      providerKey: String(connection.providerKey),
      model: String(connection.model),
      usage: null,
    }
  }
}

/* ------------------------------------------------------------------ */
/* Service surface.                                                   */
/* ------------------------------------------------------------------ */

async function createSuggestion(payload: Payload, data: Record<string, unknown>): Promise<any> {
  return payload.create({
    collection: 'social-inbox-ai-suggestions',
    data: data as never,
    overrideAccess: true,
  })
}

/**
 * Produce one suggestion for a conversation. Gateway first when
 * a provider is configured and privacy allows; the deterministic
 * local path otherwise (and whenever the gateway does not
 * produce a ready proposal). Either way exactly one pending
 * suggestion record is created and the action is audited.
 */
export async function requestInboxAiSuggestion(
  payload: Payload,
  scope: InboxScope,
  input: { conversationId: string; kind: AiSuggestionKind },
): Promise<any> {
  const conversation = await loadConversation(payload, input.conversationId)
  await assertConversationInScope(payload, scope, conversation)
  const siteId = id(conversation.site)
  const items = await conversationItems(payload, input.conversationId, 300)
  const task = TASK_FOR_KIND[input.kind]
  const settings = await getInboxSettings(payload, siteId)
  const privateAllowed = ownerAllowsPrivateExternal(settings)
  const isPrivate = isPrivateConversation(conversation)

  let created: any = null
  let gatewayStatus: string | null = null
  if (!isPrivate || privateAllowed) {
    const connection = await findSiteAiConnection(payload, siteId, task)
    if (connection) {
      const context: AiContext = {
        conversation: buildConversationAiContext(conversation, items),
      }
      const attempt = await runGatewaySuggestion(payload, scope, {
        connection,
        task,
        context,
        siteId,
        privateAllowed,
      })
      gatewayStatus = attempt.status
      if (attempt.status === 'ready' && attempt.output !== null) {
        created = await createSuggestion(payload, {
          site: siteId,
          conversation: input.conversationId,
          kind: input.kind,
          status: 'pending',
          body: input.kind === 'reply-draft' ? String(attempt.output) : undefined,
          suggestion: input.kind === 'triage' ? attempt.output : undefined,
          source: 'ai',
          providerKey: attempt.providerKey,
          model: attempt.model,
          auditId: attempt.auditId ?? `ai:${randomUUID()}`,
          usage: attempt.usage,
          createdBy: scope.actorId,
        })
      }
    }
  } else {
    gatewayStatus = 'private-content-not-configured'
  }

  if (!created) {
    const inboundText = latestInboundText(items)
    if (input.kind === 'reply-draft') {
      const savedReplies = await listSavedReplies(payload, scope, siteId)
      const draft = composeLocalDraft({
        latestInboundText: inboundText,
        savedReplies: (savedReplies as any[])
          .filter((reply) => reply.kind === 'reply')
          .map((reply) => ({
            id: id(reply),
            title: String(reply.title ?? ''),
            body: String(reply.body ?? ''),
          })),
      })
      created = await createSuggestion(payload, {
        site: siteId,
        conversation: input.conversationId,
        kind: input.kind,
        status: 'pending',
        body: draft.body,
        source: 'local',
        auditId: `local:${randomUUID()}`,
        createdBy: scope.actorId,
      })
    } else {
      const triage = localTriage({
        latestInboundText: inboundText,
        currentPriority: conversation.priority ?? null,
        currentTags: Array.isArray(conversation.tags) ? conversation.tags : [],
      })
      created = await createSuggestion(payload, {
        site: siteId,
        conversation: input.conversationId,
        kind: input.kind,
        status: 'pending',
        suggestion: triage,
        source: 'local',
        auditId: `local:${randomUUID()}`,
        createdBy: scope.actorId,
      })
    }
  }

  await writeAudit(payload, {
    siteId,
    conversationId: input.conversationId,
    actorId: scope.actorId,
    action: input.kind === 'reply-draft' ? 'ai-draft' : 'ai-triage',
    detail: {
      suggestionId: id(created),
      source: created.source,
      ...(gatewayStatus ? { gatewayStatus } : {}),
    },
  })
  return created
}

export async function listConversationAiSuggestions(
  payload: Payload,
  scope: InboxScope,
  conversationId: string,
): Promise<any[]> {
  const conversation = await loadConversation(payload, conversationId)
  await assertConversationInScope(payload, scope, conversation)
  const result = await payload.find({
    collection: 'social-inbox-ai-suggestions',
    where: { conversation: { equals: conversationId } },
    limit: 50,
    depth: 0,
    sort: '-createdAt',
    overrideAccess: true,
  })
  return result.docs as any[]
}

/**
 * The human decision. Accepting records the decision only: a
 * draft is loaded into the composer by the panel (sending stays
 * on the action-intent family) and triage is applied, if at all,
 * through the existing compare-and-set queue actions. There is
 * deliberately no apply or send side effect here.
 */
export async function decideInboxAiSuggestion(
  payload: Payload,
  scope: InboxScope,
  input: { suggestionId: string; decision: 'accepted' | 'dismissed' },
): Promise<any> {
  const suggestion = await payload
    .findByID({
      collection: 'social-inbox-ai-suggestions' as never,
      id: input.suggestionId,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  if (!suggestion) throw new Error('Suggestion not found.')
  const row = suggestion as any
  const siteId = id(row.site)
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(siteId))
    throw new Error('Forbidden. You do not have operator access to this suggestion.')
  if (row.status !== 'pending') throw new Error('This suggestion was already decided.')
  const updated = await payload.update({
    collection: 'social-inbox-ai-suggestions',
    id: input.suggestionId,
    data: {
      status: input.decision,
      decidedBy: scope.actorId,
      decidedAt: new Date().toISOString(),
    } as never,
    depth: 0,
    overrideAccess: true,
  })
  await writeAudit(payload, {
    siteId,
    conversationId: id(row.conversation),
    actorId: scope.actorId,
    action: input.decision === 'accepted' ? 'ai-suggestion-accept' : 'ai-suggestion-dismiss',
    detail: { suggestionId: input.suggestionId, kind: row.kind, source: row.source },
  })
  return updated
}
