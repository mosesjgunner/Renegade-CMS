import { socialFetch } from './dispatch-boundary'
import {
  classifySendHttpError,
  engagementContextForAccount,
  plainTextOf,
  retryAfterSecondsOf,
  type EngagementContext,
  type EngagementSendOutcome,
  type SocialEngagementAdapter,
} from './engagement'
import type { NormalizedInboundItem } from './inbound'
import { registerInboundPollSource, type InboundPollPage } from './inbound-poll'

/**
 * SOI-04 tranche two — Discord bot engagement (charter §7
 * SOI-04; CAPABILITY-MATRIX: bot-visible channels only, never
 * user tokens; the message-content intent is restricted and is
 * the install's own Discord review leg).
 *
 * Reads are poll-based over the REST API (the Gateway is a
 * socket surface this sovereign polling baseline does not hold
 * open): the `messages` stream walks the operator-configured
 * guild channels from the credential envelope (`channelIds`),
 * and the `conversations` stream walks the bot's own DM channels
 * — those project as `direct` conversations with private
 * visibility. Sends are ordinary bot REST calls: replies carry a
 * `message_reference`, reactions use the documented `@me`
 * reaction endpoint, moderation delete needs the bot's
 * MANAGE_MESSAGES permission in the channel — a refusal is a
 * definitive `failed`. Discord documents no per-message hide.
 */

const apiBase = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  return (credentials.apiBase || 'https://discord.com/api/v10').replace(/\/+$/, '')
}

const botToken = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  const token = credentials.botToken || credentials.token || ''
  if (!token) throw new Error('Reconnect Discord with a bot token to use engagement.')
  return token
}

async function api(
  context: EngagementContext,
  path: string,
  init: RequestInit = {},
): Promise<{ response: Response; data: any }> {
  const response = await socialFetch(`${apiBase(context)}${path}`, {
    ...init,
    headers: {
      Authorization: `Bot ${botToken(context)}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
  const data = await response.json().catch(() => null)
  return { response, data }
}

const discordError = (data: any, status: number): string =>
  String(data?.message ?? `Discord returned HTTP ${status}`)

function pollFailure(label: string, response: Response, data: any): Error {
  const error = new Error(
    `${label} fetch failed: HTTP ${response.status} ${discordError(data, response.status)}`,
  ) as Error & { retryAfterSeconds?: number }
  if (response.status === 429)
    error.retryAfterSeconds = Number(data?.retry_after) || retryAfterSecondsOf(response) || 60
  return error
}

async function botUserId(context: EngagementContext): Promise<string> {
  if (context.externalAccountId) return context.externalAccountId
  const { response, data } = await api(context, '/users/@me')
  if (!response.ok || !data?.id)
    throw new Error('Discord engagement requires the bot user id (externalAccountId).')
  return String(data.id)
}

/* ------------------------------ polling ------------------------------ */

type ChannelCursor = {
  v: 1
  queue: string[]
  current?: { channelId: string; after?: string }
}

const decodeCursor = (cursor?: string): ChannelCursor => {
  if (!cursor) return { v: 1, queue: [] }
  try {
    const parsed = JSON.parse(cursor) as ChannelCursor
    if (parsed && parsed.v === 1 && Array.isArray(parsed.queue)) return parsed
  } catch {
    /* fresh cursor */
  }
  return { v: 1, queue: [] }
}

const configuredChannelIds = (context: EngagementContext): string[] => {
  const credentials = context.credentials ?? {}
  const raw = credentials.channelIds ?? credentials.channelId ?? ''
  const list = Array.isArray(raw) ? raw : String(raw).split(',')
  return list.map((value) => String(value).trim()).filter(Boolean)
}

function messageItem(
  message: any,
  channelId: string,
  channelType: 'public-comment' | 'direct',
): NormalizedInboundItem | null {
  if (!message?.id) return null
  return {
    remoteObjectId: String(message.id),
    eventKind: 'create',
    channelType,
    threadRemoteId: channelId,
    rootRemoteId: channelId,
    parentRemoteId: message.referenced_message?.id
      ? String(message.referenced_message.id)
      : undefined,
    participant: message.author?.id
      ? {
          providerActorId: String(message.author.id),
          displayName:
            typeof message.author.global_name === 'string' ? message.author.global_name : undefined,
          handle: typeof message.author.username === 'string' ? message.author.username : undefined,
        }
      : null,
    body: typeof message.content === 'string' ? message.content : '',
    visibility: channelType === 'direct' ? 'private' : 'public',
    remoteAt: String(message.timestamp ?? new Date().toISOString()),
    version: message.edited_timestamp
      ? Date.parse(String(message.edited_timestamp)) || undefined
      : message.timestamp
        ? Date.parse(String(message.timestamp)) || undefined
        : undefined,
    attachments: Array.isArray(message.attachments)
      ? message.attachments.map((attachment: any) => ({
          kind: 'remote-file',
          remoteUrl: typeof attachment?.url === 'string' ? attachment.url : undefined,
          filename: typeof attachment?.filename === 'string' ? attachment.filename : undefined,
          contentType:
            typeof attachment?.content_type === 'string' ? attachment.content_type : undefined,
          size: typeof attachment?.size === 'number' ? attachment.size : undefined,
        }))
      : undefined,
  }
}

async function fetchChannelPage(input: {
  account: any
  cursor?: string
  channelType: 'public-comment' | 'direct'
  resolveChannels: (context: EngagementContext) => Promise<string[]>
}): Promise<InboundPollPage> {
  const context = engagementContextForAccount(input.account)
  const ownId = await botUserId(context)
  const state = decodeCursor(input.cursor)
  if (!state.current) {
    if (!state.queue.length) {
      state.queue = await input.resolveChannels(context)
      if (!state.queue.length) return { items: [], nextCursor: undefined, complete: true }
    }
    state.current = { channelId: state.queue.shift() as string }
  }
  const { channelId } = state.current
  const query = new URLSearchParams({ limit: '100' })
  if (state.current.after) query.set('after', state.current.after)
  const { response, data } = await api(
    context,
    `/channels/${channelId}/messages?${query.toString()}`,
  )
  if (!response.ok) throw pollFailure('Discord messages', response, data)
  const messages: any[] = Array.isArray(data) ? data : []
  const items: NormalizedInboundItem[] = []
  // Discord returns newest first; project oldest first so the
  // watermark advances monotonically.
  for (const message of [...messages].reverse()) {
    if (String(message?.author?.id ?? '') === ownId) continue
    const item = messageItem(message, channelId, input.channelType)
    if (item) items.push(item)
  }
  const newestId = messages.length ? String(messages[0].id) : state.current.after
  const channelDone = messages.length < 100
  state.current = channelDone ? undefined : { channelId, after: newestId }
  const hasMore = Boolean(state.current || state.queue.length)
  return {
    items,
    nextCursor: hasMore ? JSON.stringify(state) : undefined,
    complete: !hasMore,
  }
}

export const discordEngagementAdapter: SocialEngagementAdapter = {
  network: 'discord',

  async replyPublic(context, target, text) {
    return sendMessage(context, target, text, true)
  },

  async replyPrivate(context, target, text) {
    return sendMessage(context, target, text, false)
  },

  async moderate(context, target, action) {
    if (action === 'hide')
      return {
        kind: 'unsupported',
        reason:
          'Discord documents no per-message hide for bots. Hiding stays disabled; delete (with the bot’s MANAGE_MESSAGES permission) is the documented moderation action.',
      }
    try {
      const { response, data } = await api(
        context,
        `/channels/${target.threadRemoteId}/messages/${target.itemRemoteId}`,
        { method: 'DELETE' },
      )
      if (response.ok || response.status === 404)
        return { kind: 'confirmed', remoteId: target.itemRemoteId }
      const classified = classifySendHttpError({
        network: 'Discord',
        status: response.status,
        message: discordError(data, response.status),
        dispatched: true,
      })
      return classified.kind === 'failed'
        ? { kind: 'failed', message: classified.message }
        : { kind: 'unknown', message: classified.message }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `Discord delete outcome unproven: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },

  async react(context, target, reaction) {
    try {
      const { response, data } = await api(
        context,
        `/channels/${target.threadRemoteId}/messages/${target.itemRemoteId}/reactions/${encodeURIComponent(reaction)}/@me`,
        { method: 'PUT' },
      )
      if (response.ok) return { kind: 'confirmed', remoteId: target.itemRemoteId }
      const classified = classifySendHttpError({
        network: 'Discord',
        status: response.status,
        message: discordError(data, response.status),
        dispatched: true,
        retryAfterSeconds: Number(data?.retry_after) || retryAfterSecondsOf(response),
      })
      return classified.kind === 'failed'
        ? {
            kind: 'failed',
            message: classified.message,
            retryAfterSeconds: classified.retryAfterSeconds,
          }
        : { kind: 'unknown', message: classified.message }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `Discord reaction outcome unproven: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },

  async reconcileReply(context, target, text, _actionKey, hint) {
    return reconcile(context, target, text, hint)
  },

  async reconcilePrivateReply(context, target, text, _actionKey, hint) {
    return reconcile(context, target, text, hint)
  },
}

async function sendMessage(
  context: EngagementContext,
  target: { threadRemoteId: string; itemRemoteId: string },
  text: string,
  withReference: boolean,
): Promise<EngagementSendOutcome> {
  let dispatched = false
  try {
    dispatched = true
    const { response, data } = await api(context, `/channels/${target.threadRemoteId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        content: text,
        ...(withReference ? { message_reference: { message_id: target.itemRemoteId } } : {}),
      }),
    })
    if (!response.ok) {
      const classified = classifySendHttpError({
        network: 'Discord',
        status: response.status,
        message: discordError(data, response.status),
        dispatched,
        retryAfterSeconds: Number(data?.retry_after) || retryAfterSecondsOf(response),
      })
      return classified.kind === 'failed'
        ? {
            kind: 'failed',
            message: classified.message,
            retryAfterSeconds: classified.retryAfterSeconds,
          }
        : { kind: 'unknown', message: classified.message }
    }
    if (!data?.id)
      return {
        kind: 'unknown',
        message: 'Discord response carried no message id; reconcile before any retry.',
      }
    return { kind: 'confirmed', remoteId: String(data.id) }
  } catch (error) {
    const classified = classifySendHttpError({
      network: 'Discord',
      message: error instanceof Error ? error.message : String(error),
      dispatched,
    })
    return classified.kind === 'failed'
      ? { kind: 'failed', message: classified.message }
      : { kind: 'unknown', message: classified.message }
  }
}

async function reconcile(
  context: EngagementContext,
  target: { threadRemoteId: string; itemRemoteId: string },
  text: string,
  hint?: { sinceIso?: string },
): Promise<EngagementSendOutcome> {
  try {
    const ownId = await botUserId(context)
    const { response, data } = await api(
      context,
      `/channels/${target.threadRemoteId}/messages?limit=50`,
    )
    if (!response.ok)
      return {
        kind: 'unknown',
        message: `Discord reconciliation fetch failed: HTTP ${response.status}`,
      }
    const since = hint?.sinceIso ? Date.parse(hint.sinceIso) : NaN
    const matches = (Array.isArray(data) ? data : []).filter(
      (message: any) =>
        String(message?.author?.id ?? '') === ownId &&
        plainTextOf(String(message?.content ?? '')) === plainTextOf(text) &&
        (!Number.isFinite(since) ||
          Date.parse(String(message?.timestamp ?? '')) >= since - 5 * 60_000),
    )
    if (matches.length === 1) return { kind: 'confirmed', remoteId: String(matches[0].id) }
    return {
      kind: 'unknown',
      message:
        matches.length > 1
          ? 'Multiple exact-content Discord replies are visible; the outcome stays quarantined for a reviewed disposition.'
          : 'No matching Discord reply is visible; the outcome stays quarantined.',
    }
  } catch (error) {
    return {
      kind: 'unknown',
      message: `Discord reconciliation could not confirm delivery: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

export const registerDiscordEngagement = (): void => {
  registerInboundPollSource({
    network: 'discord',
    stream: 'messages',
    fetchPage: (input) =>
      fetchChannelPage({
        ...input,
        channelType: 'public-comment',
        resolveChannels: async (context) => configuredChannelIds(context),
      }),
  })
  registerInboundPollSource({
    network: 'discord',
    stream: 'conversations',
    fetchPage: (input) =>
      fetchChannelPage({
        ...input,
        channelType: 'direct',
        resolveChannels: async (context) => {
          const { response, data } = await api(context, '/users/@me/channels')
          if (!response.ok) throw pollFailure('Discord DM channels', response, data)
          return (Array.isArray(data) ? data : [])
            .map((channel: any) => channel?.id)
            .filter((value: unknown): value is string => typeof value === 'string')
        },
      }),
  })
}
