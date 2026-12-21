import { createHash } from 'node:crypto'

import { credentialsForSocialAccount } from './provider-runtime'

/**
 * SOI-03 — public engagement adapter surface (charter §7 SOI-03;
 * SOI-01 CONTRACTS §§1/4/5; route/job matrix: "Adapter inbound
 * operations — new contract methods beside the publish surface").
 *
 * This module is the shared seam the tranche-one adapters
 * (Bluesky, Mastodon, YouTube, Facebook Pages, Instagram) plug
 * into. It owns:
 *   - the engagement context resolved server-side from the
 *     account's credential envelope (never caller-supplied secrets);
 *   - the send-outcome taxonomy the action-intent executor
 *     (action-intents.ts) settles on — a send is `confirmed` only
 *     with a genuine provider ID, `failed` only on a definitive
 *     provider refusal, and `unknown` whenever the outcome cannot
 *     be proven either way (quarantined, never blind-retried);
 *   - `unsupported` as a first-class outcome: an action a provider
 *     does not document stays disabled with its reason, it is
 *     never faked.
 *
 * Registration mirrors the SOI-02 registries: per-network modules
 * register their adapter here, their poll sources with
 * `registerInboundPollSource`, and their webhook normalizers with
 * `registerInboundNormalizer`. Registration happens in
 * engagement-register.ts, imported by the social tasks module and
 * the admin inbound route.
 */

export type EngagementContext = {
  accountId: string
  siteId: string
  network: string
  /** Provider-side account identity (DID, instance account id, channel id, Page id, IG user id). */
  externalAccountId: string
  handle?: string
  credentials: Record<string, string> | null
}

export type EngagementTarget = {
  /** Remote ID of the item being replied to / moderated. */
  itemRemoteId: string
  /** Remote thread identity the conversation is keyed on (post URI, root status id, video id, post/media id). */
  threadRemoteId: string
  rootRemoteId?: string
  parentRemoteId?: string
  /** Provider-scoped actor ID of the item's author, when known. */
  authorProviderId?: string
}

export type EngagementSendOutcome =
  | { kind: 'confirmed'; remoteId: string; remoteUrl?: string }
  | { kind: 'failed'; message: string; retryAfterSeconds?: number; providerCode?: string }
  | { kind: 'unknown'; message: string }
  | { kind: 'unsupported'; reason: string }

export interface SocialEngagementAdapter {
  network: string
  replyPublic(
    context: EngagementContext,
    target: EngagementTarget,
    text: string,
    actionKey: string,
  ): Promise<EngagementSendOutcome>
  moderate(
    context: EngagementContext,
    target: EngagementTarget,
    action: 'hide' | 'delete',
  ): Promise<EngagementSendOutcome>
  /**
   * Read-only reconciliation for an `unknown` reply: may return
   * `confirmed` when provider truth proves the send landed. Any
   * other outcome leaves the intent quarantined — absence of
   * evidence is never promoted to failure (CSI-03 precedent).
   */
  reconcileReply(
    context: EngagementContext,
    target: EngagementTarget,
    text: string,
    actionKey: string,
    hint?: { sinceIso?: string },
  ): Promise<EngagementSendOutcome>
  /**
   * SOI-04 — private conversation reply (CONTRACTS §4 `direct`
   * channel). Optional: an adapter without a documented private
   * surface simply does not implement it, and the executor settles
   * the intent `unsupported` with the reason. The target's
   * `threadRemoteId` is the provider conversation identity and
   * `authorProviderId` the participant the reply goes to.
   */
  replyPrivate?(
    context: EngagementContext,
    target: EngagementTarget,
    text: string,
    actionKey: string,
  ): Promise<EngagementSendOutcome>
  /**
   * SOI-04 — read-only reconciliation for an `unknown` private
   * reply, same quarantine discipline as `reconcileReply`.
   */
  reconcilePrivateReply?(
    context: EngagementContext,
    target: EngagementTarget,
    text: string,
    actionKey: string,
    hint?: { sinceIso?: string },
  ): Promise<EngagementSendOutcome>
  /**
   * SOI-04 — reaction on an existing item (CONTRACTS §5 `react`
   * operation). `reaction` is the provider-shaped reaction value
   * recorded on the intent (an emoji for Discord/Telegram).
   * Optional for the same reason as `replyPrivate`.
   */
  react?(
    context: EngagementContext,
    target: EngagementTarget,
    reaction: string,
    actionKey: string,
  ): Promise<EngagementSendOutcome>
  /**
   * WhatsApp slice — approved-template send (CONTRACTS §5
   * `template-message` operation). Templates are the only
   * provider-sanctioned initiation outside the 24-hour service
   * window; the executor runs the opt-in + spend preflight
   * before this is ever called. Optional for the same reason
   * as `replyPrivate`: only the WhatsApp adapter implements it.
   */
  templateMessage?(
    context: EngagementContext,
    target: EngagementTarget,
    template: { name: string; language: string; parameters: string[] },
    actionKey: string,
  ): Promise<EngagementSendOutcome>
}

const adapters = new Map<string, SocialEngagementAdapter>()

export const registerEngagementAdapter = (adapter: SocialEngagementAdapter): void => {
  adapters.set(adapter.network, adapter)
}
export const engagementAdapterFor = (network: string): SocialEngagementAdapter | null =>
  adapters.get(network) ?? null
export const registeredEngagementNetworks = (): string[] => [...adapters.keys()]

const recordId = (value: unknown): string =>
  String((value as { id?: unknown } | null)?.id ?? value ?? '')

/** Resolve the engagement context from the stored account row. Secrets stay server-side. */
export function engagementContextForAccount(account: Record<string, any>): EngagementContext {
  const credentials = credentialsForSocialAccount(
    typeof account.connectionReference === 'string' ? account.connectionReference : null,
  ) as Record<string, string> | null
  return {
    accountId: recordId(account.id),
    siteId: recordId(account.site),
    network: String(account.network ?? ''),
    externalAccountId: String(account.externalAccountId ?? ''),
    handle: typeof account.handle === 'string' ? account.handle : undefined,
    credentials,
  }
}

/** Deterministic record key from an action key (Bluesky rkey precedent from the publish adapter). */
export const actionRecordKey = (actionKey: string): string =>
  createHash('sha256').update(actionKey).digest('hex').slice(0, 32)

export const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex')

/** Strip provider HTML to plain text for exact-content reconciliation matches. */
export const plainTextOf = (value: string): string =>
  value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()

export type ClassifiedHttpError = {
  kind: 'failed' | 'unknown'
  message: string
  retryAfterSeconds?: number
  providerCode?: string
}

/**
 * Shared send-error classification. A definitive 4xx refusal
 * (other than 429) is `failed`; a 429 is `failed` with a retry
 * hint (the intent is settled failed — a human re-approves, the
 * executor never auto-retries); 5xx and transport errors AFTER
 * the request was dispatched are `unknown` because the provider
 * may have accepted the write.
 */
export function classifySendHttpError(input: {
  network: string
  status?: number
  message: string
  dispatched: boolean
  retryAfterSeconds?: number
  providerCode?: string
}): ClassifiedHttpError {
  const { status } = input
  if (status === 429)
    return {
      kind: 'failed',
      message: `${input.network} rate limit: ${input.message}`,
      retryAfterSeconds: input.retryAfterSeconds,
      providerCode: input.providerCode,
    }
  if (status !== undefined && status >= 400 && status < 500)
    return { kind: 'failed', message: input.message, providerCode: input.providerCode }
  return {
    kind: 'unknown',
    message: `${input.message} (outcome unproven; quarantined for reconciliation, never blind-retried)`,
    providerCode: input.providerCode,
  }
}

export const retryAfterSecondsOf = (response: Response): number | undefined => {
  const raw = response.headers.get('retry-after')
  if (!raw) return undefined
  const numeric = Number(raw)
  if (Number.isFinite(numeric) && numeric >= 0) return Math.round(numeric)
  const parsed = Date.parse(raw)
  if (Number.isFinite(parsed)) return Math.max(0, Math.round((parsed - Date.now()) / 1000))
  return undefined
}
