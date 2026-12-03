import type { Payload } from 'payload'

import type { CommunityPolicyContext } from './contracts'
import { assertCommunityFeature } from './features'
import { CommunityError, queryDb } from './service'

/**
 * RC4-05: bookmarks / saved posts. Zero code existed before this
 * pass. A bookmark is private by construction: the only reader of
 * a member's list is that member, enforced here in the service —
 * there is no parameter that names another member.
 */

export type BookmarkTargetType = 'post' | 'discussion'

export interface BookmarkEntry {
  id: string
  targetType: BookmarkTargetType
  targetId: string
  title: string | null
  body: string | null
  discussionId: string | null
  canonicalPath: string | null
  createdAt: string
}

function requireMember(context: CommunityPolicyContext): string {
  if (context.actor.kind !== 'member' || !context.actor.memberId) {
    throw new CommunityError('Sign-in required for bookmarks', 401, 'SIGN_IN_REQUIRED')
  }
  return context.actor.memberId
}

export async function toggleBookmark(
  payload: Payload,
  context: CommunityPolicyContext,
  input: { targetType: BookmarkTargetType; targetId: string },
): Promise<{ saved: boolean }> {
  await assertCommunityFeature(payload, context.siteId, 'bookmarks')
  const memberId = requireMember(context)
  if (input.targetType !== 'post' && input.targetType !== 'discussion')
    throw new CommunityError('Unsupported bookmark target', 422, 'INVALID_TARGET')

  // The target must exist on this site — no bookmarking foreign or
  // invented ids.
  const exists =
    input.targetType === 'post'
      ? await queryDb(
          payload,
          `SELECT p.id FROM discussion_posts p JOIN discussions d ON d.id = p.discussion_id
           WHERE p.id=$1 AND d.site_id=$2`,
          [input.targetId, context.siteId],
        )
      : await queryDb(payload, 'SELECT id FROM discussions WHERE id=$1 AND site_id=$2', [
          input.targetId,
          context.siteId,
        ])
  if (exists.rows.length === 0)
    throw new CommunityError('Target not found', 404, 'TARGET_NOT_FOUND')

  const existing = await queryDb<{ id: string }>(
    payload,
    `SELECT id FROM community_bookmarks
     WHERE site_id=$1 AND member_id=$2 AND target_type=$3 AND target_id=$4`,
    [context.siteId, memberId, input.targetType, input.targetId],
  )
  if (existing.rows[0]) {
    await queryDb(payload, 'DELETE FROM community_bookmarks WHERE id=$1', [existing.rows[0].id])
    return { saved: false }
  }
  await queryDb(
    payload,
    `INSERT INTO community_bookmarks (site_id, member_id, target_type, target_id)
     VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
    [context.siteId, memberId, input.targetType, input.targetId],
  )
  return { saved: true }
}

export async function isBookmarked(
  payload: Payload,
  context: CommunityPolicyContext,
  input: { targetType: BookmarkTargetType; targetId: string },
): Promise<boolean> {
  const memberId = context.actor.memberId
  if (context.actor.kind !== 'member' || !memberId) return false
  const rows = await queryDb<{ id: string }>(
    payload,
    `SELECT id FROM community_bookmarks
     WHERE site_id=$1 AND member_id=$2 AND target_type=$3 AND target_id=$4`,
    [context.siteId, memberId, input.targetType, input.targetId],
  )
  return rows.rows.length > 0
}

export async function listBookmarks(
  payload: Payload,
  context: CommunityPolicyContext,
  input: { page?: number; limit?: number } = {},
): Promise<{ entries: BookmarkEntry[]; total: number; page: number }> {
  await assertCommunityFeature(payload, context.siteId, 'bookmarks')
  const memberId = requireMember(context)
  const page = Math.max(1, input.page ?? 1)
  const limit = Math.min(50, Math.max(1, input.limit ?? 20))
  const rows = await queryDb<{
    id: string
    target_type: BookmarkTargetType
    target_id: string
    created_at: string
    post_body: string | null
    post_discussion_id: string | null
    discussion_title: string | null
    discussion_path: string | null
  }>(
    payload,
    `SELECT b.id, b.target_type, b.target_id, b.created_at,
            p.body AS post_body, p.discussion_id AS post_discussion_id,
            d.title AS discussion_title, d.canonical_path AS discussion_path
     FROM community_bookmarks b
     LEFT JOIN discussion_posts p ON b.target_type = 'post' AND p.id::text = b.target_id
     LEFT JOIN discussions d
       ON d.id = COALESCE(p.discussion_id, CASE WHEN b.target_type = 'discussion' AND b.target_id ~ '^[0-9a-fA-F-]{36}$' THEN b.target_id::uuid END)
     WHERE b.site_id=$1 AND b.member_id=$2
     ORDER BY b.created_at DESC, b.id DESC
     LIMIT $3 OFFSET $4`,
    [context.siteId, memberId, limit, (page - 1) * limit],
  )
  const count = await queryDb<{ count: number }>(
    payload,
    'SELECT COUNT(*)::int AS count FROM community_bookmarks WHERE site_id=$1 AND member_id=$2',
    [context.siteId, memberId],
  )
  return {
    entries: rows.rows.map((r) => ({
      id: r.id,
      targetType: r.target_type,
      targetId: r.target_id,
      title: r.discussion_title,
      body: r.post_body ? r.post_body.replace(/\s+/g, ' ').trim().slice(0, 280) : null,
      discussionId: r.post_discussion_id,
      canonicalPath: r.discussion_path,
      createdAt: new Date(r.created_at).toISOString(),
    })),
    total: Number(count.rows[0]?.count ?? 0),
    page,
  }
}
