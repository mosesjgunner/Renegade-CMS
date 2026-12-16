/* eslint-disable @typescript-eslint/no-explicit-any -- Payload documents are runtime-shaped at this boundary. */
/**
 * ACQ-01B — the repurpose and promotional asset workbench.
 *
 * The workbench is the operator surface the charter (§5) asks for,
 * built on the seams ACQ-01A's baseline verified: the CSI-01 source
 * adapter registry (article, community announcement, group post,
 * community digest, and — new in this pass — podcast episode and
 * public video), the CSI-01 enqueue service (the only path that
 * creates distribution drafts), the existing repurpose staging in
 * `editorial/repurpose.ts` (mounted by its own route in this pass),
 * and the ACQ-01A acquisition contract on the adopted `campaigns`
 * record.
 *
 * What it does, end to end (the baseline §7 first vertical):
 *
 *   resolve a canonical public source → derive deterministic,
 *   editable per-network candidates → adopt-or-create the campaign
 *   (goal + destination + acquisition key) → enqueue through the
 *   canonical service → link the draft to the campaign → apply each
 *   network's candidate to its still-untouched variant → assess
 *   each variant's placement per account (ACQ-01D, persisted on the
 *   variant rows) → assemble the §4 acquisition spec and report
 *   exactly which fields remain unassessed (the spec validator says
 *   so instead of the workbench inventing it).
 *
 * Honesty rules (charter §3/§5):
 * - candidates are deterministic templates over the source's own
 *   permitted projection. Quote cards carry an EXACT sentence of the
 *   source text or none at all; nothing is paraphrased into a quote,
 *   no testimonial or claim is invented, hashtags are labelled
 *   suggestions. No model is consulted.
 * - a candidate is applied only to a variant still carrying the
 *   untouched projection text in draft status — an operator-edited
 *   variant is never overwritten.
 * - per-network previews validate against the destination adapter's
 *   OWN capability contract (`getSocialAdapter(...).capabilities` +
 *   `validateForProvider`), never against a global assumption.
 * - clip candidates for audio/video sources are reported BLOCKED
 *   with the named seam: rendering runs through the existing
 *   editor/FFmpeg jobs (the dots' Video Studio surface); this pass
 *   builds no competing renderer (Matthew's seam rule, 2026-12-15).
 *   The assisted path — the source's own media package plus the
 *   operator's manual timecode selection — remains available
 *   through the existing editor, and the preview says so.
 */
import {
  generateAcquisitionKey,
  validateAcquisitionSpec,
  type AcquisitionPlacement,
  type AcquisitionSpec,
} from './acquisition'
import { validateForProvider, type SocialNetwork } from './contracts'
import {
  assessPlacement,
  assessDraftPlacements,
  siteHubPublished,
  type PlacementAssessment,
} from './placement'
import {
  SocialEnqueueError,
  enqueueSocialDistribution,
  SOCIAL_ACCOUNTS_COLLECTION,
  SOCIAL_DRAFTS_COLLECTION,
  SOCIAL_VARIANTS_COLLECTION,
} from './enqueue'
import {
  evaluateSocialSourceEligibility,
  getSocialSourceAdapter,
  relationId,
  type SocialSourceResolution,
  type SocialSourceStore,
} from './source-adapters'
import { getSocialAdapter } from './worker'

export const WORKBENCH_DERIVER = 'acq-01b-deterministic-v1' as const

/**
 * Word-boundary truncation, the repurpose module's shape — kept
 * local so the social module grows no new cross-domain edge (the
 * source adapters keep their own local copy for the same reason).
 */
export function truncateAtWord(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const cut = clean.slice(0, max)
  const lastSpace = cut.lastIndexOf(' ')
  return `${(lastSpace > max * 0.5 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`
}

export type WorkbenchLinkStrategy = {
  /** The planned placement for this network (charter §7 defaults). */
  planned: AcquisitionPlacement
  /** Operator-facing explanation of how a person reaches the site. */
  note: string
  /**
   * The placement actually assessed for the destination account, or
   * 'unsupported' when unassessed. The pure candidate builder never
   * assesses (a plan is not evidence); the preview/prepare services
   * fill this in from ACQ-01D's per-account assessment.
   */
  assessed: AcquisitionPlacement
  /**
   * The ACQ-01D assessment behind `assessed` (basis, evidence kind,
   * operator instructions), or null from the pure builder and for
   * candidates with no destination account.
   */
  assessment: PlacementAssessment | null
}

export type WorkbenchClipCandidate = {
  status: 'blocked'
  reason: string
  /** Manual timecode selection stays available in the existing editor. */
  assistedPath: string
}

export type WorkbenchNetworkCandidate = {
  network: string
  accountId: string | null
  headline: string
  shortPost: string
  longPost: string
  /** An exact sentence of the source text, or null when none qualifies. */
  quoteCard: { text: string } | null
  /** Accessible alt text for the source's approved still, or null. */
  altText: string | null
  /** Suggestions only — never a reach claim (charter §5). */
  suggestedHashtags: string[]
  linkStrategy: WorkbenchLinkStrategy
  constraints: {
    textLimit: number | null
    supportsImages: boolean
    supportsVideo: boolean
    maxAttachments: number | null
    linkCards: string
  }
  /** Validation issues from the destination adapter's own contract. */
  issues: string[]
  fits: boolean
  /** Present only for audio/video sources; see the module header. */
  clip: WorkbenchClipCandidate | null
}

export type WorkbenchSourceView = {
  sourceType: string
  sourceId: string
  siteId: string
  title: string
  canonicalUrl: string
  revision: string
}

/**
 * The planned link strategy per network — charter §7's default
 * strategy table, expressed as a PLAN. Per-account validation of
 * these plans is ACQ-01D's placement assessment (./placement.ts);
 * nothing in the plan itself is evidence about a specific account.
 */
export function plannedLinkStrategy(
  network: string,
  sourceType: string,
): {
  planned: AcquisitionPlacement
  note: string
} {
  switch (network) {
    case 'instagram':
      return {
        planned: 'bio-hub',
        note: 'Ordinary Instagram captions are not clickable: the post copy points at the profile bio hub, and Story link placement is assisted unless the account capability is proven.',
      }
    case 'tiktok':
      return {
        planned: 'profile-link',
        note: 'The clip carries a profile-link call to action; profile link availability and public posting are per-account eligibility checks, never assumed.',
      }
    case 'youtube':
      return sourceType === 'video' || sourceType === 'podcast-episode'
        ? {
            planned: 'related-video',
            note: 'Shorts cannot carry a clickable caption link: the route is the related-video/profile path inside YouTube, an intermediary — not a direct website click. Eligible long-form descriptions carry the direct link instead.',
          }
        : {
            planned: 'direct-link',
            note: 'Eligible long-form descriptions carry the direct site link; Shorts route through related video or the profile, never a promised caption click.',
          }
    case 'facebook':
      return {
        planned: 'direct-link',
        note: 'A public Page link post carries the destination directly. Facebook Groups remain assisted-only; no personal-profile automation.',
      }
    case 'pinterest':
      return {
        planned: 'direct-link',
        note: 'The pin destination URL is the site link; board and destination permissions are validated per account in ACQ-01D.',
      }
    case 'linkedin':
      return {
        planned: 'direct-link',
        note: 'A public post carries the link/preview; organization publishing requires the approved org permission, member publishing only otherwise.',
      }
    default:
      return {
        planned: 'direct-link',
        note: 'The post carries the public link (with a link card where the network supports one) straight to the first-party destination.',
      }
  }
}

/** The source excerpt: projection text minus its title and link lines. */
export function workbenchExcerpt(resolution: SocialSourceResolution): string {
  const lines = resolution.projection.text.split('\n\n')
  const kept = lines.filter(
    (part) => part !== resolution.projection.title && part !== resolution.projection.linkUrl,
  )
  return (kept.join('\n\n') || resolution.projection.text).replace(/\s+/g, ' ').trim()
}

/**
 * An exact quote from the source text: the first complete sentence
 * of the excerpt between 40 and 200 characters, returned VERBATIM
 * (it must appear in the excerpt — the function checks), or null.
 * A quote is never assembled, trimmed mid-sentence, or paraphrased.
 */
export function extractExactQuote(excerpt: string): string | null {
  const sentences = excerpt.match(/[^.!?]+[.!?]+/g) ?? []
  for (const raw of sentences) {
    const sentence = raw.trim()
    if (sentence.length >= 40 && sentence.length <= 200 && excerpt.includes(sentence)) {
      return sentence
    }
  }
  return null
}

/** Deterministic hashtag suggestions from the source title. */
export function suggestHashtags(title: string): string[] {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const word of title.split(/[^A-Za-z0-9]+/)) {
    const clean = word.replace(/[^A-Za-z0-9]/g, '')
    if (clean.length < 4) continue
    const tag = `#${clean.charAt(0).toUpperCase()}${clean.slice(1)}`
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length >= 3) break
  }
  return tags
}

const CLIP_BLOCKED: WorkbenchClipCandidate = {
  status: 'blocked',
  reason:
    'Automated short-form clip rendering runs through the existing editor/FFmpeg jobs (the Video Studio surface). This deterministic pass renders nothing and builds no competing studio.',
  assistedPath:
    'Select the timecode manually in the existing editor and export the clip as a media asset; the variant can then carry it as an attachment.',
}

/**
 * Build the deterministic candidate set for one resolved source
 * across the given networks. Pure: the same resolution and network
 * list always produce the same candidates.
 */
export function buildRepurposeCandidates(
  resolution: SocialSourceResolution,
  networks: string[],
): WorkbenchNetworkCandidate[] {
  const excerpt = workbenchExcerpt(resolution)
  const quote = extractExactQuote(excerpt)
  const hashtags = suggestHashtags(resolution.projection.title)
  const isAudioVideo =
    resolution.sourceType === 'podcast-episode' || resolution.sourceType === 'video'
  const altText = resolution.projection.attachments.length
    ? truncateAtWord(
        excerpt ? `${resolution.projection.title} — ${excerpt}` : resolution.projection.title,
        300,
      )
    : null

  return networks.map((network) => {
    const adapter = getSocialAdapter(network as SocialNetwork)
    const capabilities = adapter.capabilities
    const textLimit = capabilities.textLimit
    const linkUrl = resolution.projection.linkUrl || resolution.canonicalUrl
    const carryLink = capabilities.linkCards !== 'none' && Boolean(linkUrl)

    // Short post: the repurpose social-post shape (excerpt, then the
    // link) fitted to the network's own text limit.
    const linkAllowance = carryLink ? linkUrl.length + 1 : 0
    const shortBudget = Math.max(40, Math.min(240, (textLimit ?? 240) - linkAllowance))
    const shortBody = truncateAtWord(excerpt || resolution.projection.title, shortBudget)
    const shortPost = carryLink ? `${shortBody} ${linkUrl}` : shortBody

    // Long post: the full projection, fitted to the limit.
    const longPost =
      textLimit && resolution.projection.text.length > textLimit
        ? truncateAtWord(resolution.projection.text, textLimit)
        : resolution.projection.text

    const issues = validateForProvider(
      {
        id: 'workbench-preview',
        accountId: '',
        network: network as SocialNetwork,
        text: shortPost,
        attachments: resolution.projection.attachments.map((mediaAssetId) => ({
          mediaAssetId,
          role: 'image' as const,
        })),
        linkUrl,
        status: 'draft',
        idempotencyKey: 'workbench-preview',
      },
      capabilities,
    )
    if (
      (network === 'instagram' || network === 'tiktok') &&
      !resolution.projection.attachments.length
    ) {
      issues.push(
        'This network is media-first and the source projection carries no approved media; a rendered or selected media asset is required before this variant can be approved.',
      )
    }

    const strategy = plannedLinkStrategy(network, resolution.sourceType)
    return {
      network,
      accountId: null,
      headline: resolution.projection.title,
      shortPost,
      longPost,
      quoteCard: quote ? { text: quote } : null,
      altText,
      suggestedHashtags: hashtags,
      linkStrategy: {
        ...strategy,
        assessed: 'unsupported' as AcquisitionPlacement,
        assessment: null,
      },
      constraints: {
        textLimit,
        supportsImages: capabilities.media.images,
        supportsVideo: capabilities.media.video,
        maxAttachments: capabilities.media.maxAttachments ?? null,
        linkCards: capabilities.linkCards,
      },
      issues,
      fits: issues.length === 0,
      clip: isAudioVideo ? { ...CLIP_BLOCKED } : null,
    }
  })
}

async function resolveWorkbenchSource(
  store: SocialSourceStore,
  input: { siteId: string; sourceType: string; sourceId: string },
): Promise<SocialSourceResolution> {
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
  const eligibility = evaluateSocialSourceEligibility(resolution)
  if (!eligibility.eligible) {
    throw new SocialEnqueueError(
      'SOCIAL_SOURCE_NOT_ELIGIBLE',
      `${input.sourceType} source ${input.sourceId} is not eligible for distribution: ${eligibility.reasons.join(', ')}.`,
    )
  }
  return resolution
}

async function accountsForWorkbench(
  store: SocialSourceStore,
  siteId: string,
  accountIds?: string[],
): Promise<any[]> {
  if (accountIds?.length) {
    const accounts: any[] = []
    for (const accountId of accountIds) {
      const account = await store
        .findByID({
          collection: SOCIAL_ACCOUNTS_COLLECTION,
          id: accountId,
          depth: 0,
          overrideAccess: true,
        } as never)
        .catch(() => null)
      if (!account || relationId(account.site) !== siteId) {
        throw new SocialEnqueueError(
          'SOCIAL_ACCOUNT_SITE_MISMATCH',
          `Social account ${accountId} does not belong to the source's site.`,
        )
      }
      accounts.push(account)
    }
    return accounts
  }
  const found = await store.find({
    collection: SOCIAL_ACCOUNTS_COLLECTION,
    where: { site: { equals: siteId } },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  } as never)
  return found.docs
}

const sourceView = (resolution: SocialSourceResolution): WorkbenchSourceView => ({
  sourceType: resolution.sourceType,
  sourceId: resolution.sourceId,
  siteId: resolution.siteId,
  title: resolution.projection.title,
  canonicalUrl: resolution.canonicalUrl,
  revision: resolution.revision,
})

/**
 * Preview: resolve the source and derive candidates for the site's
 * destination accounts (or the named accounts). Writes NOTHING.
 * Each candidate with a destination account also carries the
 * ACQ-01D placement assessment for that account (computed, not
 * persisted — persistence happens in prepare and in the explicit
 * re-review action).
 */
export async function previewRepurposeWorkbench(
  store: SocialSourceStore,
  input: { siteId: string; sourceType: string; sourceId: string; accountIds?: string[] },
): Promise<{
  source: WorkbenchSourceView
  candidates: WorkbenchNetworkCandidate[]
}> {
  const resolution = await resolveWorkbenchSource(store, input)
  const accounts = await accountsForWorkbench(store, input.siteId, input.accountIds)
  const candidates = buildRepurposeCandidates(
    resolution,
    accounts.map((account) => String(account.network)),
  )
  const hubPublished = await siteHubPublished(store, input.siteId)
  accounts.forEach((account, index) => {
    const candidate = candidates[index]
    if (!candidate) return
    candidate.accountId = String(account.id)
    const adapter = getSocialAdapter(String(account.network) as SocialNetwork)
    const assessment = assessPlacement({
      network: String(account.network),
      capabilities: adapter.capabilities,
      account: {
        capabilityState: account.capabilityState ?? null,
        credentialHealth: account.credentialHealth ?? null,
        deliveryTransport: account.deliveryTransport ?? null,
        declaredCapabilities:
          account.capabilities && typeof account.capabilities === 'object'
            ? (account.capabilities as Record<string, unknown>)
            : null,
        updatedAt: account.updatedAt ?? null,
      },
      hubPublished,
      destinationUrl: resolution.canonicalUrl,
    })
    candidate.linkStrategy.assessed = assessment.placement
    candidate.linkStrategy.assessment = assessment
  })
  return { source: sourceView(resolution), candidates }
}

export type PreparedWorkbench = {
  source: WorkbenchSourceView
  campaignId: string
  acquisitionKey: string
  /** True when this call created the campaign (the draft may pre-exist). */
  campaignCreated: boolean
  draftId: string
  /** True when this call created the distribution draft. */
  draftCreated: boolean
  variants: Array<{
    variantId: string
    accountId: string
    network: string
    /** True when the deterministic candidate replaced the untouched projection text. */
    candidateApplied: boolean
    candidate: WorkbenchNetworkCandidate
  }>
  /** The §4 spec assembled for the first variant, with its gaps named. */
  spec: AcquisitionSpec
  specValidation: { complete: boolean; missing: string[] }
}

/**
 * Prepare: the full first vertical. Campaign adoption is anchored
 * on the enqueued draft (a replay converges on the same draft, and
 * therefore the same campaign); a campaign is created only when the
 * draft carries none. Candidate application never overwrites an
 * operator-edited variant.
 */
export async function prepareRepurposeWorkbench(
  store: SocialSourceStore,
  input: {
    siteId: string
    sourceType: string
    sourceId: string
    accountIds?: string[]
    goalKind?: string
    destinationType?: string
    destinationRef?: string
    locale?: string
    createdById?: string
  },
): Promise<PreparedWorkbench> {
  const resolution = await resolveWorkbenchSource(store, input)

  const enqueued = await enqueueSocialDistribution(store, {
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    siteId: input.siteId,
    accountIds: input.accountIds,
    createdById: input.createdById,
  })
  if (!enqueued.enqueued) {
    throw new SocialEnqueueError(
      'SOCIAL_ENQUEUE_REFUSED',
      `Distribution enqueue refused: ${enqueued.reason}.`,
    )
  }

  const draft = await store.findByID({
    collection: SOCIAL_DRAFTS_COLLECTION,
    id: enqueued.draftId,
    depth: 0,
    overrideAccess: true,
  } as never)

  // Campaign: adopt the draft's campaign, else create the record
  // with the §4 contract fields and link it. The acquisition key is
  // generated here (ACQ-01A contract); resolution is ACQ-01C's.
  let campaign: any = null
  let campaignCreated = false
  const existingCampaignId = relationId(draft?.campaign)
  if (existingCampaignId) {
    campaign = await store
      .findByID({
        collection: 'campaigns',
        id: existingCampaignId,
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)
  }
  if (!campaign) {
    const data: Record<string, unknown> = {
      site: input.siteId,
      title: resolution.projection.title || 'Acquisition campaign',
      status: 'draft',
      visibility: 'public',
      goalKind: input.goalKind ?? undefined,
      destinationType: input.destinationType ?? 'canonical-source',
      destinationRef: input.destinationRef ?? resolution.canonicalUrl,
      locale: input.locale ?? undefined,
      acquisitionKey: generateAcquisitionKey(),
      ...(input.sourceType === 'article' ? { sourceContent: resolution.sourceId } : {}),
    }
    try {
      campaign = await store.create({
        collection: 'campaigns',
        data,
        overrideAccess: true,
      } as never)
    } catch {
      // The generated key collided with an existing campaign on this
      // site (unique index): regenerate once and retry.
      campaign = await store.create({
        collection: 'campaigns',
        data: { ...data, acquisitionKey: generateAcquisitionKey() },
        overrideAccess: true,
      } as never)
    }
    campaignCreated = true
    await store.update({
      collection: SOCIAL_DRAFTS_COLLECTION,
      id: enqueued.draftId,
      data: {
        campaign: String(campaign.id),
        provenance: {
          ...((draft?.provenance as Record<string, unknown>) ?? {}),
          workbench: {
            deriver: WORKBENCH_DERIVER,
            campaignId: String(campaign.id),
            preparedAt: new Date().toISOString(),
          },
        },
      },
      overrideAccess: true,
    } as never)
  }

  // Variants + candidate application.
  const variantDocs = (
    await store.find({
      collection: SOCIAL_VARIANTS_COLLECTION,
      where: { draft: { equals: enqueued.draftId } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
  ).docs as any[]
  const candidates = buildRepurposeCandidates(
    resolution,
    variantDocs.map((variant) => String(variant.network)),
  )
  const preparedVariants: PreparedWorkbench['variants'] = []
  for (const [index, variant] of variantDocs.entries()) {
    const candidate = candidates[index]
    if (candidate) candidate.accountId = relationId(variant.account)
    let candidateApplied = false
    if (
      candidate &&
      String(variant.status) === 'draft' &&
      String(variant.text ?? '') === resolution.projection.text
    ) {
      await store.update({
        collection: SOCIAL_VARIANTS_COLLECTION,
        id: String(variant.id),
        data: { text: candidate.shortPost },
        overrideAccess: true,
      } as never)
      candidateApplied = true
    }
    preparedVariants.push({
      variantId: String(variant.id),
      accountId: relationId(variant.account),
      network: String(variant.network),
      candidateApplied,
      candidate: candidate ?? ({} as WorkbenchNetworkCandidate),
    })
  }

  // ACQ-01D: assess each variant's placement against its account and
  // persist the claim pair on the variant rows. The candidate
  // strategies report the assessment; the spec below reads the first
  // variant's persisted claim, never the plan.
  const assessments = await assessDraftPlacements(store, {
    siteId: input.siteId,
    draftId: enqueued.draftId,
  })
  const assessmentByVariant = new Map(assessments.map((row) => [row.variantId, row.assessment]))
  for (const prepared of preparedVariants) {
    const assessment = assessmentByVariant.get(prepared.variantId)
    if (assessment && prepared.candidate?.linkStrategy) {
      prepared.candidate.linkStrategy.assessed = assessment.placement
      prepared.candidate.linkStrategy.assessment = assessment
    }
  }

  const first = preparedVariants[0]
  const spec: AcquisitionSpec = {
    siteId: input.siteId,
    campaignId: String(campaign.id),
    acquisitionKey: campaign.acquisitionKey ? String(campaign.acquisitionKey) : null,
    sourceType: resolution.sourceType,
    sourceId: resolution.sourceId,
    sourceRevision: resolution.revision,
    canonicalUrl: resolution.canonicalUrl,
    destinationType: campaign.destinationType ? String(campaign.destinationType) : null,
    destinationRef: campaign.destinationRef ? String(campaign.destinationRef) : null,
    goalKind: campaign.goalKind ? String(campaign.goalKind) : null,
    locale: campaign.locale ? String(campaign.locale) : null,
    accountId: first?.accountId ?? '',
    network: first?.network ?? '',
    variantId: first?.variantId ?? '',
    placement: null,
    placementEvidenceAt: null,
  }
  // Placement is read from the persisted ACQ-01D assessment, never
  // planned: a variant whose assessment is 'unsupported' still names
  // placement as the spec's gap, with the evidence timestamp of the
  // assessment that found it so.
  const firstAssessment = first ? assessmentByVariant.get(first.variantId) : undefined
  const firstVariantDoc = variantDocs[0]
  if (firstAssessment) {
    spec.placement = firstAssessment.placement
    spec.placementEvidenceAt = firstAssessment.assessedAt
  } else if (firstVariantDoc) {
    spec.placement = firstVariantDoc.placement ? String(firstVariantDoc.placement) : null
    spec.placementEvidenceAt = firstVariantDoc.placementEvidenceAt
      ? String(firstVariantDoc.placementEvidenceAt)
      : null
  }

  return {
    source: sourceView(resolution),
    campaignId: String(campaign.id),
    acquisitionKey: String(campaign.acquisitionKey ?? ''),
    campaignCreated,
    draftId: enqueued.draftId,
    draftCreated: enqueued.created,
    variants: preparedVariants,
    spec,
    specValidation: validateAcquisitionSpec(spec),
  }
}
