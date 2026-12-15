/* eslint-disable @typescript-eslint/no-explicit-any -- Payload documents are runtime-shaped at this boundary. */
/**
 * CSI-04 — automation trigger wiring for social distribution.
 *
 * The CSI-00 audit found the automation vocabulary declaring
 * `published-content` and `community-event` triggers with no
 * connected source: the audience engine's `triggerAutomations`
 * declines both by design (its runs are subscriber-shaped — a
 * consented email subject, audience actions — and a social draft
 * has no subscriber). This module wires the two trigger types
 * where their events actually live: into the CSI-01 enqueue
 * contract, so a published-content event and a community event
 * produce social drafts through the same eligibility + review
 * gates as every other producer (draft at `requiresReview`, never
 * auto-approved).
 *
 * A distribution rule is an `automation-definitions` row whose
 * trigger names the event and the CSI source:
 *
 *   { type: 'published-content', sourceType: 'article' }
 *   { type: 'community-event', event: 'community.announcement.published.v1' }
 *   { type: 'community-event', sourceType: 'community-announcement' }
 *   { type: 'community-event', event: 'community-digest', cadence, timeZone }
 *
 * Rule discipline mirrors the audience executor's own: the
 * definition must be `active`, and unless `requiresApproval` is
 * false it must carry an `approvedAt`. A rule naming neither a
 * source type nor an event matches nothing. No rule → the event
 * sources do nothing at all (charter §4: default external
 * distribution is OFF; the rule is the operator's explicit
 * configuration). The definition's audience `actions` array is
 * schema-required but is not the mechanism for these trigger
 * types in either engine — the audience executor declines them
 * and this runner reads the trigger only (CSI-04 pass file).
 */
import { enqueueSocialDistribution, type EnqueueSocialDistributionResult } from './enqueue'
import type { SocialSourceStore } from './source-adapters'

export const PUBLISHED_CONTENT_TRIGGER = 'published-content'
export const COMMUNITY_EVENT_TRIGGER = 'community-event'
export const COMMUNITY_ANNOUNCEMENT_EVENT = 'community.announcement.published.v1'
export const COMMUNITY_DIGEST_EVENT = 'community-digest'

export const AUTOMATION_DEFINITIONS_COLLECTION = 'automation-definitions'

export type DistributionRule = {
  definitionId: string
  siteId: string
  triggerType: string
  sourceType?: string
  event?: string
  accountIds?: string[]
  cadence?: string
  timeZone?: string
}

/**
 * Bind a store to a Payload request so its reads and writes join
 * the request's transaction. Event sources that fire inside a
 * collection hook (the content afterChange hook) MUST run this
 * way: without the request, the enqueue's eligibility re-read
 * cannot see the still-uncommitted source document and the
 * firing silently refuses. With it, the draft commits — or
 * rolls back — atomically with the publication itself.
 */
export function storeWithReq(store: SocialSourceStore, req?: unknown): SocialSourceStore {
  if (!req) return store
  const wrap =
    (fn: (args: never) => Promise<unknown>) =>
    (args: Record<string, unknown>): Promise<unknown> =>
      fn({ ...args, req } as never)
  return {
    find: wrap(store.find.bind(store)) as SocialSourceStore['find'],
    findByID: wrap(store.findByID.bind(store)) as SocialSourceStore['findByID'],
    create: wrap(store.create.bind(store)) as SocialSourceStore['create'],
    update: wrap(store.update.bind(store)) as SocialSourceStore['update'],
  }
}

const stringField = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined

/**
 * Interpret one automation definition as a distribution rule.
 * Returns null when the definition is not an active, approved
 * rule for one of the two wired trigger types.
 */
export function distributionRuleFromDefinition(def: any): DistributionRule | null {
  if (!def || String(def.status ?? '') !== 'active') return null
  const trigger = def.trigger && typeof def.trigger === 'object' ? def.trigger : null
  const triggerType = stringField(trigger?.type)
  if (triggerType !== PUBLISHED_CONTENT_TRIGGER && triggerType !== COMMUNITY_EVENT_TRIGGER)
    return null
  if (def.requiresApproval !== false) {
    if (!Number.isFinite(Date.parse(String(def.approvedAt ?? '')))) return null
  }
  const accountIds = Array.isArray(trigger?.accountIds)
    ? (trigger.accountIds as unknown[]).map(String).filter(Boolean)
    : undefined
  return {
    definitionId: String(def.id),
    siteId: String(def.site?.id ?? def.site ?? ''),
    triggerType,
    sourceType: stringField(trigger?.sourceType),
    event: stringField(trigger?.event),
    ...(accountIds?.length ? { accountIds } : {}),
    cadence: stringField(trigger?.cadence),
    timeZone: stringField(trigger?.timeZone),
  }
}

const ruleMatches = (
  rule: DistributionRule,
  input: { triggerType: string; sourceType?: string; event?: string },
): boolean => {
  if (rule.triggerType !== input.triggerType) return false
  if (input.triggerType === PUBLISHED_CONTENT_TRIGGER) {
    return Boolean(input.sourceType) && rule.sourceType === input.sourceType
  }
  // community-event: a rule connects by naming the event, the
  // source type, or both; a rule naming neither matches nothing.
  const byEvent = Boolean(rule.event) && Boolean(input.event) && rule.event === input.event
  const bySource =
    Boolean(rule.sourceType) && Boolean(input.sourceType) && rule.sourceType === input.sourceType
  return byEvent || bySource
}

/**
 * Find the first active, approved distribution rule of a site
 * matching an event. Rules are read through the same store
 * surface as the enqueue service; matching is done in memory
 * (the trigger is a JSON field, as in the audience executor).
 */
export async function findDistributionRule(
  store: SocialSourceStore,
  input: { siteId: string; triggerType: string; sourceType?: string; event?: string },
): Promise<DistributionRule | null> {
  const found = await store
    .find({
      collection: AUTOMATION_DEFINITIONS_COLLECTION,
      where: {
        and: [{ site: { equals: input.siteId } }, { status: { equals: 'active' } }],
      },
      limit: 500,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => ({ docs: [] as any[] }))
  for (const def of found.docs as any[]) {
    const rule = distributionRuleFromDefinition(def)
    if (rule && rule.siteId === input.siteId && ruleMatches(rule, input)) return rule
  }
  return null
}

export type DistributionTriggerOutcome = {
  /** The rule that fired, or null when no rule matched (a no-op). */
  rule: DistributionRule | null
  result?: EnqueueSocialDistributionResult
  error?: string
}

const runTrigger = async (
  store: SocialSourceStore,
  input: {
    siteId: string
    triggerType: string
    sourceType: string
    sourceId: string
    event?: string
    accountIds?: string[]
    createdById?: string
    /** Payload request to join (hook firings); see storeWithReq. */
    req?: unknown
  },
): Promise<DistributionTriggerOutcome> => {
  const bound = storeWithReq(store, input.req)
  const rule = await findDistributionRule(bound, {
    siteId: input.siteId,
    triggerType: input.triggerType,
    sourceType: input.sourceType,
    event: input.event,
  })
  if (!rule) return { rule: null }
  try {
    const result = await enqueueSocialDistribution(bound, {
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      siteId: input.siteId,
      accountIds: input.accountIds ?? rule.accountIds,
      createdById: input.createdById,
    })
    return { rule, result }
  } catch (error) {
    // A distribution failure is reported, never thrown into the
    // publisher: native publication must succeed independently of
    // social distribution (charter §7), and the enqueue is
    // idempotent, so a later replay converges.
    return { rule, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * The `published-content` event source: a native source (default
 * the article) was published. With a matching rule, its
 * distribution intent is enqueued; without one, nothing happens.
 */
export async function runPublishedContentTrigger(
  store: SocialSourceStore,
  input: {
    siteId: string
    sourceId: string
    sourceType?: string
    accountIds?: string[]
    createdById?: string
    req?: unknown
  },
): Promise<DistributionTriggerOutcome> {
  return runTrigger(store, {
    ...input,
    triggerType: PUBLISHED_CONTENT_TRIGGER,
    sourceType: input.sourceType ?? 'article',
  })
}

/**
 * The `community-event` event source: a community event (named by
 * its durable event type, e.g. the announcement event) occurred
 * for a distributable source. Same rule + enqueue path.
 */
export async function runCommunityEventTrigger(
  store: SocialSourceStore,
  input: {
    siteId: string
    event?: string
    sourceType: string
    sourceId: string
    accountIds?: string[]
    createdById?: string
    req?: unknown
  },
): Promise<DistributionTriggerOutcome> {
  return runTrigger(store, { ...input, triggerType: COMMUNITY_EVENT_TRIGGER })
}
