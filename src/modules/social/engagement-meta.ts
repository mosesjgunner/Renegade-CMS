import { socialFetch } from './dispatch-boundary'
import {
  classifySendHttpError,
  engagementContextForAccount,
  retryAfterSecondsOf,
  type EngagementContext,
  type SocialEngagementAdapter,
} from './engagement'
import {
  registerInboundNormalizer,
  type InboundNormalizer,
  type NormalizedInboundItem,
} from './inbound'
import { registerInboundPollSource, type InboundPollPage } from './inbound-poll'

/**
 * SOI-03 tranche one — Facebook Pages + Instagram professional
 * public engagement (charter §7 SOI-03; CAPABILITY-MATRIX: read /
 * reply / moderate documented but REVIEW-GATED — the capability
 * snapshot keeps these cells review-gated, so nothing here is
 * effective until the install's own Meta app review grants them;
 * Q3 hybrid ruling: polling is the baseline, webhooks verify
 * against the install's own app secret).
 *
 * Webhook normalizers consume the per-entry unit payload the
 * SOI-02 Meta verifier splits out: Facebook `feed` changes with
 * item=comment, and Instagram `comments` / `mentions` changes.
 * Non-comment feed items (posts, reactions, shares) are the
 * publishing surface or out of tranche scope and are not
 * projected. Poll sources walk recent posts/media and their
 * comments with an opaque JSON cursor, mirroring the YouTube
 * state machine. No Facebook Groups automation (charter).
 */

const graphBase = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  return (
    credentials.graphBase ||
    credentials.service ||
    'https://graph.facebook.com/v20.0'
  ).replace(/\/+$/, '')
}

const pageToken = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  const token = credentials.pageToken || credentials.accessToken || ''
  if (!token) throw new Error('Reconnect the Meta account with a Page access token for engagement.')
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
      Authorization: `Bearer ${pageToken(context)}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
  const data = await response.json().catch(() => null)
  return { response, data }
}

const graphErrorMessage = (data: any, status: number): string =>
  String(data?.error?.message ?? `Graph API returned HTTP ${status}`)

function pollFailure(label: string, response: Response, data: any): Error {
  const error = new Error(
    `${label} fetch failed: HTTP ${response.status} ${graphErrorMessage(data, response.status)}`,
  ) as Error & {
    retryAfterSeconds?: number
  }
  if (response.status === 429 || data?.error?.code === 4 || data?.error?.code === 17)
    error.retryAfterSeconds = retryAfterSecondsOf(response) ?? 60
  return error
}

/* --------------------------- normalizers --------------------------- */

const record = (value: unknown): Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {}

const verbKind = (verb: unknown): 'create' | 'edit' | 'delete' =>
  verb === 'edited' || verb === 'edit'
    ? 'edit'
    : verb === 'remove' || verb === 'delete'
      ? 'delete'
      : 'create'

/**
 * SOI-04 — private messaging events ride the same webhook entry
 * as `messaging` arrays (Messenger for Pages, Instagram
 * messaging for IG). Echoes are the account's own sends and are
 * skipped — outbound items are projected by the intent executor
 * with their receipts, never re-ingested as inbound. Private
 * items carry private visibility end to end (CONTRACTS §4).
 */
function messagingItems(entry: Record<string, any>, ownId: string): NormalizedInboundItem[] {
  const items: NormalizedInboundItem[] = []
  for (const event of Array.isArray(entry.messaging) ? entry.messaging : []) {
    const wrapped = record(event)
    const sender = record(wrapped.sender)
    const message = record(wrapped.message)
    const mid = typeof message.mid === 'string' ? message.mid : ''
    const senderId = typeof sender.id === 'string' ? sender.id : ''
    if (!mid || !senderId || senderId === ownId) continue
    if (message.is_echo === true) continue
    const timestamp = typeof wrapped.timestamp === 'number' ? wrapped.timestamp : 0
    items.push({
      remoteObjectId: mid,
      eventKind: 'create',
      channelType: 'direct',
      threadRemoteId: senderId,
      rootRemoteId: senderId,
      participant: { providerActorId: senderId },
      body: typeof message.text === 'string' ? message.text : '',
      visibility: 'private',
      remoteAt: timestamp ? new Date(timestamp).toISOString() : new Date().toISOString(),
      version: timestamp || undefined,
    })
  }
  return items
}

export const facebookWebhookNormalizer: InboundNormalizer = (unitPayload) => {
  const entry = record(unitPayload)
  const items: NormalizedInboundItem[] = [
    ...messagingItems(entry, typeof entry.id === 'string' ? entry.id : ''),
  ]
  for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
    const wrapped = record(change)
    if (wrapped.field !== 'feed') continue
    const value = record(wrapped.value)
    if (value.item !== 'comment') continue
    const commentId = typeof value.comment_id === 'string' ? value.comment_id : ''
    const postId = typeof value.post_id === 'string' ? value.post_id : ''
    if (!commentId || !postId) continue
    const parentId = typeof value.parent_id === 'string' ? value.parent_id : ''
    const created = typeof value.created_time === 'number' ? value.created_time : 0
    const from = record(value.from)
    items.push({
      remoteObjectId: commentId,
      eventKind: verbKind(value.verb),
      channelType: 'public-comment',
      threadRemoteId: postId,
      rootRemoteId: postId,
      parentRemoteId: parentId && parentId !== postId ? parentId : undefined,
      participant: from.id
        ? {
            providerActorId: String(from.id),
            displayName: typeof from.name === 'string' ? from.name : undefined,
          }
        : null,
      body: typeof value.message === 'string' ? value.message : '',
      visibility: 'public',
      remoteAt: created ? new Date(created * 1000).toISOString() : new Date().toISOString(),
      version: created ? created * 1000 : undefined,
    })
  }
  return items
}

export const instagramWebhookNormalizer: InboundNormalizer = (unitPayload) => {
  const entry = record(unitPayload)
  const items: NormalizedInboundItem[] = [
    ...messagingItems(entry, typeof entry.id === 'string' ? entry.id : ''),
  ]
  for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
    const wrapped = record(change)
    const value = record(wrapped.value)
    if (wrapped.field === 'comments') {
      const commentId = typeof value.id === 'string' ? value.id : ''
      const media = record(value.media)
      const mediaId = typeof media.id === 'string' ? media.id : ''
      if (!commentId || !mediaId) continue
      const from = record(value.from)
      const timestamp = typeof value.timestamp === 'string' ? value.timestamp : undefined
      items.push({
        remoteObjectId: commentId,
        eventKind: 'create',
        channelType: 'public-comment',
        threadRemoteId: mediaId,
        rootRemoteId: mediaId,
        parentRemoteId: typeof value.parent_id === 'string' ? value.parent_id : undefined,
        participant: from.id
          ? {
              providerActorId: String(from.id),
              displayName: typeof from.username === 'string' ? from.username : undefined,
              handle: typeof from.username === 'string' ? from.username : undefined,
            }
          : null,
        body: typeof value.text === 'string' ? value.text : '',
        visibility: 'public',
        remoteAt: timestamp ?? new Date().toISOString(),
        version: timestamp ? Date.parse(timestamp) || undefined : undefined,
      })
    } else if (wrapped.field === 'mentions') {
      const mediaId = typeof value.media_id === 'string' ? value.media_id : ''
      const commentId = typeof value.comment_id === 'string' ? value.comment_id : ''
      if (!mediaId || !commentId) continue
      // A mention change carries identity, not content: the item
      // lands durably with an empty body and the comments poll
      // fills the text in (same canonical key). Never invent text.
      items.push({
        remoteObjectId: commentId,
        eventKind: 'create',
        channelType: 'mention',
        threadRemoteId: mediaId,
        rootRemoteId: mediaId,
        body: '',
        visibility: 'public',
        remoteAt: new Date().toISOString(),
      })
    }
  }
  return items
}

/* ------------------------------ polling ----------------------------- */

type ListCursor = {
  v: 1
  listAfter?: string
  queue: string[]
  current?: { rootId: string; commentsAfter?: string }
}

const decodeListCursor = (cursor?: string): ListCursor => {
  if (!cursor) return { v: 1, queue: [] }
  try {
    const parsed = JSON.parse(cursor) as ListCursor
    if (parsed && parsed.v === 1 && Array.isArray(parsed.queue)) return parsed
  } catch {
    /* fresh cursor */
  }
  return { v: 1, queue: [] }
}

const COMMENT_FIELDS_FACEBOOK =
  'id,message,from{id,name},created_time,permalink_url,parent,comment_count,comments.limit(50){id,message,from{id,name},created_time,permalink_url,parent}'

function facebookCommentItem(
  comment: any,
  postId: string,
  parentId?: string,
): NormalizedInboundItem | null {
  if (!comment?.id) return null
  return {
    remoteObjectId: String(comment.id),
    eventKind: 'create',
    channelType: 'public-comment',
    threadRemoteId: postId,
    rootRemoteId: postId,
    parentRemoteId: parentId,
    participant: comment.from?.id
      ? {
          providerActorId: String(comment.from.id),
          displayName: typeof comment.from.name === 'string' ? comment.from.name : undefined,
        }
      : null,
    body: typeof comment.message === 'string' ? comment.message : '',
    visibility: 'public',
    remoteAt: String(comment.created_time ?? new Date().toISOString()),
    version: comment.created_time
      ? Date.parse(String(comment.created_time)) || undefined
      : undefined,
    remoteUrl: typeof comment.permalink_url === 'string' ? comment.permalink_url : undefined,
  }
}

async function fetchFacebookCommentsPage(input: {
  account: any
  cursor?: string
}): Promise<InboundPollPage> {
  const context = engagementContextForAccount(input.account)
  const pageId = context.externalAccountId
  if (!pageId) throw new Error('Facebook engagement requires the Page id (externalAccountId).')
  const state = decodeListCursor(input.cursor)
  if (!state.current) {
    if (!state.queue.length) {
      const posts = await graph(
        context,
        `/${pageId}/posts?fields=id,created_time&limit=10${state.listAfter ? `&after=${encodeURIComponent(state.listAfter)}` : ''}`,
      )
      if (!posts.response.ok) throw pollFailure('Facebook posts', posts.response, posts.data)
      state.queue = (posts.data?.data ?? [])
        .map((post: any) => post?.id)
        .filter((value: unknown): value is string => typeof value === 'string')
      state.listAfter = posts.data?.paging?.cursors?.after
      if (!state.queue.length) return { items: [], nextCursor: undefined, complete: true }
    }
    state.current = { rootId: state.queue.shift() as string }
  }
  const postId = state.current.rootId
  const comments = await graph(
    context,
    `/${postId}/comments?fields=${encodeURIComponent(COMMENT_FIELDS_FACEBOOK)}&limit=50${state.current.commentsAfter ? `&after=${encodeURIComponent(state.current.commentsAfter)}` : ''}`,
  )
  if (!comments.response.ok)
    throw pollFailure('Facebook comments', comments.response, comments.data)
  const items: NormalizedInboundItem[] = []
  for (const comment of comments.data?.data ?? []) {
    if (String(comment?.from?.id ?? '') === pageId) continue
    const item = facebookCommentItem(comment, postId)
    if (item) items.push(item)
    for (const reply of comment?.comments?.data ?? []) {
      if (String(reply?.from?.id ?? '') === pageId) continue
      const replyItem = facebookCommentItem(reply, postId, String(comment.id))
      if (replyItem) items.push(replyItem)
    }
  }
  const nextAfter = comments.data?.paging?.cursors?.after
  const hasNextPage = Boolean(comments.data?.paging?.next)
  state.current =
    hasNextPage && nextAfter ? { rootId: postId, commentsAfter: nextAfter } : undefined
  const hasMore = Boolean(state.current || state.queue.length || state.listAfter)
  return {
    items,
    nextCursor: hasMore ? JSON.stringify(state) : undefined,
    complete: !hasMore,
  }
}

const COMMENT_FIELDS_INSTAGRAM =
  'id,text,username,timestamp,from{id,username},replies.limit(50){id,text,username,timestamp,from{id,username}}'

function instagramCommentItem(
  comment: any,
  mediaId: string,
  parentId?: string,
): NormalizedInboundItem | null {
  if (!comment?.id) return null
  return {
    remoteObjectId: String(comment.id),
    eventKind: 'create',
    channelType: 'public-comment',
    threadRemoteId: mediaId,
    rootRemoteId: mediaId,
    parentRemoteId: parentId,
    participant: comment.from?.id
      ? {
          providerActorId: String(comment.from.id),
          displayName:
            typeof comment.from.username === 'string' ? comment.from.username : undefined,
          handle: typeof comment.from.username === 'string' ? comment.from.username : undefined,
        }
      : comment.username
        ? {
            providerActorId: `username:${String(comment.username)}`,
            handle: String(comment.username),
          }
        : null,
    body: typeof comment.text === 'string' ? comment.text : '',
    visibility: 'public',
    remoteAt: String(comment.timestamp ?? new Date().toISOString()),
    version: comment.timestamp ? Date.parse(String(comment.timestamp)) || undefined : undefined,
  }
}

async function fetchInstagramCommentsPage(input: {
  account: any
  cursor?: string
}): Promise<InboundPollPage> {
  const context = engagementContextForAccount(input.account)
  const igId = context.externalAccountId
  if (!igId) throw new Error('Instagram engagement requires the IG user id (externalAccountId).')
  const state = decodeListCursor(input.cursor)
  if (!state.current) {
    if (!state.queue.length) {
      const media = await graph(
        context,
        `/${igId}/media?fields=id,timestamp&limit=10${state.listAfter ? `&after=${encodeURIComponent(state.listAfter)}` : ''}`,
      )
      if (!media.response.ok) throw pollFailure('Instagram media', media.response, media.data)
      state.queue = (media.data?.data ?? [])
        .map((entry: any) => entry?.id)
        .filter((value: unknown): value is string => typeof value === 'string')
      state.listAfter = media.data?.paging?.cursors?.after
      if (!state.queue.length) return { items: [], nextCursor: undefined, complete: true }
    }
    state.current = { rootId: state.queue.shift() as string }
  }
  const mediaId = state.current.rootId
  const comments = await graph(
    context,
    `/${mediaId}/comments?fields=${encodeURIComponent(COMMENT_FIELDS_INSTAGRAM)}&limit=50${state.current.commentsAfter ? `&after=${encodeURIComponent(state.current.commentsAfter)}` : ''}`,
  )
  if (!comments.response.ok)
    throw pollFailure('Instagram comments', comments.response, comments.data)
  const items: NormalizedInboundItem[] = []
  for (const comment of comments.data?.data ?? []) {
    if (String(comment?.from?.id ?? '') === igId) continue
    const item = instagramCommentItem(comment, mediaId)
    if (item) items.push(item)
    for (const reply of comment?.replies?.data ?? []) {
      if (String(reply?.from?.id ?? '') === igId) continue
      const replyItem = instagramCommentItem(reply, mediaId, String(comment.id))
      if (replyItem) items.push(replyItem)
    }
  }
  const nextAfter = comments.data?.paging?.cursors?.after
  const hasNextPage = Boolean(comments.data?.paging?.next)
  state.current =
    hasNextPage && nextAfter ? { rootId: mediaId, commentsAfter: nextAfter } : undefined
  const hasMore = Boolean(state.current || state.queue.length || state.listAfter)
  return {
    items,
    nextCursor: hasMore ? JSON.stringify(state) : undefined,
    complete: !hasMore,
  }
}

/* --------------------- private conversations --------------------- */

/**
 * SOI-04 — Messenger / Instagram DM polling (the sovereign
 * baseline for private conversations, same posture as comments).
 * Conversations are keyed on the participant's scoped id
 * (PSID / IGSID) — the one identity the webhook path and the
 * poll path share, so both converge on one conversation record.
 * The provider conversation id lives only in the poll cursor.
 * Everything here projects with private visibility (CONTRACTS
 * §4): private items never appear in public surfaces.
 */

type ConversationCursor = {
  v: 1
  listAfter?: string
  queue: { conversationId: string; participantId: string; participantName?: string }[]
  current?: { conversationId: string; participantId: string; messagesAfter?: string }
}

const decodeConversationCursor = (cursor?: string): ConversationCursor => {
  if (!cursor) return { v: 1, queue: [] }
  try {
    const parsed = JSON.parse(cursor) as ConversationCursor
    if (parsed && parsed.v === 1 && Array.isArray(parsed.queue)) return parsed
  } catch {
    /* fresh cursor */
  }
  return { v: 1, queue: [] }
}

async function fetchMetaConversationsPage(input: {
  account: any
  cursor?: string
  network: 'facebook' | 'instagram'
}): Promise<InboundPollPage> {
  const context = engagementContextForAccount(input.account)
  const ownId = context.externalAccountId
  if (!ownId)
    throw new Error(
      `${input.network === 'facebook' ? 'Facebook' : 'Instagram'} messaging requires the account id (externalAccountId).`,
    )
  const platform = input.network === 'facebook' ? 'messenger' : 'instagram'
  const participantField = input.network === 'facebook' ? 'senders' : 'participants'
  const state = decodeConversationCursor(input.cursor)
  if (!state.current) {
    if (!state.queue.length) {
      const conversations = await graph(
        context,
        `/${ownId}/conversations?platform=${platform}&fields=${participantField},updated_time&limit=10${state.listAfter ? `&after=${encodeURIComponent(state.listAfter)}` : ''}`,
      )
      if (!conversations.response.ok)
        throw pollFailure(
          `${input.network} conversations`,
          conversations.response,
          conversations.data,
        )
      for (const conversation of conversations.data?.data ?? []) {
        const participants: any[] = conversation?.[participantField]?.data ?? []
        const other = participants.find((person: any) => String(person?.id ?? '') !== ownId)
        if (!conversation?.id || !other?.id) continue
        state.queue.push({
          conversationId: String(conversation.id),
          participantId: String(other.id),
          participantName: typeof other.name === 'string' ? other.name : undefined,
        })
      }
      state.listAfter = conversations.data?.paging?.cursors?.after
      if (!state.queue.length) return { items: [], nextCursor: undefined, complete: true }
    }
    const next = state.queue.shift() as ConversationCursor['queue'][number]
    state.current = { conversationId: next.conversationId, participantId: next.participantId }
  }
  const { conversationId, participantId } = state.current
  const messages = await graph(
    context,
    `/${conversationId}/messages?fields=message,from,created_time&limit=25${state.current.messagesAfter ? `&after=${encodeURIComponent(state.current.messagesAfter)}` : ''}`,
  )
  if (!messages.response.ok)
    throw pollFailure('Meta conversation messages', messages.response, messages.data)
  const items: NormalizedInboundItem[] = []
  for (const message of messages.data?.data ?? []) {
    if (!message?.id || String(message?.from?.id ?? '') === ownId) continue
    items.push({
      remoteObjectId: String(message.id),
      eventKind: 'create',
      channelType: 'direct',
      threadRemoteId: participantId,
      rootRemoteId: participantId,
      participant: message.from?.id
        ? {
            providerActorId: String(message.from.id),
            displayName: typeof message.from.name === 'string' ? message.from.name : undefined,
          }
        : null,
      body: typeof message.message === 'string' ? message.message : '',
      visibility: 'private',
      remoteAt: String(message.created_time ?? new Date().toISOString()),
      version: message.created_time
        ? Date.parse(String(message.created_time)) || undefined
        : undefined,
    })
  }
  const nextAfter = messages.data?.paging?.cursors?.after
  const hasNextPage = Boolean(messages.data?.paging?.next)
  state.current =
    hasNextPage && nextAfter
      ? { conversationId, participantId, messagesAfter: nextAfter }
      : undefined
  const hasMore = Boolean(state.current || state.queue.length || state.listAfter)
  return {
    items,
    nextCursor: hasMore ? JSON.stringify(state) : undefined,
    complete: !hasMore,
  }
}

/* ------------------------------ sends ------------------------------ */

function metaAdapter(network: 'facebook' | 'instagram'): SocialEngagementAdapter {
  const label = network === 'facebook' ? 'Facebook' : 'Instagram'
  return {
    network,

    async replyPublic(context, target, text) {
      let dispatched = false
      try {
        dispatched = true
        const path =
          network === 'facebook'
            ? `/${target.itemRemoteId}/comments`
            : `/${target.itemRemoteId}/replies`
        const { response, data } = await graph(context, path, {
          method: 'POST',
          body: JSON.stringify({ message: text }),
        })
        if (!response.ok) {
          const classified = classifySendHttpError({
            network: label,
            status: response.status,
            message: graphErrorMessage(data, response.status),
            dispatched,
            retryAfterSeconds: retryAfterSecondsOf(response),
            providerCode: data?.error?.code ? String(data.error.code) : undefined,
          })
          return classified.kind === 'failed'
            ? {
                kind: 'failed',
                message: classified.message,
                retryAfterSeconds: classified.retryAfterSeconds,
                providerCode: classified.providerCode,
              }
            : { kind: 'unknown', message: classified.message }
        }
        if (typeof data?.id !== 'string' || !data.id)
          return {
            kind: 'unknown',
            message: `${label} response carried no comment id; reconcile before any retry.`,
          }
        let remoteUrl: string | undefined
        if (network === 'facebook') {
          const lookup = await graph(context, `/${data.id}?fields=permalink_url`).catch(() => null)
          if (lookup?.response.ok && typeof lookup.data?.permalink_url === 'string')
            remoteUrl = lookup.data.permalink_url
        }
        return { kind: 'confirmed', remoteId: String(data.id), remoteUrl }
      } catch (error) {
        const classified = classifySendHttpError({
          network: label,
          message: error instanceof Error ? error.message : String(error),
          dispatched,
        })
        return classified.kind === 'failed'
          ? { kind: 'failed', message: classified.message }
          : { kind: 'unknown', message: classified.message }
      }
    },

    async moderate(context, target, action) {
      try {
        if (action === 'hide') {
          const { response, data } = await graph(context, `/${target.itemRemoteId}`, {
            method: 'POST',
            body: JSON.stringify({ hidden: true }),
          })
          if (response.ok && data?.success !== false)
            return { kind: 'confirmed', remoteId: target.itemRemoteId }
          const classified = classifySendHttpError({
            network: label,
            status: response.status,
            message: graphErrorMessage(data, response.status),
            dispatched: true,
          })
          return classified.kind === 'failed'
            ? { kind: 'failed', message: classified.message }
            : { kind: 'unknown', message: classified.message }
        }
        const { response, data } = await graph(context, `/${target.itemRemoteId}`, {
          method: 'DELETE',
        })
        if (response.ok || response.status === 404)
          return { kind: 'confirmed', remoteId: target.itemRemoteId }
        const classified = classifySendHttpError({
          network: label,
          status: response.status,
          message: graphErrorMessage(data, response.status),
          dispatched: true,
        })
        return classified.kind === 'failed'
          ? { kind: 'failed', message: classified.message }
          : { kind: 'unknown', message: classified.message }
      } catch (error) {
        return {
          kind: 'unknown',
          message: `${label} moderation outcome unproven: ${error instanceof Error ? error.message : String(error)}`,
        }
      }
    },

    async reconcileReply(context, target, text) {
      try {
        const ownId = context.externalAccountId
        const rootPath =
          network === 'facebook'
            ? `/${target.threadRemoteId}/comments?fields=id,message,from{id}&limit=50`
            : `/${target.threadRemoteId}/comments?fields=id,text,from{id}&limit=50`
        const { response, data } = await graph(context, rootPath)
        if (!response.ok)
          return {
            kind: 'unknown',
            message: `${label} reconciliation fetch failed: HTTP ${response.status}`,
          }
        const bodyOf = (comment: any) =>
          network === 'facebook' ? String(comment?.message ?? '') : String(comment?.text ?? '')
        const matches = (data?.data ?? []).filter(
          (comment: any) => String(comment?.from?.id ?? '') === ownId && bodyOf(comment) === text,
        )
        // Replies nest one level; check the target's own reply list too.
        if (!matches.length && target.itemRemoteId !== target.threadRemoteId) {
          const replies = await graph(
            context,
            network === 'facebook'
              ? `/${target.itemRemoteId}/comments?fields=id,message,from{id}&limit=50`
              : `/${target.itemRemoteId}/replies?fields=id,text,from{id}&limit=50`,
          )
          if (replies.response.ok) {
            const nested = (replies.data?.data ?? []).filter(
              (comment: any) =>
                String(comment?.from?.id ?? '') === ownId && bodyOf(comment) === text,
            )
            matches.push(...nested)
          }
        }
        if (matches.length === 1) return { kind: 'confirmed', remoteId: String(matches[0].id) }
        return {
          kind: 'unknown',
          message:
            matches.length > 1
              ? `Multiple exact-content ${label} replies are visible; the outcome stays quarantined.`
              : `No matching ${label} reply is visible; the outcome stays quarantined.`,
        }
      } catch (error) {
        return {
          kind: 'unknown',
          message: `${label} reconciliation could not confirm delivery: ${error instanceof Error ? error.message : String(error)}`,
        }
      }
    },

    async replyPrivate(context, target, text) {
      const recipientId = target.authorProviderId ?? target.threadRemoteId
      if (!recipientId)
        return {
          kind: 'failed',
          message: `${label} private reply has no recipient identity on the target.`,
        }
      let dispatched = false
      try {
        dispatched = true
        const { response, data } = await graph(context, `/${context.externalAccountId}/messages`, {
          method: 'POST',
          body: JSON.stringify({
            recipient: { id: recipientId },
            messaging_type: 'RESPONSE',
            message: { text },
          }),
        })
        if (!response.ok) {
          const classified = classifySendHttpError({
            network: label,
            status: response.status,
            message: graphErrorMessage(data, response.status),
            dispatched,
            retryAfterSeconds: retryAfterSecondsOf(response),
            providerCode: data?.error?.code ? String(data.error.code) : undefined,
          })
          return classified.kind === 'failed'
            ? {
                kind: 'failed',
                message: classified.message,
                retryAfterSeconds: classified.retryAfterSeconds,
                providerCode: classified.providerCode,
              }
            : { kind: 'unknown', message: classified.message }
        }
        if (typeof data?.message_id !== 'string' || !data.message_id)
          return {
            kind: 'unknown',
            message: `${label} private reply response carried no message id; reconcile before any retry.`,
          }
        return { kind: 'confirmed', remoteId: String(data.message_id) }
      } catch (error) {
        const classified = classifySendHttpError({
          network: label,
          message: error instanceof Error ? error.message : String(error),
          dispatched,
        })
        return classified.kind === 'failed'
          ? { kind: 'failed', message: classified.message }
          : { kind: 'unknown', message: classified.message }
      }
    },

    async reconcilePrivateReply(context, target, text) {
      try {
        // The conversation id is not carried on the item; resolve
        // it from the participant-scoped conversation list, then
        // exact-content match the account's own messages.
        const platform = network === 'facebook' ? 'messenger' : 'instagram'
        const participantField = network === 'facebook' ? 'senders' : 'participants'
        const conversations = await graph(
          context,
          `/${context.externalAccountId}/conversations?platform=${platform}&fields=${participantField}&limit=25`,
        )
        if (!conversations.response.ok)
          return {
            kind: 'unknown',
            message: `${label} private reconciliation conversation lookup failed: HTTP ${conversations.response.status}`,
          }
        const participantId = target.authorProviderId ?? target.threadRemoteId
        let conversationId: string | undefined
        for (const conversation of conversations.data?.data ?? []) {
          const participants: any[] = conversation?.[participantField]?.data ?? []
          if (participants.some((person: any) => String(person?.id ?? '') === participantId)) {
            conversationId = String(conversation.id)
            break
          }
        }
        if (!conversationId)
          return {
            kind: 'unknown',
            message: `No ${label} conversation with this participant is visible; the outcome stays quarantined.`,
          }
        const messages = await graph(
          context,
          `/${conversationId}/messages?fields=message,from,created_time&limit=25`,
        )
        if (!messages.response.ok)
          return {
            kind: 'unknown',
            message: `${label} private reconciliation fetch failed: HTTP ${messages.response.status}`,
          }
        const matches = (messages.data?.data ?? []).filter(
          (message: any) =>
            String(message?.from?.id ?? '') === context.externalAccountId &&
            String(message?.message ?? '') === text,
        )
        if (matches.length === 1) return { kind: 'confirmed', remoteId: String(matches[0].id) }
        return {
          kind: 'unknown',
          message:
            matches.length > 1
              ? `Multiple exact-content ${label} private replies are visible; the outcome stays quarantined.`
              : `No matching ${label} private reply is visible; the outcome stays quarantined.`,
        }
      } catch (error) {
        return {
          kind: 'unknown',
          message: `${label} private reconciliation could not confirm delivery: ${error instanceof Error ? error.message : String(error)}`,
        }
      }
    },
  }
}

export const facebookEngagementAdapter = metaAdapter('facebook')
export const instagramEngagementAdapter = metaAdapter('instagram')

export const registerMetaEngagement = (): void => {
  registerInboundNormalizer('facebook', facebookWebhookNormalizer)
  registerInboundNormalizer('instagram', instagramWebhookNormalizer)
  registerInboundPollSource({
    network: 'facebook',
    stream: 'comments',
    fetchPage: fetchFacebookCommentsPage,
  })
  registerInboundPollSource({
    network: 'instagram',
    stream: 'comments',
    fetchPage: fetchInstagramCommentsPage,
  })
  registerInboundPollSource({
    network: 'facebook',
    stream: 'conversations',
    fetchPage: (input) => fetchMetaConversationsPage({ ...input, network: 'facebook' }),
  })
  registerInboundPollSource({
    network: 'instagram',
    stream: 'conversations',
    fetchPage: (input) => fetchMetaConversationsPage({ ...input, network: 'instagram' }),
  })
}
