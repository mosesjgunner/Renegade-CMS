import { socialFetch } from './dispatch-boundary'
import {
  classifySendHttpError,
  engagementContextForAccount,
  retryAfterSecondsOf,
  type EngagementContext,
  type EngagementSendOutcome,
  type SocialEngagementAdapter,
} from './engagement'
import {
  registerInboundNormalizer,
  type InboundNormalizer,
  type NormalizedInboundItem,
} from './inbound'
import { registerInboundPollSource, type InboundPollPage } from './inbound-poll'

/**
 * SOI-04 tranche two — Telegram bot engagement (charter §7
 * SOI-04; CAPABILITY-MATRIX: read/reply/DM documented, bot
 * contexts only; privacy mode and reply windows apply).
 *
 * Inbound arrives two ways over the same update shape: the
 * SOI-02 webhook (secret-token verified) via the normalizer
 * below, and the polling baseline via `getUpdates` with the
 * checkpoint carrying the next offset. A Telegram bot never
 * receives its own messages as updates, so no own-message
 * exclusion is needed on either path. Private chats project as
 * `direct` conversations with private visibility; group and
 * supergroup chats project as public-comment conversations keyed
 * on the chat (plus the forum topic when present).
 *
 * Sends use the Bot API directly: replies carry
 * `reply_parameters` so they thread onto the target message;
 * private replies go to the private chat. Moderation is
 * `deleteMessage` (the bot needs admin rights in groups; a
 * provider refusal is a definitive `failed`, never dressed up).
 * Telegram has no per-message hide, and a bot cannot re-read chat
 * history, so reconciliation honestly stays `unknown` — the
 * quarantine is the truthful state, not a gap to paper over.
 */

const apiBase = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  return (credentials.apiBase || 'https://api.telegram.org').replace(/\/+$/, '')
}

const botToken = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  const token = credentials.botToken || credentials.token || ''
  if (!token) throw new Error('Reconnect Telegram with a bot token to use engagement.')
  return token
}

async function botApi(
  context: EngagementContext,
  method: string,
  body?: Record<string, unknown>,
): Promise<{ response: Response; data: any }> {
  const response = await socialFetch(`${apiBase(context)}/bot${botToken(context)}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  const data = await response.json().catch(() => null)
  return { response, data }
}

const telegramError = (data: any, status: number): string =>
  String(data?.description ?? `Telegram returned HTTP ${status}`)

function pollFailure(response: Response, data: any): Error {
  const error = new Error(
    `Telegram getUpdates failed: HTTP ${response.status} ${telegramError(data, response.status)}`,
  ) as Error & { retryAfterSeconds?: number }
  if (response.status === 429)
    error.retryAfterSeconds =
      Number(data?.parameters?.retry_after) || retryAfterSecondsOf(response) || 60
  return error
}

/* --------------------------- update mapping --------------------------- */

const record = (value: unknown): Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {}

const threadIdOf = (chat: Record<string, any>, message: Record<string, any>): string => {
  const chatId = String(chat.id ?? '')
  const topic = message.message_thread_id
  return typeof topic === 'number' && chat.type !== 'private' ? `${chatId}:topic:${topic}` : chatId
}

const chatIdOf = (threadRemoteId: string): string => threadRemoteId.split(':topic:')[0] ?? ''
const topicOf = (threadRemoteId: string): number | undefined => {
  const part = threadRemoteId.split(':topic:')[1]
  const parsed = part ? Number(part) : NaN
  return Number.isFinite(parsed) ? parsed : undefined
}

function messageItem(
  message: Record<string, any>,
  eventKind: 'create' | 'edit',
): NormalizedInboundItem | null {
  const chat = record(message.chat)
  const from = record(message.from)
  if (message.message_id === undefined || chat.id === undefined) return null
  const isPrivate = chat.type === 'private'
  const replyTo = record(message.reply_to_message)
  const text =
    typeof message.text === 'string'
      ? message.text
      : typeof message.caption === 'string'
        ? message.caption
        : ''
  return {
    remoteObjectId: String(message.message_id),
    eventKind,
    channelType: isPrivate ? 'direct' : 'public-comment',
    threadRemoteId: threadIdOf(chat, message),
    rootRemoteId: threadIdOf(chat, message),
    parentRemoteId: replyTo.message_id !== undefined ? String(replyTo.message_id) : undefined,
    participant: from.id
      ? {
          providerActorId: String(from.id),
          displayName:
            [from.first_name, from.last_name]
              .filter((part) => typeof part === 'string' && part)
              .join(' ') || undefined,
          handle: typeof from.username === 'string' ? from.username : undefined,
        }
      : null,
    body: text,
    visibility: isPrivate ? 'private' : 'public',
    remoteAt: new Date(Number(message.date ?? 0) * 1000 || Date.now()).toISOString(),
    version: Number(message.edit_date ?? message.date ?? 0) * 1000 || undefined,
  }
}

export const telegramUpdateItems = (update: unknown): NormalizedInboundItem[] => {
  const root = record(update)
  const items: NormalizedInboundItem[] = []
  if (root.message) {
    const item = messageItem(record(root.message), 'create')
    if (item) items.push(item)
  }
  if (root.edited_message) {
    const item = messageItem(record(root.edited_message), 'edit')
    if (item) items.push(item)
  }
  return items
}

export const telegramWebhookNormalizer: InboundNormalizer = (unitPayload) =>
  telegramUpdateItems(unitPayload)

/* ------------------------------ polling ------------------------------ */

async function fetchUpdatesPage(input: {
  account: any
  cursor?: string
}): Promise<InboundPollPage> {
  const context = engagementContextForAccount(input.account)
  const offset = input.cursor ? Number(input.cursor) : undefined
  const { response, data } = await botApi(context, 'getUpdates', {
    ...(Number.isFinite(offset) ? { offset } : {}),
    limit: 100,
    allowed_updates: ['message', 'edited_message'],
  })
  if (!response.ok || data?.ok !== true) throw pollFailure(response, data)
  const updates: any[] = Array.isArray(data.result) ? data.result : []
  const items: NormalizedInboundItem[] = []
  let maxUpdateId: number | undefined
  for (const update of updates) {
    if (typeof update?.update_id === 'number')
      maxUpdateId = Math.max(maxUpdateId ?? 0, update.update_id)
    items.push(...telegramUpdateItems(update))
  }
  return {
    items,
    nextCursor: maxUpdateId !== undefined ? String(maxUpdateId + 1) : undefined,
    complete: updates.length < 100,
  }
}

/* ------------------------------- sends ------------------------------- */

const sendOutcome = (
  label: string,
  response: Response,
  data: any,
  dispatched: boolean,
): EngagementSendOutcome => {
  if (response.ok && data?.ok === true && data.result?.message_id !== undefined)
    return { kind: 'confirmed', remoteId: String(data.result.message_id) }
  if (response.ok && data?.ok === true)
    return {
      kind: 'unknown',
      message: `${label} response carried no message id; the outcome stays quarantined.`,
    }
  const classified = classifySendHttpError({
    network: 'Telegram',
    status: response.status,
    message: telegramError(data, response.status),
    dispatched,
    retryAfterSeconds: Number(data?.parameters?.retry_after) || retryAfterSecondsOf(response),
  })
  return classified.kind === 'failed'
    ? {
        kind: 'failed',
        message: classified.message,
        retryAfterSeconds: classified.retryAfterSeconds,
      }
    : { kind: 'unknown', message: classified.message }
}

export const telegramEngagementAdapter: SocialEngagementAdapter = {
  network: 'telegram',

  async replyPublic(context, target, text) {
    let dispatched = false
    try {
      dispatched = true
      const { response, data } = await botApi(context, 'sendMessage', {
        chat_id: chatIdOf(target.threadRemoteId),
        text,
        ...(topicOf(target.threadRemoteId)
          ? { message_thread_id: topicOf(target.threadRemoteId) }
          : {}),
        reply_parameters: { message_id: Number(target.itemRemoteId) },
      })
      return sendOutcome('Telegram reply', response, data, dispatched)
    } catch (error) {
      const classified = classifySendHttpError({
        network: 'Telegram',
        message: error instanceof Error ? error.message : String(error),
        dispatched,
      })
      return classified.kind === 'failed'
        ? { kind: 'failed', message: classified.message }
        : { kind: 'unknown', message: classified.message }
    }
  },

  async replyPrivate(context, target, text) {
    let dispatched = false
    try {
      dispatched = true
      const { response, data } = await botApi(context, 'sendMessage', {
        chat_id: chatIdOf(target.threadRemoteId),
        text,
      })
      return sendOutcome('Telegram private reply', response, data, dispatched)
    } catch (error) {
      const classified = classifySendHttpError({
        network: 'Telegram',
        message: error instanceof Error ? error.message : String(error),
        dispatched,
      })
      return classified.kind === 'failed'
        ? { kind: 'failed', message: classified.message }
        : { kind: 'unknown', message: classified.message }
    }
  },

  async moderate(context, target, action) {
    if (action === 'hide')
      return {
        kind: 'unsupported',
        reason:
          'Telegram documents no per-message hide for bot accounts. Hiding stays disabled; delete is the documented moderation action.',
      }
    try {
      const { response, data } = await botApi(context, 'deleteMessage', {
        chat_id: chatIdOf(target.threadRemoteId),
        message_id: Number(target.itemRemoteId),
      })
      if (response.ok && data?.ok === true)
        return { kind: 'confirmed', remoteId: target.itemRemoteId }
      const classified = classifySendHttpError({
        network: 'Telegram',
        status: response.status,
        message: telegramError(data, response.status),
        dispatched: true,
      })
      return classified.kind === 'failed'
        ? { kind: 'failed', message: classified.message }
        : { kind: 'unknown', message: classified.message }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `Telegram delete outcome unproven: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },

  async react(context, target, reaction) {
    try {
      const { response, data } = await botApi(context, 'setMessageReaction', {
        chat_id: chatIdOf(target.threadRemoteId),
        message_id: Number(target.itemRemoteId),
        reaction: [{ type: 'emoji', emoji: reaction }],
      })
      if (response.ok && data?.ok === true)
        return { kind: 'confirmed', remoteId: target.itemRemoteId }
      const classified = classifySendHttpError({
        network: 'Telegram',
        status: response.status,
        message: telegramError(data, response.status),
        dispatched: true,
      })
      return classified.kind === 'failed'
        ? { kind: 'failed', message: classified.message }
        : { kind: 'unknown', message: classified.message }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `Telegram reaction outcome unproven: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },

  async reconcileReply() {
    return {
      kind: 'unknown',
      message:
        'Telegram bots cannot re-read chat history, so a lost send cannot be proven or disproven after the fact. The outcome stays quarantined for a reviewed disposition.',
    }
  },

  async reconcilePrivateReply() {
    return {
      kind: 'unknown',
      message:
        'Telegram bots cannot re-read chat history, so a lost private send cannot be proven or disproven after the fact. The outcome stays quarantined for a reviewed disposition.',
    }
  },
}

export const registerTelegramEngagement = (): void => {
  registerInboundNormalizer('telegram', telegramWebhookNormalizer)
  registerInboundPollSource({
    network: 'telegram',
    stream: 'updates',
    fetchPage: fetchUpdatesPage,
  })
}
