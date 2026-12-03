import type { Payload } from 'payload'

import { queryDb } from './service'

import {
  DEFAULT_REACTION_CODES,
  reactionDefinition,
  REACTION_DEFINITIONS,
  type ReactionDefinition,
} from './reaction-definitions'

/**
 * RC4-05: one reaction vocabulary.
 *
 * Before this pass the community surface stored free-form emoji keys
 * in community_reactions while the folded comment path validated
 * per-site named codes (sites.commentReactionCodes). The canonical
 * vocabulary is now the named code; the emoji is its rendering.
 * toggleCommunityReaction accepts either a code or a legacy emoji
 * character and always stores the code (the RC4-05 migration
 * canonicalized the stored rows to match).
 */

export {
  canonicalReactionCode,
  DEFAULT_REACTION_CODES,
  reactionDefinition,
  reactionEmoji,
  REACTION_DEFINITIONS,
  type ReactionDefinition,
} from './reaction-definitions'

const BY_CODE = new Map(REACTION_DEFINITIONS.map((d) => [d.code, d]))

/**
 * The site's configured reaction set: sites.commentReactionCodes,
 * filtered to canonical codes, falling back to the product default.
 * This is the per-site custom set the picker renders.
 */
export async function getSiteReactionSet(
  payload: Payload,
  siteId: string,
): Promise<ReactionDefinition[]> {
  const site = (await payload
    .findByID({ collection: 'sites', id: siteId, depth: 0, overrideAccess: true })
    .catch(() => null)) as unknown as Record<string, unknown> | null
  const configured = Array.isArray(site?.commentReactionCodes)
    ? (site.commentReactionCodes as unknown[]).map((c) => String(c))
    : []
  const codes = configured.filter((c) => BY_CODE.has(c))
  const effective = codes.length > 0 ? codes : [...DEFAULT_REACTION_CODES]
  return effective.map((code) => BY_CODE.get(code)!)
}

export interface ReactionSummaryEntry {
  code: string
  emoji: string
  label: string
  count: number
  viewerReacted: boolean
}

/** Counts + viewer state for one target, in the site's configured order. */
export async function getReactionSummary(
  payload: Payload,
  input: {
    siteId: string
    targetType: 'post' | 'discussion' | 'content' | 'message'
    targetId: string
    viewerMemberId?: string
  },
): Promise<ReactionSummaryEntry[]> {
  const set = await getSiteReactionSet(payload, input.siteId)
  const counts = await queryDb<{ emoji: string; count: number }>(
    payload,
    `SELECT emoji, COUNT(*)::int AS count FROM community_reactions
     WHERE site_id=$1 AND target_type=$2 AND target_id=$3 GROUP BY emoji`,
    [input.siteId, input.targetType, input.targetId],
  )
  const countByCode = new Map(counts.rows.map((r) => [r.emoji, Number(r.count)]))
  let viewerCodes = new Set<string>()
  if (input.viewerMemberId) {
    const mine = await queryDb<{ emoji: string }>(
      payload,
      `SELECT emoji FROM community_reactions
       WHERE site_id=$1 AND target_type=$2 AND target_id=$3 AND member_id=$4`,
      [input.siteId, input.targetType, input.targetId, input.viewerMemberId],
    )
    viewerCodes = new Set(mine.rows.map((r) => r.emoji))
  }
  const inSet = new Set(set.map((d) => d.code))
  const entries: ReactionSummaryEntry[] = set.map((d) => ({
    code: d.code,
    emoji: d.emoji,
    label: d.label,
    count: countByCode.get(d.code) ?? 0,
    viewerReacted: viewerCodes.has(d.code),
  }))
  // Reactions outside the configured set (a set narrowed after the
  // fact) still show their counts rather than vanishing.
  for (const [code, count] of countByCode) {
    if (!inSet.has(code)) {
      const def = reactionDefinition(code)
      entries.push({
        code,
        emoji: def.emoji,
        label: def.label,
        count,
        viewerReacted: viewerCodes.has(code),
      })
    }
  }
  return entries
}
