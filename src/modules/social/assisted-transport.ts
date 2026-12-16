/**
 * SOI-13A.1 / 13A.6 — transport capability, pricing and routing.
 *
 * A *transport* is how one action reaches a provider:
 * - `assisted` — Renegade prepares everything; the operator performs
 *   the action in the provider's own documented surface (Web Intent,
 *   native share, web upload) and reports the outcome. Zero provider
 *   API consumption. The completion is `operator-reported`, never a
 *   provider receipt.
 * - `direct-api` — the existing verified connection posts through the
 *   provider API with the operator's own credentials/credits
 *   (CSI-03 promotion). Opt-in per account, explicit consent, cost
 *   estimated before use and capped by a per-account budget.
 * - `managed-api` — a future pooled commercial transport. DISABLED:
 *   no commercial authorization exists, and routing refuses it with
 *   that reason everywhere (SOI-13A.6).
 *
 * Routing invariants:
 * - Assisted routing is decided BEFORE any credential resolution,
 *   billing estimate or provider call — an assisted intent must be
 *   buildable with no token configured and the provider API
 *   unreachable (gate F01).
 * - A policy-blocked source never becomes eligible by changing
 *   transport (SOI-13A.1).
 * - Unknown is never promoted to supported; every capability row
 *   carries its evidence level.
 */
import type { SocialNetwork } from './contracts'

export type SocialTransport = 'assisted' | 'direct-api' | 'managed-api'

export type TransportEvidence =
  | 'assisted'
  | 'direct-api'
  | 'managed-api'
  | 'unsupported'
  | 'not-verified'

export type AssistedAction =
  | 'publish'
  | 'reply'
  | 'repost'
  | 'like'
  | 'follow'
  | 'native-schedule'
  | 'read-replies'
  | 'search'
  | 'direct-message'
  | 'read-metrics'

export type ActionCapability = {
  action: AssistedAction
  /** Best transport that can perform the action today, honestly. */
  transport: TransportEvidence
  /** True when the action is only ever operator-reported. */
  operatorReported: boolean
  note: string
}

/**
 * The X capability matrix (SOI-13A §1 research, checked 2026-12-15).
 * Assisted rows are the documented Web Intent / native surfaces; the
 * direct-api column reflects the coded X API v2 adapter behind the
 * CSI-03 verified-connection promotion.
 */
export const X_ACTION_CAPABILITIES: readonly ActionCapability[] = [
  {
    action: 'publish',
    transport: 'assisted',
    operatorReported: true,
    note: 'Web Intent composer with approved text/link/hashtags. No media attachment, no account selection, no completion callback via intent; direct-api posts unattended with a provider receipt.',
  },
  {
    action: 'reply',
    transport: 'assisted',
    operatorReported: true,
    note: 'Reply intent targets an exact post ID; the operator confirms in X.',
  },
  {
    action: 'repost',
    transport: 'assisted',
    operatorReported: true,
    note: 'Repost intent targets an exact post ID; no automatic action is taken.',
  },
  {
    action: 'like',
    transport: 'assisted',
    operatorReported: true,
    note: 'Like intent targets an exact post ID; no automatic action is taken.',
  },
  {
    action: 'follow',
    transport: 'assisted',
    operatorReported: true,
    note: 'Follow intent targets an exact handle; the operator confirms in X.',
  },
  {
    action: 'native-schedule',
    transport: 'assisted',
    operatorReported: true,
    note: 'The operator picks the time inside X’s own composer; Renegade cannot inject a schedule via intent and never fires links at the scheduled time.',
  },
  {
    action: 'read-replies',
    transport: 'direct-api',
    operatorReported: false,
    note: 'No free assisted read exists: replies are captured manually as work items (share/paste) or read via the API at pay-per-use rates behind the spend ledger.',
  },
  {
    action: 'search',
    transport: 'assisted',
    operatorReported: true,
    note: 'Saved-search launchers open X search in the operator’s browser on demand. Nothing is fetched, counted or refreshed automatically.',
  },
  {
    action: 'direct-message',
    transport: 'assisted',
    operatorReported: true,
    note: 'Native messages surface only — no text is prefilled, captured or stored; the operator writes and sends inside X.',
  },
  {
    action: 'read-metrics',
    transport: 'not-verified',
    operatorReported: false,
    note: 'Assisted mode has no metrics surface; first-party outcomes (site visits, signups, activations) are the measured conversion record.',
  },
]

export const capabilityFor = (
  network: SocialNetwork,
  action: AssistedAction,
): ActionCapability | null => {
  if (network !== 'x') return null
  return X_ACTION_CAPABILITIES.find((row) => row.action === action) ?? null
}

/**
 * X pay-per-use pricing (Dec 15, 2026 pricing record:
 * docs/research via ~/workspace/proactivity/api-pricing-2026-12-15 —
 * tiers abolished in 2026; credits deducted per call). Estimates are
 * planning figures stamped with their source date — never a promise
 * of the provider's bill (SOI-13A.6: do not fake price certainty).
 */
export const X_API_PRICING = {
  asOf: '2026-12-15',
  checkedAt: '2026-12-15',
  source: 'https://docs.x.com/x-api/getting-started/pricing',
  model: 'pay-per-use credits',
  postUsd: 0.015,
  postWithUrlUsd: 0.2,
  readPostUsd: 0.005,
  readOwnMentionUsd: 0.001,
  /** Integer micro-USD (1 USD = 1,000,000) — the only arithmetic
   * form estimates are accumulated in (SOI-13A-U5: no binary float
   * accumulation for money). */
  postMicroUsd: 15_000,
  postWithUrlMicroUsd: 200_000,
  readPostMicroUsd: 5_000,
  readOwnMentionMicroUsd: 1_000,
} as const

/** Pricing older than this is displayed as stale, never as current. */
export const PRICING_STALE_AFTER_DAYS = 30

export type PricingFreshness = {
  state: 'current' | 'stale' | 'unknown'
  checkedAt: string | null
  source: string | null
  label: string
}

export function pricingFreshness(now = new Date()): PricingFreshness {
  const checked = new Date(`${X_API_PRICING.checkedAt}T00:00:00Z`)
  if (Number.isNaN(checked.getTime()))
    return { state: 'unknown', checkedAt: null, source: null, label: 'Pricing source unknown.' }
  const ageDays = Math.floor((now.getTime() - checked.getTime()) / 86_400_000)
  if (ageDays > PRICING_STALE_AFTER_DAYS)
    return {
      state: 'stale',
      checkedAt: X_API_PRICING.checkedAt,
      source: X_API_PRICING.source,
      label: `Pricing checked ${X_API_PRICING.checkedAt} — stale; re-check before relying on it.`,
    }
  return {
    state: 'current',
    checkedAt: X_API_PRICING.checkedAt,
    source: X_API_PRICING.source,
    label: `Pricing checked ${X_API_PRICING.checkedAt}.`,
  }
}

export type XCostEstimate = {
  action: 'post' | 'read'
  hasUrl: boolean
  estimatedUsd: number
  /** Exact integer micro-USD; `estimatedUsd` is derived from this. */
  estimatedMicroUsd: number
  pricingAsOf: string
  pricingSource: string
  basis: string
}

export function estimateXApiCost(input: {
  action: 'post' | 'read'
  hasUrl?: boolean
  ownMentions?: boolean
  count?: number
}): XCostEstimate {
  const count = Math.max(1, Math.floor(input.count ?? 1))
  if (input.action === 'post') {
    const unitMicro = input.hasUrl ? X_API_PRICING.postWithUrlMicroUsd : X_API_PRICING.postMicroUsd
    const micro = unitMicro * count
    return {
      action: 'post',
      hasUrl: Boolean(input.hasUrl),
      estimatedMicroUsd: micro,
      estimatedUsd: micro / 1_000_000,
      pricingAsOf: X_API_PRICING.asOf,
      pricingSource: X_API_PRICING.source,
      basis: input.hasUrl
        ? 'X pay-per-use: a post containing a URL is billed at the URL rate.'
        : 'X pay-per-use: plain post rate.',
    }
  }
  const unitMicro = input.ownMentions
    ? X_API_PRICING.readOwnMentionMicroUsd
    : X_API_PRICING.readPostMicroUsd
  const micro = unitMicro * count
  return {
    action: 'read',
    hasUrl: false,
    estimatedMicroUsd: micro,
    estimatedUsd: micro / 1_000_000,
    pricingAsOf: X_API_PRICING.asOf,
    pricingSource: X_API_PRICING.source,
    basis: input.ownMentions
      ? 'X pay-per-use: owned-mention read rate.'
      : 'X pay-per-use: post read rate.',
  }
}

/** Format integer micro-USD without float drift. */
export function formatMicroUsd(micro: number): string {
  const sign = micro < 0 ? '-' : ''
  const abs = Math.abs(Math.round(micro))
  const dollars = Math.floor(abs / 1_000_000)
  const cents = Math.floor((abs % 1_000_000) / 10_000)
  return `${sign}$${dollars}.${String(cents).padStart(2, '0')}`
}

/** Per-account direct-mode budget posture, stored on the account row. */
export type TransportBudget = {
  /** Hard monthly cap in USD for direct-api spend on this account. */
  monthlyCapUsd?: number | null
  /** Operator emergency stop: direct routing refuses while true. */
  emergencyStop?: boolean | null
}

export type TransportRouteInput = {
  network: SocialNetwork
  action: AssistedAction
  /** Account default (social-accounts.deliveryTransport). */
  accountTransport?: SocialTransport | string | null
  /** Per-intent override chosen by the operator for this action. */
  override?: SocialTransport | string | null
  /** The source is policy-blocked (ineligible content/visibility). */
  sourcePolicyBlocked?: boolean
  /** CSI-03 evidence: verified health + resolvable credentials. */
  connectionEarnedLive?: boolean
  /** Explicit operator consent for automated (direct-api) actions. */
  directConsent?: boolean
  budget?: TransportBudget | null
  /** Direct spend already settled/reserved this month (ledger sum). */
  monthSpentUsd?: number
  /** Estimated cost of this direct action, when action is priced. */
  estimate?: XCostEstimate | null
}

export type TransportRoute =
  | {
      transport: 'assisted'
      evidence: 'assisted'
      operatorReported: true
      reason: string
    }
  | {
      transport: 'direct-api'
      evidence: 'direct-api'
      operatorReported: false
      reason: string
      estimate: XCostEstimate | null
    }
  | {
      transport: null
      evidence: 'unsupported' | 'not-verified' | 'managed-api'
      operatorReported: false
      reason: string
    }

const refused = (
  reason: string,
  evidence: 'unsupported' | 'not-verified' | 'managed-api' = 'not-verified',
): TransportRoute => ({
  transport: null,
  evidence,
  operatorReported: false,
  reason,
})

/**
 * Resolve the transport for one action. Assisted is the default for X
 * and is resolved without touching credentials, billing or the
 * provider — the caller must be able to take this branch with no
 * token configured at all.
 */
export function resolveTransport(input: TransportRouteInput): TransportRoute {
  if (input.sourcePolicyBlocked)
    return refused(
      'The source is policy-blocked; changing transport cannot make it eligible.',
      'unsupported',
    )
  const requested = (input.override ?? input.accountTransport ?? 'assisted') as SocialTransport
  if (requested === 'managed-api')
    return refused(
      'Managed transport is disabled: no commercial authorization for pooled provider access exists.',
      'managed-api',
    )
  const capability = capabilityFor(input.network, input.action)
  if (!capability)
    return refused(
      `No assisted/direct capability record exists for ${input.network}.`,
      'unsupported',
    )

  if (requested === 'assisted') {
    if (capability.transport === 'assisted')
      return {
        transport: 'assisted',
        evidence: 'assisted',
        operatorReported: true,
        reason: capability.note,
      }
    if (capability.transport === 'direct-api')
      return refused(`Assisted mode cannot perform this action: ${capability.note}`, 'unsupported')
    return refused(`This action is not verified on any transport: ${capability.note}`)
  }

  // requested === 'direct-api'
  if (capability.transport === 'assisted' && input.action !== 'publish')
    return {
      transport: 'assisted',
      evidence: 'assisted',
      operatorReported: true,
      reason: `This action is operator-performed by design; direct-api adds nothing. ${capability.note}`,
    }
  if (!input.directConsent)
    return refused('Direct mode requires explicit operator consent for automated actions.')
  if (!input.connectionEarnedLive)
    return refused(
      'Direct mode requires a verified connection with resolvable credentials (CSI-03). Assisted mode remains available.',
    )
  if (input.budget?.emergencyStop)
    return refused('Direct mode is emergency-stopped for this account.')
  const cap = input.budget?.monthlyCapUsd
  if (cap != null && input.estimate) {
    const spent = input.monthSpentUsd ?? 0
    if (spent + input.estimate.estimatedUsd > cap)
      return refused(
        `Direct estimate $${input.estimate.estimatedUsd.toFixed(2)} would exceed this account’s monthly cap of $${cap.toFixed(2)} (already $${spent.toFixed(2)} this month).`,
      )
  }
  return {
    transport: 'direct-api',
    evidence: 'direct-api',
    operatorReported: false,
    reason:
      'Verified connection with consent; cost estimated before use and recorded in the spend ledger.',
    estimate: input.estimate ?? null,
  }
}
