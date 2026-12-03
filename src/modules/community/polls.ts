import type { Payload } from 'payload'

import type { CommunityPolicyContext } from './contracts'
import { assertCommunityFeature } from './features'
import { CommunityError, queryDb } from './service'

/**
 * RC4-05: native polls. Zero poll code existed before this pass
 * (Telegram/WhatsApp treat in-chat polls as basic plumbing; a
 * community without them feels read-only).
 *
 * A poll attaches to one discussion post (one poll per post). The
 * post's author creates it; any signed-in member votes once and
 * can change their vote until the poll closes (by time or by the
 * author / a moderator). Results are counts + percentages; who
 * voted for what is never exposed.
 */

export interface PollOptionResult {
  id: string
  label: string
  position: number
  votes: number
  percentage: number
}

export interface PollView {
  id: string
  postId: string
  discussionId: string
  question: string
  options: PollOptionResult[]
  totalVotes: number
  viewerOptionId: string | null
  closesAt: string | null
  closed: boolean
  createdByMemberId: string
}

interface PollRow {
  id: string
  post_id: string
  discussion_id: string
  question: string
  created_by_member_id: string
  closes_at: string | null
  closed_at: string | null
}

async function loadPoll(payload: Payload, pollId: string): Promise<PollRow> {
  const rows = await queryDb<PollRow>(
    payload,
    `SELECT id, post_id, discussion_id, question, created_by_member_id, closes_at, closed_at
     FROM community_polls WHERE id=$1`,
    [pollId],
  )
  const poll = rows.rows[0]
  if (!poll) throw new CommunityError('Poll not found', 404, 'POLL_NOT_FOUND')
  return poll
}

export async function getPollView(
  payload: Payload,
  input: { pollId: string; viewerMemberId?: string },
): Promise<PollView> {
  const poll = await loadPoll(payload, input.pollId)
  const options = await queryDb<{ id: string; label: string; position: number; votes: number }>(
    payload,
    `SELECT o.id, o.label, o.position, COUNT(v.id)::int AS votes
     FROM community_poll_options o
     LEFT JOIN community_poll_votes v ON v.option_id = o.id
     WHERE o.poll_id = $1
     GROUP BY o.id, o.label, o.position
     ORDER BY o.position ASC`,
    [poll.id],
  )
  const totalVotes = options.rows.reduce((sum, o) => sum + Number(o.votes), 0)
  let viewerOptionId: string | null = null
  if (input.viewerMemberId) {
    const mine = await queryDb<{ option_id: string }>(
      payload,
      'SELECT option_id FROM community_poll_votes WHERE poll_id=$1 AND member_id=$2',
      [poll.id, input.viewerMemberId],
    )
    viewerOptionId = mine.rows[0]?.option_id ?? null
  }
  const closed =
    poll.closed_at !== null || (poll.closes_at !== null && new Date(poll.closes_at) <= new Date())
  return {
    id: poll.id,
    postId: poll.post_id,
    discussionId: poll.discussion_id,
    question: poll.question,
    options: options.rows.map((o) => ({
      id: o.id,
      label: o.label,
      position: o.position,
      votes: Number(o.votes),
      percentage: totalVotes === 0 ? 0 : Math.round((Number(o.votes) / totalVotes) * 1000) / 10,
    })),
    totalVotes,
    viewerOptionId,
    closesAt: poll.closes_at ? new Date(poll.closes_at).toISOString() : null,
    closed,
    createdByMemberId: poll.created_by_member_id,
  }
}

export async function getPollForPost(
  payload: Payload,
  input: { postId: string; viewerMemberId?: string },
): Promise<PollView | null> {
  const rows = await queryDb<{ id: string }>(
    payload,
    'SELECT id FROM community_polls WHERE post_id=$1',
    [input.postId],
  )
  if (!rows.rows[0]) return null
  return getPollView(payload, { pollId: rows.rows[0].id, viewerMemberId: input.viewerMemberId })
}

export async function createPoll(
  payload: Payload,
  context: CommunityPolicyContext,
  input: {
    postId: string
    question: string
    options: string[]
    closesAt?: string | null
  },
): Promise<PollView> {
  await assertCommunityFeature(payload, context.siteId, 'polls')
  const authorId = context.actor.memberId
  if (context.actor.kind !== 'member' || !authorId) {
    throw new CommunityError('Sign-in required to create a poll', 401, 'SIGN_IN_REQUIRED')
  }
  const question = input.question.trim()
  if (!question || question.length > 300)
    throw new CommunityError('Poll question must be 1 to 300 characters', 400, 'INVALID_POLL')
  const labels = input.options.map((o) => o.trim()).filter(Boolean)
  if (labels.length < 2 || labels.length > 6 || labels.some((l) => l.length > 120))
    throw new CommunityError(
      'A poll needs 2 to 6 options of at most 120 characters',
      400,
      'INVALID_POLL',
    )

  const post = await queryDb<{
    id: string
    discussion_id: string
    author_member_id: string | null
  }>(
    payload,
    `SELECT p.id, p.discussion_id, p.author_member_id
     FROM discussion_posts p JOIN discussions d ON d.id = p.discussion_id
     WHERE p.id=$1 AND d.site_id=$2`,
    [input.postId, context.siteId],
  )
  const postRow = post.rows[0]
  if (!postRow) throw new CommunityError('Post not found', 404, 'POST_NOT_FOUND')
  if (
    postRow.author_member_id !== authorId &&
    !context.actor.isModerator &&
    !context.actor.isStaff
  ) {
    throw new CommunityError('Only the post author can attach a poll', 403, 'POLL_AUTHOR_ONLY')
  }
  const existing = await queryDb<{ id: string }>(
    payload,
    'SELECT id FROM community_polls WHERE post_id=$1',
    [input.postId],
  )
  if (existing.rows[0]) throw new CommunityError('This post already has a poll', 409, 'POLL_EXISTS')

  const closesAt = input.closesAt ? new Date(input.closesAt) : null
  if (closesAt && (Number.isNaN(closesAt.getTime()) || closesAt <= new Date()))
    throw new CommunityError('Poll close time must be in the future', 400, 'INVALID_POLL')

  const created = await queryDb<{ id: string }>(
    payload,
    `INSERT INTO community_polls (site_id, discussion_id, post_id, question, created_by_member_id, closes_at)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [context.siteId, postRow.discussion_id, input.postId, question, authorId, closesAt],
  )
  const pollId = created.rows[0]!.id
  for (let i = 0; i < labels.length; i++) {
    await queryDb(
      payload,
      'INSERT INTO community_poll_options (poll_id, label, position) VALUES ($1,$2,$3)',
      [pollId, labels[i], i],
    )
  }
  return getPollView(payload, { pollId, viewerMemberId: authorId })
}

export async function voteOnPoll(
  payload: Payload,
  context: CommunityPolicyContext,
  input: { pollId: string; optionId: string },
): Promise<PollView> {
  await assertCommunityFeature(payload, context.siteId, 'polls')
  const memberId = context.actor.memberId
  if (context.actor.kind !== 'member' || !memberId) {
    throw new CommunityError('Sign-in required to vote', 401, 'SIGN_IN_REQUIRED')
  }
  const poll = await loadPoll(payload, input.pollId)
  const siteCheck = await queryDb<{ site_id: string }>(
    payload,
    'SELECT site_id FROM community_polls WHERE id=$1',
    [input.pollId],
  )
  if (siteCheck.rows[0]?.site_id !== context.siteId)
    throw new CommunityError('Poll not found', 404, 'POLL_NOT_FOUND')
  if (poll.closed_at || (poll.closes_at && new Date(poll.closes_at) <= new Date()))
    throw new CommunityError('This poll is closed', 409, 'POLL_CLOSED')
  const option = await queryDb<{ id: string }>(
    payload,
    'SELECT id FROM community_poll_options WHERE id=$1 AND poll_id=$2',
    [input.optionId, input.pollId],
  )
  if (!option.rows[0]) throw new CommunityError('Poll option not found', 404, 'OPTION_NOT_FOUND')
  await queryDb(
    payload,
    `INSERT INTO community_poll_votes (poll_id, option_id, member_id) VALUES ($1,$2,$3)
     ON CONFLICT (poll_id, member_id)
     DO UPDATE SET option_id = EXCLUDED.option_id, updated_at = now()`,
    [input.pollId, input.optionId, memberId],
  )
  return getPollView(payload, { pollId: input.pollId, viewerMemberId: memberId })
}

export async function closePoll(
  payload: Payload,
  context: CommunityPolicyContext,
  input: { pollId: string },
): Promise<PollView> {
  await assertCommunityFeature(payload, context.siteId, 'polls')
  const memberId = context.actor.memberId
  if (context.actor.kind !== 'member' || !memberId) {
    throw new CommunityError('Sign-in required to close a poll', 401, 'SIGN_IN_REQUIRED')
  }
  const poll = await loadPoll(payload, input.pollId)
  if (
    poll.created_by_member_id !== memberId &&
    !context.actor.isModerator &&
    !context.actor.isStaff
  ) {
    throw new CommunityError('Only the poll author can close this poll', 403, 'POLL_AUTHOR_ONLY')
  }
  await queryDb(
    payload,
    'UPDATE community_polls SET closed_at = now() WHERE id=$1 AND closed_at IS NULL',
    [input.pollId],
  )
  return getPollView(payload, { pollId: input.pollId, viewerMemberId: memberId })
}
