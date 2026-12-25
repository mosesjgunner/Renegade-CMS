/**
 * SOI-10 — advocacy and the audience-sovereignty bridge
 * (charter §8 SOI-10; gates A34–A35).
 *
 * This module REUSES the ACQ-01 machinery end to end — tracked
 * links (`createTrackedLink`, ACQ-01C), campaign attribution
 * (`loadAcquisitionReport`, ACQ-01F) and the existing identity,
 * consent and registration flows. It builds no second sharing,
 * consent or campaign engine. What is new is the voluntary
 * advocacy layer on top:
 *
 * - a curated library of APPROVED, PUBLIC items with editable
 *   variants and share cards (A34);
 * - enrollments that exist only by opt-in and end the moment a
 *   participant opts out — the eligibility check reads the live
 *   enrollment at share time, so opt-out is immediate;
 * - recorded shares that prove only that an advocate took a
 *   share card — never post delivery, never conversion;
 * - inbox-to-first-party handoffs where the OPERATOR offers an
 *   eligible destination and the VISITOR initiates the visit and
 *   earns any consent in the existing native flow (A35). A
 *   handoff never carries marketing consent, and contact linking
 *   is recorded only when the visitor explicitly consented to it
 *   in that flow;
 * - a conversion / member-activation report whose conversion
 *   numbers come from the ACQ-01F loader (trusted first-party
 *   events only), labeled as such, beside the advocacy counts.
 *
 * Hard rules carried from the charter and the settled defaults:
 * no forced personal-account connections (enrolling connects
 * nothing), no posting quotas, no public leaderboards of private
 * engagement (the report is per-site aggregates for operators,
 * never a per-person ranking), no paid incentives or commission
 * changes (a separate owner decision — not built), no
 * external-platform DMs are ever sent by this module, and a
 * first-party account stays separate from any provider identity
 * (participants are named by first-party type + id only).
 */
import type { Payload } from 'payload'

import { loadAcquisitionReport } from '../analytics/acquisition-attribution'
import { isSafeSameSitePath, normalizePath } from '../public/redirect-manager'
import { createTrackedLink } from './tracked-links'

export class AdvocacyError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'AdvocacyError'
  }
}

export type AdvocacyScope = {
  actorId: string
  isGlobalOwner: boolean
  authorizedSiteIds: string[]
}

export type AdvocacyWindow = { start: string; end: string }

export const ADVOCACY_DESTINATION_KINDS = [
  'content',
  'event',
  'product',
  'support',
  'faq',
  'community',
  'onboarding',
] as const
export type AdvocacyDestinationKind = (typeof ADVOCACY_DESTINATION_KINDS)[number]

export const ADVOCACY_SHARE_METHODS = ['manual-copy', 'native-share'] as const
export type AdvocacyShareMethod = (typeof ADVOCACY_SHARE_METHODS)[number]

const relId = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : String((value as { id?: unknown } | null | undefined)?.id ?? '')

function assertSiteInScope(scope: AdvocacyScope, siteId: string): void {
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(siteId)) {
    throw new AdvocacyError(
      'ADVOCACY_SITE_FORBIDDEN',
      'You do not have operator access to this site.',
    )
  }
}

/* ------------------------------------------------------------------ */
/* Pure guards (A34 / A35)                                             */
/* ------------------------------------------------------------------ */

export type AdvocacySettingsView = {
  enabled: boolean
  staffAdvocatesEnabled: boolean
  memberAdvocatesEnabled: boolean
}

/** An absent settings row reads as DISABLED — advocacy starts only on an explicit owner act. */
export const settingsFromRow = (
  row: Record<string, unknown> | null | undefined,
): AdvocacySettingsView => ({
  enabled: Boolean(row?.enabled),
  staffAdvocatesEnabled: row ? row.staffAdvocatesEnabled !== false : true,
  memberAdvocatesEnabled: row ? row.memberAdvocatesEnabled !== false : true,
})

export type AdvocacyItemView = {
  id: string
  title: string
  destinationKind: string
  destinationPath: string
  status: string
  visibility: string
  shareText?: string | null
  campaignId?: string | null
  variants: Array<{ label: string; text: string }>
}

/**
 * Whether a library item may be handed out as a share card.
 * Pure and total: every refusal is a named reason, so the panel
 * and the service refuse identically (A34: only public approved
 * assets, correct destination).
 */
export function evaluateItemShareability(item: AdvocacyItemView): {
  shareable: boolean
  reasons: string[]
} {
  const reasons: string[] = []
  if (item.status !== 'approved') reasons.push('item-not-approved')
  if (item.visibility !== 'public') reasons.push('item-not-public')
  if (!ADVOCACY_DESTINATION_KINDS.includes(item.destinationKind as AdvocacyDestinationKind))
    reasons.push('destination-kind-not-eligible')
  if (!isSafeSameSitePath(item.destinationPath)) reasons.push('destination-not-safe-same-site-path')
  return { shareable: reasons.length === 0, reasons }
}

export type EnrollmentView = {
  id: string
  participantType: 'staff' | 'member'
  participantId: string
  status: string
} | null

/**
 * Whether a participant may record a share of an item right now.
 * Reads the LIVE enrollment: an opted-out (or never-enrolled)
 * participant is refused, which is what makes opt-out immediate.
 * There is deliberately no quota input — participation has no
 * posting quota to check.
 */
export function evaluateShareEligibility(input: {
  settings: AdvocacySettingsView
  item: AdvocacyItemView
  enrollment: EnrollmentView
}): { eligible: boolean; reasons: string[] } {
  const reasons: string[] = []
  if (!input.settings.enabled) reasons.push('advocacy-disabled-for-site')
  if (input.enrollment) {
    if (input.enrollment.participantType === 'staff' && !input.settings.staffAdvocatesEnabled)
      reasons.push('staff-advocates-disabled')
    if (input.enrollment.participantType === 'member' && !input.settings.memberAdvocatesEnabled)
      reasons.push('member-advocates-disabled')
  }
  if (!input.enrollment) reasons.push('not-opted-in')
  else if (input.enrollment.status !== 'opted-in') reasons.push('opted-out')
  reasons.push(...evaluateItemShareability(input.item).reasons)
  return { eligible: reasons.length === 0, reasons }
}

/**
 * The share card for an item + the advocate's chosen (possibly
 * edited) wording. The link is the ACQ-01C tagged destination for
 * the item's stored path — built from the stored path only, so a
 * caller can never point a card off-site. Returns null when the
 * item is not shareable.
 */
export function buildShareCard(
  item: AdvocacyItemView,
  input: { variantLabel?: string | null; editedText?: string | null } = {},
): { title: string; text: string; taggedPath: string; variantLabel: string | null } | null {
  if (!evaluateItemShareability(item).shareable) return null
  const variant = input.variantLabel
    ? item.variants.find((entry) => entry.label === input.variantLabel)
    : undefined
  const text = (input.editedText ?? variant?.text ?? item.shareText ?? item.title).trim()
  const params = new URLSearchParams()
  params.set('utm_campaign', 'advocacy')
  params.set('utm_source', 'advocacy-share')
  params.set('utm_medium', 'link')
  return {
    title: item.title,
    text,
    taggedPath: `${normalizePath(item.destinationPath)}?${params.toString()}`,
    variantLabel: variant?.label ?? null,
  }
}

/**
 * The handoff consent rule as a pure function (A35): whatever a
 * caller claims, a handoff record NEVER carries marketing
 * consent. Contact linking survives only as an explicit pair —
 * the consent flag AND the participant id the visitor linked in
 * the native flow; either one alone is dropped.
 */
export function handoffConsentShape(input: {
  marketingConsent?: unknown
  contactLinkConsented?: unknown
  linkedParticipantId?: unknown
}): { marketingConsent: false; contactLinkConsented: boolean; linkedParticipantId: string | null } {
  const consented = input.contactLinkConsented === true
  const linkedId =
    consented && typeof input.linkedParticipantId === 'string' && input.linkedParticipantId.trim()
      ? input.linkedParticipantId.trim()
      : null
  return {
    marketingConsent: false,
    contactLinkConsented: linkedId !== null,
    linkedParticipantId: linkedId,
  }
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

const settingsRow = async (payload: Payload, siteId: string) => {
  const found = await payload.find({
    collection: 'social-advocacy-settings' as never,
    where: { site: { equals: siteId } } as never,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return (found.docs[0] as unknown as Record<string, unknown> | undefined) ?? null
}

export async function getAdvocacySettings(
  payload: Payload,
  scope: AdvocacyScope,
  siteId: string,
): Promise<AdvocacySettingsView> {
  assertSiteInScope(scope, siteId)
  return settingsFromRow(await settingsRow(payload, siteId))
}

export async function updateAdvocacySettings(
  payload: Payload,
  scope: AdvocacyScope,
  siteId: string,
  patch: Partial<AdvocacySettingsView>,
): Promise<AdvocacySettingsView> {
  assertSiteInScope(scope, siteId)
  const existing = await settingsRow(payload, siteId)
  const data = {
    site: siteId,
    enabled: patch.enabled ?? Boolean(existing?.enabled),
    staffAdvocatesEnabled: patch.staffAdvocatesEnabled ?? existing?.staffAdvocatesEnabled !== false,
    memberAdvocatesEnabled:
      patch.memberAdvocatesEnabled ?? existing?.memberAdvocatesEnabled !== false,
  }
  if (existing) {
    await payload.update({
      collection: 'social-advocacy-settings' as never,
      id: String(existing.id),
      data: data as never,
      overrideAccess: true,
    })
  } else {
    await payload.create({
      collection: 'social-advocacy-settings' as never,
      data: data as never,
      overrideAccess: true,
    })
  }
  return settingsFromRow(await settingsRow(payload, siteId))
}

/* ------------------------------------------------------------------ */
/* Library                                                             */
/* ------------------------------------------------------------------ */

const itemView = (doc: Record<string, unknown>): AdvocacyItemView => ({
  id: String(doc.id),
  title: String(doc.title ?? ''),
  destinationKind: String(doc.destinationKind ?? ''),
  destinationPath: String(doc.destinationPath ?? ''),
  status: String(doc.status ?? ''),
  visibility: String(doc.visibility ?? ''),
  shareText: (doc.shareText as string | null) ?? null,
  campaignId: doc.campaign ? relId(doc.campaign) : null,
  variants: Array.isArray(doc.variants)
    ? (doc.variants as Array<Record<string, unknown>>).map((entry) => ({
        label: String(entry.label ?? ''),
        text: String(entry.text ?? ''),
      }))
    : [],
})

export async function listAdvocacyItems(
  payload: Payload,
  scope: AdvocacyScope,
  siteId: string,
): Promise<Array<AdvocacyItemView & { shareable: boolean; reasons: string[] }>> {
  assertSiteInScope(scope, siteId)
  const found = await payload.find({
    collection: 'social-advocacy-items' as never,
    where: { site: { equals: siteId } } as never,
    pagination: false,
    limit: 0,
    depth: 0,
    overrideAccess: true,
  })
  return (found.docs as unknown as Array<Record<string, unknown>>).map((doc) => {
    const view = itemView(doc)
    const verdict = evaluateItemShareability(view)
    return { ...view, shareable: verdict.shareable, reasons: verdict.reasons }
  })
}

const loadItem = async (payload: Payload, siteId: string, itemId: string) => {
  const doc = await payload
    .findByID({
      collection: 'social-advocacy-items' as never,
      id: itemId,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  if (!doc || relId((doc as { site?: unknown }).site) !== siteId) {
    throw new AdvocacyError(
      'ADVOCACY_ITEM_NOT_FOUND',
      'The advocacy item does not exist on this site.',
    )
  }
  return doc as unknown as Record<string, unknown>
}

/* ------------------------------------------------------------------ */
/* Enrollments: opt-in / immediate opt-out                             */
/* ------------------------------------------------------------------ */

const enrollmentRow = async (
  payload: Payload,
  siteId: string,
  participantType: 'staff' | 'member',
  participantId: string,
) => {
  const found = await payload.find({
    collection: 'social-advocacy-enrollments' as never,
    where: {
      and: [
        { site: { equals: siteId } },
        { participantType: { equals: participantType } },
        { participantId: { equals: participantId } },
      ],
    } as never,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return (found.docs[0] as unknown as Record<string, unknown> | undefined) ?? null
}

const enrollmentView = (row: Record<string, unknown> | null): EnrollmentView =>
  row
    ? {
        id: String(row.id),
        participantType: row.participantType as 'staff' | 'member',
        participantId: String(row.participantId ?? ''),
        status: String(row.status ?? ''),
      }
    : null

/** Voluntary opt-in. Enrolling connects NO external account and grants nothing. */
export async function optInAdvocate(
  payload: Payload,
  scope: AdvocacyScope,
  input: { siteId: string; participantType: 'staff' | 'member'; participantId: string },
): Promise<EnrollmentView> {
  assertSiteInScope(scope, input.siteId)
  const settings = settingsFromRow(await settingsRow(payload, input.siteId))
  if (!settings.enabled)
    throw new AdvocacyError('ADVOCACY_DISABLED', 'Advocacy is not enabled for this site.')
  if (input.participantType === 'staff' && !settings.staffAdvocatesEnabled)
    throw new AdvocacyError(
      'ADVOCACY_STAFF_DISABLED',
      'Staff advocates are not enabled for this site.',
    )
  if (input.participantType === 'member' && !settings.memberAdvocatesEnabled)
    throw new AdvocacyError(
      'ADVOCACY_MEMBER_DISABLED',
      'Member advocates are not enabled for this site.',
    )
  const now = new Date().toISOString()
  const existing = await enrollmentRow(
    payload,
    input.siteId,
    input.participantType,
    input.participantId,
  )
  if (existing) {
    const updated = await payload.update({
      collection: 'social-advocacy-enrollments' as never,
      id: String(existing.id),
      data: { status: 'opted-in', optedInAt: now, optedOutAt: null } as never,
      overrideAccess: true,
    })
    return enrollmentView(updated as unknown as Record<string, unknown>)
  }
  const created = await payload.create({
    collection: 'social-advocacy-enrollments' as never,
    data: {
      site: input.siteId,
      participantType: input.participantType,
      participantId: input.participantId,
      status: 'opted-in',
      optedInAt: now,
    } as never,
    overrideAccess: true,
  })
  return enrollmentView(created as unknown as Record<string, unknown>)
}

/** Opt-out, effective immediately: the very next eligibility check refuses this participant. */
export async function optOutAdvocate(
  payload: Payload,
  scope: AdvocacyScope,
  input: { siteId: string; participantType: 'staff' | 'member'; participantId: string },
): Promise<EnrollmentView> {
  assertSiteInScope(scope, input.siteId)
  const existing = await enrollmentRow(
    payload,
    input.siteId,
    input.participantType,
    input.participantId,
  )
  if (!existing)
    throw new AdvocacyError(
      'ADVOCACY_NOT_ENROLLED',
      'This participant has no advocacy enrollment on this site.',
    )
  const updated = await payload.update({
    collection: 'social-advocacy-enrollments' as never,
    id: String(existing.id),
    data: { status: 'opted-out', optedOutAt: new Date().toISOString() } as never,
    overrideAccess: true,
  })
  return enrollmentView(updated as unknown as Record<string, unknown>)
}

/* ------------------------------------------------------------------ */
/* Recorded shares                                                     */
/* ------------------------------------------------------------------ */

/**
 * Record one voluntary share. Eligibility is re-evaluated against
 * the LIVE enrollment and item at record time. The tracked link
 * is minted through ACQ-01C with channel `advocacy`; the share
 * row records the taking of the card and is never labeled a
 * delivery or a conversion.
 */
export async function recordAdvocacyShare(
  payload: Payload,
  scope: AdvocacyScope,
  input: {
    siteId: string
    itemId: string
    participantType: 'staff' | 'member'
    participantId: string
    method: AdvocacyShareMethod
    variantLabel?: string | null
    editedText?: string | null
  },
): Promise<{
  shareId: string
  linkKey: string
  card: NonNullable<ReturnType<typeof buildShareCard>>
}> {
  assertSiteInScope(scope, input.siteId)
  if (!ADVOCACY_SHARE_METHODS.includes(input.method))
    throw new AdvocacyError(
      'ADVOCACY_METHOD_INVALID',
      'Share method must be manual-copy or native-share.',
    )
  const settings = settingsFromRow(await settingsRow(payload, input.siteId))
  const item = itemView(await loadItem(payload, input.siteId, input.itemId))
  const enrollment = enrollmentView(
    await enrollmentRow(payload, input.siteId, input.participantType, input.participantId),
  )
  const verdict = evaluateShareEligibility({ settings, item, enrollment })
  if (!verdict.eligible || !enrollment) {
    throw new AdvocacyError(
      'ADVOCACY_SHARE_NOT_ELIGIBLE',
      `This share is not eligible: ${verdict.reasons.join(', ')}.`,
    )
  }
  const card = buildShareCard(item, {
    variantLabel: input.variantLabel,
    editedText: input.editedText,
  })
  if (!card) throw new AdvocacyError('ADVOCACY_ITEM_NOT_SHAREABLE', 'The item is not shareable.')
  const link = await createTrackedLink(payload, {
    siteId: input.siteId,
    targetPath: item.destinationPath,
    campaignId: item.campaignId ?? null,
    channel: 'advocacy',
  })
  const created = await payload.create({
    collection: 'social-advocacy-shares' as never,
    data: {
      site: input.siteId,
      item: input.itemId,
      enrollment: enrollment.id,
      trackedLink: link.id,
      linkKey: link.key,
      method: input.method,
      variantLabel: card.variantLabel ?? undefined,
      sharedText: card.text,
      recordedAt: new Date().toISOString(),
    } as never,
    overrideAccess: true,
  })
  return { shareId: String((created as { id: unknown }).id), linkKey: link.key, card }
}

/* ------------------------------------------------------------------ */
/* Inbox-to-first-party handoffs (A35)                                 */
/* ------------------------------------------------------------------ */

/**
 * Offer a handoff from an external conversation (or an advocacy
 * item, typically support/FAQ). The operator chooses the
 * destination; only a shareable item's stored destination or a
 * safe same-site path is eligible. The record starts `offered`;
 * nothing here signs anyone up, consents anyone to marketing, or
 * links a contact — those happen only in the native flow, and
 * only the visitor's own initiation advances the record.
 */
export async function offerAdvocacyHandoff(
  payload: Payload,
  scope: AdvocacyScope,
  input: {
    siteId: string
    conversationId?: string | null
    itemId?: string | null
    destinationKind?: string | null
    destinationPath?: string | null
  },
): Promise<{ handoffId: string; linkKey: string; destinationPath: string }> {
  assertSiteInScope(scope, input.siteId)
  let destinationKind = input.destinationKind ?? ''
  let destinationPath = input.destinationPath ?? ''
  if (input.itemId) {
    const item = itemView(await loadItem(payload, input.siteId, input.itemId))
    const verdict = evaluateItemShareability(item)
    if (!verdict.shareable)
      throw new AdvocacyError(
        'ADVOCACY_HANDOFF_ITEM_NOT_ELIGIBLE',
        `This item cannot be offered: ${verdict.reasons.join(', ')}.`,
      )
    destinationKind = item.destinationKind
    destinationPath = item.destinationPath
  }
  if (!ADVOCACY_DESTINATION_KINDS.includes(destinationKind as AdvocacyDestinationKind))
    throw new AdvocacyError(
      'ADVOCACY_HANDOFF_KIND_INVALID',
      'The handoff destination kind is not eligible.',
    )
  if (!isSafeSameSitePath(destinationPath))
    throw new AdvocacyError(
      'ADVOCACY_HANDOFF_DESTINATION_UNSAFE',
      'Handoff destinations must be safe same-site paths: no external URLs, protocol-relative paths, encoded traversal, or query/fragment parts.',
    )
  if (input.conversationId) {
    const conversation = await payload
      .findByID({
        collection: 'social-conversations' as never,
        id: input.conversationId,
        depth: 0,
        overrideAccess: true,
      })
      .catch(() => null)
    if (!conversation || relId((conversation as { site?: unknown }).site) !== input.siteId)
      throw new AdvocacyError(
        'ADVOCACY_CONVERSATION_NOT_FOUND',
        'The conversation does not exist on this site.',
      )
  }
  const link = await createTrackedLink(payload, {
    siteId: input.siteId,
    targetPath: destinationPath,
    channel: 'advocacy-handoff',
  })
  const consent = handoffConsentShape({})
  const created = await payload.create({
    collection: 'social-advocacy-handoffs' as never,
    data: {
      site: input.siteId,
      conversation: input.conversationId ?? undefined,
      item: input.itemId ?? undefined,
      destinationKind,
      destinationPath: normalizePath(destinationPath),
      trackedLink: link.id,
      linkKey: link.key,
      status: 'offered',
      ...consent,
      offeredAt: new Date().toISOString(),
    } as never,
    overrideAccess: true,
  })
  return {
    handoffId: String((created as { id: unknown }).id),
    linkKey: link.key,
    destinationPath: normalizePath(destinationPath),
  }
}

const loadHandoff = async (payload: Payload, siteId: string, handoffId: string) => {
  const doc = await payload
    .findByID({
      collection: 'social-advocacy-handoffs' as never,
      id: handoffId,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)
  if (!doc || relId((doc as { site?: unknown }).site) !== siteId)
    throw new AdvocacyError(
      'ADVOCACY_HANDOFF_NOT_FOUND',
      'The handoff does not exist on this site.',
    )
  return doc as unknown as Record<string, unknown>
}

/**
 * Advance a handoff to `initiated` from a real tracked-link
 * visit: the link must have at least one countable human visit
 * (counted by ACQ-01C's discipline), so an operator cannot mark
 * a visit that never happened.
 */
export async function markHandoffInitiated(
  payload: Payload,
  scope: AdvocacyScope,
  input: { siteId: string; handoffId: string },
): Promise<{ handoffId: string; status: string }> {
  assertSiteInScope(scope, input.siteId)
  const handoff = await loadHandoff(payload, input.siteId, input.handoffId)
  if (handoff.status !== 'offered')
    return { handoffId: input.handoffId, status: String(handoff.status) }
  const linkId = relId(handoff.trackedLink)
  const link = linkId
    ? await payload
        .findByID({
          collection: 'acquisition-links' as never,
          id: linkId,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => null)
    : null
  const visits =
    typeof (link as unknown as { visitCount?: unknown } | null)?.visitCount === 'number'
      ? Number((link as unknown as { visitCount: number }).visitCount)
      : 0
  if (visits < 1)
    throw new AdvocacyError(
      'ADVOCACY_HANDOFF_NOT_INITIATED',
      'No countable human visit has followed this handoff link yet; the visitor initiates the visit, not the operator.',
    )
  const linkRow = link as unknown as Record<string, unknown> | null
  await payload.update({
    collection: 'social-advocacy-handoffs' as never,
    id: input.handoffId,
    data: {
      status: 'initiated',
      initiatedAt: (linkRow?.lastVisitAt as string | undefined) ?? new Date().toISOString(),
    } as never,
    overrideAccess: true,
  })
  return { handoffId: input.handoffId, status: 'initiated' }
}

/**
 * Record that a handoff reached participation, with the explicit
 * contact-linking shape the visitor consented to in the native
 * flow. Marketing consent is forced false by `handoffConsentShape`
 * whatever the caller passes (A35).
 */
export async function recordHandoffParticipation(
  payload: Payload,
  scope: AdvocacyScope,
  input: {
    siteId: string
    handoffId: string
    contactLinkConsented?: unknown
    linkedParticipantId?: unknown
    marketingConsent?: unknown
  },
): Promise<{ handoffId: string; status: string; marketingConsent: false }> {
  assertSiteInScope(scope, input.siteId)
  const handoff = await loadHandoff(payload, input.siteId, input.handoffId)
  if (handoff.status === 'offered')
    throw new AdvocacyError(
      'ADVOCACY_HANDOFF_NOT_INITIATED',
      'A handoff cannot reach participation before the visitor initiates the visit.',
    )
  const consent = handoffConsentShape(input)
  await payload.update({
    collection: 'social-advocacy-handoffs' as never,
    id: input.handoffId,
    data: {
      status: 'participated',
      participatedAt: new Date().toISOString(),
      ...consent,
    } as never,
    overrideAccess: true,
  })
  return { handoffId: input.handoffId, status: 'participated', marketingConsent: false }
}

/* ------------------------------------------------------------------ */
/* Conversion + member-activation report                               */
/* ------------------------------------------------------------------ */

export type AdvocacyReport = {
  siteId: string
  window: AdvocacyWindow
  settings: AdvocacySettingsView
  advocates: { optedIn: number; optedOut: number }
  shares: {
    recorded: number
    note: string
  }
  trackedVisits: number | null
  handoffs: { offered: number; initiated: number; participated: number }
  firstParty: Awaited<ReturnType<typeof loadAcquisitionReport>> | null
  firstPartyNote: string
}

/**
 * The conversion and member-activation report. Advocacy counts
 * are this module's own aggregates (enrollments, recorded shares,
 * tracked visits, handoff stages). Conversions are NOT derived
 * from shares: they are the ACQ-01F first-party summary, computed
 * from trusted native events under the visitor's own consent —
 * a share with no consented conversion behind it converts no one
 * in this report. Per-person rows are never produced: no
 * leaderboard of private engagement exists to render.
 */
export async function loadAdvocacyReport(
  payload: Payload,
  scope: AdvocacyScope,
  input: { siteId: string; window: AdvocacyWindow },
): Promise<AdvocacyReport> {
  assertSiteInScope(scope, input.siteId)
  const siteWhere = { site: { equals: input.siteId } } as never
  const [enrollments, shares, handoffs, settings] = await Promise.all([
    payload.find({
      collection: 'social-advocacy-enrollments' as never,
      where: siteWhere,
      pagination: false,
      limit: 0,
      depth: 0,
      overrideAccess: true,
    }),
    payload.find({
      collection: 'social-advocacy-shares' as never,
      where: {
        and: [
          { site: { equals: input.siteId } },
          { recordedAt: { greater_than_equal: input.window.start } },
          { recordedAt: { less_than: input.window.end } },
        ],
      } as never,
      pagination: false,
      limit: 0,
      depth: 1,
      overrideAccess: true,
    }),
    payload.find({
      collection: 'social-advocacy-handoffs' as never,
      where: siteWhere,
      pagination: false,
      limit: 0,
      depth: 0,
      overrideAccess: true,
    }),
    settingsRow(payload, input.siteId),
  ])
  const enrollmentDocs = enrollments.docs as unknown as Array<Record<string, unknown>>
  const shareDocs = shares.docs as unknown as Array<Record<string, unknown>>
  const handoffDocs = handoffs.docs as unknown as Array<Record<string, unknown>>

  let trackedVisits: number | null = null
  const linkIds = [
    ...new Set([...shareDocs, ...handoffDocs].map((doc) => relId(doc.trackedLink)).filter(Boolean)),
  ]
  if (linkIds.length) {
    const links = await payload.find({
      collection: 'acquisition-links' as never,
      where: { id: { in: linkIds } } as never,
      pagination: false,
      limit: 0,
      depth: 0,
      overrideAccess: true,
    })
    trackedVisits = (links.docs as unknown as Array<Record<string, unknown>>).reduce(
      (sum, doc) => sum + (typeof doc.visitCount === 'number' ? doc.visitCount : 0),
      0,
    )
  }

  let firstParty: AdvocacyReport['firstParty'] = null
  let firstPartyNote = 'First-party conversion summary (ACQ-01F, trusted native events only).'
  try {
    firstParty = await loadAcquisitionReport(payload, input.siteId, input.window)
  } catch {
    firstParty = null
    firstPartyNote =
      'First-party conversion summary unavailable on this install (the analytics module is not registered); advocacy counts above stand on their own and no conversion is inferred from a share.'
  }

  return {
    siteId: input.siteId,
    window: input.window,
    settings: settingsFromRow(settings),
    advocates: {
      optedIn: enrollmentDocs.filter((doc) => doc.status === 'opted-in').length,
      optedOut: enrollmentDocs.filter((doc) => doc.status === 'opted-out').length,
    },
    shares: {
      recorded: shareDocs.length,
      note: 'Recorded shares prove an advocate took a share card. They are not proof of post delivery on any platform and are never counted as conversions.',
    },
    trackedVisits,
    handoffs: {
      offered: handoffDocs.length,
      initiated: handoffDocs.filter(
        (doc) => doc.status === 'initiated' || doc.status === 'participated',
      ).length,
      participated: handoffDocs.filter((doc) => doc.status === 'participated').length,
    },
    firstParty,
    firstPartyNote,
  }
}
