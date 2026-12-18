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
 * SOI-03 tranche one — Mastodon public engagement (charter §7
 * SOI-03; CAPABILITY-MATRIX: notifications/search documented,
 * instance-dependent).
 *
 * Reads are poll-based: the `notifications` stream surfaces
 * mentions (which include replies to the account's statuses), and
 * the `comments` stream walks the account's own statuses and
 * their context descendants, so edits (via `edited_at` versions)
 * and partial threads converge through the SOI-02 projection.
 *
 * Replies send with the provider's documented `Idempotency-Key`
 * header carrying the action key — a retry of the same intent
 * cannot double-post. Reconciliation mirrors the CSI-03 publish
 * precedent: exactly one exact-content recent own status settles
 * the intent; anything ambiguous stays quarantined. Mastodon has
 * no per-reply hide for other people's statuses (instance admin
 * APIs are out of scope), so `hide` is honestly unsupported;
 * delete applies only to the account's own statuses.
 */

function instanceBase(context: EngagementContext): string {
  const credentials = context.credentials ?? {}
  const raw =
    credentials.instanceUrl ||
    credentials.instance ||
    credentials.serverUrl ||
    credentials.url ||
    ''
  if (!raw) throw new Error('Reconnect Mastodon with an instance URL to use engagement.')
  return raw.replace(/\/+$/, '')
}

function accessToken(context: EngagementContext): string {
  const credentials = context.credentials ?? {}
  const token = credentials.token || credentials.accessToken || ''
  if (!token) throw new Error('Reconnect Mastodon with an access token to use engagement.')
  return token
}

async function api(
  context: EngagementContext,
  path: string,
  init: RequestInit = {},
): Promise<{ response: Response; data: any }> {
  const response = await socialFetch(`${instanceBase(context)}${path}`, {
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

function pollFailure(network: string, response: Response, data: any): Error {
  const error = new Error(
    `${network} fetch failed: HTTP ${response.status} ${data?.error ?? ''}`.trim(),
  ) as Error & { retryAfterSeconds?: number }
  if (response.status === 429) error.retryAfterSeconds = retryAfterSecondsOf(response) ?? 60
  return error
}

const participantOf = (account: any) =>
  account?.id
    ? {
        providerActorId: String(account.id),
        displayName: typeof account.displayName === 'string' ? account.displayName : undefined,
        handle: typeof account.acct === 'string' ? account.acct : undefined,
        profileUrl: typeof account.url === 'string' ? account.url : undefined,
      }
    : null

const statusItem = (
  status: any,
  threadRemoteId: string,
  channelType: 'public-comment' | 'mention',
): NormalizedInboundItem => ({
  remoteObjectId: String(status.id),
  eventKind: 'create',
  channelType,
  threadRemoteId,
  rootRemoteId: threadRemoteId,
  parentRemoteId: status.in_reply_to_id ? String(status.in_reply_to_id) : undefined,
  participant: participantOf(status.account),
  body: typeof status.content === 'string' ? status.content : '',
  visibility: 'public',
  remoteAt: String(status.created_at ?? new Date().toISOString()),
  version: Date.parse(String(status.edited_at ?? status.created_at ?? '')) || undefined,
  remoteUrl: typeof status.url === 'string' ? status.url : undefined,
})

async function fetchNotificationsPage(input: {
  account: any
  cursor?: string
}): Promise<InboundPollPage> {
  const context = engagementContextForAccount(input.account)
  const url = new URL(`${instanceBase(context)}/api/v1/notifications`)
  url.searchParams.set('types[]', 'mention')
  url.searchParams.set('limit', '40')
  if (input.cursor) url.searchParams.set('max_id', input.cursor)
  const { response, data } = await api(context, url.pathname + url.search)
  if (!response.ok) throw pollFailure('Mastodon notifications', response, data)
  const notifications: any[] = Array.isArray(data) ? data : []
  const items: NormalizedInboundItem[] = []
  let lastId: string | undefined
  for (const notification of notifications) {
    if (notification?.type !== 'mention' || !notification.status) continue
    const status = notification.status
    lastId = String(notification.id)
    if (String(status.account?.id ?? '') === context.externalAccountId) continue
    const threadRemoteId = status.in_reply_to_id ? String(status.in_reply_to_id) : String(status.id)
    items.push(
      statusItem(status, threadRemoteId, status.in_reply_to_id ? 'public-comment' : 'mention'),
    )
  }
  return {
    items,
    nextCursor: notifications.length >= 40 ? lastId : undefined,
    complete: notifications.length < 40,
  }
}

const COMMENTS_STATUSES_PER_PAGE = 10

async function fetchCommentsPage(input: {
  account: any
  cursor?: string
}): Promise<InboundPollPage> {
  const context = engagementContextForAccount(input.account)
  if (!context.externalAccountId)
    throw new Error('Mastodon engagement requires the account remote id (externalAccountId).')
  const url = new URL(
    `${instanceBase(context)}/api/v1/accounts/${context.externalAccountId}/statuses`,
  )
  url.searchParams.set('limit', String(COMMENTS_STATUSES_PER_PAGE))
  if (input.cursor) url.searchParams.set('max_id', input.cursor)
  const own = await api(context, url.pathname + url.search)
  if (!own.response.ok) throw pollFailure('Mastodon statuses', own.response, own.data)
  const statuses: any[] = Array.isArray(own.data) ? own.data : []
  const items: NormalizedInboundItem[] = []
  for (const status of statuses) {
    const contextResult = await api(context, `/api/v1/statuses/${status.id}/context`)
    if (!contextResult.response.ok) continue
    for (const descendant of contextResult.data?.descendants ?? []) {
      if (String(descendant.account?.id ?? '') === context.externalAccountId) continue
      items.push(statusItem(descendant, String(status.id), 'public-comment'))
    }
  }
  const lastId = statuses.length ? String(statuses[statuses.length - 1].id) : undefined
  return {
    items,
    nextCursor: statuses.length >= COMMENTS_STATUSES_PER_PAGE ? lastId : undefined,
    complete: statuses.length < COMMENTS_STATUSES_PER_PAGE,
  }
}

export const mastodonEngagementAdapter: SocialEngagementAdapter = {
  network: 'mastodon',

  async replyPublic(context, target, text, actionKey) {
    let dispatched = false
    try {
      dispatched = true
      const { response, data } = await api(context, '/api/v1/statuses', {
        method: 'POST',
        headers: { 'Idempotency-Key': actionKey },
        body: JSON.stringify({
          status: text,
          in_reply_to_id: target.itemRemoteId,
          visibility: 'public',
        }),
      })
      if (!response.ok) {
        const classified = classifySendHttpError({
          network: 'Mastodon',
          status: response.status,
          message: data?.error || `Mastodon returned HTTP ${response.status}`,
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
      if (!data?.id)
        return {
          kind: 'unknown',
          message: 'Mastodon response carried no status id; reconcile before any retry.',
        }
      return {
        kind: 'confirmed',
        remoteId: String(data.id),
        remoteUrl: typeof data.url === 'string' ? data.url : undefined,
      }
    } catch (error) {
      const classified = classifySendHttpError({
        network: 'Mastodon',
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
          'Mastodon documents no per-reply hide for other people’s statuses outside instance admin APIs, which are out of scope. Hiding stays disabled.',
      }
    if (target.authorProviderId && target.authorProviderId !== context.externalAccountId)
      return {
        kind: 'unsupported',
        reason: 'Mastodon delete applies only to statuses authored by this account.',
      }
    try {
      const { response, data } = await api(context, `/api/v1/statuses/${target.itemRemoteId}`, {
        method: 'DELETE',
      })
      if (response.ok || response.status === 404)
        return { kind: 'confirmed', remoteId: target.itemRemoteId }
      const classified = classifySendHttpError({
        network: 'Mastodon',
        status: response.status,
        message: data?.error || `Mastodon delete returned HTTP ${response.status}`,
        dispatched: true,
      })
      return classified.kind === 'failed'
        ? { kind: 'failed', message: classified.message }
        : { kind: 'unknown', message: classified.message }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `Mastodon delete outcome unproven: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },

  async reconcileReply(context, target, text, _actionKey, hint) {
    try {
      if (!context.externalAccountId)
        return {
          kind: 'unknown',
          message: 'Mastodon reconciliation requires the account remote id.',
        }
      const { response, data } = await api(
        context,
        `/api/v1/accounts/${context.externalAccountId}/statuses?limit=20`,
      )
      if (!response.ok)
        return {
          kind: 'unknown',
          message: `Mastodon reconciliation fetch failed: HTTP ${response.status}`,
        }
      const since = hint?.sinceIso ? Date.parse(hint.sinceIso) : NaN
      const matches = (Array.isArray(data) ? data : []).filter(
        (status: any) =>
          String(status.in_reply_to_id ?? '') === target.itemRemoteId &&
          plainTextOf(String(status.content ?? '')) === plainTextOf(text) &&
          (!Number.isFinite(since) ||
            Date.parse(String(status.created_at ?? '')) >= since - 5 * 60_000),
      )
      if (matches.length === 1)
        return {
          kind: 'confirmed',
          remoteId: String(matches[0].id),
          remoteUrl: typeof matches[0].url === 'string' ? matches[0].url : undefined,
        }
      return {
        kind: 'unknown',
        message:
          matches.length > 1
            ? 'Multiple exact-content Mastodon replies are visible; the outcome stays quarantined for a reviewed disposition.'
            : 'No matching Mastodon reply is visible; the outcome stays quarantined.',
      }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `Mastodon reconciliation could not confirm delivery: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },
}

export const registerMastodonEngagement = (): void => {
  registerInboundPollSource({
    network: 'mastodon',
    stream: 'notifications',
    fetchPage: fetchNotificationsPage,
  })
  registerInboundPollSource({
    network: 'mastodon',
    stream: 'comments',
    fetchPage: fetchCommentsPage,
  })
}
