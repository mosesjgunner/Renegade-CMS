/**
 * SOI-12 — integrated productization and release
 * (charter §8 SOI-12; gates A39–A44).
 *
 * This module is the release layer over the Social Operations
 * stack SOI-01–10 (+ the WhatsApp slice) already built. It adds
 * no second scheduler, inbox, analytics or sharing engine. What
 * is new:
 *
 * - one per-site release settings row (`social-release-settings`):
 *   demo fixture mode, the incident kill switch, onboarding
 *   completion, and the administrator defaults the charter names
 *   (account schedule = inbound poll interval, envelope
 *   retention, default listening alert cap). Budgets stay where
 *   they already live — per-account `transportBudget` and the
 *   analytics X-read cap — and are surfaced, never duplicated.
 * - the workspace overview the single Social Command Center
 *   opens on: accounts with their live capability verdicts,
 *   unresolved inbox count, unknown (unreconciled) action
 *   count, next scheduled posts, held items and operations
 *   state — strictly per-site, demo-flagged when the site is a
 *   demo site, so demo figures are never mixed into a live
 *   site's numbers.
 * - the onboarding wizard model: the eight things an owner must
 *   understand before connecting an account (connection,
 *   per-action capabilities, scopes, cost, privacy, diagnostics,
 *   provider app review, disconnect), in plain words.
 * - the supported network/action capability matrix, derived
 *   from the coded declarations (NETWORK_REFERENCE +
 *   INBOUND_DOCUMENTED), stated in the charter §14 vocabulary.
 *   NOTHING is `live verified`: no live provider proof exists
 *   for any network in this environment (gate A43 is blocked on
 *   owner-supplied accounts), so the strongest state any coded
 *   operation earns here is `implemented/harness`.
 * - the incident kill switch: engaging it holds every pending
 *   queue item for the site through the SOI-06 pause machinery
 *   (held, never rerouted) and records the act on the settings
 *   row. Releasing it never auto-resumes held work.
 *
 * Settled defaults carried through: DM content never appears in
 * previews/search/analytics/exports (the overview carries counts
 * only, never message bodies); a missing metric is unavailable,
 * never zero (counts here are exact row counts of first-party
 * records, not provider metrics); X reads/posts cost only under
 * an owner-set hard cap; WhatsApp is owner-BYO, reply-first,
 * utility/auth templates only; verified connections post live
 * with real receipts and manual handoff is the labeled fallback;
 * AI assistance drafts only, never sends.
 *
 * Tier limits: there is deliberately no plan/tier field or gate
 * anywhere in this module. Whether the $8 taste / $14
 * whole-thing plan limits are enforced inside the product is an
 * open owner decision, recorded in the SOI-12 release report;
 * the shipped software stays ungated exactly as prior passes
 * built it.
 */
import type { Payload } from 'payload'

import { INBOUND_ACTIONS, INBOUND_DOCUMENTED } from './inbound-capabilities'
import { computeInboundCapabilitySnapshot } from './inbound-capabilities'
import { NETWORK_REFERENCE } from './network-reference'
import { pauseSocialQueueScope } from './publishing'

export class ReleaseError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'ReleaseError'
  }
}

export type ReleaseScope = {
  actorId: string
  isGlobalOwner: boolean
  authorizedSiteIds: string[]
}

const relId = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : String((value as { id?: unknown } | null | undefined)?.id ?? '')

function assertSiteInScope(scope: ReleaseScope, siteId: string): void {
  if (!scope.isGlobalOwner && !scope.authorizedSiteIds.includes(siteId)) {
    throw new ReleaseError(
      'RELEASE_SITE_FORBIDDEN',
      'You do not have operator access to this site.',
    )
  }
}

/* ------------------------------------------------------------------ */
/* Release settings (pure shape + validation)                          */
/* ------------------------------------------------------------------ */

export const RELEASE_DEFAULTS = {
  inboundPollIntervalMinutes: 5,
  inboundEnvelopeRetentionDays: 30,
  defaultAlertDailyCap: 5,
} as const

export type ReleaseSettingsView = {
  siteId: string
  demoModeEnabled: boolean
  operationsPaused: boolean
  operationsPausedAt: string | null
  onboardingCompletedAt: string | null
  inboundPollIntervalMinutes: number
  inboundEnvelopeRetentionDays: number
  defaultAlertDailyCap: number
}

const asPositiveInt = (value: unknown, fallback: number, min: number, max: number): number => {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** An absent settings row reads as the shipped defaults: live (not demo), operations running, wizard not completed. */
export const settingsFromRow = (
  row: Record<string, unknown> | null | undefined,
  siteId: string,
): ReleaseSettingsView => ({
  siteId,
  demoModeEnabled: Boolean(row?.demoModeEnabled),
  operationsPaused: Boolean(row?.operationsPaused),
  operationsPausedAt: typeof row?.operationsPausedAt === 'string' ? row.operationsPausedAt : null,
  onboardingCompletedAt:
    typeof row?.onboardingCompletedAt === 'string' ? row.onboardingCompletedAt : null,
  inboundPollIntervalMinutes: asPositiveInt(
    row?.inboundPollIntervalMinutes,
    RELEASE_DEFAULTS.inboundPollIntervalMinutes,
    1,
    1440,
  ),
  inboundEnvelopeRetentionDays: asPositiveInt(
    row?.inboundEnvelopeRetentionDays,
    RELEASE_DEFAULTS.inboundEnvelopeRetentionDays,
    1,
    3650,
  ),
  defaultAlertDailyCap: asPositiveInt(
    row?.defaultAlertDailyCap,
    RELEASE_DEFAULTS.defaultAlertDailyCap,
    0,
    1000,
  ),
})

export type ReleaseSettingsPatch = Partial<{
  demoModeEnabled: boolean
  inboundPollIntervalMinutes: number
  inboundEnvelopeRetentionDays: number
  defaultAlertDailyCap: number
}>

/**
 * Validate an administrator settings patch. Bounds are the
 * product's own safety rails: a poll interval under a minute
 * would hammer providers, retention under a day defeats the
 * inbox, and an alert cap is a count, not a budget.
 */
export function validateReleaseSettingsPatch(input: unknown): ReleaseSettingsPatch {
  const body = (input ?? {}) as Record<string, unknown>
  const patch: ReleaseSettingsPatch = {}
  if (body.demoModeEnabled !== undefined) {
    if (typeof body.demoModeEnabled !== 'boolean')
      throw new ReleaseError('RELEASE_SETTINGS_INVALID', 'demoModeEnabled must be a boolean.')
    patch.demoModeEnabled = body.demoModeEnabled
  }
  const numeric: Array<[keyof ReleaseSettingsPatch, number, number]> = [
    ['inboundPollIntervalMinutes', 1, 1440],
    ['inboundEnvelopeRetentionDays', 1, 3650],
    ['defaultAlertDailyCap', 0, 1000],
  ]
  for (const [key, min, max] of numeric) {
    if (body[key] === undefined) continue
    const n = Number(body[key])
    if (!Number.isFinite(n) || n < min || n > max)
      throw new ReleaseError(
        'RELEASE_SETTINGS_INVALID',
        `${key} must be a number between ${min} and ${max}.`,
      )
    ;(patch as Record<string, unknown>)[key] = Math.round(n)
  }
  return patch
}

/* ------------------------------------------------------------------ */
/* Release settings (store)                                            */
/* ------------------------------------------------------------------ */

async function findSettingsRow(
  payload: Payload,
  siteId: string,
): Promise<Record<string, any> | null> {
  const found: any = await payload.find({
    collection: 'social-release-settings' as never,
    where: { site: { equals: siteId } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  return ((found as any).docs?.[0] as Record<string, any>) ?? null
}

export async function getReleaseSettings(
  payload: Payload,
  scope: ReleaseScope,
  siteId: string,
): Promise<ReleaseSettingsView> {
  assertSiteInScope(scope, siteId)
  return settingsFromRow(await findSettingsRow(payload, siteId), siteId)
}

/**
 * Unscoped row reader for the runtime wirings that consume the
 * administrator defaults (inbound poll interval, envelope
 * retention, listening alert-cap default). Callers are internal
 * services that have already established their own scope; the
 * operator-facing reads/writes above stay scope-asserted.
 */
export async function readReleaseSettingsRow(
  payload: Payload,
  siteId: string,
): Promise<Record<string, any> | null> {
  return findSettingsRow(payload, siteId)
}

async function upsertSettings(
  payload: Payload,
  siteId: string,
  data: Record<string, unknown>,
): Promise<ReleaseSettingsView> {
  const existing = await findSettingsRow(payload, siteId)
  const row: any = existing
    ? await payload.update({
        collection: 'social-release-settings' as never,
        id: String(existing.id),
        data: data as never,
        overrideAccess: true,
      } as never)
    : await payload.create({
        collection: 'social-release-settings' as never,
        data: { site: siteId, ...data } as never,
        overrideAccess: true,
      } as never)
  return settingsFromRow(row as Record<string, unknown>, siteId)
}

export async function updateReleaseSettings(
  payload: Payload,
  scope: ReleaseScope,
  siteId: string,
  patch: ReleaseSettingsPatch,
): Promise<ReleaseSettingsView> {
  assertSiteInScope(scope, siteId)
  return upsertSettings(payload, siteId, { ...patch })
}

export async function completeReleaseOnboarding(
  payload: Payload,
  scope: ReleaseScope,
  siteId: string,
  now = new Date(),
): Promise<ReleaseSettingsView> {
  assertSiteInScope(scope, siteId)
  return upsertSettings(payload, siteId, { onboardingCompletedAt: now.toISOString() })
}

/* ------------------------------------------------------------------ */
/* Incident kill switch (A42)                                          */
/* ------------------------------------------------------------------ */

/**
 * Engage the kill switch: hold every pending (scheduled/queued)
 * queue item for the site through the SOI-06 pause machinery —
 * held in place, never rerouted — and record the act. Sending
 * stops because the executor skips paused items even when a
 * previously queued dispatch job fires late.
 */
export async function engageOperationsKillSwitch(
  payload: Payload,
  scope: ReleaseScope,
  siteId: string,
  now = new Date(),
): Promise<{ settings: ReleaseSettingsView; heldItems: number }> {
  assertSiteInScope(scope, siteId)
  const { paused } = await pauseSocialQueueScope(payload, { siteId, kind: 'site' })
  const settings = await upsertSettings(payload, siteId, {
    operationsPaused: true,
    operationsPausedAt: now.toISOString(),
  })
  return { settings, heldItems: paused }
}

/**
 * Release the kill switch. Held items STAY paused: resuming is a
 * deliberate operator act per scope (SOI-06 resume), never a
 * side effect of clearing an incident flag.
 */
export async function releaseOperationsKillSwitch(
  payload: Payload,
  scope: ReleaseScope,
  siteId: string,
): Promise<{ settings: ReleaseSettingsView; stillHeldItems: number }> {
  assertSiteInScope(scope, siteId)
  const settings = await upsertSettings(payload, siteId, { operationsPaused: false })
  const accountsFound: any = await payload.find({
    collection: 'social-accounts' as never,
    where: { site: { equals: siteId } },
    limit: 500,
    depth: 0,
    overrideAccess: true,
  } as never)
  const accountIds = ((accountsFound as any).docs as any[]).map((account) => String(account.id))
  if (!accountIds.length) return { settings, stillHeldItems: 0 }
  const held: any = await payload.find({
    collection: 'social-queue-items' as never,
    where: {
      and: [{ account: { in: accountIds } }, { status: { equals: 'paused' } }],
    },
    limit: 0,
    depth: 0,
    overrideAccess: true,
  } as never)
  return { settings, stillHeldItems: Number((held as any).totalDocs ?? 0) }
}

/* ------------------------------------------------------------------ */
/* Onboarding wizard model                                             */
/* ------------------------------------------------------------------ */

export type OnboardingStep = {
  id: string
  title: string
  body: string
}

/**
 * The eight things the wizard explains before an owner connects
 * an account (charter §8 SOI-12). Plain words first; the
 * per-account capability verdicts the wizard shows beside these
 * steps come from the live capability snapshot, not from this
 * copy — copy explains, the snapshot decides.
 */
export const ONBOARDING_STEPS: readonly OnboardingStep[] = [
  {
    id: 'connect',
    title: 'Connecting an account',
    body: 'You connect each social account yourself, on the provider’s own sign-in page. Renegade never sees or stores your password — the provider hands back a token that names exactly what you allowed, and you can revoke it at the provider at any time.',
  },
  {
    id: 'capabilities',
    title: 'What each connection can actually do',
    body: 'A connection is not one permission. Publishing, reading replies, answering messages and seeing metrics are separate abilities, and a connection that can post may not be allowed to read your inbox. The workspace shows, per account and per action, what is really in effect — anything not in effect stays disabled with the reason printed.',
  },
  {
    id: 'scopes',
    title: 'Scopes: publishing is not inbox permission',
    body: 'Providers grant scopes (named permissions). Inbox and messaging scopes are separate grants from publishing scopes and often need their own approval. Nothing here treats a publishing connection as permission to read or answer messages.',
  },
  {
    id: 'cost',
    title: 'What it can cost',
    body: 'Most networks are free to read and post within their limits. A few are not: X reads are pay-per-use, and WhatsApp paid sends are per-message charges on your own provider account. Those stay off until you record a hard monthly cap — no cap, no spend. Every metered action is estimated and recorded before it runs.',
  },
  {
    id: 'privacy',
    title: 'Your data and other people’s messages',
    body: 'Private messages live only in the inbox, for the staff you authorize, on the sites you authorize. Message bodies never appear in previews, search, analytics or exports. AI help is drafts only — it never sends — and private messages are not sent to an outside model unless you configure that yourself.',
  },
  {
    id: 'diagnostics',
    title: 'When something looks wrong',
    body: 'Every account shows its credential health, last sync and the exact reason an action is unavailable. A send whose outcome the provider never confirmed is recorded as unknown — never as delivered — and is reconciled or reviewed by a person, never blindly resent.',
  },
  {
    id: 'app-review',
    title: 'Provider app review',
    body: 'Some networks (Meta above all) require the connected app to pass the provider’s own review before inbox, messaging or marketing features work live. Until that review is granted for your app, those actions stay held with the reason shown — the software is ready, the provider’s gate is theirs.',
  },
  {
    id: 'disconnect',
    title: 'Disconnecting',
    body: 'Disconnecting an account stops new sends and syncs immediately; pending work is held, never rerouted to another account. You choose whether the account’s stored inbox history is purged — the disconnect flow offers the purge, and the retention settings control how long records live otherwise.',
  },
] as const

/* ------------------------------------------------------------------ */
/* Capability matrix (charter §14 vocabulary)                          */
/* ------------------------------------------------------------------ */

export type CapabilityState =
  | 'not implemented'
  | 'implemented/harness'
  | 'live verified'
  | 'assisted'
  | 'blocked'
  | 'not applicable'

export type CapabilityMatrixRow = {
  network: string
  displayName: string
  accountType: string
  publish: CapabilityState
  inbound: CapabilityState
  /** No live provider proof exists in this environment; always null in this release. */
  liveTestedDate: string | null
  limitations: string
}

const ACCOUNT_TYPES: Record<string, string> = {
  bluesky: 'AT Protocol account (app password / OAuth)',
  mastodon: 'Account on any Mastodon instance',
  x: 'X account; reads are pay-per-use under an owner cap',
  threads: 'Threads account via Meta app review',
  facebook: 'Facebook Page (not a personal profile)',
  instagram: 'Instagram professional account via Meta app review',
  linkedin: 'LinkedIn organization (Community Management tier)',
  youtube: 'YouTube channel (Data API quota)',
  tiktok: 'TikTok account; Business API entitlement separate',
  pinterest: 'Pinterest business account',
  telegram: 'Telegram bot (Bot API token)',
  discord: 'Discord bot in permitted servers/channels',
  'google-business': 'Verified Google Business Profile location',
  whatsapp: 'WhatsApp Business (owner’s own WABA + phone number)',
  activitypub: 'Federated actor on this install',
  manual: 'No provider account — operator posts by hand',
}

/**
 * The supported network/action matrix, derived from the coded
 * declarations so it cannot drift from the runtime: publish
 * posture from NETWORK_REFERENCE (pinned against the adapter
 * registry by the ACQ-01G test), inbound documentation from
 * INBOUND_DOCUMENTED. A coded, harness-proven operation is
 * `implemented/harness`; a network whose only delivery is a
 * person posting by hand is `assisted`. Nothing is
 * `live verified` and `liveTestedDate` is null for every row —
 * gate A43 (owner-supplied live smoke) is blocked, and this
 * matrix refuses to dress harness evidence up as live proof.
 */
export function buildCapabilityMatrix(): CapabilityMatrixRow[] {
  const rows: CapabilityMatrixRow[] = NETWORK_REFERENCE.map((entry) => {
    const publish: CapabilityState =
      entry.delivery === 'live' || entry.delivery === 'connection-gated'
        ? 'implemented/harness'
        : entry.delivery === 'manual-handoff'
          ? 'assisted'
          : 'not implemented'
    const documented = INBOUND_DOCUMENTED[entry.network]
    const inbound: CapabilityState = !documented
      ? 'not applicable'
      : INBOUND_ACTIONS.some((action) => documented[action]?.documented)
        ? 'implemented/harness'
        : 'not implemented'
    const notes = new Set<string>()
    if (entry.note) notes.add(entry.note)
    if (documented)
      for (const action of INBOUND_ACTIONS) {
        const note = documented[action]?.note
        if (note) notes.add(note)
      }
    if (entry.delivery === 'connection-gated')
      notes.add(
        'Delivers by API only for a connection that has earned it (provider verification); otherwise an honest manual handoff.',
      )
    return {
      network: entry.network,
      displayName: entry.displayName,
      accountType: ACCOUNT_TYPES[entry.network] ?? 'Provider account',
      publish,
      inbound,
      liveTestedDate: null,
      limitations: [...notes].join(' '),
    }
  })
  rows.push({
    network: 'whatsapp',
    displayName: 'WhatsApp Business',
    accountType: ACCOUNT_TYPES.whatsapp,
    publish: 'not applicable',
    inbound: 'implemented/harness',
    liveTestedDate: null,
    limitations:
      'Owner-BYO WABA and number; reply-first inside the provider window; utility/auth templates only; paid sends gated on an owner-recorded hard cap.',
  })
  rows.push({
    network: 'google-business',
    displayName: 'Google Business Profile',
    accountType: ACCOUNT_TYPES['google-business'],
    publish: 'not applicable',
    inbound: 'implemented/harness',
    liveTestedDate: null,
    limitations:
      'Reviews only: list and reply. A business cannot hide or delete a customer review.',
  })
  rows.push({
    network: 'ads',
    displayName: 'Paid social / Ads (SOI-11)',
    accountType: 'Provider ad accounts — not connected',
    publish: 'blocked',
    inbound: 'blocked',
    liveTestedDate: null,
    limitations:
      'SOI-11 is OFF and not built in this release. No ad surface, no spend path, nothing to enable. It ships only as its own pass with owner-supplied ad accounts.',
  })
  return rows
}

/* ------------------------------------------------------------------ */
/* Workspace overview                                                  */
/* ------------------------------------------------------------------ */

export type WorkspaceAccountView = {
  id: string
  displayName: string
  network: string
  credentialHealth: string
  effectiveActions: string[]
  blockedActions: number
}

export type WorkspaceOverview = {
  siteId: string
  demoMode: boolean
  operationsPaused: boolean
  operationsPausedAt: string | null
  onboardingCompletedAt: string | null
  settings: ReleaseSettingsView
  accounts: WorkspaceAccountView[]
  unresolvedConversations: number
  unknownActions: number
  heldQueueItems: number
  nextScheduled: Array<{ id: string; scheduledFor: string | null; status: string }>
  activeListeningStreams: number
}

const UNRESOLVED_CONVERSATION_STATES = ['new', 'assigned', 'open', 'pending', 'snoozed']

/**
 * The Overview surface (charter §10): counts and verdicts only —
 * never message bodies, never provider metrics (a count of
 * first-party rows is exact; anything the providers have not
 * reported simply does not appear here). Strictly per-site:
 * a demo site's overview is labeled demo and no other site's
 * rows are ever read into it.
 */
export async function loadWorkspaceOverview(
  payload: Payload,
  scope: ReleaseScope,
  siteId: string,
): Promise<WorkspaceOverview> {
  assertSiteInScope(scope, siteId)
  const settings = settingsFromRow(await findSettingsRow(payload, siteId), siteId)

  const accountsFound: any = await payload.find({
    collection: 'social-accounts' as never,
    where: { site: { equals: siteId } },
    limit: 200,
    depth: 0,
    overrideAccess: true,
  } as never)
  const accounts: WorkspaceAccountView[] = ((accountsFound as any).docs as any[]).map((account) => {
    const snapshot = computeInboundCapabilitySnapshot(account as Record<string, unknown>)
    const effectiveActions = INBOUND_ACTIONS.filter((action) => snapshot.actions[action].effective)
    return {
      id: String(account.id),
      displayName: String(account.displayName ?? account.externalAccountId ?? 'Account'),
      network: String(account.network ?? ''),
      credentialHealth: String(account.credentialHealth ?? 'not-configured'),
      effectiveActions,
      blockedActions: INBOUND_ACTIONS.length - effectiveActions.length,
    }
  })
  const accountIds = accounts.map((account) => account.id)

  const count = async (collection: string, where: unknown): Promise<number> => {
    const result: any = await payload.find({
      collection: collection as never,
      where: where as never,
      limit: 0,
      depth: 0,
      overrideAccess: true,
    } as never)
    return Number((result as any).totalDocs ?? 0)
  }

  const unresolvedConversations = await count('social-conversations', {
    and: [{ site: { equals: siteId } }, { status: { in: UNRESOLVED_CONVERSATION_STATES } }],
  })
  const unknownActions = accountIds.length
    ? await count('social-action-intents', {
        and: [{ account: { in: accountIds } }, { state: { equals: 'unknown' } }],
      })
    : 0
  // Queue items carry no site of their own — their site is their
  // account's site (the SOI-06 scope rule), so queue figures are
  // counted through this site's account ids only.
  const heldQueueItems = accountIds.length
    ? await count('social-queue-items', {
        and: [{ account: { in: accountIds } }, { status: { equals: 'paused' } }],
      })
    : 0

  const scheduled: any = await payload.find({
    collection: 'social-queue-items' as never,
    where: {
      and: [
        { account: { in: accountIds.length ? accountIds : ['__none__'] } },
        { status: { in: ['scheduled', 'queued'] } },
      ],
    },
    limit: 5,
    depth: 0,
    sort: 'scheduledFor',
    overrideAccess: true,
  } as never)
  const nextScheduled = ((scheduled as any).docs as any[]).map((item) => ({
    id: String(item.id),
    scheduledFor: typeof item.scheduledFor === 'string' ? item.scheduledFor : null,
    status: String(item.status ?? ''),
  }))

  const activeListeningStreams = await count('social-listening-streams', {
    and: [{ site: { equals: siteId } }, { status: { equals: 'active' } }],
  })

  return {
    siteId,
    demoMode: settings.demoModeEnabled,
    operationsPaused: settings.operationsPaused,
    operationsPausedAt: settings.operationsPausedAt,
    onboardingCompletedAt: settings.onboardingCompletedAt,
    settings,
    accounts,
    unresolvedConversations,
    unknownActions,
    heldQueueItems,
    nextScheduled,
    activeListeningStreams,
  }
}
