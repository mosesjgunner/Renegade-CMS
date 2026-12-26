/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-05H — migration invitation sending.
 *
 * The invitation slice of the CSI-05 charter (§3 step 8, §5, gates
 * M10/M12): after a migration run imports members as invitation
 * candidates (CSI-05A writers — contacts only, never accounts), this
 * service is the ONLY path that can turn a candidate into an email.
 *
 * Hard rules, enforced here and not left to callers:
 * - Audience is subscribed-with-evidence ONLY. A candidate whose
 *   imported consent state is anything other than `subscribed` with
 *   recorded evidence is recorded as `blocked` with a reason and is
 *   counted in every tally — nobody is silently dropped.
 * - Suppression and consent are re-checked at SEND time, immediately
 *   before an email intent is enqueued. A suppression or opt-out
 *   recorded after approval still blocks the send.
 * - Invitation send approval is separate from import approval and
 *   from plan approval (charter §3 step 5): prepare → approve → send
 *   are three distinct operator actions.
 * - Sending rides the existing durable email outbox: the new
 *   `migration-invitation` purpose (operational class) is enqueued as
 *   an email-intent and dispatched through `dispatchEmailIntent`,
 *   which re-checks pauses and invalid-address suppressions before
 *   the provider call. No second scheduler, no inline sends.
 * - Invitations are NOT affiliate mechanics: no referral codes, no
 *   commissions, no inviter rewards. The token is a single-use,
 *   short-lived, revocable claim token; only its SHA-256 hash is
 *   stored on the invitation row.
 * - This service performs no live sends on its own: dispatch happens
 *   only when an operator invokes `sendMigrationInvitations`, and
 *   live email deliverability is unproven in this repo (see the pass
 *   file). Tests inject a harness adapter.
 */
import { createHash, randomBytes } from 'node:crypto'
import type { Payload } from 'payload'

import { audienceDigest, normalizeEmailAddress } from '../../audience/contracts'
import { executeDbQuery } from '../../community/db-query'
import { loadConfig } from '../../core/config'
import type { EmailDeliveryAdapter } from '../../email/delivery'
import { dispatchEmailIntent, enqueueEmailIntent } from '../../email/outbox'
import { MigrationInputError } from './parse'
import { getProject } from './store'

type Doc = Record<string, any>

export const MIGRATION_INVITATION_PURPOSE = 'migration-invitation' as const
/** Claim tokens live 7 days; the email intent expires with the token. */
export const MIGRATION_INVITATION_TOKEN_TTL_MS = 7 * 24 * 60 * 60_000

export type InvitationBlockReason =
  | 'consent-unknown'
  | 'consent-unsubscribed'
  | 'consent-evidence-missing'
  | 'contact-blocked'
  | 'contact-archived'
  | 'suppressed'
  | 'subscriber-unsubscribed'
  | 'subscriber-suppressed'

export type InvitationClassification = { eligible: boolean; reason: InvitationBlockReason | null }

/**
 * The one eligibility rule, shared by prepare-time classification and
 * the send-time re-check so the two can never drift apart. Inputs are
 * the CURRENT records at the moment of the check.
 */
export function classifyInvitationCandidate(input: {
  consentState: string
  consentEvidence: string
  contactStatus: string
  suppressionReason: string | null
  subscriberStatus: string | null
  subscriberGlobalUnsubscribed: boolean
}): InvitationClassification {
  if (input.contactStatus === 'blocked') return { eligible: false, reason: 'contact-blocked' }
  if (input.contactStatus === 'archived') return { eligible: false, reason: 'contact-archived' }
  if (input.suppressionReason) return { eligible: false, reason: 'suppressed' }
  if (input.subscriberGlobalUnsubscribed || input.subscriberStatus === 'unsubscribed')
    return { eligible: false, reason: 'subscriber-unsubscribed' }
  if (input.subscriberStatus === 'suppressed')
    return { eligible: false, reason: 'subscriber-suppressed' }
  if (input.consentState === 'unsubscribed')
    return { eligible: false, reason: 'consent-unsubscribed' }
  if (input.consentState !== 'subscribed') return { eligible: false, reason: 'consent-unknown' }
  if (!input.consentEvidence || input.consentEvidence === 'none')
    return { eligible: false, reason: 'consent-evidence-missing' }
  return { eligible: true, reason: null }
}

function invitationEvent(type: string, detail?: Record<string, unknown>) {
  return { type, at: new Date().toISOString(), ...(detail ? { detail } : {}) }
}

const relId = (value: unknown): string | null =>
  value && typeof value === 'object'
    ? String((value as Doc).id ?? '') || null
    : value
      ? String(value)
      : null

async function currentGateState(
  payload: Payload,
  siteId: string,
  contact: Doc,
): Promise<Parameters<typeof classifyInvitationCandidate>[0]> {
  const emailHash = String(contact.emailHash ?? '')
  const profile = (contact.profile ?? {}) as Doc
  const migration = (profile.migration ?? {}) as Doc
  const suppressions = await payload.find({
    collection: 'suppressions',
    where: { emailHash: { equals: emailHash } },
    limit: 25,
    depth: 0,
    overrideAccess: true,
  })
  const suppression = (suppressions.docs as Doc[]).find((row) => {
    if (row.global) return true
    return relId(row.site) === siteId
  })
  let subscriber: Doc | null = null
  if (emailHash) {
    const subscribers = await payload.find({
      collection: 'subscribers',
      where: {
        and: [{ site: { equals: siteId } }, { emailHash: { equals: emailHash } }],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    subscriber = (subscribers.docs[0] as Doc) ?? null
  }
  return {
    consentState: typeof migration.consentState === 'string' ? migration.consentState : 'unknown',
    consentEvidence:
      typeof migration.consentEvidence === 'string' ? migration.consentEvidence : 'none',
    contactStatus: String(contact.status ?? 'lead'),
    suppressionReason: suppression ? String(suppression.reason) : null,
    subscriberStatus: subscriber ? String(subscriber.status) : null,
    subscriberGlobalUnsubscribed: Boolean(subscriber?.globalUnsubscribedAt),
  }
}

async function requireProject(payload: Payload, siteId: string, projectId: string) {
  const project = await getProject(payload, projectId)
  if (!project) throw new MigrationInputError(`Migration project ${projectId} does not exist.`)
  if (project.siteId !== siteId)
    throw new MigrationInputError('Migration project does not belong to this site.')
  return project
}

export type PrepareInvitationsResult = {
  projectId: string
  candidates: number
  eligible: number
  blocked: number
  alreadyRecorded: number
  blockedByReason: Record<string, number>
}

/**
 * Build (or refresh) the durable per-recipient invitation records for
 * a migration project from the contacts its runs imported as
 * invitation candidates. Every candidate gets a row: eligible rows
 * land as `candidate`, ineligible rows as `blocked` with the reason —
 * the returned tally always accounts for every candidate.
 */
export async function prepareMigrationInvitations(
  payload: Payload,
  input: { siteId: string; projectId: string },
): Promise<PrepareInvitationsResult> {
  const project = await requireProject(payload, input.siteId, input.projectId)
  const rows = await executeDbQuery<{
    id: string
    email: string
    email_hash: string
    status: string
    profile: Doc
  }>(
    payload,
    `SELECT id, email, email_hash, status, profile FROM contacts
     WHERE site_id = $1
       AND profile->'migration'->>'invitationCandidate' = 'true'
       AND profile->'migration'->>'sourceInstance' = $2
     ORDER BY email_hash ASC`,
    [input.siteId, project.sourceInstance],
  )
  const result: PrepareInvitationsResult = {
    projectId: input.projectId,
    candidates: rows.length,
    eligible: 0,
    blocked: 0,
    alreadyRecorded: 0,
    blockedByReason: {},
  }
  for (const row of rows) {
    const contact = {
      id: row.id,
      email: row.email,
      emailHash: row.email_hash,
      status: row.status,
      profile: row.profile ?? {},
    } as Doc
    const existing = await payload.find({
      collection: 'migration-invitations',
      where: {
        and: [
          { site: { equals: input.siteId } },
          { migrationProjectId: { equals: input.projectId } },
          { emailHash: { equals: String(row.email_hash) } },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const gate = await currentGateState(payload, input.siteId, contact)
    const classification = classifyInvitationCandidate(gate)
    const tally = () => {
      if (classification.eligible) result.eligible += 1
      else {
        result.blocked += 1
        const reason = classification.reason ?? 'consent-unknown'
        result.blockedByReason[reason] = (result.blockedByReason[reason] ?? 0) + 1
      }
    }
    if (existing.docs[0]) {
      const doc = existing.docs[0] as Doc
      // Rows already past preparation (approved/queued/sent/…) are
      // never rewritten by a re-prepare; they are counted, not dropped.
      if (!['candidate', 'blocked'].includes(String(doc.status))) {
        result.alreadyRecorded += 1
        continue
      }
      await payload.update({
        collection: 'migration-invitations',
        id: doc.id,
        data: {
          status: classification.eligible ? 'candidate' : 'blocked',
          blockReason: classification.reason,
          consentBasis: 'migration-transition-notice',
          consentEvidence: gate.consentEvidence,
          events: [
            ...(Array.isArray(doc.events) ? doc.events : []),
            invitationEvent('rechecked', { eligible: classification.eligible }),
          ],
        },
        overrideAccess: true,
      })
      tally()
      continue
    }
    await payload.create({
      collection: 'migration-invitations',
      data: {
        site: input.siteId,
        migrationProjectId: input.projectId,
        contact: String(row.id),
        email: String(row.email),
        emailHash: String(row.email_hash),
        status: classification.eligible ? 'candidate' : 'blocked',
        blockReason: classification.reason,
        consentBasis: 'migration-transition-notice',
        consentEvidence: gate.consentEvidence,
        events: [invitationEvent('prepared', { eligible: classification.eligible })],
      },
      overrideAccess: true,
    })
    tally()
  }
  return result
}

/**
 * The separate invitation send approval (charter §3 step 5). Only
 * `candidate` rows can be approved; blocked rows stay blocked.
 */
export async function approveMigrationInvitations(
  payload: Payload,
  input: { siteId: string; projectId: string; actorId: string },
): Promise<{ approved: number; skippedNotCandidate: number }> {
  await requireProject(payload, input.siteId, input.projectId)
  const found = await payload.find({
    collection: 'migration-invitations',
    where: {
      and: [
        { site: { equals: input.siteId } },
        { migrationProjectId: { equals: input.projectId } },
      ],
    },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  let approved = 0
  let skippedNotCandidate = 0
  for (const doc of found.docs as Doc[]) {
    if (String(doc.status) !== 'candidate') {
      skippedNotCandidate += 1
      continue
    }
    await payload.update({
      collection: 'migration-invitations',
      id: doc.id,
      data: {
        status: 'approved',
        approvedBy: input.actorId,
        approvedAt: new Date().toISOString(),
        events: [
          ...(Array.isArray(doc.events) ? doc.events : []),
          invitationEvent('approved', { actorId: input.actorId }),
        ],
      },
      overrideAccess: true,
    })
    approved += 1
  }
  return { approved, skippedNotCandidate }
}

/** Revoking stops a pending invitation immediately; its token (if one
 * was minted) stops being honored because send and claim both key off
 * the row status. Sent invitations cannot be unsent — revoke is a
 * no-op for them and says so. */
export async function revokeMigrationInvitation(
  payload: Payload,
  input: { siteId: string; invitationId: string },
): Promise<{ revoked: boolean; status: string }> {
  const doc = (await payload
    .findByID({
      collection: 'migration-invitations',
      id: input.invitationId,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)) as Doc | null
  if (!doc || relId(doc.site) !== input.siteId)
    throw new MigrationInputError('Invitation not found for this site.')
  if (['sent', 'revoked'].includes(String(doc.status)))
    return { revoked: false, status: String(doc.status) }
  await payload.update({
    collection: 'migration-invitations',
    id: doc.id,
    data: {
      status: 'revoked',
      events: [...(Array.isArray(doc.events) ? doc.events : []), invitationEvent('revoked')],
    },
    overrideAccess: true,
  })
  return { revoked: true, status: 'revoked' }
}

/**
 * Record an opt-out through the canonical suppression ledger (reason
 * `unsubscribe`, source `migration-invitation`) and immediately mark
 * every unsent invitation for that address on the site as
 * `suppressed`. The send-time re-check would catch it anyway; marking
 * eagerly keeps operator tallies honest between sends.
 */
export async function recordMigrationInvitationOptOut(
  payload: Payload,
  input: { siteId: string; email: string },
): Promise<{ suppressedInvitations: number }> {
  const emailHash = audienceDigest(normalizeEmailAddress(input.email))
  const existing = await payload.find({
    collection: 'suppressions',
    where: {
      and: [
        { site: { equals: input.siteId } },
        { emailHash: { equals: emailHash } },
        { reason: { equals: 'unsubscribe' } },
      ],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (!existing.docs[0]) {
    await payload.create({
      collection: 'suppressions',
      data: {
        site: input.siteId,
        emailHash,
        reason: 'unsubscribe',
        occurredAt: new Date().toISOString(),
        global: false,
        scope: 'site',
        source: 'migration-invitation',
      },
      overrideAccess: true,
    })
  }
  const pending = await payload.find({
    collection: 'migration-invitations',
    where: {
      and: [
        { site: { equals: input.siteId } },
        { emailHash: { equals: emailHash } },
        { status: { in: ['candidate', 'approved', 'queued'] } },
      ],
    },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  for (const doc of pending.docs as Doc[]) {
    await payload.update({
      collection: 'migration-invitations',
      id: doc.id,
      data: {
        status: 'suppressed',
        blockReason: 'suppressed',
        events: [
          ...(Array.isArray(doc.events) ? doc.events : []),
          invitationEvent('opt-out-recorded'),
        ],
      },
      overrideAccess: true,
    })
  }
  return { suppressedInvitations: pending.docs.length }
}

export type SendInvitationsResult = {
  projectId: string
  considered: number
  sent: number
  suppressedAtSend: number
  held: number
  failed: number
  suppressedByReason: Record<string, number>
}

/**
 * Send the approved invitations for a project. Every row is re-gated
 * against the CURRENT contact consent, suppression ledger and
 * subscriber state immediately before its intent is enqueued; a row
 * that fails the re-check is marked `suppressed` with the reason and
 * counted — it is never sent and never silently skipped.
 */
export async function sendMigrationInvitations(
  payload: Payload,
  input: {
    siteId: string
    projectId: string
    origin: string
    adapterOverride?: EmailDeliveryAdapter
  },
): Promise<SendInvitationsResult> {
  await requireProject(payload, input.siteId, input.projectId)
  const found = await payload.find({
    collection: 'migration-invitations',
    where: {
      and: [
        { site: { equals: input.siteId } },
        { migrationProjectId: { equals: input.projectId } },
        { status: { equals: 'approved' } },
      ],
    },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  const result: SendInvitationsResult = {
    projectId: input.projectId,
    considered: found.docs.length,
    sent: 0,
    suppressedAtSend: 0,
    held: 0,
    failed: 0,
    suppressedByReason: {},
  }
  const config = loadConfig()
  for (const doc of found.docs as Doc[]) {
    const contact = (await payload
      .findByID({
        collection: 'contacts',
        id: String(relId(doc.contact)),
        depth: 0,
        overrideAccess: true,
      })
      .catch(() => null)) as Doc | null
    const gate = contact ? await currentGateState(payload, input.siteId, contact) : null
    const classification = gate
      ? classifyInvitationCandidate(gate)
      : ({ eligible: false, reason: 'contact-blocked' } as InvitationClassification)
    if (!classification.eligible) {
      const reason = classification.reason ?? 'consent-unknown'
      await payload.update({
        collection: 'migration-invitations',
        id: doc.id,
        data: {
          status: 'suppressed',
          blockReason: reason,
          events: [
            ...(Array.isArray(doc.events) ? doc.events : []),
            invitationEvent('suppressed-at-send', { reason }),
          ],
        },
        overrideAccess: true,
      })
      result.suppressedAtSend += 1
      result.suppressedByReason[reason] = (result.suppressedByReason[reason] ?? 0) + 1
      continue
    }
    const token = randomBytes(32).toString('base64url')
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const expiresAt = new Date(Date.now() + MIGRATION_INVITATION_TOKEN_TTL_MS)
    const claimUrl = `${input.origin.replace(/\/$/, '')}/migration/claim?token=${token}`
    const intent = await enqueueEmailIntent(payload, {
      purpose: MIGRATION_INVITATION_PURPOSE,
      recipientEmail: String(doc.email),
      subject: 'Your community has a new home — claim your invitation',
      payload: {
        text: [
          'Your community is moving to a new home, and your invitation is ready.',
          '',
          `Claim it here (single-use, expires ${expiresAt.toISOString()}):`,
          claimUrl,
          '',
          'You are receiving this one-time transition notice because your',
          'membership was imported with your consent on record. If you do',
          'not want to move, do nothing — no account is created for you.',
        ].join('\n'),
      },
      idempotencyKey: `migration-invitation:${String(doc.id)}`,
      expiresAt,
      siteId: input.siteId,
    })
    await payload.update({
      collection: 'migration-invitations',
      id: doc.id,
      data: {
        status: 'queued',
        tokenHash,
        tokenExpiresAt: expiresAt.toISOString(),
        emailIntent: String(intent.id),
        events: [
          ...(Array.isArray(doc.events) ? doc.events : []),
          invitationEvent('queued', { intentId: String(intent.id) }),
        ],
      },
      overrideAccess: true,
    })
    const outcome = await dispatchEmailIntent(
      payload,
      String(intent.id),
      config,
      input.adapterOverride,
    )
    const fresh = (await payload.findByID({
      collection: 'migration-invitations',
      id: doc.id,
      depth: 0,
      overrideAccess: true,
    })) as Doc
    const events = [
      ...(Array.isArray(fresh.events) ? fresh.events : []),
      invitationEvent('dispatch-outcome', { outcome }),
    ]
    if (outcome === 'accepted') {
      await payload.update({
        collection: 'migration-invitations',
        id: doc.id,
        data: { status: 'sent', sentAt: new Date().toISOString(), events },
        overrideAccess: true,
      })
      result.sent += 1
    } else if (outcome === 'held' || outcome === 'retry-scheduled' || outcome === 'unknown') {
      // The outbox owns recovery from here (pause lift / retry /
      // reconcile). The invitation stays queued — never resent blindly.
      await payload.update({
        collection: 'migration-invitations',
        id: doc.id,
        data: { status: 'queued', events },
        overrideAccess: true,
      })
      if (outcome === 'held') result.held += 1
    } else if (outcome === 'expired') {
      await payload.update({
        collection: 'migration-invitations',
        id: doc.id,
        data: { status: 'expired', events },
        overrideAccess: true,
      })
      result.failed += 1
    } else {
      await payload.update({
        collection: 'migration-invitations',
        id: doc.id,
        data: { status: 'failed', events },
        overrideAccess: true,
      })
      result.failed += 1
    }
  }
  return result
}

/** Counts-only summary: every recorded recipient is accounted for. */
export async function summarizeMigrationInvitations(
  payload: Payload,
  input: { siteId: string; projectId: string },
): Promise<{
  projectId: string
  total: number
  byStatus: Record<string, number>
  blockedByReason: Record<string, number>
}> {
  const found = await payload.find({
    collection: 'migration-invitations',
    where: {
      and: [
        { site: { equals: input.siteId } },
        { migrationProjectId: { equals: input.projectId } },
      ],
    },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  const byStatus: Record<string, number> = {}
  const blockedByReason: Record<string, number> = {}
  for (const doc of found.docs as Doc[]) {
    const status = String(doc.status)
    byStatus[status] = (byStatus[status] ?? 0) + 1
    if ((status === 'blocked' || status === 'suppressed') && doc.blockReason) {
      const reason = String(doc.blockReason)
      blockedByReason[reason] = (blockedByReason[reason] ?? 0) + 1
    }
  }
  return { projectId: input.projectId, total: found.docs.length, byStatus, blockedByReason }
}
