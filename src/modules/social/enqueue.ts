/* eslint-disable @typescript-eslint/no-explicit-any -- Payload documents are runtime-shaped at this boundary. */
/**
 * CSI-01 — the programmatic enqueue service for social distribution.
 *
 * Until this module, the social system had NO programmatic enqueue
 * service (CSI-00 audit §8): the only creation paths were the inline
 * logic of the admin drafts route (POST /api/admin/social/drafts,
 * action 'create-draft') and two bespoke producers — podcast episode
 * promotion (`podcast-studio/promotion.ts`) and Studio-video YouTube
 * drafts (`youtube-post.ts`) — each re-implementing the drafts
 * route's persistence shape. This service is the single general
 * implementation of that shape, driven by the source-adapter
 * registry (`./source-adapters.ts`):
 *
 *   one `social-drafts` row (status 'draft', requiresReview: true,
 *   provenance naming the source intent) + one
 *   `social-network-variants` row per destination account (status
 *   'draft'), written with overrideAccess because both status fields
 *   are server-only — exactly as the existing producers write them.
 *
 * An enqueued intent stops at draft. Approval, scheduling and
 * provider dispatch stay with the existing social system (approve →
 * schedule creates `social-queue-items` and queues the
 * `social-publish` job); nothing here approves, schedules, or calls a
 * provider, and no parallel queue or scheduler is created.
 *
 * Idempotency (CSI-00 §10 A07): the variant `idempotencyKey` is a
 * deterministic function of the intent — source type + site + source
 * id + revision + account (see `socialSourceVariantKey`) — enforced
 * by the collection's unique constraint. Re-enqueueing the same
 * source revision returns the existing draft and creates nothing; a
 * partial earlier run converges by creating only the missing
 * variants.
 *
 * Eligibility (CSI-00 §3): the adapter resolution is rechecked at
 * enqueue time (published, public, moderation-clear, stable link).
 * An ineligible source is refused with named reasons and ZERO rows
 * written. Destination accounts are tenant-checked against the
 * source's site (TA-P1-1), mirroring the drafts route and the
 * podcast producer.
 */
import { youtubeApprovedSettings } from './adapters/youtube'
import {
  evaluateSocialSourceEligibility,
  getSocialSourceAdapter,
  relationId,
  socialSourceIntentKey,
  socialSourceVariantKey,
  type SocialSourceStore,
} from './source-adapters'
import { getSocialAdapter } from './worker'

export const SOCIAL_DRAFTS_COLLECTION = 'social-drafts'
export const SOCIAL_VARIANTS_COLLECTION = 'social-network-variants'
export const SOCIAL_ACCOUNTS_COLLECTION = 'social-accounts'

export class SocialEnqueueError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'SocialEnqueueError'
    this.code = code
  }
}

export type EnqueueSocialDistributionInput = {
  sourceType: string
  sourceId: string
  siteId: string
  /** Destination accounts; defaults to every social account of the site. */
  accountIds?: string[]
  createdById?: string
}

export type EnqueueSocialDistributionResult =
  | {
      enqueued: true
      /** False when the intent already existed and nothing was created. */
      created: boolean
      draftId: string
      variantIds: string[]
      idempotencyKeys: string[]
      intentKey: string
      canonicalUrl: string
    }
  | { enqueued: false; reason: string; canonicalUrl?: string }

const findIntentDraft = async (
  store: SocialSourceStore,
  canonicalUrl: string,
  intentKey: string,
): Promise<any | null> => {
  const found = await store.find({
    collection: SOCIAL_DRAFTS_COLLECTION,
    where: { canonicalUrl: { equals: canonicalUrl } },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  } as never)
  return (
    found.docs.find(
      (doc: any) =>
        doc?.provenance?.source === 'source-adapter' && doc?.provenance?.intentKey === intentKey,
    ) ?? null
  )
}

const variantsOfDraft = async (store: SocialSourceStore, draftId: string): Promise<any[]> => {
  const found = await store.find({
    collection: SOCIAL_VARIANTS_COLLECTION,
    where: { draft: { equals: draftId } },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  } as never)
  return found.docs
}

export async function enqueueSocialDistribution(
  store: SocialSourceStore,
  input: EnqueueSocialDistributionInput,
): Promise<EnqueueSocialDistributionResult> {
  const adapter = getSocialSourceAdapter(input.sourceType)
  if (!adapter) {
    throw new SocialEnqueueError(
      'SOCIAL_SOURCE_TYPE_UNREGISTERED',
      `No source adapter is registered for source type "${input.sourceType}".`,
    )
  }

  const resolution = await adapter.resolveSource(store, {
    siteId: input.siteId,
    sourceId: input.sourceId,
  })
  if (!resolution) {
    throw new SocialEnqueueError(
      'SOCIAL_SOURCE_NOT_FOUND',
      `${input.sourceType} source ${input.sourceId} was not found.`,
    )
  }
  if (resolution.siteId !== input.siteId) {
    throw new SocialEnqueueError(
      'SOCIAL_SOURCE_SITE_MISMATCH',
      `${input.sourceType} source ${input.sourceId} belongs to a different site.`,
    )
  }

  // Eligibility recheck — before any row exists (refusal = zero writes).
  const eligibility = evaluateSocialSourceEligibility(resolution)
  if (!eligibility.eligible) {
    throw new SocialEnqueueError(
      'SOCIAL_SOURCE_NOT_ELIGIBLE',
      `${input.sourceType} source ${input.sourceId} is not eligible for distribution: ${eligibility.reasons.join(', ')}.`,
    )
  }

  const intentKey = socialSourceIntentKey({
    sourceType: input.sourceType,
    siteId: input.siteId,
    sourceId: resolution.sourceId,
    revision: resolution.revision,
  })
  const canonicalUrl = resolution.canonicalUrl

  // Resolve destination accounts with the TA-P1-1 tenant discipline.
  let accounts: any[]
  if (input.accountIds?.length) {
    accounts = []
    for (const accountId of input.accountIds) {
      const account = await store
        .findByID({
          collection: SOCIAL_ACCOUNTS_COLLECTION,
          id: accountId,
          depth: 0,
          overrideAccess: true,
        } as never)
        .catch(() => null)
      if (!account || relationId(account.site) !== input.siteId) {
        throw new SocialEnqueueError(
          'SOCIAL_ACCOUNT_SITE_MISMATCH',
          `Social account ${accountId} does not belong to the source's site.`,
        )
      }
      accounts.push(account)
    }
  } else {
    const found = await store.find({
      collection: SOCIAL_ACCOUNTS_COLLECTION,
      where: { site: { equals: input.siteId } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
    accounts = found.docs
  }
  if (!accounts.length) return { enqueued: false, reason: 'no-destination-accounts', canonicalUrl }

  // Pre-validate every variant with its destination adapter, using
  // the drafts route's simulation shape, before creating anything.
  // YouTube variants are validated only when upload settings are
  // present (the route's rule); an enqueue projection never carries
  // upload settings, so YouTube destinations are created unvalidated
  // here and validated when the operator completes them in review.
  const validationErrors: string[] = []
  for (const account of accounts) {
    const network = String(account.network)
    const providerAdapter = getSocialAdapter(network as never)
    if (!providerAdapter?.validatePost || network === 'youtube') continue
    const simVariant: any = {
      id: `val-${String(account.id)}`,
      accountId: String(account.id),
      network,
      text: resolution.projection.text,
      attachments: resolution.projection.attachments.map((mediaAssetId) => ({
        mediaAssetId,
        role: 'image',
      })),
      ...youtubeApprovedSettings(network, undefined),
      status: 'draft',
      idempotencyKey: 'temp',
    }
    const report = providerAdapter.validatePost(simVariant)
    if (!report.isValid) {
      for (const err of report.errors) {
        validationErrors.push(`${network.toUpperCase()}: ${err.message}`)
      }
    }
  }
  if (validationErrors.length) {
    throw new SocialEnqueueError(
      'SOCIAL_VARIANT_VALIDATION_FAILED',
      `Variant validation failed: ${validationErrors.join('; ')}`,
    )
  }

  // Idempotent intent: an existing draft for this exact intent is
  // returned, never duplicated; missing variants (a partial earlier
  // run) are created to converge.
  let draft = await findIntentDraft(store, canonicalUrl, intentKey)
  let created = false
  if (!draft) {
    const link = adapter.draftSourceLink?.(resolution)
    draft = await store.create({
      collection: SOCIAL_DRAFTS_COLLECTION,
      data: {
        site: input.siteId,
        title: resolution.projection.title,
        ...(link?.sourceContentId ? { sourceContent: link.sourceContentId } : {}),
        ...(link?.sourceRevisionId ? { sourceRevision: link.sourceRevisionId } : {}),
        canonicalUrl,
        status: 'draft',
        requiresReview: true,
        ...(input.createdById ? { createdBy: input.createdById } : {}),
        provenance: {
          source: 'source-adapter',
          sourceType: input.sourceType,
          sourceId: resolution.sourceId,
          sourceRevision: resolution.revision,
          intentKey,
        },
      },
      overrideAccess: true,
    } as never)
    created = true
  }

  const existingVariants = await variantsOfDraft(store, String(draft.id))
  const variantIds: string[] = []
  const idempotencyKeys: string[] = []
  for (const account of accounts) {
    const accountId = String(account.id)
    const key = socialSourceVariantKey(intentKey, accountId)
    idempotencyKeys.push(key)
    const prior = existingVariants.find((v: any) => String(v.idempotencyKey) === key)
    if (prior) {
      variantIds.push(String(prior.id))
      continue
    }
    try {
      const variant = await store.create({
        collection: SOCIAL_VARIANTS_COLLECTION,
        data: {
          draft: String(draft.id),
          account: accountId,
          label: `${String(account.network)} variant`,
          network: String(account.network),
          text: resolution.projection.text,
          linkUrl: resolution.projection.linkUrl || canonicalUrl,
          attachments: resolution.projection.attachments,
          status: 'draft',
          idempotencyKey: key,
        },
        overrideAccess: true,
      } as never)
      variantIds.push(String(variant.id))
    } catch (error) {
      // A concurrent enqueue of the same intent won the unique-key
      // race: adopt its variant instead of failing the replay.
      const raced = await store.find({
        collection: SOCIAL_VARIANTS_COLLECTION,
        where: { idempotencyKey: { equals: key } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
      if (!raced.docs.length) throw error
      variantIds.push(String(raced.docs[0].id))
    }
  }

  return {
    enqueued: true,
    created,
    draftId: String(draft.id),
    variantIds,
    idempotencyKeys,
    intentKey,
    canonicalUrl,
  }
}
