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
 * SOI-04 — Google Business Profile reviews (charter §7 SOI-04;
 * OWNER-APPROVALS Q4 as adopted 2026-12-18: Google reviews are
 * IN this pass, WhatsApp is not; CAPABILITY-MATRIX extended
 * channel: review list + review reply documented, gated on a
 * verified location).
 *
 * The surface is the My Business v4 API
 * (`mybusiness.googleapis.com/v4`): reviews poll per location,
 * project as `review` conversations keyed on the location, and
 * replies go through the documented `PUT /v4/{review}/reply`.
 * A business cannot hide or delete a customer's review — the
 * only delete the API offers removes the business's own reply —
 * so moderation is honestly unsupported rather than dressed up
 * as review removal. A review without comment text still
 * projects (rating-only reviews are real engagement) with the
 * body exactly as the reviewer left it — empty, never padded
 * with invented text about the star rating.
 */

export const GOOGLE_BUSINESS_NETWORK = 'google-business'

const apiBase = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  return (credentials.apiBase || 'https://mybusiness.googleapis.com/v4').replace(/\/+$/, '')
}

const accessToken = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  const token = credentials.accessToken || credentials.token || ''
  if (!token) throw new Error('Reconnect the Google Business Profile account with an access token.')
  return token
}

const locationName = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  const name = credentials.locationName || context.externalAccountId || ''
  if (!name)
    throw new Error(
      'Google Business engagement requires the location resource name (accounts/{id}/locations/{id}).',
    )
  return name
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
      ...(init.headers ?? {}),
    },
  })
  const data = await response.json().catch(() => null)
  return { response, data }
}

const apiError = (data: any, status: number): string =>
  String(data?.error?.message ?? `Google Business API returned HTTP ${status}`)

function pollFailure(response: Response, data: any): Error {
  const error = new Error(
    `Google reviews fetch failed: HTTP ${response.status} ${apiError(data, response.status)}`,
  ) as Error & { retryAfterSeconds?: number }
  if (response.status === 429) error.retryAfterSeconds = retryAfterSecondsOf(response) ?? 60
  return error
}

/* ------------------------------ polling ------------------------------ */

function reviewItem(review: any, location: string): NormalizedInboundItem | null {
  if (!review?.name) return null
  const reviewer = review.reviewer ?? {}
  const displayName = typeof reviewer.displayName === 'string' ? reviewer.displayName : undefined
  const anonymous = reviewer.isAnonymous === true || !displayName
  return {
    remoteObjectId: String(review.name),
    eventKind: 'create',
    channelType: 'review',
    threadRemoteId: location,
    rootRemoteId: location,
    participant: {
      providerActorId: anonymous ? 'google-reviewer:anonymous' : `google-reviewer:${displayName}`,
      displayName,
    },
    body: typeof review.comment === 'string' ? review.comment : '',
    visibility: 'public',
    remoteAt: String(review.createTime ?? new Date().toISOString()),
    version: review.updateTime ? Date.parse(String(review.updateTime)) || undefined : undefined,
  }
}

async function fetchReviewsPage(input: {
  account: any
  cursor?: string
}): Promise<InboundPollPage> {
  const context = engagementContextForAccount(input.account)
  const location = locationName(context)
  const query = new URLSearchParams({ pageSize: '50', orderBy: 'updateTime desc' })
  if (input.cursor) query.set('pageToken', input.cursor)
  const { response, data } = await api(context, `/${location}/reviews?${query.toString()}`)
  if (!response.ok) throw pollFailure(response, data)
  const reviews: any[] = Array.isArray(data?.reviews) ? data.reviews : []
  const items: NormalizedInboundItem[] = []
  for (const review of reviews) {
    const item = reviewItem(review, location)
    if (item) items.push(item)
  }
  const nextPageToken =
    typeof data?.nextPageToken === 'string' && data.nextPageToken ? data.nextPageToken : undefined
  return { items, nextCursor: nextPageToken, complete: !nextPageToken }
}

/* ------------------------------- sends ------------------------------- */

export const googleBusinessEngagementAdapter: SocialEngagementAdapter = {
  network: GOOGLE_BUSINESS_NETWORK,

  async replyPublic(context, target, text) {
    let dispatched = false
    try {
      dispatched = true
      const { response, data } = await api(context, `/${target.itemRemoteId}/reply`, {
        method: 'PUT',
        body: JSON.stringify({ comment: text }),
      })
      if (!response.ok) {
        const classified = classifySendHttpError({
          network: 'Google Business',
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
      if (typeof data?.comment !== 'string')
        return {
          kind: 'unknown',
          message:
            'Google Business reply response carried no reply body; reconcile before any retry.',
        }
      // The reply lives on the review resource; the review name is
      // the durable provider identity for the reply.
      return { kind: 'confirmed', remoteId: target.itemRemoteId }
    } catch (error) {
      const classified = classifySendHttpError({
        network: 'Google Business',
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
        'A business cannot hide or delete a customer’s Google review; the API only removes the business’s own reply, which is not moderation of the review. Moderation stays disabled rather than mislabelled.',
    }
  },

  async reconcileReply(context, target, text) {
    try {
      const { response, data } = await api(context, `/${target.itemRemoteId}`)
      if (!response.ok)
        return {
          kind: 'unknown',
          message: `Google Business reconciliation fetch failed: HTTP ${response.status}`,
        }
      const reply = data?.reviewReply
      if (
        reply &&
        typeof reply.comment === 'string' &&
        plainTextOf(reply.comment) === plainTextOf(text)
      )
        return { kind: 'confirmed', remoteId: target.itemRemoteId }
      return {
        kind: 'unknown',
        message:
          'No matching Google Business review reply is visible; the outcome stays quarantined.',
      }
    } catch (error) {
      return {
        kind: 'unknown',
        message: `Google Business reconciliation could not confirm delivery: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  },
}

export const registerGoogleBusinessEngagement = (): void => {
  registerInboundPollSource({
    network: GOOGLE_BUSINESS_NETWORK,
    stream: 'reviews',
    fetchPage: fetchReviewsPage,
  })
}
