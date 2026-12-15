/* eslint-disable @typescript-eslint/no-explicit-any -- Payload documents are runtime-shaped at this boundary. */
/**
 * CSI-02 — community announcements into the existing scheduler.
 *
 * The announcement object (CSI-00 audit §4.1: absent in every form
 * before this pass) is the smallest canonical object the code
 * supports: a forum thread — a `discussions` row of kind 'thread' —
 * designated by the `announcement` flag and pinned at publication.
 * The discussion already carries everything the distribution
 * contract needs (author `owner`, visibility, moderation state,
 * canonical public URL `/forums/{forumSlug}/{topicSlug}`); the
 * first post carries the body and approved media. No parallel
 * announcement store exists, and no other thread is distributable:
 * designation is the operator's explicit act (charter §4 — default
 * external distribution is OFF).
 *
 * The bridge (audit §8) is the two-part join the code dictates:
 *
 *   (a) a durable community outbox event,
 *       `community.announcement.published.v1`, written at
 *       publication in the comment-composer discipline (the pair
 *       commits or neither does — a failed event write un-designates
 *       the thread again). Thread creation before this pass emitted
 *       only an in-memory realtime hint and no durable row; the
 *       announcement path writes the durable row.
 *   (b) a community producer in the podcast-promotion pattern:
 *       `distributeCommunityAnnouncement()` consumes the event (it
 *       refuses to run without one) and calls CSI-01's
 *       `enqueueSocialDistribution()` with the registered
 *       'community-announcement' source adapter. The intent lands as
 *       a social draft with requiresReview — approval lives where
 *       it already exists, on the social-draft side (audit C-6);
 *       native community content gains no pre-publication hold.
 *       CSI-04 wired the standing-rule path: with no explicit
 *       `distribute` choice, an active, approved `community-event`
 *       automation rule runs the same producer (see
 *       `social/distribution-triggers.ts`).
 *
 * Withdrawal (charter §10 A06): when an announcement stops being
 * eligible after enqueue — visibility narrowed, moderation held,
 * first post removed, archived — its unsent distribution is
 * cancelled (draft, variants, scheduled queue items) so the social
 * executor's existing execution-time recheck refuses delivery: a
 * cancelled queue item is skipped at entry and a cancelled draft
 * fails the executor's authorization check before any provider
 * call. Already-published variants are receipts, not intents, and
 * are never rewritten; a manual-handoff item is left for the
 * operator, who alone knows whether the hand-post happened.
 * Withdrawal is wired from the two places announcement state can
 * change: the Discussions afterChange hook (Payload-mediated
 * updates) and `applyModerationAction` (raw-SQL moderation).
 */
import type { Payload } from 'payload'

import { enqueueSocialDistribution, type EnqueueSocialDistributionResult } from '../social/enqueue'
import { COMMUNITY_EVENT_TRIGGER, findDistributionRule } from '../social/distribution-triggers'
import type { SocialSourceStore } from '../social/source-adapters'
import { ANNOUNCEMENT_SOURCE_TYPE } from './announcement-source'
import type { CommunityPolicyContext, CreateThreadInput } from './contracts'
import { executeDbQuery } from './db-query'
import { createForumThread } from './service'

export { ANNOUNCEMENT_SOURCE_TYPE }
export const ANNOUNCEMENT_PUBLISHED_EVENT = 'community.announcement.published.v1'

export class CommunityAnnouncementError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'CommunityAnnouncementError'
    this.code = code
  }
}

export type PublishCommunityAnnouncementInput = CreateThreadInput & {
  /**
   * The operator's explicit "share externally" choice (charter §4).
   * Absent/false: the announcement is published and its durable
   * event recorded, but nothing is enqueued — distribution is
   * off by default and the producer can be run later (or drained).
   *
   * CSI-04 refines "absent": when no explicit choice is passed,
   * an active, approved `community-event` distribution rule for
   * the announcement event is the operator's standing share
   * configuration and the producer runs against it. An explicit
   * `false` still means never; with no rule configured, behavior
   * is exactly the CSI-02 default.
   */
  distribute?: boolean | { accountIds?: string[]; createdById?: string }
}

export type PublishCommunityAnnouncementResult = {
  discussion: any
  firstPost: any
  /** The durable outbox event id, once written. */
  eventId: string
  distribution?: EnqueueSocialDistributionResult
  distributionError?: string
}

const announcementEventKey = (discussionId: string) =>
  `${ANNOUNCEMENT_PUBLISHED_EVENT}:${discussionId}`

async function findAnnouncementEvent(
  payload: Payload,
  discussionId: string,
): Promise<{ id: string } | null> {
  const rows = await executeDbQuery<{ id: string }>(
    payload,
    `SELECT id FROM outbox_events WHERE event_type = $1 AND payload->>'discussion_id' = $2 LIMIT 1`,
    [ANNOUNCEMENT_PUBLISHED_EVENT, discussionId],
  )
  return rows[0] ?? null
}

/**
 * Publish a community announcement: create the forum thread through
 * the existing community service (all of its policy, sanction and
 * standing checks apply unchanged), designate + pin it, and record
 * the durable distribution event. With `distribute` set, the
 * producer runs immediately; a distribution failure never
 * unpublishes the announcement — the durable event remains for the
 * drain, exactly as a podcast promotion failure leaves the episode
 * published.
 */
export async function publishCommunityAnnouncement(
  payload: Payload,
  input: PublishCommunityAnnouncementInput,
  context: CommunityPolicyContext,
): Promise<PublishCommunityAnnouncementResult> {
  const { discussion, firstPost } = await createForumThread(
    payload,
    {
      siteId: input.siteId,
      forumId: input.forumId,
      authorMemberId: input.authorMemberId,
      title: input.title,
      body: input.body,
      attachments: input.attachments,
      visibility: input.visibility,
    },
    context,
  )
  const discussionId = String(discussion.id)

  await payload.update({
    collection: 'discussions',
    id: discussionId,
    data: { announcement: true, pinned: true } as never,
    depth: 0,
    overrideAccess: true,
  })

  // Durable event, comment-composer discipline: if the write fails,
  // the designation is rolled back — an announcement without its
  // event must not exist, because the event is the producer's only
  // trigger record.
  let eventId = ''
  try {
    const inserted = await executeDbQuery<{ id: string }>(
      payload,
      `INSERT INTO outbox_events (event_type, payload, idempotency_key, created_at)
       VALUES ($1, $2::jsonb, $3, now()) RETURNING id`,
      [
        ANNOUNCEMENT_PUBLISHED_EVENT,
        JSON.stringify({
          version: 1,
          site_id: input.siteId,
          discussion_id: discussionId,
          first_post_id: String(firstPost.id),
          author_id: input.authorMemberId,
          canonical_path: String((discussion as any).canonicalPath ?? ''),
          timestamp: new Date().toISOString(),
        }),
        announcementEventKey(discussionId),
      ],
    )
    eventId = String(inserted[0]?.id ?? '')
  } catch (error) {
    // A replayed publication for the same discussion converges on
    // the existing event (the idempotency key is unique); any other
    // failure un-designates the thread and propagates.
    const existing = await findAnnouncementEvent(payload, discussionId).catch(() => null)
    if (!existing) {
      await payload
        .update({
          collection: 'discussions',
          id: discussionId,
          data: { announcement: false, pinned: false } as never,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => undefined)
      throw error
    }
    eventId = String(existing.id)
  }

  const result: PublishCommunityAnnouncementResult = {
    discussion: { ...discussion, announcement: true, pinned: true },
    firstPost,
    eventId,
  }

  if (input.distribute) {
    const options = typeof input.distribute === 'object' ? input.distribute : {}
    try {
      result.distribution = await distributeCommunityAnnouncement(payload, {
        siteId: input.siteId,
        discussionId,
        accountIds: options.accountIds,
        createdById: options.createdById,
      })
    } catch (error) {
      result.distributionError = error instanceof Error ? error.message : String(error)
    }
  } else if (input.distribute === undefined) {
    // CSI-04 automation wiring: no explicit choice — an active,
    // approved community-event rule naming this event/source is
    // the operator's standing distribution configuration. The
    // producer still requires the durable event written above,
    // and every enqueue guarantee applies unchanged.
    try {
      const rule = await findDistributionRule(payload as unknown as SocialSourceStore, {
        siteId: input.siteId,
        triggerType: COMMUNITY_EVENT_TRIGGER,
        sourceType: ANNOUNCEMENT_SOURCE_TYPE,
        event: ANNOUNCEMENT_PUBLISHED_EVENT,
      })
      if (rule) {
        result.distribution = await distributeCommunityAnnouncement(payload, {
          siteId: input.siteId,
          discussionId,
          accountIds: rule.accountIds,
        })
      }
    } catch (error) {
      result.distributionError = error instanceof Error ? error.message : String(error)
    }
  }
  return result
}

/**
 * The community producer: consume one announcement's durable event
 * and enqueue its distribution intent through CSI-01. Refuses to
 * run without the event (the event is the audit-grade trigger), and
 * inherits every enqueue guarantee: eligibility recheck with zero
 * rows on refusal, tenant-bound destinations, deterministic
 * idempotency — replaying the producer for the same announcement
 * revision creates nothing new (A07).
 */
export async function distributeCommunityAnnouncement(
  payload: Payload,
  input: {
    siteId: string
    discussionId: string
    accountIds?: string[]
    createdById?: string
  },
): Promise<EnqueueSocialDistributionResult> {
  const event = await findAnnouncementEvent(payload, input.discussionId)
  if (!event)
    throw new CommunityAnnouncementError(
      'ANNOUNCEMENT_EVENT_MISSING',
      `No ${ANNOUNCEMENT_PUBLISHED_EVENT} event exists for discussion ${input.discussionId}; ` +
        'only a published announcement can be distributed.',
    )
  return enqueueSocialDistribution(payload as unknown as SocialSourceStore, {
    sourceType: ANNOUNCEMENT_SOURCE_TYPE,
    sourceId: input.discussionId,
    siteId: input.siteId,
    accountIds: input.accountIds,
    createdById: input.createdById,
  })
}

/**
 * Drain a site's pending announcement events through the producer.
 * Safe to run repeatedly: the enqueue is idempotent per revision,
 * and ineligible announcements are reported, never written. This is
 * the recovery path for announcements published while distribution
 * was off or while the producer was failing.
 */
export async function drainCommunityAnnouncementOutbox(
  payload: Payload,
  input: { siteId: string; limit?: number; createdById?: string },
): Promise<
  Array<{ discussionId: string; result?: EnqueueSocialDistributionResult; error?: string }>
> {
  const rows = await executeDbQuery<{ payload: { discussion_id?: string } }>(
    payload,
    `SELECT payload FROM outbox_events
     WHERE event_type = $1 AND payload->>'site_id' = $2
     ORDER BY created_at ASC LIMIT $3`,
    [ANNOUNCEMENT_PUBLISHED_EVENT, input.siteId, input.limit ?? 50],
  )
  const outcomes: Array<{
    discussionId: string
    result?: EnqueueSocialDistributionResult
    error?: string
  }> = []
  for (const row of rows) {
    const discussionId = String(row.payload?.discussion_id ?? '')
    if (!discussionId) continue
    try {
      outcomes.push({
        discussionId,
        result: await distributeCommunityAnnouncement(payload, {
          siteId: input.siteId,
          discussionId,
          createdById: input.createdById,
        }),
      })
    } catch (error) {
      outcomes.push({
        discussionId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return outcomes
}

export {
  withdrawCommunityAnnouncementDistribution,
  type WithdrawAnnouncementDistributionResult,
} from './announcement-withdrawal'
