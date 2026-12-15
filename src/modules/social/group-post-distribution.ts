/* eslint-disable @typescript-eslint/no-explicit-any -- Payload documents are runtime-shaped at this boundary. */
/**
 * CSI-04 — group-post distribution: the producer and the withdrawal
 * path for the `group-post` source adapter (published room recaps;
 * the adapter decision and its substrate evidence are in
 * `./source-adapters.ts` and the CSI-04 pass file).
 *
 * Two honest differences from the announcement path, both forced
 * by the substrate and named as gaps in the pass file:
 *
 * - **No durable event.** Group/room writes are raw SQL with no
 *   outbox emission (gap G-1), so there is no event for a producer
 *   to consume and no drain to recover with. `distributeGroupPost`
 *   is operator-invoked and calls the CSI-01 enqueue contract
 *   directly; it inherits every enqueue guarantee (eligibility
 *   recheck with zero rows on refusal, tenant-bound destinations,
 *   deterministic idempotency, draft at requiresReview — never an
 *   approval).
 * - **Eligibility is structurally refused today.** Group content
 *   has no public canonical surface and no anonymous audience
 *   (gap G-2), so the enqueue recheck refuses with named reasons.
 *   This module exists so the refusal is the only missing piece:
 *   the producer and withdrawal below are the real machinery, and
 *   both are exercised by tests.
 *
 * Withdrawal mirrors `announcement-withdrawal.ts` over
 * provenance-matched drafts (group-post drafts carry no canonical
 * URL to key on, so provenance is the key): unsent variants and
 * queue items are cancelled so the executor's recheck can never
 * deliver them, published variants are receipts and are never
 * rewritten, and manual-handoff items are left for the operator,
 * who alone knows whether the hand-post happened. With no drafts
 * in existence it is a correct no-op.
 */
import { enqueueSocialDistribution, type EnqueueSocialDistributionResult } from './enqueue'
import type { SocialSourceStore } from './source-adapters'
import { GROUP_POST_SOURCE_TYPE } from './group-post-source'

export { GROUP_POST_SOURCE_TYPE }

export async function distributeGroupPost(
  store: SocialSourceStore,
  input: {
    siteId: string
    recapId: string
    accountIds?: string[]
    createdById?: string
  },
): Promise<EnqueueSocialDistributionResult> {
  return enqueueSocialDistribution(store, {
    sourceType: GROUP_POST_SOURCE_TYPE,
    sourceId: input.recapId,
    siteId: input.siteId,
    accountIds: input.accountIds,
    createdById: input.createdById,
  })
}

const WITHDRAWABLE_VARIANT_STATES = ['draft', 'review', 'approved', 'scheduled', 'paused']
const WITHDRAWABLE_QUEUE_STATES = ['scheduled', 'paused', 'failed']

export type WithdrawGroupPostDistributionResult = {
  draftsFound: number
  variantsCancelled: number
  queueItemsCancelled: number
  /** True when at least one variant had already been delivered. */
  alreadyDelivered: boolean
  /** Manual-handoff items left untouched for the operator. */
  handoffOutstanding: number
}

/**
 * Cancel a group post's unsent distribution after it stops being
 * eligible (A06 discipline, mirrored from the announcement path).
 * Idempotent: withdrawing twice cancels nothing the second time.
 */
export async function withdrawGroupPostDistribution(
  store: SocialSourceStore,
  input: { siteId: string; recapId: string; reason: string },
): Promise<WithdrawGroupPostDistributionResult> {
  const summary: WithdrawGroupPostDistributionResult = {
    draftsFound: 0,
    variantsCancelled: 0,
    queueItemsCancelled: 0,
    alreadyDelivered: false,
    handoffOutstanding: 0,
  }
  const drafts = await store.find({
    collection: 'social-drafts',
    where: { site: { equals: input.siteId } },
    limit: 500,
    depth: 0,
    overrideAccess: true,
  } as never)
  const intents = (drafts.docs as any[]).filter(
    (doc) =>
      doc?.provenance?.source === 'source-adapter' &&
      doc?.provenance?.sourceType === GROUP_POST_SOURCE_TYPE &&
      String(doc?.provenance?.sourceId ?? '') === input.recapId,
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
