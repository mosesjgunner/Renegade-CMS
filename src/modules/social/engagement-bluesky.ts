import { BlueskyAdapter } from './adapters/bluesky'
import { socialFetch } from './dispatch-boundary'
import {
  actionRecordKey,
  classifySendHttpError,
  engagementContextForAccount,
  plainTextOf,
  retryAfterSecondsOf,
  type EngagementContext,
  type EngagementSendOutcome,
  type EngagementTarget,
  type SocialEngagementAdapter,
} from './engagement'
import type { NormalizedInboundItem } from './inbound'
import { registerInboundPollSource, type InboundPollPage } from './inbound-poll'

/**
 * SOI-03 tranche one — Bluesky public engagement (charter §7
 * SOI-03; CAPABILITY-MATRIX: notifications/replies documented).
 *
 * Reads are poll-based (AT Protocol has no inbound webhook in
 * this runtime): the `notifications` stream surfaces mentions and
 * replies to the account's posts; the `comments` stream walks the
 * account's own author feed and flattens each post's thread so
 * replies are captured even when a notification was missed.
 *
 * Replies use the publish adapter's idempotency discipline: the
 * record key is a deterministic hash of the action key, so a
 * retry or reconciliation converges on the same record instead of
 * double-posting. Moderation: Bluesky documents no per-reply hide
 * for other people's posts — `hide` is honestly unsupported; the
 * account can delete only its OWN records.
 */

type BlueskySession = { accessJwt: string; did: string; handle: string }

const adapter = new BlueskyAdapter()

function sessionInput(context: EngagementContext): {
  service: string
  identifier: string
  password: string
} {
  const credentials = context.credentials ?? {}
  const service = (credentials.service || 'https://bsky.social').replace(/\/+$/, '')
  const identifier = credentials.identifier || context.handle || ''
  const password = credentials.appPassword || credentials.password || ''
  if (!identifier || !password)
    throw Object.assign(
      new Error('Reconnect Bluesky with an identifier and app password to use engagement.'),
      { status: 401 },
    )
  return { service, identifier, password }
}

async function openSession(context: EngagementContext) {
  const { service, identifier, password } = sessionInput(context)
  const session = await adapter.createSession(service, identifier, password)
  return { service, session: session as BlueskySession }
}

async function xrpcGet(
  service: string,
  path: string,
  accessJwt: string,
): Promise<{ response: Response; data: any }> {
  const response = await socialFetch(`${service}/xrpc/${path}`, {
    headers: { Authorization: `Bearer ${accessJwt}` },
  })
  const data = await response.json().catch(() => null)
  return { response, data }
}

const participantOf = (author: any) =>
  author?.did
    ? {
        providerActorId: String(author.did),
        displayName: typeof author.displayName === 'string' ? author.displayName : undefined,
        handle: typeof author.handle === 'string' ? author.handle : undefined,
        profileUrl:
          typeof author.handle === 'string'
            ? `https://bsky.app/profile/${author.handle}`
            : undefined,
      }
    : null

/* ------------------------------ reads ------------------------------ */

type Notification = {
  uri: string
  author?: any
  reason?: string
  record?: any
  indexedAt?: string
}

function notificationItem(
  notification: Notification,
  ownDid: string,
): NormalizedInboundItem | null {
  if (!notification?.uri || notification.author?.did === ownDid) return null
  const record = notification.record ?? {}
  if (record.$type !== 'app.bsky.feed.post') return null
  const reason = String(notification.reason ?? '')
  if (!['reply', 'mention', 'quote'].includes(reason)) return null
  const reply = record.reply ?? {}
  const threadRemoteId = String(reply.root?.uri ?? notification.uri)
  return {
    remoteObjectId: notification.uri,
    eventKind: 'create',
    channelType: reason === 'reply' ? 'public-comment' : 'mention',
    threadRemoteId,
    rootRemoteId: threadRemoteId,
    parentRemoteId: typeof reply.parent?.uri === 'string' ? reply.parent.uri : undefined,
    participant: participantOf(notification.author),
    body: typeof record.text === 'string' ? record.text : '',
    visibility: 'public',
    remoteAt: String(record.createdAt ?? notification.indexedAt ?? new Date().toISOString()),
    remoteUrl: `https://bsky.app/profile/${notification.author?.handle ?? ''}/post/${notification.uri.split('/').pop() ?? ''}`,
  }
}

function flattenThread(
  node: any,
  threadRemoteId: string,
  ownDid: string,
  out: NormalizedInboundItem[],
) {
  if (!node || node.$type !== 'app.bsky.feed.defs#threadViewPost') return
  const post = node.post
  if (post && post.author?.did !== ownDid && post.uri !== threadRemoteId) {
    const record = post.record ?? {}
    out.push({
      remoteObjectId: String(post.uri),
      eventKind: 'create',
      channelType: 'public-comment',
      threadRemoteId,
      rootRemoteId: threadRemoteId,
      parentRemoteId:
        typeof record.reply?.parent?.uri === 'string' ? record.reply.parent.uri : undefined,
      participant: participantOf(post.author),
      body: typeof record.text === 'string' ? record.text : '',
      visibility: 'public',
      remoteAt: String(record.createdAt ?? post.indexedAt ?? new Date().toISOString()),
      version: Date.parse(String(record.createdAt ?? post.indexedAt ?? '')) || undefined,
      remoteUrl: `https://bsky.app/profile/${post.author?.handle ?? ''}/post/${String(post.uri).split('/').pop() ?? ''}`,
    })
  }
  for (const reply of node.replies ?? []) flattenThread(reply, threadRemoteId, ownDid, out)
}

async function fetchNotificationsPage(input: {
  account: any
  cursor?: string
}): Promise<InboundPollPage> {
  const context = engagementContextForAccount(input.account)
  const { service, session } = await openSession(context)
  const url = new URL(`${service}/xrpc/app.bsky.notification.listNotifications`)
  url.searchParams.set('limit', '50')
  if (input.cursor) url.searchParams.set('cursor', input.cursor)
  const { response, data } = await xrpcGet(service, url.pathname + url.search, session.accessJwt)
  if (!response.ok) {
    const error = new Error(
      `Bluesky notifications fetch failed: HTTP ${response.status} ${data?.message ?? data?.error ?? ''}`.trim(),
    ) as Error & { retryAfterSeconds?: number }
    if (response.status === 429) error.retryAfterSeconds = retryAfterSecondsOf(response) ?? 60
    throw error
  }
  const items = ((data?.notifications ?? []) as Notification[])
    .map((notification) => notificationItem(notification, session.did))
    .filter((item): item is NormalizedInboundItem => item !== null)
  return {
    items,
    nextCursor: typeof data?.cursor === 'string' && data.cursor ? data.cursor : undefined,
    complete: !data?.cursor,
  }
}

const COMMENTS_POSTS_PER_PAGE = 10

async function fetchCommentsPage(input: {
  account: any
  cursor?: string
}): Promise<InboundPollPage> {
  const context = engagementContextForAccount(input.account)
  const { service, session } = await openSession(context)
  const url = new URL(`${service}/xrpc/app.bsky.feed.getAuthorFeed`)
  url.searchParams.set('actor', session.did)
  url.searchParams.set('limit', String(COMMENTS_POSTS_PER_PAGE))
  url.searchParams.set('filter', 'posts_no_replies')
  if (input.cursor) url.searchParams.set('cursor', input.cursor)
  const feed = await xrpcGet(service, url.pathname + url.search, session.accessJwt)
  if (!feed.response.ok) {
    const error = new Error(
      `Bluesky author feed fetch failed: HTTP ${feed.response.status}`.trim(),
    ) as Error & { retryAfterSeconds?: number }
    if (feed.response.status === 429)
      error.retryAfterSeconds = retryAfterSecondsOf(feed.response) ?? 60
    throw error
  }
  const items: NormalizedInboundItem[] = []
  for (const entry of feed.data?.feed ?? []) {
    const postUri = entry?.post?.uri
    if (typeof postUri !== 'string') continue
    // Correlation (A11): the thread root IS a native publication of
    // this account — the conversation it lands in is keyed on the
    // post URI, which is the same identity CSI publishing receipts
    // record, so replies attach to the publication's conversation.
    const threadUrl = new URL(`${service}/xrpc/app.bsky.feed.getPostThread`)
    threadUrl.searchParams.set('uri', postUri)
    threadUrl.searchParams.set('depth', '6')
    threadUrl.searchParams.set('parentHeight', '0')
    const thread = await xrpcGet(service, threadUrl.pathname + threadUrl.search, session.accessJwt)
    if (thread.response.ok && thread.data?.thread)
      flattenThread(thread.data.thread, postUri, session.did, items)
  }
  return {
    items,
    nextCursor:
      typeof feed.data?.cursor === 'string' && feed.data.cursor ? feed.data.cursor : undefined,
    complete: !feed.data?.cursor,
  }
}

/* ------------------------------ sends ------------------------------ */

async function strongRef(
  service: string,
  session: BlueskySession,
  uri: string,
): Promise<{ uri: string; cid: string }> {
  const url = new URL(`${service}/xrpc/app.bsky.feed.getPostThread`)
  url.searchParams.set('uri', uri)
  url.searchParams.set('depth', '0')
  url.searchParams.set('parentHeight', '0')
  const { response, data } = await xrpcGet(service, url.pathname + url.search, session.accessJwt)
  const post = data?.thread?.post
  if (!response.ok || !post?.cid)
    throw Object.assign(new Error(`Bluesky reply target ${uri} could not be resolved.`), {
      status: response.status,
    })
  return { uri: String(post.uri), cid: String(post.cid) }
}

export const blueskyEngagementAdapter: SocialEngagementAdapter = {
  network: 'bluesky',

  async replyPublic(context, target, text, actionKey) {
    let dispatched = false
    try {
      const { service, session } = await openSession(context)
      const rkey = actionRecordKey(actionKey)
      const expectedUri = `at://${session.did}/app.bsky.feed.post/${rkey}`
      // Idempotent pre-check: a record already at the deterministic
      // key with the approved text IS the confirmed send.
      const existing = await xrpcGet(
        service,
        `com.atproto.repo.getRecord?repo=${encodeURIComponent(session.did)}&collection=app.bsky.feed.post&rkey=${rkey}`,
        session.accessJwt,
      )
      if (existing.response.ok && existing.data?.uri === expectedUri) {
        if (plainTextOf(String(existing.data?.value?.text ?? '')) === plainTextOf(text))
          return {
            kind: 'confirmed',
            remoteId: expectedUri,
            remoteUrl: `https://bsky.app/profile/${session.handle}/post/${rkey}`,
          }
        return {
          kind: 'failed',
          message: 'The deterministic Bluesky record key is occupied by different content.',
        }
      }
      const parent = await strongRef(service, session, target.itemRemoteId)
      const root = await strongRef(service, session, target.rootRemoteId ?? target.threadRemoteId)
      dispatched = true
      const response = await socialFetch(`${service}/xrpc/com.atproto.repo.createRecord`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.accessJwt}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          repo: session.did,
          collection: 'app.bsky.feed.post',
          rkey,
          record: {
            $type: 'app.bsky.feed.post',
            text,
            createdAt: new Date().toISOString(),
            reply: { root, parent },
          },
        }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) {
        if (data?.error === 'RecordAlreadyExists')
          return this.reconcileReply(context, target, text, actionKey)
        const classified = classifySendHttpError({
          network: 'Bluesky',
          status: response.status,
          message: data?.message || data?.error || `Bluesky returned HTTP ${response.status}`,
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
      if (data?.uri !== expectedUri)
        return {
          kind: 'unknown',
          message:
            'Bluesky response did not confirm the expected record URI; reconcile before any retry.',
        }
      return {
        kind: 'confirmed',
        remoteId: data.uri,
        remoteUrl: `https://bsky.app/profile/${session.handle}/post/${rkey}`,
      }
    } catch (error) {
      const status = (error as { status?: number })?.status
      const classified = classifySendHttpError({
        network: 'Bluesky',
        status,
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
          'Bluesky documents no per-reply hide for other people’s posts. Hiding stays disabled; delete is available only for this account’s own records.',
      }
    if (
      context.externalAccountId &&
      !target.itemRemoteId.startsWith(`at://${context.externalAccountId}/`)
    )
      return {
        kind: 'unsupported',
        reason: 'Bluesky delete applies only to records authored by this account.',
      }
    try {
      const { service, session } = await openSession(context)
      if (!target.itemRemoteId.startsWith(`at://${session.did}/`))
        return {
          kind: 'unsupported',
          reason: 'Bluesky delete applies only to records authored by this account.',
        }
      const rkey = target.itemRemoteId.split('/').pop() ?? ''
      const response = await socialFetch(`${service}/xrpc/com.atproto.repo.deleteRecord`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.accessJwt}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ repo: session.did, collection: 'app.bsky.feed.post', rkey }),
      })
      if (response.ok || response.status === 404)
        return { kind: 'confirmed', remoteId: target.itemRemoteId }
      const classified = classifySendHttpError({
        network: 'Bluesky',
        status: response.status,
        message: `Bluesky delete returned HTTP ${response.status}`,
        dispatched: true,
      })
      return classified.kind === 'failed'
        ? { kind: 'failed', message: classified.message }
        : { kind: 'unknown', message: classified.message }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `Bluesky delete outcome unproven: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },

  async reconcileReply(context, _target, text, actionKey) {
    try {
      const { service, session } = await openSession(context)
      const rkey = actionRecordKey(actionKey)
      const expectedUri = `at://${session.did}/app.bsky.feed.post/${rkey}`
      const existing = await xrpcGet(
        service,
        `com.atproto.repo.getRecord?repo=${encodeURIComponent(session.did)}&collection=app.bsky.feed.post&rkey=${rkey}`,
        session.accessJwt,
      )
      if (
        existing.response.ok &&
        existing.data?.uri === expectedUri &&
        plainTextOf(String(existing.data?.value?.text ?? '')) === plainTextOf(text)
      )
        return {
          kind: 'confirmed',
          remoteId: expectedUri,
          remoteUrl: `https://bsky.app/profile/${session.handle}/post/${rkey}`,
        }
      // A missing record is NOT proof the send failed (the publish
      // adapter's CSI-03 precedent): the intent stays quarantined.
      return {
        kind: 'unknown',
        message: 'No matching Bluesky record is visible; the outcome stays quarantined.',
      }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `Bluesky reconciliation could not confirm delivery: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },
}

export const registerBlueskyEngagement = (): void => {
  registerInboundPollSource({
    network: 'bluesky',
    stream: 'notifications',
    fetchPage: fetchNotificationsPage,
  })
  registerInboundPollSource({
    network: 'bluesky',
    stream: 'comments',
    fetchPage: fetchCommentsPage,
  })
}
