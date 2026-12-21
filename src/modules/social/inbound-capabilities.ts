import type { Payload } from 'payload'

import { credentialsForSocialAccount } from './provider-runtime'

// Local id normalization (kept out of ./tasks to avoid an import
// cycle: tasks.ts registers the inbound jobs that call this module).
const recordId = (value: unknown): string =>
  String((value as { id?: unknown } | null)?.id ?? value ?? '')

/**
 * SOI-02 — connection capability snapshot for inbound actions
 * (SOI-01 CONTRACTS §1, frozen).
 *
 * One snapshot per connection per action. Effective capability =
 * documented ∩ granted ∩ operator-permitted ∩ current provider
 * policy ∩ budget, re-evaluated at send/sync time — never only in
 * the UI, and unknown is never promoted to supported. Publishing
 * grants never imply inbound grants: a connection that can post has
 * NO inbound capability until an inbound grant is recorded on the
 * account.
 *
 * The documented layer is the SOI-01 CAPABILITY-MATRIX (dated
 * 2026-12-15; `D` = documented by the provider, `R` = additionally
 * gated on provider review/entitlement). It must be refreshed at
 * SOI-03 entry before any adapter tranche claims readiness; this
 * module records it as evidence, not as a promise.
 */

export const INBOUND_ACTIONS = [
  'read',
  'replyPublic',
  'replyPrivate',
  'moderate',
  'search',
  'readMetrics',
  'paidSpend',
] as const
export type InboundAction = (typeof INBOUND_ACTIONS)[number]

export type InboundCapabilityCell = {
  documented: boolean
  granted: boolean
  operatorPermitted: boolean
  /** Provider-policy / budget gate beyond documentation (e.g. X reads are cost events). */
  policyClear: boolean
  effective: boolean
  evidenceLevel: 'documented' | 'documented-review-gated' | 'undocumented'
  safeFailureReason: string | null
}

export type InboundCapabilitySnapshot = {
  accountId: string
  network: string
  evaluatedAt: string
  credentialHealth: string
  actions: Record<InboundAction, InboundCapabilityCell>
}

type DocumentedCell = { documented: boolean; reviewGated?: boolean; note?: string }

const D: DocumentedCell = { documented: true }
const DR: DocumentedCell = { documented: true, reviewGated: true }
const NO: DocumentedCell = { documented: false }

const allNo = (): Record<InboundAction, DocumentedCell> => ({
  read: NO,
  replyPublic: NO,
  replyPrivate: NO,
  moderate: NO,
  search: NO,
  readMetrics: NO,
  paidSpend: NO,
})

/**
 * Documented inbound surface per network (CAPABILITY-MATRIX,
 * 2026-12-15). `activitypub` is absent on purpose: federation inbound
 * runs on the ActivityPub runtime, not this registry. `manual` has
 * no provider surface at all.
 */
export const INBOUND_DOCUMENTED: Record<string, Record<InboundAction, DocumentedCell>> = {
  bluesky: {
    ...allNo(),
    read: D,
    replyPublic: D,
    moderate: D,
    search: { documented: true, note: 'Scoped search only; no exhaustive index promise.' },
    readMetrics: D,
  },
  mastodon: {
    ...allNo(),
    read: D,
    replyPublic: D,
    replyPrivate: { documented: true, note: 'Conversations API; direct-visibility posts.' },
    moderate: D,
    search: { documented: true, note: 'Instance-dependent; partial index.' },
    readMetrics: D,
  },
  youtube: {
    ...allNo(),
    read: { documented: true, note: 'Comments are the only inbound surface; polling under quota.' },
    replyPublic: D,
    moderate: D,
  },
  facebook: {
    ...allNo(),
    read: DR,
    replyPublic: DR,
    replyPrivate: { documented: true, reviewGated: true, note: 'Messenger, Page-scoped only.' },
    moderate: DR,
    readMetrics: D,
  },
  instagram: {
    ...allNo(),
    read: DR,
    replyPublic: DR,
    replyPrivate: {
      documented: true,
      reviewGated: true,
      note: 'Eligible business DMs; initiation and reply-window rules apply.',
    },
    moderate: DR,
    search: { documented: true, reviewGated: true, note: 'Permitted mentions only.' },
    readMetrics: D,
  },
  threads: {
    ...allNo(),
    // SOI-04 refresh (2026-12-18): the Threads API now documents
    // conversation retrieval, reply posting and reply hiding
    // under their own grants. Search stays unclaimed — keyword
    // search remains under investigation in the matrix.
    read: {
      documented: true,
      note: 'Conversation retrieval on the account’s own threads.',
    },
    replyPublic: D,
    moderate: {
      documented: true,
      note: 'Hide is documented; deleting another person’s reply is not.',
    },
  },
  linkedin: {
    ...allNo(),
    read: { documented: true, reviewGated: true, note: 'Community Management tier.' },
    replyPublic: DR,
    moderate: DR,
    readMetrics: D,
  },
  x: {
    ...allNo(),
    read: {
      documented: true,
      note: 'Every read is a pay-per-use cost event; no inbound work starts before a hard cap exists (OWNER-APPROVALS Q2).',
    },
    replyPublic: D,
    replyPrivate: D,
    search: D,
    readMetrics: D,
    paidSpend: D,
  },
  tiktok: {
    ...allNo(),
    // Business API / partner entitlement is separate from Content
    // Posting and unverified: inbound stays assisted-only (Q5).
  },
  pinterest: { ...allNo(), readMetrics: D },
  telegram: {
    ...allNo(),
    read: { documented: true, note: 'Bot contexts only; privacy mode and reply windows apply.' },
    replyPublic: D,
    replyPrivate: D,
    moderate: {
      documented: true,
      note: 'deleteMessage with bot admin rights in group chats; no per-message hide exists.',
    },
  },
  discord: {
    ...allNo(),
    read: {
      documented: true,
      note: 'Bot-visible channels only; message-content intent is restricted.',
    },
    replyPublic: D,
    replyPrivate: {
      documented: true,
      note: 'Bot DM channels only; never user tokens.',
    },
    moderate: D,
  },
  'google-business': {
    ...allNo(),
    read: {
      documented: true,
      note: 'Review list per verified location (My Business v4).',
    },
    replyPublic: {
      documented: true,
      reviewGated: true,
      note: 'Review replies on a verified location; a business cannot hide or delete a customer review.',
    },
  },
  whatsapp: {
    ...allNo(),
    // WhatsApp slice (adopted 2026-12-19): the owner's own
    // Cloud API connection — WABA + business verification are
    // the review gate (charter R17). Inbound is webhook-only;
    // the Cloud API documents no history read and no search.
    read: {
      documented: true,
      reviewGated: true,
      note: 'Cloud API webhooks on the owner’s own WABA; no message-history read exists.',
    },
    replyPrivate: {
      documented: true,
      reviewGated: true,
      note: 'Free-form inside the 24-hour service window opened by the customer’s last message.',
    },
    paidSpend: {
      documented: true,
      reviewGated: true,
      note: 'Approved-template sends (any time) and service replies past the monthly free tier are per-message charges on the owner’s own Meta account; the hard cap + §9 ledger gate them.',
    },
  },
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/**
 * Pure snapshot computation. `account` is the raw social-accounts
 * row; inbound grants and operator permissions are read from the
 * account's `capabilities` json under `inboundGrants` /
 * `inboundOperatorPermitted` — absent means NOT granted (publishing
 * state is never consulted).
 */
export function computeInboundCapabilitySnapshot(
  account: Record<string, unknown>,
  now = new Date(),
): InboundCapabilitySnapshot {
  const network = String(account.network ?? '')
  const capabilities = record(account.capabilities)
  const grants = record(capabilities.inboundGrants)
  const permitted = record(capabilities.inboundOperatorPermitted)
  const health = String(account.credentialHealth ?? 'not-configured')
  const healthOk = health === 'healthy' || health === 'expiring'
  const expired =
    typeof account.credentialExpiresAt === 'string' &&
    Date.parse(account.credentialExpiresAt) <= now.getTime()
  const budget = record(account.transportBudget)
  const hasBudgetCap = typeof budget.monthlyCapUsd === 'number' && budget.monthlyCapUsd > 0
  const documented = INBOUND_DOCUMENTED[network] ?? allNo()

  const actions = {} as Record<InboundAction, InboundCapabilityCell>
  for (const action of INBOUND_ACTIONS) {
    const cell = documented[action]
    const granted = grants[action] === true
    const operatorPermitted = permitted[action] !== false
    // Provider-policy ∩ budget: X reads/search/DM are cost events and
    // stay policy-blocked until a hard cap is recorded (Q2); WhatsApp
    // paid sends are cost events the same way, so `paidSpend` stays
    // policy-blocked until the owner records a cap (WhatsApp slice
    // pre-clear #5). Every other documented action is policy-clear
    // at this layer.
    const policyClear =
      network === 'x' && action !== 'paidSpend'
        ? hasBudgetCap
        : network === 'whatsapp' && action === 'paidSpend'
          ? hasBudgetCap
          : true
    const effective =
      cell.documented && granted && operatorPermitted && policyClear && healthOk && !expired
    const safeFailureReason = effective
      ? null
      : !cell.documented
        ? 'Not documented for this network; the action stays disabled.'
        : expired
          ? 'Credentials have expired; reconnect the account.'
          : !healthOk
            ? `Credential health is ${health}; reconnect or re-verify the account.`
            : !granted
              ? 'No inbound grant recorded for this action; a publishing connection is not an inbox grant.'
              : !operatorPermitted
                ? 'Disabled by the operator for this connection.'
                : !policyClear
                  ? network === 'whatsapp'
                    ? 'Blocked until a hard monthly budget cap is recorded for this account (WhatsApp paid sends are per-message cost events).'
                    : 'Blocked until a hard monthly budget cap is recorded for this account (X reads are cost events).'
                  : 'Unavailable.'
    actions[action] = {
      documented: cell.documented,
      granted,
      operatorPermitted,
      policyClear,
      effective,
      evidenceLevel: !cell.documented
        ? 'undocumented'
        : cell.reviewGated
          ? 'documented-review-gated'
          : 'documented',
      safeFailureReason,
    }
  }
  return {
    accountId: recordId(account),
    network,
    evaluatedAt: now.toISOString(),
    credentialHealth: health,
    actions,
  }
}

/**
 * Account verification (SOI-02 deliverable): re-evaluate the
 * snapshot against the live account row, prove the credential
 * envelope still resolves server-side (never returning it), and
 * record the outcome on the account's diagnostics — the same
 * non-secret diagnostics surface the accounts route already exposes.
 * Returns the snapshot; writes nothing else.
 */
export async function verifySocialAccountInbound(
  payload: Payload,
  accountId: string,
  now = new Date(),
): Promise<InboundCapabilitySnapshot> {
  const account = (await payload.findByID({
    collection: 'social-accounts',
    id: accountId,
    depth: 0,
    overrideAccess: true,
  })) as unknown as Record<string, unknown>
  if (!account) throw new Error('Social account not found.')
  const credentials = credentialsForSocialAccount(
    typeof account.connectionReference === 'string' ? account.connectionReference : null,
  )
  const credentialsResolved = Boolean(credentials && Object.keys(credentials).length)
  const snapshot = computeInboundCapabilitySnapshot(account, now)
  const diagnostics = {
    ...record(account.diagnostics),
    inboundVerification: {
      checkedAt: snapshot.evaluatedAt,
      credentialsResolved,
      credentialHealth: snapshot.credentialHealth,
      effectiveActions: INBOUND_ACTIONS.filter((action) => snapshot.actions[action].effective),
      blockedActions: Object.fromEntries(
        INBOUND_ACTIONS.filter((action) => !snapshot.actions[action].effective).map((action) => [
          action,
          snapshot.actions[action].safeFailureReason,
        ]),
      ),
    },
  }
  await payload.update({
    collection: 'social-accounts',
    id: accountId,
    data: { diagnostics },
    overrideAccess: true,
  })
  return snapshot
}
