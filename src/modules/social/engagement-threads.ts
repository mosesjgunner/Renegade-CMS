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
 * SOI-04 tranche two — Threads public engagement (charter §7
 * SOI-04; CAPABILITY-MATRIX refresh 2026-12-18: the Threads API
 * documents reply retrieval, reply posting and reply hiding —
 * `GET /{thread-id}/conversation`, two-step
 * `POST /{user-id}/threads` + `threads_publish`, and the reply
 * management `hide` parameter — under the threads_basic /
 * threads_content_publish / threads_manage_replies grants).
 *
 * Reads poll the account's own threads and walk each thread's
 * conversation tree (the SOI-03 Meta list-cursor state machine
 * shape). Threads has no DM surface — none is assumed
 * (CAPABILITY-MATRIX). Deleting another person's reply is not
 * documented; hide is the documented moderation action.
 */

const graphBase = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  return (credentials.graphBase || 'https://graph.threads.net/v1.0').replace(/\/+$/, '')
}

const accessToken = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  const token = credentials.accessToken || credentials.token || ''
  if (!token) throw new Error('Reconnect Threads with an access token to use engagement.')
  return token
}

async function graph(
  context: EngagementContext,
  path: string,
  init: RequestInit = {},
): Promise<{ response: Response; data: any }> {
  const response = await socialFetch(`${graphBase(context)}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken(context)}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
  const data = await response.json().catch(() => null)
  return { response, data }
}

const graphError = (data: any, status: number): string =>
  String(data?.error?.message ?? `Threads returned HTTP ${status}`)

function pollFailure(label: string, response: Response, data: any): Error {
  const error = new Error(
    `${label} fetch failed: HTTP ${response.status} ${graphError(data, response.status)}`,
  ) as Error & { retryAfterSeconds?: number }
  if (response.status === 429) error.retryAfterSeconds = retryAfterSecondsOf(response) ?? 60
  return error
}

/* ------------------------------ polling ------------------------------ */

type ListCursor = {
  v: 1
  listAfter?: string
  queue: string[]
  current?: { rootId: string; commentsAfter?: string }
}

const decodeCursor = (cursor?: string): ListCursor => {
  if (!cursor) return { v: 1, queue: [] }
  try {
    const parsed = JSON.parse(cursor) as ListCursor
    if (parsed && parsed.v === 1 && Array.isArray(parsed.queue)) return parsed
  } catch {
    /* fresh cursor */
  }
  return { v: 1, queue: [] }
}

function replyItem(entry: any, rootId: string): NormalizedInboundItem | null {
  if (!entry?.id) return null
  return {
    remoteObjectId: String(entry.id),
    eventKind: 'create',
    channelType: 'public-comment',
    threadRemoteId: rootId,
    rootRemoteId: rootId,
    parentRemoteId: entry.reply_to_id ? String(entry.reply_to_id) : undefined,
    participant:
      typeof entry.username === 'string'
        ? { providerActorId: `username:${entry.username}`, handle: entry.username }
        : null,
    body: typeof entry.text === 'string' ? entry.text : '',
    visibility: 'public',
    remoteAt: String(entry.timestamp ?? new Date().toISOString()),
    version: entry.timestamp ? Date.parse(String(entry.timestamp)) || undefined : undefined,
    remoteUrl: typeof entry.permalink === 'string' ? entry.permalink : undefined,
  }
}

async function fetchRepliesPage(input: {
  account: any
  cursor?: string
}): Promise<InboundPollPage> {
  const context = engagementContextForAccount(input.account)
  const userId = context.externalAccountId
  if (!userId) throw new Error('Threads engagement requires the user id (externalAccountId).')
  const state = decodeCursor(input.cursor)
  if (!state.current) {
    if (!state.queue.length) {
      const threads = await graph(
        context,
        `/${userId}/threads?fields=id,timestamp&limit=10${state.listAfter ? `&after=${encodeURIComponent(state.listAfter)}` : ''}`,
      )
      if (!threads.response.ok) throw pollFailure('Threads threads', threads.response, threads.data)
      state.queue = (threads.data?.data ?? [])
        .map((entry: any) => entry?.id)
        .filter((value: unknown): value is string => typeof value === 'string')
      state.listAfter = threads.data?.paging?.cursors?.after
      if (!state.queue.length) return { items: [], nextCursor: undefined, complete: true }
    }
    state.current = { rootId: state.queue.shift() as string }
  }
  const rootId = state.current.rootId
  const conversation = await graph(
    context,
    `/${rootId}/conversation?fields=id,text,username,timestamp,permalink,reply_to_id&limit=50${state.current.commentsAfter ? `&after=${encodeURIComponent(state.current.commentsAfter)}` : ''}`,
  )
  if (!conversation.response.ok)
    throw pollFailure('Threads conversation', conversation.response, conversation.data)
  const items: NormalizedInboundItem[] = []
  for (const entry of conversation.data?.data ?? []) {
    if (context.handle && entry?.username === context.handle) continue
    if (String(entry?.id ?? '') === rootId) continue
    const item = replyItem(entry, rootId)
    if (item) items.push(item)
  }
  const nextAfter = conversation.data?.paging?.cursors?.after
  const hasNextPage = Boolean(conversation.data?.paging?.next)
  state.current = hasNextPage && nextAfter ? { rootId, commentsAfter: nextAfter } : undefined
  const hasMore = Boolean(state.current || state.queue.length || state.listAfter)
  return {
    items,
    nextCursor: hasMore ? JSON.stringify(state) : undefined,
    complete: !hasMore,
  }
}

/* ------------------------------- sends ------------------------------- */

export const threadsEngagementAdapter: SocialEngagementAdapter = {
  network: 'threads',

  async replyPublic(context, target, text) {
    const userId = context.externalAccountId
    if (!userId) return { kind: 'failed', message: 'Threads engagement requires the user id.' }
    let dispatched = false
    try {
      dispatched = true
      const created = await graph(context, `/${userId}/threads`, {
        method: 'POST',
        body: JSON.stringify({
          media_type: 'TEXT',
          text,
          reply_to_id: target.itemRemoteId,
        }),
      })
      if (!created.response.ok) {
        const classified = classifySendHttpError({
          network: 'Threads',
          status: created.response.status,
          message: graphError(created.data, created.response.status),
          dispatched,
          retryAfterSeconds: retryAfterSecondsOf(created.response),
        })
        return classified.kind === 'failed'
          ? {
              kind: 'failed',
              message: classified.message,
              retryAfterSeconds: classified.retryAfterSeconds,
            }
          : { kind: 'unknown', message: classified.message }
      }
      const creationId = created.data?.id
      if (!creationId)
        return {
          kind: 'unknown',
          message: 'Threads reply container carried no id; reconcile before any retry.',
        }
      const published = await graph(context, `/${userId}/threads_publish`, {
        method: 'POST',
        body: JSON.stringify({ creation_id: creationId }),
      })
      if (!published.response.ok || !published.data?.id)
        return {
          kind: 'unknown',
          message:
            'Threads reply container was created but publishing is unproven; reconcile before any retry.',
        }
      return { kind: 'confirmed', remoteId: String(published.data.id) }
    } catch (error) {
      const classified = classifySendHttpError({
        network: 'Threads',
        message: error instanceof Error ? error.message : String(error),
        dispatched,
      })
      return classified.kind === 'failed'
        ? { kind: 'failed', message: classified.message }
        : { kind: 'unknown', message: classified.message }
    }
  },

  async moderate(context, target, action) {
    if (action === 'delete')
      return {
        kind: 'unsupported',
        reason:
          'Threads documents hiding replies, not deleting another person’s reply. Delete stays disabled; hide is the documented moderation action.',
      }
    try {
      const { response, data } = await graph(context, `/${target.itemRemoteId}?hide=true`, {
        method: 'POST',
      })
      if (response.ok && data?.success !== false)
        return { kind: 'confirmed', remoteId: target.itemRemoteId }
      const classified = classifySendHttpError({
        network: 'Threads',
        status: response.status,
        message: graphError(data, response.status),
        dispatched: true,
      })
      return classified.kind === 'failed'
        ? { kind: 'failed', message: classified.message }
        : { kind: 'unknown', message: classified.message }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `Threads hide outcome unproven: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },

  async reconcileReply(context, target, text) {
    try {
      const { response, data } = await graph(
        context,
        `/${target.threadRemoteId}/conversation?fields=id,text,username,timestamp&limit=50`,
      )
      if (!response.ok)
        return {
          kind: 'unknown',
          message: `Threads reconciliation fetch failed: HTTP ${response.status}`,
        }
      const matches = (data?.data ?? []).filter(
        (entry: any) =>
          context.handle &&
          entry?.username === context.handle &&
          plainTextOf(String(entry?.text ?? '')) === plainTextOf(text),
      )
      if (matches.length === 1) return { kind: 'confirmed', remoteId: String(matches[0].id) }
      return {
        kind: 'unknown',
        message:
          matches.length > 1
            ? 'Multiple exact-content Threads replies are visible; the outcome stays quarantined.'
            : 'No matching Threads reply is visible; the outcome stays quarantined.',
      }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `Threads reconciliation could not confirm delivery: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },
}

export const registerThreadsEngagement = (): void => {
  registerInboundPollSource({
    network: 'threads',
    stream: 'replies',
    fetchPage: fetchRepliesPage,
  })
}
