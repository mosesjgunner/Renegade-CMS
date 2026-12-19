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
 * SOI-04 tranche two — LinkedIn organization engagement
 * (charter §7 SOI-04; CAPABILITY-MATRIX: read / reply /
 * moderate documented but REVIEW-GATED on the Community
 * Management product tier and organization roles — the
 * capability snapshot keeps these cells review-gated, so
 * nothing here is effective until the install's own LinkedIn
 * app carries the tier; member-profile capabilities are never
 * assumed).
 *
 * Reads poll the organization's posts and their comments via
 * the Social Actions surface (`GET /rest/posts`,
 * `GET /rest/socialActions/{urn}/comments`). Replies create a
 * comment with `parentComment` set when the target is itself a
 * comment; the created comment's id returns in the
 * `x-restli-id` response header — no header, no confirmation.
 * Comment deletion is documented only for the comment's own
 * author, so organization moderation of other people's
 * comments is honestly unsupported here rather than claimed.
 */

const apiBase = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  return (credentials.apiBase || 'https://api.linkedin.com/rest').replace(/\/+$/, '')
}

const apiVersion = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  return credentials.apiVersion || '202401'
}

const accessToken = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  const token = credentials.accessToken || credentials.token || ''
  if (!token) throw new Error('Reconnect LinkedIn with an access token to use engagement.')
  return token
}

const organizationUrn = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  if (credentials.organizationUrn) return credentials.organizationUrn
  if (context.externalAccountId.startsWith('urn:li:organization:')) return context.externalAccountId
  if (context.externalAccountId) return `urn:li:organization:${context.externalAccountId}`
  throw new Error('LinkedIn engagement requires the organization id (externalAccountId).')
}

async function api(
  context: EngagementContext,
  path: string,
  init: RequestInit = {},
): Promise<{ response: Response; data: any }> {
  const response = await socialFetch(`${apiBase(context)}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken(context)}`,
      'Content-Type': 'application/json',
      'Linkedin-Version': apiVersion(context),
      'X-Restli-Protocol-Version': '2.0.0',
      ...(init.headers ?? {}),
    },
  })
  const data = await response.json().catch(() => null)
  return { response, data }
}

const apiError = (data: any, status: number): string =>
  String(data?.message ?? `LinkedIn returned HTTP ${status}`)

function pollFailure(label: string, response: Response, data: any): Error {
  const error = new Error(
    `${label} fetch failed: HTTP ${response.status} ${apiError(data, response.status)}`,
  ) as Error & { retryAfterSeconds?: number }
  if (response.status === 429) error.retryAfterSeconds = retryAfterSecondsOf(response) ?? 60
  return error
}

/* ------------------------------ polling ------------------------------ */

type ListCursor = { v: 1; queue: string[]; current?: { rootId: string; start?: number } }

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

function commentItem(comment: any, postUrn: string, orgUrn: string): NormalizedInboundItem | null {
  if (!comment?.id) return null
  if (String(comment.actor ?? '') === orgUrn) return null
  const created = Number(comment.created?.time ?? 0)
  const lastModified = Number(comment.lastModified?.time ?? created)
  return {
    remoteObjectId: String(comment.id),
    eventKind: 'create',
    channelType: 'public-comment',
    threadRemoteId: postUrn,
    rootRemoteId: postUrn,
    parentRemoteId: typeof comment.parentComment === 'string' ? comment.parentComment : undefined,
    participant: comment.actor ? { providerActorId: String(comment.actor) } : null,
    body: typeof comment.message?.text === 'string' ? comment.message.text : '',
    visibility: 'public',
    remoteAt: created ? new Date(created).toISOString() : new Date().toISOString(),
    version: lastModified || undefined,
  }
}

const COMMENTS_PER_PAGE = 50

async function fetchCommentsPage(input: {
  account: any
  cursor?: string
}): Promise<InboundPollPage> {
  const context = engagementContextForAccount(input.account)
  const orgUrn = organizationUrn(context)
  const state = decodeCursor(input.cursor)
  if (!state.current) {
    if (!state.queue.length) {
      const posts = await api(
        context,
        `/posts?author=${encodeURIComponent(orgUrn)}&q=author&count=10&sortBy=LAST_MODIFIED`,
      )
      if (!posts.response.ok) throw pollFailure('LinkedIn posts', posts.response, posts.data)
      state.queue = (posts.data?.elements ?? [])
        .map((post: any) => post?.id)
        .filter((value: unknown): value is string => typeof value === 'string')
      if (!state.queue.length) return { items: [], nextCursor: undefined, complete: true }
    }
    state.current = { rootId: state.queue.shift() as string }
  }
  const postUrn = state.current.rootId
  const start = state.current.start ?? 0
  const comments = await api(
    context,
    `/socialActions/${encodeURIComponent(postUrn)}/comments?start=${start}&count=${COMMENTS_PER_PAGE}`,
  )
  if (!comments.response.ok)
    throw pollFailure('LinkedIn comments', comments.response, comments.data)
  const elements: any[] = Array.isArray(comments.data?.elements) ? comments.data.elements : []
  const items: NormalizedInboundItem[] = []
  for (const comment of elements) {
    const item = commentItem(comment, postUrn, orgUrn)
    if (item) items.push(item)
    // One level of replies: comments on the comment.
    if (comment?.id) {
      const replies = await api(
        context,
        `/socialActions/${encodeURIComponent(String(comment.id))}/comments?count=${COMMENTS_PER_PAGE}`,
      )
      if (replies.response.ok)
        for (const reply of replies.data?.elements ?? []) {
          const replyItem = commentItem(reply, postUrn, orgUrn)
          if (replyItem) items.push({ ...replyItem, parentRemoteId: String(comment.id) })
        }
    }
  }
  const paging = comments.data?.paging
  const nextStart =
    paging && typeof paging.start === 'number' && typeof paging.count === 'number'
      ? paging.start + paging.count
      : start + elements.length
  const hasMoreComments = elements.length >= COMMENTS_PER_PAGE
  state.current = hasMoreComments ? { rootId: postUrn, start: nextStart } : undefined
  const hasMore = Boolean(state.current || state.queue.length)
  return {
    items,
    nextCursor: hasMore ? JSON.stringify(state) : undefined,
    complete: !hasMore,
  }
}

/* ------------------------------- sends ------------------------------- */

export const linkedinEngagementAdapter: SocialEngagementAdapter = {
  network: 'linkedin',

  async replyPublic(context, target, text) {
    let dispatched = false
    try {
      const orgUrn = organizationUrn(context)
      dispatched = true
      const isCommentTarget = target.itemRemoteId.startsWith('urn:li:comment:')
      const socialActionUrn = isCommentTarget ? target.threadRemoteId : target.itemRemoteId
      const { response, data } = await api(
        context,
        `/socialActions/${encodeURIComponent(socialActionUrn)}/comments`,
        {
          method: 'POST',
          body: JSON.stringify({
            actor: orgUrn,
            message: { text },
            ...(isCommentTarget ? { parentComment: target.itemRemoteId } : {}),
          }),
        },
      )
      if (!response.ok) {
        const classified = classifySendHttpError({
          network: 'LinkedIn',
          status: response.status,
          message: apiError(data, response.status),
          dispatched,
          retryAfterSeconds: retryAfterSecondsOf(response),
        })
        return classified.kind === 'failed'
          ? {
              kind: 'failed',
              message: classified.message,
              retryAfterSeconds: classified.retryAfterSeconds,
            }
          : { kind: 'unknown', message: classified.message }
      }
      const createdId = response.headers.get('x-restli-id') || data?.id
      if (!createdId)
        return {
          kind: 'unknown',
          message:
            'LinkedIn response carried no comment id (x-restli-id); reconcile before any retry.',
        }
      return { kind: 'confirmed', remoteId: String(createdId) }
    } catch (error) {
      const classified = classifySendHttpError({
        network: 'LinkedIn',
        message: error instanceof Error ? error.message : String(error),
        dispatched,
      })
      return classified.kind === 'failed'
        ? { kind: 'failed', message: classified.message }
        : { kind: 'unknown', message: classified.message }
    }
  },

  async moderate() {
    return {
      kind: 'unsupported',
      reason:
        'LinkedIn documents comment deletion for the comment’s own author; organization moderation of other people’s comments is not claimed. Moderation stays disabled for LinkedIn rather than faked.',
    }
  },

  async reconcileReply(context, target, text) {
    try {
      const orgUrn = organizationUrn(context)
      const { response, data } = await api(
        context,
        `/socialActions/${encodeURIComponent(target.threadRemoteId)}/comments?count=${COMMENTS_PER_PAGE}`,
      )
      if (!response.ok)
        return {
          kind: 'unknown',
          message: `LinkedIn reconciliation fetch failed: HTTP ${response.status}`,
        }
      const matches = (Array.isArray(data?.elements) ? data.elements : []).filter(
        (comment: any) =>
          String(comment?.actor ?? '') === orgUrn &&
          plainTextOf(String(comment?.message?.text ?? '')) === plainTextOf(text),
      )
      if (matches.length === 1) return { kind: 'confirmed', remoteId: String(matches[0].id) }
      return {
        kind: 'unknown',
        message:
          matches.length > 1
            ? 'Multiple exact-content LinkedIn replies are visible; the outcome stays quarantined.'
            : 'No matching LinkedIn reply is visible; the outcome stays quarantined.',
      }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `LinkedIn reconciliation could not confirm delivery: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },
}

export const registerLinkedInEngagement = (): void => {
  registerInboundPollSource({
    network: 'linkedin',
    stream: 'comments',
    fetchPage: fetchCommentsPage,
  })
}
