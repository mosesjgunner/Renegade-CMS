/* eslint-disable @typescript-eslint/no-explicit-any -- Payload documents are runtime-shaped at this boundary. */
/**
 * ACQ-01D — placement strategy: per-account placement assessment,
 * evidence recording, and the dispatch gate (charter §7).
 *
 * ACQ-01A added the claim fields (`social-network-variants.placement`
 * / `placementEvidenceAt`); ACQ-01B planned a strategy per network
 * and deliberately never promoted a plan into an assessment. This
 * module is the assessment. It answers, for one variant on one
 * account: how can a person actually reach the first-party
 * destination from this post — and what evidence proves it?
 *
 * Evidence ladder (strongest first). A placement is `supported` only
 * when one of these proves its mechanism; anything else stays
 * `unsupported` with the reasons named:
 *
 *  1. `adapter-contract` — the destination adapter's OWN capability
 *     contract in the CSI-01 registry (`linkCards`, `postTypes`)
 *     proves the mechanism. Never a global assumption: YouTube's
 *     contract carries no link post type, so no YouTube variant can
 *     ever assess to a caption link from the contract.
 *  2. `account-declared` — the account record's provider-declared
 *     capabilities (`social-accounts.capabilities`, written when a
 *     connection's capabilities are confirmed) assert the
 *     account-level feature (TikTok profile link, YouTube
 *     description links). Absent means NOT evidenced — account
 *     eligibility is never inferred from the network.
 *  3. `site-resource` — a first-party resource the placement depends
 *     on exists and is live: a published, public link hub
 *     (ACQ-01C) for `bio-hub`.
 *  4. `operator-assisted` — the mechanism is a documented platform
 *     feature the operator performs by hand (YouTube related-video
 *     setup, profile/bio setup, the manual-instructions floor). Its
 *     exercise is operator-reported, never API-confirmed, and the
 *     assessment says so.
 *
 * Recording: the persisted claim is exactly the ACQ-01A pair —
 * `placement` + `placementEvidenceAt` on the variant. The full
 * assessment (basis, reasons, instructions) is deterministic from
 * the same inputs, so it is recomputed on demand rather than stored
 * in a parallel record.
 *
 * Dispatch gate (charter §7: "account capability changes block
 * affected jobs safely and offer re-review"): a variant whose
 * placement was evidenced is re-checked at dispatch. If the assessed
 * placement is `unsupported`, the account has become `unavailable`,
 * or the account record changed after the evidence was taken, the
 * job blocks — no provider request, no handoff — and settles as a
 * terminal validation failure naming re-review. Variants with no
 * assessment (pre-ACQ or non-ACQ flows) are outside this gate; the
 * ACQ-01A spec validator already names placement as their gap, and
 * the existing scheduler keeps working for them.
 *
 * Timing recommendations are NOT built here: charter §7 allows them
 * only from sufficient actual delivery data with an explicit sample
 * size, and no such data source exists yet (ACQ-01F owns the
 * production join). Nothing in this module invents an optimal time.
 */
import { effectivePlacement, type AcquisitionPlacement } from './acquisition'
import type { SocialProviderCapabilities } from './contracts'
import { loadPublishedHub } from './link-hub'
import { SOCIAL_ACCOUNTS_COLLECTION, SOCIAL_VARIANTS_COLLECTION } from './enqueue'
import { relationId, type SocialSourceStore } from './source-adapters'
import { getSocialAdapter } from './worker'
import type { SocialNetwork } from './contracts'

export type PlacementEvidenceKind =
  | 'adapter-contract'
  | 'account-declared'
  | 'site-resource'
  | 'operator-assisted'
  | 'none'

export type PlacementFormat = 'short' | 'long-form'

export type PlacementAccountInput = {
  capabilityState?: string | null
  credentialHealth?: string | null
  deliveryTransport?: string | null
  /** Provider-declared capabilities (`social-accounts.capabilities`). */
  declaredCapabilities?: Record<string, unknown> | null
  updatedAt?: string | null
}

export type PlacementAssessment = {
  placement: AcquisitionPlacement
  /** True unless the placement is `unsupported`. */
  supported: boolean
  evidenceKind: PlacementEvidenceKind
  /** The evidence lines that prove the placement's mechanism. */
  basis: string[]
  /** Why stronger placements were not proven, when downgraded. */
  reasons: string[]
  /** Exact operator instructions for this placement + destination. */
  instructions: string
  /** ISO timestamp the assessment was made (the evidence time). */
  assessedAt: string
}

export type PlacementAssessmentInput = {
  network: string
  /** The destination adapter's own capability contract (registry). */
  capabilities: SocialProviderCapabilities
  account: PlacementAccountInput
  /** A published+public first-party link hub exists for the site. */
  hubPublished: boolean
  /**
   * YouTube only: the caller's format knowledge. Never inferred —
   * an unconfirmed format takes the conservative path and says so.
   */
  format?: PlacementFormat | null
  /** The first-party destination the placement must reach. */
  destinationUrl?: string | null
  now?: Date
}

const declaredFlag = (account: PlacementAccountInput, key: string): boolean =>
  Boolean(
    account.declaredCapabilities &&
      typeof account.declaredCapabilities === 'object' &&
      (account.declaredCapabilities as Record<string, unknown>)[key] === true,
  )

/**
 * Exact operator instructions for a placement (charter §7: the
 * handoff package carries the exact needed placement and the
 * destination). Origin-free by design: first-party resources are
 * named by their path on the customer's own domain.
 */
export function placementInstructions(
  placement: AcquisitionPlacement,
  input: { network: string; destinationUrl?: string | null },
): string {
  const destination = input.destinationUrl ?? 'the campaign destination'
  switch (placement) {
    case 'direct-link':
      return `No manual step: the post itself carries the destination link (${destination}).`
    case 'bio-hub':
      return `Point the profile bio link at the site's /links hub on the customer's own domain and keep the post copy's call to action aimed at the bio link; the hub tile for this campaign leads to ${destination}.`
    case 'story-link-assisted':
      return `Add the Story link sticker by hand with the destination ${destination}; the API does not place Story links, so this step is operator-performed and operator-reported.`
    case 'related-video':
      return `In YouTube Studio, set this Short's related video to the long-form video whose description carries ${destination}. A Short itself cannot carry a clickable link; the related video is an intermediary, not a direct website click.`
    case 'profile-link':
      return `Confirm the profile website field points at ${destination} (or at the site's /links hub, which leads there) and keep the post copy's call to action aimed at the profile link.`
    case 'manual-instructions':
      return `This destination cannot carry a clickable link for this account. Include the destination in the post copy exactly as text (${destination}) and follow the on-screen call to action the copy carries; completion is operator-reported, never API-confirmed.`
    case 'unsupported':
      return `No placement is evidenced for this account. Re-run the placement assessment after the account is connected and verified; do not promise the audience a route that is not proven.`
  }
}

/**
 * The pure assessor. Deterministic: the same network, contract,
 * account posture, hub state and format always produce the same
 * assessment (modulo the stamped time).
 */
export function assessPlacement(input: PlacementAssessmentInput): PlacementAssessment {
  const assessedAt = (input.now ?? new Date()).toISOString()
  const { network, capabilities, account } = input
  const basis: string[] = []
  const reasons: string[] = []
  const finish = (
    placement: AcquisitionPlacement,
    evidenceKind: PlacementEvidenceKind,
  ): PlacementAssessment => ({
    placement,
    supported: placement !== 'unsupported',
    evidenceKind,
    basis,
    reasons,
    instructions: placementInstructions(placement, {
      network,
      destinationUrl: input.destinationUrl,
    }),
    assessedAt,
  })

  if (account.capabilityState === 'unavailable') {
    reasons.push(
      'The account is marked unavailable; no placement can be claimed for it until it is reconnected or re-enabled.',
    )
    return finish('unsupported', 'none')
  }

  const contractCarriesLink =
    capabilities.linkCards !== 'none' && capabilities.postTypes.includes('link')
  const assistedPathOpen =
    account.capabilityState === 'manual-handoff' ||
    account.deliveryTransport === 'assisted' ||
    account.deliveryTransport == null

  if (network === 'instagram') {
    // The contract is the proof: Instagram post types are media-only
    // and linkCards is 'none' — an ordinary caption cannot carry a
    // clickable link (charter §2/§7, A05).
    basis.push(
      `Adapter contract: postTypes [${capabilities.postTypes.join(', ')}] with linkCards '${capabilities.linkCards}' — ordinary captions are not clickable.`,
    )
    if (input.hubPublished) {
      basis.push(
        'Site resource: a published, public link hub exists at /links on the customer domain (ACQ-01C).',
      )
      return finish('bio-hub', 'site-resource')
    }
    reasons.push(
      'No published link hub exists for this site yet, so the bio route is not live; a Story link sticker remains an operator-assisted option, never an assessed placement.',
    )
    return finish('manual-instructions', 'operator-assisted')
  }

  if (network === 'tiktok') {
    basis.push(
      `Adapter contract: postTypes [${capabilities.postTypes.join(', ')}] with linkCards '${capabilities.linkCards}' — a TikTok post cannot carry a clickable destination link.`,
    )
    if (declaredFlag(account, 'profileLink')) {
      basis.push(
        'Account-declared capability: profileLink is confirmed on the account record, so the profile website link is a real route.',
      )
      return finish('profile-link', 'account-declared')
    }
    reasons.push(
      'Profile link availability is per-account eligibility (charter §7) and is not evidenced on this account record; it is never assumed from the network.',
    )
    return finish('manual-instructions', 'operator-assisted')
  }

  if (network === 'youtube') {
    basis.push(
      `Adapter contract: postTypes [${capabilities.postTypes.join(', ')}] with linkCards '${capabilities.linkCards}' — YouTube has no link post; the adapter publishes the approved text as the video description.`,
    )
    if (input.format === 'short') {
      basis.push(
        'Documented platform behaviour (charter §2): a Short carries no clickable caption/description link; the related-video route is the Shorts path and is set by the operator in YouTube Studio.',
      )
      return finish('related-video', 'operator-assisted')
    }
    if (input.format == null) {
      reasons.push(
        'Format unconfirmed: a Short would route through related video instead; nothing here infers the format.',
      )
    }
    if (declaredFlag(account, 'descriptionLinks')) {
      basis.push(
        'Account-declared capability: descriptionLinks is confirmed on the account record, so the long-form description link is clickable for this channel.',
      )
      return finish('direct-link', 'account-declared')
    }
    if (declaredFlag(account, 'profileLink')) {
      basis.push(
        'Account-declared capability: profileLink is confirmed on the account record; the channel profile route is the evidenced path.',
      )
      return finish('profile-link', 'account-declared')
    }
    reasons.push(
      'Long-form description links are clickable only for eligible channels; that eligibility is not evidenced on this account record.',
    )
    return finish('manual-instructions', 'operator-assisted')
  }

  // Every remaining destination: the plan is a direct link, and the
  // adapter's own contract either proves it or it does not.
  if (contractCarriesLink) {
    basis.push(
      `Adapter contract: postTypes include 'link' and linkCards is '${capabilities.linkCards}' — the post carries the destination link itself.`,
    )
    if (network === 'pinterest') {
      basis.push(
        'The pin destination URL is the placement; board selection is a publish-time account constraint (discoverAccountConstraints), not the placement mechanism.',
      )
    }
    if (network === 'linkedin') {
      basis.push(
        'The contract proves member publishing with a link; organization publishing additionally requires the approved org permission (charter §7) and is not claimed here.',
      )
    }
    return finish('direct-link', 'adapter-contract')
  }

  reasons.push(
    `Adapter contract does not prove a link route: postTypes [${capabilities.postTypes.join(', ')}], linkCards '${capabilities.linkCards}'.`,
  )
  if (assistedPathOpen) return finish('manual-instructions', 'operator-assisted')
  return finish('unsupported', 'none')
}

/**
 * The dispatch gate (pure). See the module header for the rules:
 * unassessed variants pass (their gap is the spec validator's to
 * name); assessed variants block on an unsupported assessment, an
 * unavailable account, or any account record change after the
 * evidence time.
 */
export function placementDispatchGate(
  variant: { placement?: string | null; placementEvidenceAt?: string | null },
  account: PlacementAccountInput,
): { blocked: boolean; reasons: string[] } {
  const evidenceAt = variant.placementEvidenceAt ? String(variant.placementEvidenceAt) : null
  if (!evidenceAt) return { blocked: false, reasons: [] }
  const reasons: string[] = []
  if (effectivePlacement(variant) === 'unsupported') {
    reasons.push(
      'Placement was assessed as unsupported for this account; there is no proven route from the post to the destination.',
    )
  }
  if (account.capabilityState === 'unavailable') {
    reasons.push('The account has become unavailable since the placement was evidenced.')
  }
  const updatedAt = account.updatedAt ? Date.parse(String(account.updatedAt)) : Number.NaN
  const evidenced = Date.parse(evidenceAt)
  if (Number.isFinite(updatedAt) && Number.isFinite(evidenced) && updatedAt > evidenced) {
    reasons.push(
      `The account record changed after the placement evidence was taken (${evidenceAt}); account capability changes require re-review before dispatch.`,
    )
  }
  return { blocked: reasons.length > 0, reasons }
}

/** Whether the site currently serves a published, public link hub. */
export async function siteHubPublished(store: SocialSourceStore, siteId: string): Promise<boolean> {
  try {
    const hub = await loadPublishedHub(store as never, { siteId })
    return Boolean(hub)
  } catch {
    // A hub that cannot be loaded is not evidence of a hub.
    return false
  }
}

const accountInput = (account: any): PlacementAccountInput => ({
  capabilityState: account?.capabilityState ?? null,
  credentialHealth: account?.credentialHealth ?? null,
  deliveryTransport: account?.deliveryTransport ?? null,
  declaredCapabilities:
    account?.capabilities && typeof account.capabilities === 'object'
      ? (account.capabilities as Record<string, unknown>)
      : null,
  updatedAt: account?.updatedAt ?? null,
})

async function assessAndPersist(
  store: SocialSourceStore,
  variant: any,
  account: any,
  hubPublished: boolean,
  input: { format?: PlacementFormat | null; destinationUrl?: string | null; now?: Date },
): Promise<PlacementAssessment> {
  const adapter = getSocialAdapter(String(variant.network) as SocialNetwork)
  const assessment = assessPlacement({
    network: String(variant.network),
    capabilities: adapter.capabilities,
    account: accountInput(account),
    hubPublished,
    format: input.format ?? null,
    destinationUrl: input.destinationUrl ?? (variant.linkUrl ? String(variant.linkUrl) : null),
    now: input.now,
  })
  await store.update({
    collection: SOCIAL_VARIANTS_COLLECTION,
    id: String(variant.id),
    data: {
      placement: assessment.placement,
      placementEvidenceAt: assessment.assessedAt,
    },
    overrideAccess: true,
  } as never)
  return assessment
}

/**
 * Assess one variant and persist the ACQ-01A claim pair. The
 * variant's account must belong to the named site; a cross-site or
 * missing record is a named refusal, never a silent skip.
 */
export async function assessVariantPlacement(
  store: SocialSourceStore,
  input: {
    siteId: string
    variantId: string
    format?: PlacementFormat | null
    destinationUrl?: string | null
    now?: Date
  },
): Promise<PlacementAssessment> {
  const variant = await store
    .findByID({
      collection: SOCIAL_VARIANTS_COLLECTION,
      id: input.variantId,
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => null)
  if (!variant) {
    throw new Error(`Social variant ${input.variantId} was not found for placement assessment.`)
  }
  const account = await store
    .findByID({
      collection: SOCIAL_ACCOUNTS_COLLECTION,
      id: relationId(variant.account),
      depth: 0,
      overrideAccess: true,
    } as never)
    .catch(() => null)
  if (!account || relationId(account.site) !== input.siteId) {
    throw new Error(
      `Social account for variant ${input.variantId} does not belong to site ${input.siteId}.`,
    )
  }
  const hubPublished = await siteHubPublished(store, input.siteId)
  return assessAndPersist(store, variant, account, hubPublished, input)
}

/**
 * Assess every variant of a draft (the re-review action the dispatch
 * gate points operators at). One hub lookup serves the whole draft.
 */
export async function assessDraftPlacements(
  store: SocialSourceStore,
  input: {
    siteId: string
    draftId: string
    format?: PlacementFormat | null
    destinationUrl?: string | null
    now?: Date
  },
): Promise<
  Array<{ variantId: string; accountId: string; network: string; assessment: PlacementAssessment }>
> {
  const variants = (
    await store.find({
      collection: SOCIAL_VARIANTS_COLLECTION,
      where: { draft: { equals: input.draftId } },
      limit: 100,
      depth: 0,
      overrideAccess: true,
    } as never)
  ).docs as any[]
  const hubPublished = await siteHubPublished(store, input.siteId)
  const results: Array<{
    variantId: string
    accountId: string
    network: string
    assessment: PlacementAssessment
  }> = []
  for (const variant of variants) {
    const account = await store
      .findByID({
        collection: SOCIAL_ACCOUNTS_COLLECTION,
        id: relationId(variant.account),
        depth: 0,
        overrideAccess: true,
      } as never)
      .catch(() => null)
    if (!account || relationId(account.site) !== input.siteId) {
      throw new Error(
        `Social account for variant ${String(variant.id)} does not belong to site ${input.siteId}.`,
      )
    }
    const assessment = await assessAndPersist(store, variant, account, hubPublished, input)
    results.push({
      variantId: String(variant.id),
      accountId: String(account.id),
      network: String(variant.network),
      assessment,
    })
  }
  return results
}
