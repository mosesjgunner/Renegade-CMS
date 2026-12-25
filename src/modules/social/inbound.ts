/* eslint-disable @typescript-eslint/no-explicit-any -- Payload relationship normalization at the runtime boundary */
import type { Payload } from 'payload'

import { credentialsForSocialAccount } from './provider-runtime'
import { readReleaseSettingsRow, settingsFromRow } from './release'
import {
  providerEventKey,
  webhookVerifierFor,
  type SocialWebhookVerifier,
  type WebhookEventUnit,
  type WebhookHeaderMap,
} from './inbound-verifiers'

/**
 * SOI-02 — durable inbound runtime (charter §7 SOI-02; SOI-01
 * CONTRACTS §§2–4; THREAT-MODEL standing invariants).
 *
 * The order of operations is the security model:
 *   bounded raw bytes → signature verification → parsing →
 *   server-side ownership resolution → durable envelope persistence
 *   → ACK / projection.
 * Nothing is parsed before it verifies, nothing is acknowledged
 * before it persists, and a site is never caller-selected — every
 * record's site comes from the verified account binding.
 *
 * Two dedupe layers (CONTRACTS §2): the envelope key (provider event
 * identity per account) stops replayed callbacks and overlapping
 * poll pages from writing twice; the canonical key (account + remote
 * object) converges creates/edits/deletes onto one projected row,
 * with tombstones so a delete that arrives before its create cannot
 * be resurrected by it.
 */

export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024
export const MAX_INBOUND_BODY_CHARS = 10_000
const ENVELOPE_RETENTION_DAYS = 30

export class InboundBodyTooLargeError extends Error {
  constructor(limit: number) {
    super(`Inbound body exceeds the ${limit}-byte bound.`)
    this.name = 'InboundBodyTooLargeError'
  }
}

/** Read a request body with a hard byte bound; overflow throws before any parsing. */
export async function readBoundedBody(request: Request, limit = MAX_WEBHOOK_BODY_BYTES) {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > limit) throw new InboundBodyTooLargeError(limit)
  const reader = request.body?.getReader()
  if (!reader) {
    const buffer = Buffer.from(await request.arrayBuffer())
    if (buffer.length > limit) throw new InboundBodyTooLargeError(limit)
    return buffer
  }
  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > limit) {
      await reader.cancel().catch(() => undefined)
      throw new InboundBodyTooLargeError(limit)
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

export const headersToMap = (headers: Headers): WebhookHeaderMap => {
  const map: WebhookHeaderMap = {}
  headers.forEach((value, key) => {
    map[key.toLowerCase()] = value
  })
  return map
}

/**
 * Plain-text sanitization for remote content: markup is stripped,
 * control characters removed, length bounded. Remote text is data —
 * it is never rendered as script and never executed as instructions.
 */
export function sanitizeInboundBody(input: unknown): string {
  if (typeof input !== 'string') return ''
  return (
    input
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      // eslint-disable-next-line no-control-regex -- deliberate: strip C0 controls except tab/newline
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_INBOUND_BODY_CHARS)
  )
}

export type NormalizedInboundItem = {
  remoteObjectId: string
  eventKind: 'create' | 'edit' | 'delete'
  channelType: 'public-comment' | 'mention' | 'direct' | 'review' | 'other'
  threadRemoteId: string
  rootRemoteId?: string
  parentRemoteId?: string
  participant?: {
    providerActorId: string
    displayName?: string
    handle?: string
    profileUrl?: string
  } | null
  body?: string
  visibility?: 'public' | 'private'
  /**
   * Provider reply-window expiry this item establishes or
   * extends (WhatsApp slice: last inbound message + 24h). The
   * projection stores the latest value on the conversation;
   * sends re-evaluate against it at dispatch time (CONTRACTS
   * §4). Networks without a declared window omit it.
   */
  policyExpiresAt?: string
  remoteAt: string
  /** Provider version/sequence when known; falls back to remoteAt ordering. */
  version?: number
  remoteUrl?: string
  attachments?: unknown[]
}

export type InboundNormalizer = (unitPayload: unknown) => NormalizedInboundItem[]

const normalizers = new Map<string, InboundNormalizer>()

/**
 * Adapter tranches (SOI-03/04) register per-network normalizers here;
 * SOI-02 ships the registry and the projection engine, and an
 * envelope for a network without a normalizer stays `received` with
 * the gap named — it is never silently dropped or fake-projected.
 */
export const registerInboundNormalizer = (network: string, fn: InboundNormalizer): void => {
  normalizers.set(network, fn)
}
export const inboundNormalizerFor = (network: string): InboundNormalizer | null =>
  normalizers.get(network) ?? null

/**
 * Per-network projection hooks: side effects that must land
 * with the projection itself, not after it (WhatsApp slice:
 * opt-in capture and STOP/START keyword application — a stop
 * recorded late is a stop honored late). Hooks run inside
 * projectNormalizedItem for each applied item, in registration
 * order; a throwing hook fails the projection, and the
 * envelope's durable retry re-runs it — projection is
 * idempotent, so the replay converges instead of duplicating.
 */
export type InboundProjectionHook = (
  payload: Payload,
  input: {
    account: any
    item: NormalizedInboundItem
    conversationId: string
    participantId?: string
    now: Date
  },
) => Promise<void>

const projectionHooks = new Map<string, InboundProjectionHook[]>()

export const registerInboundProjectionHook = (network: string, fn: InboundProjectionHook): void => {
  const list = projectionHooks.get(network) ?? []
  list.push(fn)
  projectionHooks.set(network, list)
}
export const inboundProjectionHooksFor = (network: string): InboundProjectionHook[] =>
  projectionHooks.get(network) ?? []

const id = (value: any): string => String(value?.id ?? value ?? '')
const record = (value: unknown): Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {}

const findOne = async (payload: Payload, collection: string, where: any) => {
  const result: any = await payload.find({
    collection: collection as never,
    where,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return result.docs[0] ?? null
}

export type WebhookIngestResult = {
  status: 'persisted' | 'duplicate' | 'quarantined' | 'rejected'
  reason?: string
  envelopeIds: string[]
  duplicates: number
}

/**
 * Verify, route and durably persist one webhook delivery. Returns
 * only after the envelope rows exist (or a dedupe hit proves they
 * already do) — the route ACKs on this result, never before.
 */
export async function ingestWebhookDelivery(
  payload: Payload,
  input: {
    network: string
    rawBody: Buffer
    headers: WebhookHeaderMap
    now?: Date
  },
): Promise<WebhookIngestResult> {
  const now = input.now ?? new Date()
  const verifier = webhookVerifierFor(input.network)
  if (!verifier)
    return {
      status: 'rejected',
      reason: `No webhook verifier is registered for ${input.network}.`,
      envelopeIds: [],
      duplicates: 0,
    }

  // Candidate bindings: accounts on this install for the network
  // whose credential envelope carries this verifier's secret. The
  // secret that verifies IS the binding — no caller-selected account.
  const accounts: any = await payload.find({
    collection: 'social-accounts',
    where: { network: { equals: input.network } },
    limit: 50,
    depth: 0,
    overrideAccess: true,
  })
  let bound: { account: any; method: string } | null = null
  for (const account of accounts.docs) {
    const credentials = credentialsForSocialAccount(
      typeof account.connectionReference === 'string' ? account.connectionReference : null,
    )
    const secret = credentials?.[verifier.secretField]
    if (typeof secret !== 'string' || !secret) continue
    const result = verifier.verify({ rawBody: input.rawBody, headers: input.headers, secret })
    if (result.ok) {
      bound = { account, method: result.method }
      break
    }
  }
  if (!bound)
    return {
      status: 'rejected',
      reason: 'Signature verification failed for every candidate connection.',
      envelopeIds: [],
      duplicates: 0,
    }

  // Parsing happens only now — after verification (THREAT-MODEL).
  let parsed: unknown
  try {
    parsed = JSON.parse(input.rawBody.toString('utf8'))
  } catch {
    return {
      status: 'rejected',
      reason: 'Verified body is not valid JSON.',
      envelopeIds: [],
      duplicates: 0,
    }
  }

  const units = verifier.eventUnits(parsed)
  if (!units.length)
    return {
      status: 'rejected',
      reason: 'Verified payload carried no event units.',
      envelopeIds: [],
      duplicates: 0,
    }

  const account = bound.account
  const remoteIds = new Set(
    units.map((unit) => unit.remoteAccountId).filter((value): value is string => Boolean(value)),
  )
  // Ownership resolution: a unit that names a remote account must
  // name THIS connection's account. Foreign or mixed ownership is
  // quarantined on the verified binding — never written to another
  // site, never projected.
  const ambiguous =
    remoteIds.size > 1 || [...remoteIds].some((value) => value !== account.externalAccountId)

  const envelopeIds: string[] = []
  let duplicates = 0
  for (const unit of units) {
    const key = providerEventKey(input.network, unit)
    const existing = await findOne(payload, 'social-inbound-events', {
      and: [{ account: { equals: account.id } }, { providerEventKey: { equals: key } }],
    })
    if (existing) {
      duplicates += 1
      continue
    }
    try {
      const envelope: any = await payload.create({
        collection: 'social-inbound-events',
        data: {
          site: id(account.site),
          account: account.id,
          transport: 'webhook',
          providerEventKey: key,
          eventType: unit.eventType,
          remoteObjectId: unit.remoteObjectId,
          verification: { method: bound.method, verifiedAt: now.toISOString() },
          payload: unit.payload,
          status: ambiguous ? 'quarantined' : 'received',
          ...(ambiguous
            ? {
                lastError: {
                  kind: 'ambiguous-binding',
                  message:
                    'Event units named a remote account other than the verified connection, or more than one. Quarantined for operator review; nothing was projected.',
                  remoteAccountIds: [...remoteIds],
                },
              }
            : {}),
          remoteAt: unit.remoteAt,
          expiresAt: new Date(now.getTime() + ENVELOPE_RETENTION_DAYS * 86_400_000).toISOString(),
          retentionCategory: 'envelope',
        } as never,
        overrideAccess: true,
      })
      envelopeIds.push(String(envelope.id))
    } catch {
      // Unique-key race with a concurrent delivery of the same event:
      // the row exists, which is exactly the dedupe guarantee.
      duplicates += 1
    }
  }

  if (!ambiguous) {
    for (const envelopeId of envelopeIds) {
      await payload.jobs
        .queue({
          task: 'social-inbound-project',
          queue: 'operations',
          input: { envelopeId },
        })
        .catch(() => undefined)
    }
  }
  return {
    status: ambiguous
      ? 'quarantined'
      : duplicates && !envelopeIds.length
        ? 'duplicate'
        : 'persisted',
    envelopeIds,
    duplicates,
  }
}

/**
 * Persist already-normalized items as poll envelopes and project
 * them. The polling engine calls this only after a page fetched
 * successfully through an authenticated provider session; envelopes
 * are the durable record the checkpoint is allowed to advance past.
 */
export async function ingestPolledItems(
  payload: Payload,
  input: {
    account: any
    stream: string
    items: NormalizedInboundItem[]
    now?: Date
  },
): Promise<{ envelopeIds: string[]; duplicates: number }> {
  const now = input.now ?? new Date()
  const account = input.account
  const envelopeIds: string[] = []
  let duplicates = 0
  for (const item of input.items) {
    const key = `poll:${String(account.network)}:${item.remoteObjectId}:${item.eventKind}:${item.version ?? item.remoteAt}`
    const existing = await findOne(payload, 'social-inbound-events', {
      and: [{ account: { equals: account.id } }, { providerEventKey: { equals: key } }],
    })
    if (existing) {
      duplicates += 1
      continue
    }
    try {
      const envelope: any = await payload.create({
        collection: 'social-inbound-events',
        data: {
          site: id(account.site),
          account: account.id,
          transport: 'poll',
          providerEventKey: key,
          eventType: `poll.${item.eventKind}`,
          stream: input.stream,
          remoteObjectId: item.remoteObjectId,
          verification: { method: 'poll-session', verifiedAt: now.toISOString() },
          payload: { normalized: item },
          status: 'received',
          remoteAt: item.remoteAt,
          expiresAt: new Date(now.getTime() + ENVELOPE_RETENTION_DAYS * 86_400_000).toISOString(),
          retentionCategory: 'envelope',
        } as never,
        overrideAccess: true,
      })
      envelopeIds.push(String(envelope.id))
      await projectInboundEnvelope(payload, String(envelope.id), now)
    } catch {
      duplicates += 1
    }
  }
  return { envelopeIds, duplicates }
}

const versionOf = (item: NormalizedInboundItem, existing?: any): number => {
  if (typeof item.version === 'number') return item.version
  const parsed = Date.parse(item.remoteAt)
  return Number.isFinite(parsed) ? parsed : (existing?.version ?? 1)
}

/** Project one normalized item onto participant/conversation/item rows. */
export async function projectNormalizedItem(
  payload: Payload,
  input: { account: any; item: NormalizedInboundItem; now?: Date },
): Promise<{ conversationId: string; itemId: string; applied: boolean }> {
  const now = input.now ?? new Date()
  const { account, item } = input
  const site = id(account.site)

  let participantId: string | undefined
  if (item.participant) {
    const existing = await findOne(payload, 'social-external-participants', {
      and: [
        { account: { equals: account.id } },
        { providerActorId: { equals: item.participant.providerActorId } },
      ],
    })
    if (existing) {
      participantId = String(existing.id)
      const patch: Record<string, unknown> = {}
      if (item.participant.displayName && item.participant.displayName !== existing.displayName)
        patch.displayName = item.participant.displayName
      if (item.participant.handle && item.participant.handle !== existing.handle)
        patch.handle = item.participant.handle
      if (item.participant.profileUrl && item.participant.profileUrl !== existing.profileUrl)
        patch.profileUrl = item.participant.profileUrl
      if (Object.keys(patch).length)
        await payload.update({
          collection: 'social-external-participants',
          id: existing.id,
          data: patch as never,
          overrideAccess: true,
        })
    } else {
      const created: any = await payload.create({
        collection: 'social-external-participants',
        data: {
          site,
          account: account.id,
          providerActorId: item.participant.providerActorId,
          displayName: item.participant.displayName,
          handle: item.participant.handle,
          profileUrl: item.participant.profileUrl,
          retentionCategory: 'interaction',
        } as never,
        overrideAccess: true,
      })
      participantId = String(created.id)
    }
  }

  const conversationKey = `${account.id}:${item.channelType}:${item.threadRemoteId}`
  let conversation = await findOne(payload, 'social-conversations', {
    canonicalKey: { equals: conversationKey },
  })
  if (!conversation) {
    conversation = await payload.create({
      collection: 'social-conversations',
      data: {
        site,
        account: account.id,
        canonicalKey: conversationKey,
        channelType: item.channelType,
        threadRemoteId: item.threadRemoteId,
        rootRemoteId: item.rootRemoteId,
        remoteUrl: item.remoteUrl,
        status: 'new',
        priority: 'normal',
        version: 1,
        tags: [],
        ...(item.policyExpiresAt ? { policyExpiresAt: item.policyExpiresAt } : {}),
        retentionCategory: 'interaction',
      } as never,
      overrideAccess: true,
    })
  }

  const itemKey = `${account.id}:${item.remoteObjectId}`
  const existingItem = await findOne(payload, 'social-interaction-items', {
    canonicalKey: { equals: itemKey },
  })
  const incomingVersion = versionOf(item, existingItem)
  let itemId = existingItem ? String(existingItem.id) : ''
  let applied = false

  if (!existingItem) {
    const created: any = await payload.create({
      collection: 'social-interaction-items',
      data: {
        site,
        account: account.id,
        conversation: conversation.id,
        canonicalKey: itemKey,
        direction: 'inbound',
        participant: participantId,
        remoteId: item.remoteObjectId,
        parentRemoteId: item.parentRemoteId,
        body: item.eventKind === 'delete' ? '' : sanitizeInboundBody(item.body),
        attachments: item.attachments ?? [],
        visibility: item.visibility ?? 'public',
        moderationState: 'clear',
        deleted: item.eventKind === 'delete',
        ...(item.eventKind === 'delete'
          ? {
              tombstone: {
                deletedAt: now.toISOString(),
                remoteAt: item.remoteAt,
                version: incomingVersion,
                arrivedBeforeCreate: true,
              },
            }
          : {}),
        version: incomingVersion,
        remoteAt: item.remoteAt,
        retentionCategory: 'interaction',
      } as never,
      overrideAccess: true,
    })
    itemId = String(created.id)
    applied = true
  } else if (incomingVersion >= Number(existingItem.version ?? 1)) {
    if (item.eventKind === 'delete') {
      await payload.update({
        collection: 'social-interaction-items',
        id: existingItem.id,
        data: {
          deleted: true,
          body: '',
          version: incomingVersion,
          tombstone: {
            deletedAt: now.toISOString(),
            remoteAt: item.remoteAt,
            version: incomingVersion,
          },
        } as never,
        overrideAccess: true,
      })
      applied = true
    } else if (!existingItem.deleted) {
      await payload.update({
        collection: 'social-interaction-items',
        id: existingItem.id,
        data: {
          body: sanitizeInboundBody(item.body),
          attachments: item.attachments ?? existingItem.attachments ?? [],
          version: incomingVersion,
          remoteAt: item.remoteAt,
          ...(participantId ? { participant: participantId } : {}),
        } as never,
        overrideAccess: true,
      })
      applied = true
    }
    // A create/edit at or below the tombstone's version does not
    // resurrect a deleted item (CONTRACTS §4).
  }

  if (applied && item.eventKind !== 'delete') {
    const patch: Record<string, unknown> = {
      lastInboundAt: item.remoteAt,
      version: Number(conversation.version ?? 1) + 1,
    }
    // Explicit reopen rule (CONTRACTS §4): a new inbound item
    // reopens a resolved conversation. SOI-05 extends the same
    // rule to snoozed conversations — the counterparty acted, and
    // the message wins over the snooze (the snooze is cleared).
    // Other states are the inbox workflow's to move.
    if (conversation.status === 'resolved' || conversation.status === 'snoozed') {
      patch.status = 'open'
      patch.snoozedUntil = null
    }
    // Provider reply window (WhatsApp slice): an inbound item
    // that declares a window expiry extends the conversation's
    // stored expiry — never backwards, so a replayed older item
    // cannot close a window a newer message opened.
    if (item.policyExpiresAt) {
      const incoming = Date.parse(item.policyExpiresAt)
      const existing = conversation.policyExpiresAt
        ? Date.parse(String(conversation.policyExpiresAt))
        : NaN
      if (Number.isFinite(incoming) && (!Number.isFinite(existing) || incoming > existing))
        patch.policyExpiresAt = item.policyExpiresAt
    }
    if (item.remoteUrl && !conversation.remoteUrl) patch.remoteUrl = item.remoteUrl
    await payload.update({
      collection: 'social-conversations',
      id: conversation.id,
      data: patch as never,
      overrideAccess: true,
    })
    // Per-network projection hooks run with the projection
    // (see registerInboundProjectionHook): WhatsApp opt-in
    // capture and keyword application land here, before any
    // later send can be attempted against this conversation.
    for (const hook of inboundProjectionHooksFor(String(account.network))) {
      await hook(payload, {
        account,
        item,
        conversationId: String(conversation.id),
        participantId,
        now,
      })
    }
    // SSE invalidation hint: a durable wake-up row on the existing
    // realtime-events store, scoped to the site. Best-effort — a
    // failed hint never fails the projection.
    await payload
      .create({
        collection: 'realtime-events',
        data: {
          site,
          kind: 'social.inbound.projected',
          payload: {
            accountId: String(account.id),
            conversationId: String(conversation.id),
            itemId,
          },
          occurredAt: now.toISOString(),
        } as never,
        overrideAccess: true,
      })
      .catch(() => undefined)
  }
  return { conversationId: String(conversation.id), itemId, applied }
}

/**
 * Projection job body: envelope → canonical rows. Idempotent — a
 * replayed job re-reads the envelope and converges on the canonical
 * keys. Envelopes without a registered normalizer stay `received`
 * with the gap recorded (see registerInboundNormalizer).
 */
export async function projectInboundEnvelope(
  payload: Payload,
  envelopeId: string,
  now = new Date(),
): Promise<{ status: string; projected: number }> {
  const envelope: any = await payload.findByID({
    collection: 'social-inbound-events',
    id: envelopeId,
    depth: 0,
    overrideAccess: true,
  })
  if (!envelope) throw new Error('Inbound envelope not found.')
  if (envelope.status === 'projected' || envelope.status === 'quarantined')
    return { status: envelope.status, projected: 0 }
  const account: any = await payload.findByID({
    collection: 'social-accounts',
    id: id(envelope.account),
    depth: 0,
    overrideAccess: true,
  })
  if (!account) throw new Error('Inbound envelope account not found.')

  const stored = record(envelope.payload)
  let items: NormalizedInboundItem[] | null = null
  if (Array.isArray(stored.normalized)) items = stored.normalized as NormalizedInboundItem[]
  else if (stored.normalized) items = [stored.normalized as NormalizedInboundItem]
  if (!items) {
    const normalizer = inboundNormalizerFor(String(account.network))
    if (normalizer) items = normalizer(envelope.payload)
  }
  if (!items) {
    await payload.update({
      collection: 'social-inbound-events',
      id: envelopeId,
      data: {
        attempts: Number(envelope.attempts ?? 0) + 1,
        lastError: {
          kind: 'normalizer-not-registered',
          message: `No inbound normalizer is registered for ${String(account.network)} yet; the envelope stays received and durable until its adapter tranche (SOI-03/04) lands.`,
        },
      } as never,
      overrideAccess: true,
    })
    return { status: 'received', projected: 0 }
  }

  let projected = 0
  for (const item of items) {
    const result = await projectNormalizedItem(payload, { account, item, now })
    if (result.applied) projected += 1
  }
  await payload.update({
    collection: 'social-inbound-events',
    id: envelopeId,
    data: {
      status: 'projected',
      attempts: Number(envelope.attempts ?? 0) + 1,
      lastError: null,
    } as never,
    overrideAccess: true,
  })
  return { status: 'projected', projected }
}

/**
 * Scoped search over projected items (CONTRACTS §4): site is derived
 * from the account binding, private items are only returned when the
 * caller explicitly holds the private scope, and bodies are the
 * sanitized plain text stored at ingest.
 */
export async function searchSocialInteractions(
  payload: Payload,
  input: { accountId: string; query: string; includePrivate?: boolean; limit?: number },
) {
  const account: any = await payload.findByID({
    collection: 'social-accounts',
    id: input.accountId,
    depth: 0,
    overrideAccess: true,
  })
  if (!account) throw new Error('Social account not found.')
  const result: any = await payload.find({
    collection: 'social-interaction-items',
    where: {
      and: [
        { account: { equals: account.id } },
        { site: { equals: id(account.site) } },
        { deleted: { not_equals: true } },
        ...(input.includePrivate ? [] : [{ visibility: { equals: 'public' } }]),
        { body: { like: input.query } },
      ],
    },
    limit: Math.min(Math.max(input.limit ?? 25, 1), 100),
    depth: 0,
    overrideAccess: true,
    sort: '-remoteAt',
  })
  return result.docs
}

/**
 * Retention + lifecycle (CONTRACTS §2/§4, A07): expire envelopes past
 * their retention date; purge an account's inbound records entirely
 * (disconnect/deletion path). Returns exact counts either way.
 */
export async function runSocialInboundRetention(
  payload: Payload,
  now = new Date(),
): Promise<{ envelopesExpired: number }> {
  let envelopesExpired = 0
  const expired: any = await payload.find({
    collection: 'social-inbound-events',
    where: { expiresAt: { less_than: now.toISOString() } },
    limit: 200,
    depth: 0,
    overrideAccess: true,
  })
  for (const envelope of expired.docs) {
    await payload.delete({
      collection: 'social-inbound-events',
      id: envelope.id,
      overrideAccess: true,
    })
    envelopesExpired += 1
  }
  // SOI-12: a site's administrator retention setting may SHORTEN
  // envelope retention below the stamped expiry — never extend
  // it (the stamped expiry is a privacy ceiling). For each site
  // with a release-settings row, envelopes older than the site's
  // configured days are deleted even when their stamped expiry
  // is still ahead. Sites without a row keep the stamped expiry
  // exactly as SOI-02 shipped it.
  const settingsRows: any = await payload.find({
    collection: 'social-release-settings' as never,
    limit: 500,
    depth: 0,
    overrideAccess: true,
  } as never)
  for (const row of (settingsRows as any).docs as any[]) {
    const siteId = String(typeof row.site === 'object' && row.site ? row.site.id : (row.site ?? ''))
    if (!siteId) continue
    const days = settingsFromRow(row, siteId).inboundEnvelopeRetentionDays
    const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString()
    const aged: any = await payload.find({
      collection: 'social-inbound-events',
      where: {
        and: [{ site: { equals: siteId } }, { createdAt: { less_than: cutoff } }],
      },
      limit: 200,
      depth: 0,
      overrideAccess: true,
    })
    for (const envelope of aged.docs) {
      await payload.delete({
        collection: 'social-inbound-events',
        id: envelope.id,
        overrideAccess: true,
      })
      envelopesExpired += 1
    }
  }
  return { envelopesExpired }
}

export async function purgeSocialInboundForAccount(
  payload: Payload,
  accountId: string,
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (const collection of [
    'social-interaction-items',
    'social-conversations',
    'social-external-participants',
    'social-inbound-events',
    'social-sync-checkpoints',
    'social-action-intents',
    // WhatsApp slice: opt-in records and synced templates are
    // this account's records too; a disconnect purges them with
    // the rest of the inbound family.
    'social-whatsapp-opt-ins',
    'social-whatsapp-templates',
  ]) {
    const found: any = await payload.find({
      collection: collection as never,
      where: { account: { equals: accountId } },
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    let deleted = 0
    for (const doc of found.docs) {
      await payload.delete({
        collection: collection as never,
        id: doc.id,
        overrideAccess: true,
      })
      deleted += 1
    }
    counts[collection] = deleted
  }
  return counts
}

export type { SocialWebhookVerifier }
