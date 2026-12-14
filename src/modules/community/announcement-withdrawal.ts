import type { SocialSourceStore } from '@/modules/social/source-adapters'
import { ANNOUNCEMENT_SOURCE_TYPE } from './announcement-source'

/**
 * CSI-02 withdrawal (A06), kept in its own module on purpose: the
 * moderation path (moderation-actions.ts) triggers withdrawal after
 * raw-SQL moderation writes, and this module must not pull the
 * announcement publisher's dependency graph (comment-composer and the
 * community service SCC) into that path — the import-cycle ratchet
 * forbids the loop.
 */

const WITHDRAWABLE_VARIANT_STATES = ['draft', 'review', 'approved', 'scheduled', 'paused']
const WITHDRAWABLE_QUEUE_STATES = ['scheduled', 'paused', 'failed']

export type WithdrawAnnouncementDistributionResult = {
  draftsFound: number
  variantsCancelled: number
  queueItemsCancelled: number
  /** True when at least one variant had already been delivered. */
  alreadyDelivered: boolean
  /** Manual-handoff items left untouched for the operator. */
  handoffOutstanding: number
}

/**
 * Cancel an announcement's unsent distribution after it stops being
 * eligible (A06). Operates on the store surface so it is testable
 * without a database; in production the store is the Payload
 * instance. Idempotent: withdrawing twice cancels nothing the
 * second time.
 */
export async function withdrawCommunityAnnouncementDistribution(
  store: SocialSourceStore,
  input: { siteId: string; discussionId: string; reason: string },
): Promise<WithdrawAnnouncementDistributionResult> {
  const summary: WithdrawAnnouncementDistributionResult = {
    draftsFound: 0,
    variantsCancelled: 0,
    queueItemsCancelled: 0,
    alreadyDelivered: false,
    handoffOutstanding: 0,
  }
  const discussion: any = await store
    .findByID({
      collection: 'discussions',
      id: input.discussionId,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => null)
  if (!discussion) return summary
  const canonicalUrl = String(discussion.canonicalPath ?? '')

  const drafts = await store.find({
    collection: 'social-drafts',
    where: {
      and: [{ site: { equals: input.siteId } }, { canonicalUrl: { equals: canonicalUrl } }],
    },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  } as never)
  const intents = (drafts.docs as any[]).filter(
    (doc) =>
      doc?.provenance?.source === 'source-adapter' &&
      doc?.provenance?.sourceType === ANNOUNCEMENT_SOURCE_TYPE &&
      String(doc?.provenance?.sourceId ?? '') === input.discussionId,
  )
  summary.draftsFound = intents.length

  for (const draft of intents) {
    const variants = await store.find({
      collection: 'social-network-variants',
      where: { draft: { equals: String(draft.id) } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
    let draftHadCancellation = false
    let draftAllPublished = (variants.docs as any[]).length > 0
    for (const variant of variants.docs as any[]) {
      if (variant.status === 'published') {
        summary.alreadyDelivered = true
        continue
      }
      draftAllPublished = false
      if (variant.status === 'manual-handoff') {
        summary.handoffOutstanding += 1
        continue
      }
      const queueItems = await store.find({
        collection: 'social-queue-items',
        where: { variant: { equals: String(variant.id) } },
        limit: 100,
        depth: 0,
        overrideAccess: true,
      } as never)
      for (const item of queueItems.docs as any[]) {
        if (item.status === 'published') {
          summary.alreadyDelivered = true
          continue
        }
        if (item.status === 'manual-handoff') {
          summary.handoffOutstanding += 1
          continue
        }
        if (WITHDRAWABLE_QUEUE_STATES.includes(String(item.status))) {
          await store.update({
            collection: 'social-queue-items',
            id: String(item.id),
            data: { status: 'cancelled' },
            overrideAccess: true,
          } as never)
          summary.queueItemsCancelled += 1
          draftHadCancellation = true
        }
      }
      if (WITHDRAWABLE_VARIANT_STATES.includes(String(variant.status))) {
        await store.update({
          collection: 'social-network-variants',
          id: String(variant.id),
          data: { status: 'cancelled' },
          overrideAccess: true,
        } as never)
        summary.variantsCancelled += 1
        draftHadCancellation = true
      }
    }
    if (draftHadCancellation && !draftAllPublished && draft.status !== 'cancelled') {
      await store.update({
        collection: 'social-drafts',
        id: String(draft.id),
        data: {
          status: 'cancelled',
          provenance: {
            ...(draft.provenance ?? {}),
            distributionWithdrawn: {
              reason: input.reason,
              at: new Date().toISOString(),
            },
          },
        },
        overrideAccess: true,
      } as never)
    }
  }
  return summary
}
