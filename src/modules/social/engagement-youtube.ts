import { youtubeConfiguration } from '../creator-studio/youtube-metadata'
import { socialFetch } from './dispatch-boundary'
import {
  classifySendHttpError,
  engagementContextForAccount,
  retryAfterSecondsOf,
  type EngagementContext,
  type SocialEngagementAdapter,
} from './engagement'
import type { NormalizedInboundItem } from './inbound'
import { registerInboundPollSource, type InboundPollPage } from './inbound-poll'

/**
 * SOI-03 tranche one — YouTube public engagement (charter §7
 * SOI-03; CAPABILITY-MATRIX: comments are the only inbound
 * surface, polling under quota).
 *
 * Reads poll the channel's uploads playlist and each video's
 * comment threads. The poll cursor is an opaque JSON state
 * machine (uploads page → video queue → per-video comment page)
 * so the SOI-02 checkpoint discipline — advance only after
 * durable writes — holds across videos. Own-channel comments are
 * excluded: replies this system sends are projected by the
 * action-intent executor, never re-ingested as inbound.
 *
 * Honest limits, recorded rather than papered over:
 *   - the Data API does not surface comment deletions in list
 *     responses, so remote deletions of comments are NOT visible
 *     to polling (webhook/API delete events do not exist for
 *     comments); tombstones apply to networks that report them.
 *   - comment insert carries no idempotency key: a lost response
 *     settles as `unknown` and reconciles by exact-content lookup
 *     on the parent thread, never by blind resend.
 *   - quota exhaustion (403 quotaExceeded) backs the stream off
 *     until the daily reset instead of retrying into the wall.
 */

const API = 'https://www.googleapis.com/youtube/v3'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'

async function accessToken(context: EngagementContext): Promise<string> {
  const credentials = context.credentials ?? {}
  if (credentials.accessToken) return credentials.accessToken
  const refreshToken = credentials.refreshToken
  const config = youtubeConfiguration()
  if (!refreshToken || !config)
    throw new Error(
      'YouTube engagement is not configured: the connection carries no access token and no refresh token + authorized creator configuration is available.',
    )
  if (
    context.externalAccountId &&
    config.allowedChannels.length &&
    !config.allowedChannels.includes(context.externalAccountId)
  )
    throw new Error('YouTube engagement channel is not in the authorized channel allowlist.')
  const response = await socialFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || typeof data?.access_token !== 'string')
    throw new Error(`YouTube token refresh failed: HTTP ${response.status}`)
  return data.access_token as string
}

async function api(
  context: EngagementContext,
  path: string,
  init: RequestInit = {},
): Promise<{ response: Response; data: any }> {
  const token = await accessToken(context)
  const response = await socialFetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
  const data = await response.json().catch(() => null)
  return { response, data }
}

const secondsToUtcMidnight = (now = new Date()): number => {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  return Math.max(60, Math.round((midnight - now.getTime()) / 1000))
}

function pollFailure(response: Response, data: any): Error {
  const reason = String(data?.error?.errors?.[0]?.reason ?? '')
  const error = new Error(
    `YouTube fetch failed: HTTP ${response.status} ${data?.error?.message ?? reason}`.trim(),
  ) as Error & { retryAfterSeconds?: number }
  if (response.status === 429) error.retryAfterSeconds = retryAfterSecondsOf(response) ?? 60
  if (response.status === 403 && ['quotaExceeded', 'dailyLimitExceeded'].includes(reason))
    error.retryAfterSeconds = secondsToUtcMidnight()
  return error
}

/* ------------------------------ reads ------------------------------ */

type CommentsCursor = {
  v: 1
  playlistId?: string
  uploadsToken?: string
  queue: string[]
  current?: { videoId: string; commentsToken?: string }
}

const decodeCursor = (cursor?: string): CommentsCursor => {
  if (!cursor) return { v: 1, queue: [] }
  try {
    const parsed = JSON.parse(cursor) as CommentsCursor
    if (parsed && parsed.v === 1 && Array.isArray(parsed.queue)) return parsed
  } catch {
    /* fall through to a fresh cursor */
  }
  return { v: 1, queue: [] }
}
const encodeCursor = (state: CommentsCursor): string => JSON.stringify(state)

const commentItem = (
  comment: any,
  videoId: string,
  parentRemoteId?: string,
): NormalizedInboundItem | null => {
  const snippet = comment?.snippet
  if (!comment?.id || !snippet) return null
  const updatedAt = String(snippet.updatedAt ?? snippet.publishedAt ?? new Date().toISOString())
  return {
    remoteObjectId: String(comment.id),
    eventKind: 'create',
    channelType: 'public-comment',
    threadRemoteId: videoId,
    rootRemoteId: videoId,
    parentRemoteId,
    participant: snippet.authorChannelId?.value
      ? {
          providerActorId: String(snippet.authorChannelId.value),
          displayName:
            typeof snippet.authorDisplayName === 'string' ? snippet.authorDisplayName : undefined,
          profileUrl:
            typeof snippet.authorChannelUrl === 'string' ? snippet.authorChannelUrl : undefined,
        }
      : null,
    body: typeof snippet.textOriginal === 'string' ? snippet.textOriginal : '',
    visibility: 'public',
    remoteAt: String(snippet.publishedAt ?? updatedAt),
    version: Date.parse(updatedAt) || undefined,
  }
}

async function fetchCommentsPage(input: {
  account: any
  cursor?: string
}): Promise<InboundPollPage> {
  const context = engagementContextForAccount(input.account)
  const state = decodeCursor(input.cursor)
  if (!state.current) {
    if (!state.queue.length) {
      if (!state.playlistId) {
        const channels = await api(context, '/channels?part=contentDetails&mine=true')
        if (!channels.response.ok) throw pollFailure(channels.response, channels.data)
        const uploads = channels.data?.items?.[0]?.contentDetails?.relatedPlaylists?.uploads
        if (typeof uploads !== 'string' || !uploads)
          throw new Error('YouTube channel exposes no uploads playlist.')
        state.playlistId = uploads
      }
      const page = await api(
        context,
        `/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(state.playlistId)}&maxResults=10${state.uploadsToken ? `&pageToken=${encodeURIComponent(state.uploadsToken)}` : ''}`,
      )
      if (!page.response.ok) throw pollFailure(page.response, page.data)
      state.queue = (page.data?.items ?? [])
        .map((item: any) => item?.contentDetails?.videoId)
        .filter((value: unknown): value is string => typeof value === 'string')
      state.uploadsToken =
        typeof page.data?.nextPageToken === 'string' ? page.data.nextPageToken : undefined
      if (!state.queue.length)
        return {
          items: [],
          nextCursor: state.uploadsToken ? encodeCursor(state) : undefined,
          complete: !state.uploadsToken,
        }
    }
    state.current = { videoId: state.queue.shift() as string }
  }

  const videoId = state.current.videoId
  const threads = await api(
    context,
    `/commentThreads?part=snippet,replies&videoId=${encodeURIComponent(videoId)}&maxResults=50&order=time${state.current.commentsToken ? `&pageToken=${encodeURIComponent(state.current.commentsToken)}` : ''}`,
  )
  if (!threads.response.ok) throw pollFailure(threads.response, threads.data)
  const items: NormalizedInboundItem[] = []
  for (const thread of threads.data?.items ?? []) {
    const top = thread?.snippet?.topLevelComment
    if (top && String(top.snippet?.authorChannelId?.value ?? '') !== context.externalAccountId) {
      const item = commentItem(top, videoId)
      if (item) items.push(item)
    }
    let replies: any[] = Array.isArray(thread?.replies?.comments) ? thread.replies.comments : []
    const totalReplies = Number(thread?.snippet?.totalReplyCount ?? replies.length)
    if (top?.id && totalReplies > replies.length) {
      const fill = await api(
        context,
        `/comments?part=snippet&parentId=${encodeURIComponent(String(top.id))}&maxResults=50`,
      )
      if (fill.response.ok && Array.isArray(fill.data?.items)) replies = fill.data.items
    }
    for (const reply of replies) {
      if (String(reply?.snippet?.authorChannelId?.value ?? '') === context.externalAccountId)
        continue
      const item = commentItem(reply, videoId, top?.id ? String(top.id) : undefined)
      if (item) items.push(item)
    }
  }
  const nextCommentsToken =
    typeof threads.data?.nextPageToken === 'string' ? threads.data.nextPageToken : undefined
  state.current = nextCommentsToken ? { videoId, commentsToken: nextCommentsToken } : undefined
  const hasMore = Boolean(state.current || state.queue.length || state.uploadsToken)
  return { items, nextCursor: hasMore ? encodeCursor(state) : undefined, complete: !hasMore }
}

/* ------------------------------ sends ------------------------------ */

export const youtubeEngagementAdapter: SocialEngagementAdapter = {
  network: 'youtube',

  async replyPublic(context, target, text) {
    let dispatched = false
    try {
      const videoId = target.threadRemoteId
      const isVideoTarget = target.itemRemoteId === videoId
      dispatched = true
      const { response, data } = isVideoTarget
        ? await api(context, '/commentThreads?part=snippet', {
            method: 'POST',
            body: JSON.stringify({
              snippet: { videoId, topLevelComment: { snippet: { textOriginal: text } } },
            }),
          })
        : await api(context, '/comments?part=snippet', {
            method: 'POST',
            body: JSON.stringify({
              snippet: {
                videoId,
                parentId: target.parentRemoteId ?? target.itemRemoteId,
                textOriginal: text,
              },
            }),
          })
      if (!response.ok) {
        const reason = String(data?.error?.errors?.[0]?.reason ?? '')
        const classified = classifySendHttpError({
          network: 'YouTube',
          status: response.status,
          message: data?.error?.message || `YouTube returned HTTP ${response.status}`,
          dispatched,
          retryAfterSeconds:
            response.status === 403 && ['quotaExceeded', 'dailyLimitExceeded'].includes(reason)
              ? secondsToUtcMidnight()
              : retryAfterSecondsOf(response),
          providerCode: reason || undefined,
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
      const remoteId = isVideoTarget ? data?.snippet?.topLevelComment?.id : data?.id
      if (typeof remoteId !== 'string' || !remoteId)
        return {
          kind: 'unknown',
          message: 'YouTube response carried no comment id; reconcile before any retry.',
        }
      return { kind: 'confirmed', remoteId }
    } catch (error) {
      const classified = classifySendHttpError({
        network: 'YouTube',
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
      const moderationStatus = action === 'hide' ? 'heldForReview' : 'rejected'
      const { response, data } = await api(
        context,
        `/comments/setModerationStatus?id=${encodeURIComponent(target.itemRemoteId)}&moderationStatus=${moderationStatus}`,
        { method: 'POST' },
      )
      if (response.ok || response.status === 204)
        return { kind: 'confirmed', remoteId: target.itemRemoteId }
      const classified = classifySendHttpError({
        network: 'YouTube',
        status: response.status,
        message: data?.error?.message || `YouTube moderation returned HTTP ${response.status}`,
        dispatched: true,
      })
      return classified.kind === 'failed'
        ? { kind: 'failed', message: classified.message }
        : { kind: 'unknown', message: classified.message }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `YouTube moderation outcome unproven: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },

  async reconcileReply(context, target, text) {
    try {
      const parentId = target.parentRemoteId ?? target.itemRemoteId
      if (parentId === target.threadRemoteId)
        return {
          kind: 'unknown',
          message:
            'Top-level thread replies reconcile only in YouTube Studio; the outcome stays quarantined.',
        }
      const { response, data } = await api(
        context,
        `/comments?part=snippet&parentId=${encodeURIComponent(parentId)}&maxResults=50`,
      )
      if (!response.ok)
        return {
          kind: 'unknown',
          message: `YouTube reconciliation fetch failed: HTTP ${response.status}`,
        }
      const matches = (data?.items ?? []).filter(
        (comment: any) =>
          String(comment?.snippet?.authorChannelId?.value ?? '') === context.externalAccountId &&
          String(comment?.snippet?.textOriginal ?? '') === text,
      )
      if (matches.length === 1) return { kind: 'confirmed', remoteId: String(matches[0].id) }
      return {
        kind: 'unknown',
        message:
          matches.length > 1
            ? 'Multiple exact-content YouTube replies are visible; the outcome stays quarantined.'
            : 'No matching YouTube reply is visible; the outcome stays quarantined.',
      }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `YouTube reconciliation could not confirm delivery: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },
}

export const registerYouTubeEngagement = (): void => {
  registerInboundPollSource({
    network: 'youtube',
    stream: 'comments',
    fetchPage: fetchCommentsPage,
  })
}
