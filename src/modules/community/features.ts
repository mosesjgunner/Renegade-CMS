import type { Payload } from 'payload'

import type { CommunityPolicyContext } from './contracts'
import { createCommunityPolicy } from './moderation-reports'
import { CommunityError, queryDb } from './service'

/**
 * RC4-05: per-site community feature switches.
 *
 * The owner's founding principle — "everything is interchangeable,
 * can be disabled or whatever to make exactly what the person is
 * trying to make" — is an acceptance criterion for every surface
 * this pass adds. The switches live in the versioned per-site
 * policy store (community_policies), so flipping one is an audited
 * policy write, not a code deploy or a schema change.
 *
 * Defaults: a site that has never written the policy gets every
 * feature ON — the pass ships working software, and the switch is
 * the admin's refusal, exercised deliberately.
 */

export const COMMUNITY_FEATURES_POLICY_KEY = 'community.features.v1'
export const FEED_PLACEMENT_POLICY_KEY = 'community.feedPlacement.v1'

export interface CommunityFeatures {
  feed: boolean
  xp: boolean
  polls: boolean
  bookmarks: boolean
  dmReactions: boolean
}

export const DEFAULT_COMMUNITY_FEATURES: CommunityFeatures = {
  feed: true,
  xp: true,
  polls: true,
  bookmarks: true,
  dmReactions: true,
}

export type CommunityFeatureKey = keyof CommunityFeatures

async function latestPolicyPayload(
  payload: Payload,
  siteId: string,
  policyKey: string,
): Promise<Record<string, unknown> | null> {
  const result = await queryDb<{ policy_payload: Record<string, unknown> }>(
    payload,
    'SELECT policy_payload FROM community_policies WHERE site_id=$1 AND policy_key=$2 ORDER BY version DESC LIMIT 1',
    [siteId, policyKey],
  )
  return result.rows[0]?.policy_payload ?? null
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

export async function getCommunityFeatures(
  payload: Payload,
  siteId: string,
): Promise<CommunityFeatures> {
  const stored = await latestPolicyPayload(payload, siteId, COMMUNITY_FEATURES_POLICY_KEY).catch(
    () => null,
  )
  if (!stored) return { ...DEFAULT_COMMUNITY_FEATURES }
  return {
    feed: boolOr(stored.feed, DEFAULT_COMMUNITY_FEATURES.feed),
    xp: boolOr(stored.xp, DEFAULT_COMMUNITY_FEATURES.xp),
    polls: boolOr(stored.polls, DEFAULT_COMMUNITY_FEATURES.polls),
    bookmarks: boolOr(stored.bookmarks, DEFAULT_COMMUNITY_FEATURES.bookmarks),
    dmReactions: boolOr(stored.dmReactions, DEFAULT_COMMUNITY_FEATURES.dmReactions),
  }
}

export async function setCommunityFeatures(
  payload: Payload,
  context: CommunityPolicyContext,
  patch: Partial<CommunityFeatures>,
): Promise<CommunityFeatures> {
  if (!context.actor.isStaff && !context.actor.isModerator) {
    throw new CommunityError(
      'Only site staff can change community feature settings',
      403,
      'FEATURE_SETTINGS_FORBIDDEN',
    )
  }
  const current = await getCommunityFeatures(payload, context.siteId)
  const next: CommunityFeatures = { ...current }
  for (const key of Object.keys(DEFAULT_COMMUNITY_FEATURES) as CommunityFeatureKey[]) {
    if (typeof patch[key] === 'boolean') next[key] = patch[key] as boolean
  }
  await createCommunityPolicy(payload, {
    siteId: context.siteId,
    policyKey: COMMUNITY_FEATURES_POLICY_KEY,
    policy: { ...next },
    actorId: context.actor.memberId,
  })
  return next
}

/** Throws FEATURE_DISABLED (403) when the site has switched a feature off. */
export async function assertCommunityFeature(
  payload: Payload,
  siteId: string,
  feature: CommunityFeatureKey,
): Promise<void> {
  const features = await getCommunityFeatures(payload, siteId)
  if (!features[feature]) {
    throw new CommunityError(
      `The ${feature} feature is disabled on this site`,
      403,
      'FEATURE_DISABLED',
    )
  }
}

export type FeedSource = 'forums' | 'spaces' | 'publications'

export interface FeedPlacement {
  enabled: boolean
  sources: FeedSource[]
  limit: number
}

export const DEFAULT_FEED_PLACEMENT: FeedPlacement = {
  enabled: false,
  sources: ['forums', 'spaces', 'publications'],
  limit: 10,
}

const FEED_SOURCES: readonly FeedSource[] = ['forums', 'spaces', 'publications']

export async function getFeedPlacement(payload: Payload, siteId: string): Promise<FeedPlacement> {
  const stored = await latestPolicyPayload(payload, siteId, FEED_PLACEMENT_POLICY_KEY).catch(
    () => null,
  )
  if (!stored) return { ...DEFAULT_FEED_PLACEMENT }
  const sources = Array.isArray(stored.sources)
    ? (stored.sources.filter((s): s is FeedSource =>
        FEED_SOURCES.includes(s as FeedSource),
      ) as FeedSource[])
    : DEFAULT_FEED_PLACEMENT.sources
  const limit =
    typeof stored.limit === 'number' && Number.isFinite(stored.limit)
      ? Math.min(50, Math.max(1, Math.trunc(stored.limit)))
      : DEFAULT_FEED_PLACEMENT.limit
  return {
    enabled: boolOr(stored.enabled, DEFAULT_FEED_PLACEMENT.enabled),
    sources: sources.length > 0 ? sources : [...DEFAULT_FEED_PLACEMENT.sources],
    limit,
  }
}

export async function setFeedPlacement(
  payload: Payload,
  context: CommunityPolicyContext,
  patch: Partial<FeedPlacement>,
): Promise<FeedPlacement> {
  if (!context.actor.isStaff && !context.actor.isModerator) {
    throw new CommunityError(
      'Only site staff can change the feed placement',
      403,
      'FEED_PLACEMENT_FORBIDDEN',
    )
  }
  const current = await getFeedPlacement(payload, context.siteId)
  const next: FeedPlacement = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
    sources:
      Array.isArray(patch.sources) && patch.sources.length > 0
        ? patch.sources.filter((s): s is FeedSource => FEED_SOURCES.includes(s))
        : current.sources,
    limit:
      typeof patch.limit === 'number' && Number.isFinite(patch.limit)
        ? Math.min(50, Math.max(1, Math.trunc(patch.limit)))
        : current.limit,
  }
  if (next.sources.length === 0) next.sources = [...current.sources]
  await createCommunityPolicy(payload, {
    siteId: context.siteId,
    policyKey: FEED_PLACEMENT_POLICY_KEY,
    policy: { ...next },
    actorId: context.actor.memberId,
  })
  return next
}
