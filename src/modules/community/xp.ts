import type { Payload } from 'payload'

import { getCommunityFeatures } from './features'
import { queryDb } from './service'

/**
 * RC4-05: the play layer — XP, levels, badges, leaderboards.
 *
 * Zero gamification code existed before this pass. The model is
 * Skool-shaped (points for contribution, nine renamable levels,
 * 7/30/all-time leaderboards) with Discourse's governance idea kept
 * in view: levels are read from the same totals a future standing
 * integration can consult — but this pass does NOT wire XP into
 * moderation privileges or standing; that stays the owner's call.
 *
 * Source of truth is the append-only community_xp_events table.
 * Every award carries an idempotency key derived from the action
 * that earned it, so a retried write path can never double-award.
 * Totals and leaderboards are read models over the events; badges
 * are stored when earned so an award is a dated fact.
 */

export const XP_LEVEL_THRESHOLDS: readonly number[] = [0, 5, 20, 50, 100, 200, 350, 550, 800]

export const DEFAULT_LEVEL_NAMES: readonly string[] = [
  'Newcomer',
  'Member',
  'Regular',
  'Contributor',
  'Voice',
  'Pillar',
  'Elder',
  'Luminary',
  'Legend',
]

export const XP_LEVELS_POLICY_KEY = 'community.xpLevels.v1'

export type XpReason = 'thread_created' | 'post_created' | 'reaction_received'

export const XP_POINTS: Record<XpReason, number> = {
  thread_created: 5,
  post_created: 2,
  reaction_received: 1,
}

export interface XpLevel {
  index: number
  name: string
  threshold: number
  nextThreshold: number | null
}

export function levelForPoints(
  points: number,
  names: readonly string[] = DEFAULT_LEVEL_NAMES,
): XpLevel {
  let index = 0
  for (let i = 0; i < XP_LEVEL_THRESHOLDS.length; i++) {
    if (points >= XP_LEVEL_THRESHOLDS[i]!) index = i
  }
  return {
    index,
    name: names[index] ?? DEFAULT_LEVEL_NAMES[index] ?? `Level ${index + 1}`,
    threshold: XP_LEVEL_THRESHOLDS[index]!,
    nextThreshold: XP_LEVEL_THRESHOLDS[index + 1] ?? null,
  }
}

export async function getLevelNames(payload: Payload, siteId: string): Promise<string[]> {
  const result = await queryDb<{ policy_payload: Record<string, unknown> }>(
    payload,
    'SELECT policy_payload FROM community_policies WHERE site_id=$1 AND policy_key=$2 ORDER BY version DESC LIMIT 1',
    [siteId, XP_LEVELS_POLICY_KEY],
  ).catch(() => ({ rows: [] as { policy_payload: Record<string, unknown> }[] }))
  const stored = result.rows[0]?.policy_payload
  const names = Array.isArray(stored?.names)
    ? (stored.names as unknown[]).map((n) => String(n))
    : []
  return DEFAULT_LEVEL_NAMES.map((fallback, i) => names[i]?.trim() || fallback)
}

export interface BadgeDefinition {
  key: string
  label: string
  description: string
}

export const BADGE_DEFINITIONS: readonly BadgeDefinition[] = [
  { key: 'first-post', label: 'First Post', description: 'Posted for the first time' },
  { key: 'first-thread', label: 'First Thread', description: 'Started a first thread' },
  { key: 'regular', label: 'Regular', description: 'Posted 50 times' },
  { key: 'well-liked', label: 'Well Liked', description: 'Received 25 reactions' },
]

async function maybeAwardBadge(
  payload: Payload,
  siteId: string,
  memberId: string,
  badgeKey: string,
): Promise<void> {
  await queryDb(
    payload,
    `INSERT INTO community_badges (site_id, member_id, badge_key) VALUES ($1,$2,$3)
     ON CONFLICT (site_id, member_id, badge_key) DO NOTHING`,
    [siteId, memberId, badgeKey],
  )
}

async function evaluateBadges(
  payload: Payload,
  siteId: string,
  memberId: string,
  reason: XpReason,
): Promise<void> {
  if (reason === 'thread_created' || reason === 'post_created') {
    await maybeAwardBadge(payload, siteId, memberId, 'first-post')
    if (reason === 'thread_created')
      await maybeAwardBadge(payload, siteId, memberId, 'first-thread')
    const posts = await queryDb<{ count: number }>(
      payload,
      `SELECT COUNT(*)::int AS count FROM community_xp_events
       WHERE site_id=$1 AND member_id=$2 AND reason IN ('thread_created','post_created')`,
      [siteId, memberId],
    )
    if (Number(posts.rows[0]?.count ?? 0) >= 50)
      await maybeAwardBadge(payload, siteId, memberId, 'regular')
  }
  if (reason === 'reaction_received') {
    const received = await queryDb<{ count: number }>(
      payload,
      `SELECT COUNT(*)::int AS count FROM community_xp_events
       WHERE site_id=$1 AND member_id=$2 AND reason='reaction_received'`,
      [siteId, memberId],
    )
    if (Number(received.rows[0]?.count ?? 0) >= 25)
      await maybeAwardBadge(payload, siteId, memberId, 'well-liked')
  }
}

/**
 * Awards XP. Never throws into the caller's write path: XP is a
 * side effect of community activity, and a points failure must not
 * fail the post that earned them. When the site has XP switched
 * off, nothing is recorded — off means off.
 */
export async function awardXp(
  payload: Payload,
  input: {
    siteId: string
    memberId: string
    reason: XpReason
    sourceType?: string
    sourceId?: string
    idempotencyKey: string
  },
): Promise<{ awarded: boolean; totalPoints: number }> {
  try {
    const features = await getCommunityFeatures(payload, input.siteId)
    if (!features.xp) return { awarded: false, totalPoints: 0 }
    const inserted = await queryDb<{ id: string }>(
      payload,
      `INSERT INTO community_xp_events
         (site_id, member_id, points, reason, source_type, source_id, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [
        input.siteId,
        input.memberId,
        XP_POINTS[input.reason],
        input.reason,
        input.sourceType ?? null,
        input.sourceId ?? null,
        input.idempotencyKey,
      ],
    )
    const awarded = inserted.rows.length > 0
    if (awarded) await evaluateBadges(payload, input.siteId, input.memberId, input.reason)
    const summary = await getMemberXpSummary(payload, input.siteId, input.memberId)
    return { awarded, totalPoints: summary.points }
  } catch (error) {
    console.error('[community] XP award failed (activity unaffected).', error)
    return { awarded: false, totalPoints: 0 }
  }
}

export interface MemberXpSummary {
  memberId: string
  points: number
  level: XpLevel
  badges: { key: string; label: string; awardedAt: string }[]
}

export async function getMemberXpSummary(
  payload: Payload,
  siteId: string,
  memberId: string,
): Promise<MemberXpSummary> {
  const totals = await queryDb<{ points: number }>(
    payload,
    `SELECT COALESCE(SUM(points),0)::int AS points FROM community_xp_events
     WHERE site_id=$1 AND member_id=$2`,
    [siteId, memberId],
  )
  const points = Number(totals.rows[0]?.points ?? 0)
  const names = await getLevelNames(payload, siteId)
  const badgeRows = await queryDb<{ badge_key: string; awarded_at: string }>(
    payload,
    `SELECT badge_key, awarded_at FROM community_badges
     WHERE site_id=$1 AND member_id=$2 ORDER BY awarded_at ASC`,
    [siteId, memberId],
  )
  const labelByKey = new Map(BADGE_DEFINITIONS.map((b) => [b.key, b.label]))
  return {
    memberId,
    points,
    level: levelForPoints(points, names),
    badges: badgeRows.rows.map((r) => ({
      key: r.badge_key,
      label: labelByKey.get(r.badge_key) ?? r.badge_key,
      awardedAt: new Date(r.awarded_at).toISOString(),
    })),
  }
}

export type LeaderboardWindow = '7d' | '30d' | 'all'

export interface LeaderboardEntry {
  memberId: string
  points: number
  rank: number
}

export async function getLeaderboard(
  payload: Payload,
  input: { siteId: string; window: LeaderboardWindow; limit?: number },
): Promise<LeaderboardEntry[]> {
  const limit = Math.min(100, Math.max(1, input.limit ?? 25))
  const windowClause =
    input.window === '7d'
      ? `AND created_at >= now() - interval '7 days'`
      : input.window === '30d'
        ? `AND created_at >= now() - interval '30 days'`
        : ''
  const rows = await queryDb<{ member_id: string; points: number }>(
    payload,
    `SELECT member_id, SUM(points)::int AS points FROM community_xp_events
     WHERE site_id=$1 ${windowClause}
     GROUP BY member_id ORDER BY points DESC, member_id ASC LIMIT $2`,
    [input.siteId, limit],
  )
  return rows.rows.map((r, i) => ({
    memberId: r.member_id,
    points: Number(r.points),
    rank: i + 1,
  }))
}
