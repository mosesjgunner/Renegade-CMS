import type { Payload } from 'payload'

import type { CommunityPolicyContext } from './contracts'
import { CommunityError, queryDb } from './service'

/**
 * RC4-05: physical purge for expired community records (ledger
 * #68, community leg).
 *
 * Before this pass, expired community records were hidden on the
 * read path only — nothing was ever physically deleted. This purge
 * deletes discussion posts and discussions whose retention policy
 * says they expire (retentionMode 'expire-at' or 'manual-burn')
 * once their expiry has passed.
 *
 * Holds are absolute: a record under a legal or moderation hold
 * (retentionHold != 'none') is never purged, whatever its expiry
 * says. 'permanent', 'archive', and 'tombstone' modes are not
 * purgeable — archiving and tombstoning are presentation states,
 * not deletion instructions.
 */

export interface CommunityPurgeResult {
  discussions: number
  posts: number
  reactions: number
  bookmarks: number
  dryRun: boolean
}

export async function purgeExpiredCommunityRecords(
  payload: Payload,
  context: CommunityPolicyContext,
  input: { now?: Date; dryRun?: boolean } = {},
): Promise<CommunityPurgeResult> {
  if (!context.actor.isStaff && !context.actor.isModerator) {
    throw new CommunityError(
      'Only site staff can run the retention purge',
      403,
      'RETENTION_FORBIDDEN',
    )
  }
  const now = input.now ?? new Date()
  const dryRun = input.dryRun ?? false

  const expired = await queryDb<{ id: string }>(
    payload,
    `SELECT id FROM discussions
     WHERE site_id=$1
       AND retention_mode IN ('expire-at', 'manual-burn')
       AND retention_expires_at IS NOT NULL
       AND retention_expires_at < $2
       AND retention_hold = 'none'`,
    [context.siteId, now],
  )
  const discussionIds = expired.rows.map((r) => r.id)
  if (discussionIds.length === 0) {
    return { discussions: 0, posts: 0, reactions: 0, bookmarks: 0, dryRun }
  }

  const postRows = await queryDb<{ id: string }>(
    payload,
    'SELECT id FROM discussion_posts WHERE discussion_id = ANY($1::uuid[])',
    [discussionIds],
  )
  const postIds = postRows.rows.map((r) => r.id)

  if (dryRun) {
    return {
      discussions: discussionIds.length,
      posts: postIds.length,
      reactions: 0,
      bookmarks: 0,
      dryRun,
    }
  }

  let reactions = 0
  let bookmarks = 0
  if (postIds.length > 0) {
    const r = await queryDb<{ count: number }>(
      payload,
      `WITH deleted AS (
         DELETE FROM community_reactions
         WHERE site_id=$1 AND target_type IN ('post','discussion')
           AND (target_id = ANY($2::text[]) OR target_id = ANY($3::text[]))
         RETURNING id
       ) SELECT COUNT(*)::int AS count FROM deleted`,
      [context.siteId, postIds, discussionIds],
    )
    reactions = Number(r.rows[0]?.count ?? 0)
    const b = await queryDb<{ count: number }>(
      payload,
      `WITH deleted AS (
         DELETE FROM community_bookmarks
         WHERE site_id=$1
           AND ((target_type='post' AND target_id = ANY($2::text[]))
             OR (target_type='discussion' AND target_id = ANY($3::text[])))
         RETURNING id
       ) SELECT COUNT(*)::int AS count FROM deleted`,
      [context.siteId, postIds, discussionIds],
    )
    bookmarks = Number(b.rows[0]?.count ?? 0)
    // Polls and their options/votes cascade from discussion_posts.
    await queryDb(payload, 'DELETE FROM discussion_posts WHERE id = ANY($1::uuid[])', [postIds])
  }
  // Raw deletes bypass the collections' afterDelete hooks, so the
  // derived search projection rows for these discussions are
  // removed explicitly — a purge that leaves searchable ghosts is
  // not a purge.
  await queryDb(
    payload,
    `DELETE FROM search_documents WHERE collection='discussions' AND canonical_id = ANY($1::text[])`,
    [discussionIds],
  ).catch(() => undefined)
  await queryDb(payload, 'DELETE FROM discussions WHERE id = ANY($1::uuid[])', [discussionIds])

  return {
    discussions: discussionIds.length,
    posts: postIds.length,
    reactions,
    bookmarks,
    dryRun,
  }
}
