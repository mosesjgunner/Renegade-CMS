/**
 * ACQ-01A — the acquisition contract.
 *
 * ACQ-01 (Audience Acquisition, Social Conversion & Member-Powered
 * Distribution) extends the CSI distribution machinery with the return
 * journey: a visitor arrives at a first-party destination and becomes
 * a consenting member/subscriber/customer. This module is the logical
 * specification the charter (ACQ-01 §4) asks for. It is deliberately
 * NOT a new store: every field of the specification names its existing
 * home (see docs/research/audience-acquisition/BASELINE.md for the
 * full mapping). The only genuinely missing data — a typed goal kind,
 * a typed destination, a locale and a stable acquisition key on the
 * `campaigns` record, and a placement strategy with its evidence
 * timestamp on each `social-network-variants` row — is added to those
 * existing collections by the ACQ-01A migration; everything else in
 * this module is types, constants and pure validators over rows the
 * social system already writes.
 *
 * Honesty rules carried from the charter (§3) and CSI:
 * - a placement that was never assessed is `unsupported`, never
 *   silently "supported" — `effectivePlacement` encodes that;
 * - an acquisition key is opaque and carries no personal information
 *   or secret; it resolves server-side to a site-local target only
 *   (the resolver is ACQ-01C's tracked-URL service, not this module);
 * - a goal is evidenced only by a trusted native event of the owning
 *   module. `ACQUISITION_GOAL_EVENT_TYPES` names the event type that
 *   can evidence each goal kind today, or `null` where no trusted
 *   emitter exists yet — a null is a named gap for ACQ-01E/F, never
 *   an invitation to count a client-side claim.
 */
import { randomBytes } from 'node:crypto'

/**
 * The goal of an acquisition campaign: a trusted native event kind,
 * never a business event invented in the social module (charter §4).
 */
export const ACQUISITION_GOAL_KINDS = [
  'member-signup',
  'newsletter-confirmation',
  'qualified-participation',
  'event-registration',
  'lead-submission',
  'commerce-completion',
] as const
export type AcquisitionGoalKind = (typeof ACQUISITION_GOAL_KINDS)[number]

/**
 * The trusted analytics event type that can evidence each goal kind
 * (see `EVENT_TYPES` in src/modules/analytics/contracts.ts), or null
 * where no trusted server-side emitter exists today. Form submissions
 * and commerce completions emit trusted outcomes
 * (`recordBrowserOutcome`); ACQ-01F wired the two signup outcomes
 * through the same emitter — member joins at magic-link completion
 * (canonical source `members`) and newsletter confirmations at double
 * opt-in completion (canonical source `subscribers`). Both use the
 * `signup` event type and are distinguished by that canonical source,
 * never by a client claim. Qualified participation still has no
 * trusted emitter — forum contributions are client observations — so
 * it stays null: UNMEASURED, not zero.
 */
export const ACQUISITION_GOAL_EVENT_TYPES: Readonly<Record<AcquisitionGoalKind, string | null>> = {
  'member-signup': 'signup',
  'newsletter-confirmation': 'signup',
  'qualified-participation': null,
  'event-registration': 'event_registration',
  'lead-submission': 'form_submit',
  'commerce-completion': 'payment_completed',
}

/**
 * Where a campaign sends its audience. The destination is always a
 * first-party, site-local target; `destinationRef` on the campaign
 * names the path or record for the type. External destinations are
 * not acquisition destinations (charter §6.3: the acquisition link
 * service disallows external redirect destinations).
 */
export const ACQUISITION_DESTINATION_TYPES = [
  'canonical-source',
  'landing-page',
  'link-hub',
  'form',
  'product',
  'event',
  'custom-path',
] as const
export type AcquisitionDestinationType = (typeof ACQUISITION_DESTINATION_TYPES)[number]

/**
 * How a person can actually reach the destination from a given
 * network/account placement (charter §4). `related-video` is an
 * intermediary inside YouTube, not a direct website click, and is
 * recorded as such. A variant with no assessed placement is treated
 * as `unsupported` by `effectivePlacement`.
 */
export const ACQUISITION_PLACEMENTS = [
  'direct-link',
  'bio-hub',
  'story-link-assisted',
  'related-video',
  'profile-link',
  'manual-instructions',
  'unsupported',
] as const
export type AcquisitionPlacement = (typeof ACQUISITION_PLACEMENTS)[number]

export const effectivePlacement = (variant: { placement?: string | null }): AcquisitionPlacement =>
  ACQUISITION_PLACEMENTS.includes(variant.placement as AcquisitionPlacement)
    ? (variant.placement as AcquisitionPlacement)
    : 'unsupported'

/**
 * Stable opaque acquisition key (charter §4). Format: `acq_` followed
 * by 20 characters from an unambiguous alphabet (~99 bits of entropy
 * from node:crypto). The key carries no personal information and no
 * secret; uniqueness is enforced per site by the unique index on
 * (site, acquisitionKey) in the `campaigns` collection. Resolution of
 * a key to its permitted site-local target is server-side and belongs
 * to the ACQ-01C tracked-URL service.
 */
const ACQUISITION_KEY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
export const ACQUISITION_KEY_PATTERN = /^acq_[a-z2-9]{20}$/

export function generateAcquisitionKey(): string {
  const bytes = randomBytes(20)
  let key = 'acq_'
  for (let i = 0; i < 20; i++) {
    key += ACQUISITION_KEY_ALPHABET[bytes[i] % ACQUISITION_KEY_ALPHABET.length]
  }
  return key
}

export const isAcquisitionKey = (value: unknown): value is string =>
  typeof value === 'string' && ACQUISITION_KEY_PATTERN.test(value)

/**
 * The logical acquisition specification (charter §4), assembled from
 * existing records: the campaign row, one social draft (the source
 * intent), one variant (the per-account placement), and the queue /
 * delivery rows the existing executor writes. Every field is a
 * reference or a value copied from those rows — this type introduces
 * no storage of its own.
 */
export type AcquisitionSpec = {
  siteId: string
  campaignId: string
  acquisitionKey?: string | null
  /** From the source adapter resolution / draft provenance. */
  sourceType: string
  sourceId: string
  sourceRevision: string
  /** The source's stable public canonical URL (never a tagged URL). */
  canonicalUrl: string
  destinationType?: AcquisitionDestinationType | string | null
  destinationRef?: string | null
  goalKind?: AcquisitionGoalKind | string | null
  locale?: string | null
  /** The destination account (social-accounts id) for this variant. */
  accountId: string
  network: string
  /** The approved variant row (social-network-variants id). */
  variantId: string
  placement?: AcquisitionPlacement | string | null
  /** When the placement was last evidenced for this account. */
  placementEvidenceAt?: string | null
  /** The scheduled queue row (social-queue-items id), once scheduled. */
  scheduledIntentId?: string | null
  /** The delivery row (external-posts id), once delivered or handed off. */
  deliveryId?: string | null
}

/**
 * Completeness check for an assembled specification. Returns the
 * names of the fields a slice must still supply before the spec can
 * drive distribution or attribution. Pure and total: it never
 * mutates, never invents a value, and treats an unassessed placement
 * as the blocking gap it is.
 */
export function validateAcquisitionSpec(spec: AcquisitionSpec): {
  complete: boolean
  missing: string[]
} {
  const missing: string[] = []
  if (!spec.siteId) missing.push('siteId')
  if (!spec.campaignId) missing.push('campaignId')
  if (!spec.sourceType) missing.push('sourceType')
  if (!spec.sourceId) missing.push('sourceId')
  if (!spec.sourceRevision) missing.push('sourceRevision')
  if (!spec.canonicalUrl) missing.push('canonicalUrl')
  if (!spec.destinationType) missing.push('destinationType')
  if (!spec.destinationRef) missing.push('destinationRef')
  if (!spec.goalKind) missing.push('goalKind')
  if (!spec.accountId) missing.push('accountId')
  if (!spec.variantId) missing.push('variantId')
  if (effectivePlacement(spec) === 'unsupported') missing.push('placement')
  if (!spec.placementEvidenceAt) missing.push('placementEvidenceAt')
  return { complete: missing.length === 0, missing }
}
