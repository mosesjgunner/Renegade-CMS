/* eslint-disable @typescript-eslint/no-explicit-any -- Payload relationship normalization at the runtime boundary */
import type { Payload } from 'payload'

import {
  engagementAdapterFor,
  engagementContextForAccount,
  sha256Hex,
  type EngagementSendOutcome,
  type EngagementTarget,
} from './engagement'
import { computeInboundCapabilitySnapshot, type InboundAction } from './inbound-capabilities'
import { sanitizeInboundBody } from './inbound'
import {
  findWhatsAppTemplate,
  reserveWhatsAppSpend,
  settleWhatsAppSpend,
  whatsappSendPreflight,
} from './whatsapp'
import { renderTemplateBody, type WhatsAppBillable } from './whatsapp-rules'

/**
 * SOI-03 — durable approved action intents for public engagement
 * (charter §7 SOI-03; SOI-01 CONTRACTS §5, frozen state machine;
 * acceptance A09–A12).
 *
 * SOI-02 shipped the `social-action-intents` record and its state
 * machine as storage. This service is the executor:
 *
 *   draft → approved → queued → sending → confirmed | failed |
 *   unknown | manual-handoff | canceled
 *
 * The discipline is the contract:
 *   - approval binds the content hash AND the conversation
 *     version (compare-and-set): if the conversation moved since
 *     approval, the send does not happen — the intent returns to
 *     `draft` for a fresh approval, with the conflict recorded;
 *   - capability is re-evaluated AT SEND (CONTRACTS §1), never
 *     trusted from approval time: a revoked grant, an expired
 *     credential or an operator denial settles the intent failed
 *     with the snapshot's own reason, and nothing is sent;
 *   - one active send claim per intent: the `sending` state
 *     carries a lease in the attempt log; a live lease is a skip,
 *     an expired lease is a stale-claim recovery. The execute job
 *     additionally serializes on the intent id via its Payload
 *     jobs concurrency key, and its retries are 0 — a send is
 *     never blind-retried by infrastructure;
 *   - a timeout or 5xx after dispatch settles `unknown`, which
 *     quarantines: only read-only reconciliation or an explicit
 *     reviewed manual disposition can move it, never a resend;
 *   - manual completion is `operator-reported` in
 *     `completionKind`, permanently distinguishable from
 *     `provider-confirmed` (A10). A manually completed intent
 *     keeps the `manual-handoff` state so state filters can never
 *     confuse it with a provider-confirmed send;
 *   - a confirmed reply projects an outbound item into the
 *     conversation, so the inbox shows what was actually sent,
 *     with the provider receipt on the item.
 *
 * Tranche-one operations: `reply-public`, `moderate-hide`,
 * `moderate-delete`. SOI-04 adds `reply-private` (direct
 * conversations, private visibility end to end) and `react`
 * (a reaction on an existing item, settled on the provider's
 * confirmation; a reaction is not an item and projects none).
 * `direct-message` as a cold outreach operation stays refused:
 * intents answer existing conversations, they never open
 * unsolicited ones (CONTRACTS §7 boundary).
 *
 * The WhatsApp slice adds `template-message`: an approved
 * template sent to an existing direct conversation — the only
 * provider-sanctioned initiation outside WhatsApp's 24-hour
 * service window. It is WhatsApp-only, binds the template
 * identity + parameters in the content hash like any approved
 * content, and at send time runs the WhatsApp preflight
 * (opt-in state, billable classification, hard spend cap)
 * before a §9 ledger reservation is made under the action
 * key; the reservation settles on the outcome (confirmed →
 * settled, definitive failure → waived, unknown → charged at
 * the estimate until reconciled).
 */

export const TRANCHE_ONE_OPERATIONS = ['reply-public', 'moderate-hide', 'moderate-delete'] as const
export const SUPPORTED_OPERATIONS = [
  ...TRANCHE_ONE_OPERATIONS,
  'reply-private',
  'react',
  'template-message',
] as const
export type TrancheOneOperation = (typeof TRANCHE_ONE_OPERATIONS)[number]
export type SupportedOperation = (typeof SUPPORTED_OPERATIONS)[number]

const OPERATION_CAPABILITY: Record<SupportedOperation, InboundAction> = {
  'reply-public': 'replyPublic',
  'reply-private': 'replyPrivate',
  'moderate-hide': 'moderate',
  'moderate-delete': 'moderate',
  // A reaction is public engagement on an existing item; it is
  // gated on the same grant as a public reply.
  react: 'replyPublic',
  // A template send is a paid send by definition (per-message
  // charge); it is gated on the paidSpend capability, which for
  // WhatsApp stays policy-blocked until a hard cap is recorded.
  'template-message': 'paidSpend',
}

const SEND_LEASE_MS = 120_000

const id = (value: any): string => String(value?.id ?? value ?? '')
const record = (value: unknown): Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {}

const findById = async (payload: Payload, collection: string, rowId: string) =>
  payload.findByID({ collection: collection as never, id: rowId, depth: 0, overrideAccess: true })

const attemptsOf = (intent: any): Record<string, any>[] =>
  Array.isArray(intent.attempts) ? (intent.attempts as Record<string, any>[]) : []

async function patchIntent(
  payload: Payload,
  intent: any,
  data: Record<string, unknown>,
  attempt?: Record<string, any>,
) {
  const attempts = attempt ? [...attemptsOf(intent), attempt] : undefined
  const updated: any = await payload.update({
    collection: 'social-action-intents',
    id: intent.id,
    data: { ...data, ...(attempts ? { attempts } : {}) } as never,
    overrideAccess: true,
  })
  return updated
}

export type CreateActionIntentInput = {
  accountId: string
  conversationId: string
  operation: string
  /** The interaction item being replied to or moderated. */
  targetItemId: string
  /** Reply body for `reply-public` / `reply-private`; ignored for moderation operations. */
  body?: string
  /** Provider-shaped reaction value for `react` (an emoji for Discord/Telegram). */
  reaction?: string
  /** Approved template identity + body parameters for `template-message` (WhatsApp only). */
  template?: { name: string; language: string; parameters?: string[] }
  actorId: string
}

export async function createSocialActionIntent(payload: Payload, input: CreateActionIntentInput) {
  if (!(SUPPORTED_OPERATIONS as readonly string[]).includes(input.operation))
    throw new Error(
      `Operation ${input.operation} is not in the supported set (${SUPPORTED_OPERATIONS.join(', ')}); cold direct-message outreach is never an intent — intents answer existing conversations.`,
    )
  const operation = input.operation as SupportedOperation
  const account: any = await findById(payload, 'social-accounts', input.accountId)
  if (!account) throw new Error('Social account not found.')
  const conversation: any = await findById(payload, 'social-conversations', input.conversationId)
  if (!conversation) throw new Error('Social conversation not found.')
  if (id(conversation.account) !== id(account.id))
    throw new Error('Conversation does not belong to the given account.')
  const item: any = await findById(payload, 'social-interaction-items', input.targetItemId)
  if (!item) throw new Error('Target interaction item not found.')
  if (id(item.conversation) !== id(conversation.id))
    throw new Error('Target item does not belong to the given conversation.')
  if (item.deleted)
    throw new Error('Target item is deleted; a reply or moderation against it cannot be approved.')

  const isReply = operation === 'reply-public' || operation === 'reply-private'
  const body = isReply ? sanitizeInboundBody(input.body ?? '') : ''
  if (isReply && !body) throw new Error('A reply requires a non-empty body.')
  if (operation === 'reply-private' && conversation.channelType !== 'direct')
    throw new Error('A private reply can only target a direct (private) conversation.')
  if (operation === 'reply-public' && conversation.channelType === 'direct')
    throw new Error('A public reply cannot target a private conversation; use reply-private.')
  const reaction = operation === 'react' ? String(input.reaction ?? '').trim() : ''
  if (operation === 'react' && !reaction)
    throw new Error('A react intent requires the reaction value to apply.')

  // WhatsApp slice: a template intent binds the template
  // identity + parameters as its approved content. The stored
  // body is the honest rendered copy (the synced template text
  // with parameters substituted; a template that is not in the
  // local synced set renders as its named marker — never
  // invented text).
  let templateContent: {
    templateName: string
    templateLanguage: string
    templateParameters: string[]
    body: string
  } | null = null
  if (operation === 'template-message') {
    if (String(account.network) !== 'whatsapp')
      throw new Error('Template messages are a WhatsApp operation; this account is not WhatsApp.')
    if (conversation.channelType !== 'direct')
      throw new Error('A template message can only target a direct (private) conversation.')
    const name = String(input.template?.name ?? '').trim()
    const language = String(input.template?.language ?? '').trim()
    if (!name || !language)
      throw new Error('A template intent requires the template name and language.')
    const parameters = (input.template?.parameters ?? []).map((value) =>
      sanitizeInboundBody(String(value)),
    )
    const template = await findWhatsAppTemplate(payload, id(account.id), name, language)
    templateContent = {
      templateName: name,
      templateLanguage: language,
      templateParameters: parameters,
      body: template?.bodyText
        ? sanitizeInboundBody(renderTemplateBody(String(template.bodyText), parameters))
        : `[WhatsApp template: ${name}]`,
    }
  }

  const contentHash = templateContent
    ? sha256Hex(
        `${operation}:${item.remoteId}:${templateContent.templateName}:${templateContent.templateLanguage}:${templateContent.templateParameters.join('\u0001')}`,
      )
    : sha256Hex(`${operation}:${item.remoteId}:${body}:${reaction}`)
  const actionKey = `act_${sha256Hex(`${id(account.id)}:${id(conversation.id)}:${operation}:${item.remoteId}:${contentHash}`).slice(0, 40)}`

  const existing: any = await payload.find({
    collection: 'social-action-intents',
    where: { actionKey: { equals: actionKey } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs[0]) return existing.docs[0]

  const snapshot = computeInboundCapabilitySnapshot(account as Record<string, unknown>)
  const created: any = await payload.create({
    collection: 'social-action-intents',
    data: {
      site: id(account.site),
      account: account.id,
      conversation: conversation.id,
      actionKey,
      operation,
      contentHash,
      content: {
        body: templateContent ? templateContent.body : body,
        ...(operation === 'react' ? { reaction } : {}),
        ...(templateContent
          ? {
              templateName: templateContent.templateName,
              templateLanguage: templateContent.templateLanguage,
              templateParameters: templateContent.templateParameters,
            }
          : {}),
        targetItemId: String(item.id),
        targetRemoteId: String(item.remoteId),
      },
      actor: input.actorId,
      conversationVersion: Number(conversation.version ?? 1),
      state: 'draft',
      preflight: {
        capability: snapshot.actions[OPERATION_CAPABILITY[operation]],
        evaluatedAt: snapshot.evaluatedAt,
        phase: 'created',
      },
      attempts: [],
      retentionCategory: 'operational',
    } as never,
    overrideAccess: true,
  })
  return created
}

export async function approveSocialActionIntent(
  payload: Payload,
  intentId: string,
  actorId: string,
) {
  const intent: any = await findById(payload, 'social-action-intents', intentId)
  if (!intent) throw new Error('Action intent not found.')
  if (intent.state !== 'draft')
    throw new Error(`Only a draft intent can be approved (state is ${intent.state}).`)
  const conversation: any = await findById(payload, 'social-conversations', id(intent.conversation))
  if (!conversation) throw new Error('Conversation not found.')
  const account: any = await findById(payload, 'social-accounts', id(intent.account))
  const snapshot = computeInboundCapabilitySnapshot(account as Record<string, unknown>)
  return patchIntent(payload, intent, {
    state: 'approved',
    actor: actorId,
    // Approval binds to the conversation version as it stands NOW
    // (CONTRACTS §5 compare-and-set), not the version at drafting.
    conversationVersion: Number(conversation.version ?? 1),
    preflight: {
      capability: snapshot.actions[OPERATION_CAPABILITY[intent.operation as SupportedOperation]],
      evaluatedAt: snapshot.evaluatedAt,
      phase: 'approved',
    },
  })
}

export async function queueSocialActionIntent(payload: Payload, intentId: string) {
  const intent: any = await findById(payload, 'social-action-intents', intentId)
  if (!intent) throw new Error('Action intent not found.')
  if (intent.state !== 'approved')
    throw new Error(`Only an approved intent can be queued (state is ${intent.state}).`)
  const updated = await patchIntent(payload, intent, { state: 'queued' })
  await payload.jobs
    .queue({ task: 'social-action-execute', queue: 'operations', input: { intentId } })
    .catch(() => undefined)
  return updated
}

export async function cancelSocialActionIntent(
  payload: Payload,
  intentId: string,
  actorId: string,
) {
  const intent: any = await findById(payload, 'social-action-intents', intentId)
  if (!intent) throw new Error('Action intent not found.')
  if (!['draft', 'approved', 'queued'].includes(String(intent.state)))
    throw new Error(`A ${intent.state} intent cannot be canceled.`)
  return patchIntent(
    payload,
    intent,
    { state: 'canceled' },
    { kind: 'canceled', by: actorId, at: new Date().toISOString() },
  )
}

async function targetForIntent(
  payload: Payload,
  intent: any,
  conversation: any,
): Promise<{ target: EngagementTarget; item: any }> {
  const content = record(intent.content)
  const item: any = content.targetItemId
    ? await findById(payload, 'social-interaction-items', String(content.targetItemId))
    : null
  if (!item) throw new Error('Target interaction item no longer exists.')
  let authorProviderId: string | undefined
  if (item.participant) {
    const participant: any = await findById(
      payload,
      'social-external-participants',
      id(item.participant),
    ).catch(() => null)
    if (participant) authorProviderId = String(participant.providerActorId)
  }
  return {
    item,
    target: {
      itemRemoteId: String(item.remoteId),
      threadRemoteId: String(conversation.threadRemoteId),
      rootRemoteId: conversation.rootRemoteId ? String(conversation.rootRemoteId) : undefined,
      parentRemoteId: item.parentRemoteId ? String(item.parentRemoteId) : undefined,
      authorProviderId,
    },
  }
}

async function projectOutboundItem(
  payload: Payload,
  input: {
    account: any
    conversation: any
    intent: any
    remoteId: string
    remoteUrl?: string
    body: string
    completionKind: 'provider-confirmed' | 'operator-reported'
    now: Date
  },
) {
  const canonicalKey = `${id(input.account.id)}:${input.remoteId}`
  const existing: any = await payload.find({
    collection: 'social-interaction-items',
    where: { canonicalKey: { equals: canonicalKey } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (!existing.docs[0]) {
    await payload.create({
      collection: 'social-interaction-items',
      data: {
        site: id(input.account.site),
        account: input.account.id,
        conversation: input.conversation.id,
        canonicalKey,
        direction: 'outbound',
        remoteId: input.remoteId,
        body: sanitizeInboundBody(input.body),
        attachments: [],
        // Private conversations stay private end to end
        // (CONTRACTS §4): an outbound DM projects with private
        // visibility, never into public surfaces.
        visibility: input.conversation.channelType === 'direct' ? 'private' : 'public',
        moderationState: 'clear',
        deleted: false,
        version: 1,
        remoteAt: input.now.toISOString(),
        receipt: {
          provider: String(input.account.network),
          remoteUrl: input.remoteUrl ?? null,
          completionKind: input.completionKind,
          actionKey: String(input.intent.actionKey),
        },
        retentionCategory: 'interaction',
      } as never,
      overrideAccess: true,
    })
  }
  await payload.update({
    collection: 'social-conversations',
    id: input.conversation.id,
    data: {
      lastOutboundAt: input.now.toISOString(),
      version: Number(input.conversation.version ?? 1) + 1,
    } as never,
    overrideAccess: true,
  })
}

async function settleModerationOnItem(
  payload: Payload,
  item: any,
  operation: TrancheOneOperation,
  now: Date,
) {
  if (operation === 'moderate-hide') {
    await payload.update({
      collection: 'social-interaction-items',
      id: item.id,
      data: { moderationState: 'restricted' } as never,
      overrideAccess: true,
    })
  } else if (operation === 'moderate-delete') {
    await payload.update({
      collection: 'social-interaction-items',
      id: item.id,
      data: {
        moderationState: 'removed',
        deleted: true,
        body: '',
        tombstone: {
          deletedAt: now.toISOString(),
          remoteAt: item.remoteAt,
          version: Number(item.version ?? 1),
          moderatedByAction: true,
        },
      } as never,
      overrideAccess: true,
    })
  }
}

export type ExecuteActionIntentResult = {
  status: string
  note?: string
  remoteId?: string
}

export async function executeSocialActionIntent(
  payload: Payload,
  intentId: string,
  input: { workerId: string; now?: Date } = { workerId: 'social-action-execute' },
): Promise<ExecuteActionIntentResult> {
  const now = input.now ?? new Date()
  let intent: any = await findById(payload, 'social-action-intents', intentId)
  if (!intent) throw new Error('Action intent not found.')
  const state = String(intent.state)

  // Terminal and quarantined states are no-ops: a duplicate job
  // delivery or an operator re-click can never double-send (A10).
  if (['confirmed', 'failed', 'canceled', 'manual-handoff'].includes(state))
    return { status: state, note: 'terminal-noop' }
  if (state === 'unknown')
    return {
      status: 'unknown',
      note: 'quarantined: reconcile or record a reviewed manual disposition; never blind-retry',
    }
  if (state === 'draft') return { status: 'draft', note: 'not-approved' }
  if (state === 'sending') {
    const lastClaim = [...attemptsOf(intent)]
      .reverse()
      .find((attempt) => attempt.kind === 'claim') as Record<string, any> | undefined
    const leaseUntil = lastClaim?.leaseUntil ? Date.parse(String(lastClaim.leaseUntil)) : NaN
    if (Number.isFinite(leaseUntil) && leaseUntil > now.getTime())
      return { status: 'sending', note: 'leased' }
    // Expired lease: the claimant died mid-send. The outcome is
    // unproven — quarantine as unknown rather than resending.
    intent = await patchIntent(
      payload,
      intent,
      {
        state: 'unknown',
        receipt: {
          kind: 'unknown',
          message:
            'The send lease expired mid-flight; the provider outcome is unproven. Reconcile before any disposition.',
          quarantinedAt: now.toISOString(),
        },
      },
      { kind: 'lease-expired', at: now.toISOString() },
    )
    return { status: 'unknown', note: 'lease-expired-quarantined' }
  }

  // Claim: approved | queued → sending, with the lease recorded in
  // the attempt log (the intent record has no lease columns; the
  // log is the durable claim).
  intent = await patchIntent(
    payload,
    intent,
    { state: 'sending' },
    {
      kind: 'claim',
      leaseOwner: input.workerId,
      leaseUntil: new Date(now.getTime() + SEND_LEASE_MS).toISOString(),
      at: now.toISOString(),
    },
  )

  const failWith = async (kind: string, message: string, extra?: Record<string, any>) => {
    await patchIntent(
      payload,
      intent,
      { state: 'failed', receipt: { kind, message, at: now.toISOString(), ...extra } },
      { kind, message, at: now.toISOString() },
    )
    return { status: 'failed', note: kind } as ExecuteActionIntentResult
  }

  const account: any = await findById(payload, 'social-accounts', id(intent.account))
  const conversation: any = await findById(payload, 'social-conversations', id(intent.conversation))
  if (!account || !conversation)
    return failWith('target-missing', 'The intent account or conversation no longer exists.')

  // Capability re-evaluated AT SEND (CONTRACTS §1): approval-time
  // state is never trusted for the actual dispatch.
  const operation = String(intent.operation) as SupportedOperation
  const snapshot = computeInboundCapabilitySnapshot(account as Record<string, unknown>)
  const cell = snapshot.actions[OPERATION_CAPABILITY[operation]]
  if (!cell?.effective)
    return failWith(
      'capability-blocked',
      cell?.safeFailureReason ??
        'The action is not effectively permitted for this connection at send time.',
      { capability: cell ?? null },
    )

  // Compare-and-set on the conversation version (CONTRACTS §5):
  // the conversation moved since approval — no send; the intent
  // returns to draft for a fresh, informed approval.
  if (Number(conversation.version ?? 1) !== Number(intent.conversationVersion)) {
    await patchIntent(
      payload,
      intent,
      { state: 'draft' },
      {
        kind: 'version-conflict',
        expected: Number(intent.conversationVersion),
        actual: Number(conversation.version ?? 1),
        at: now.toISOString(),
      },
    )
    return { status: 'draft', note: 'version-conflict-reapproval-required' }
  }

  // Provider policy window closed while queued: hold as failed
  // with the reason shown — never reroute to another channel
  // (charter §11 failure model). Template messages are exempt
  // by design: an approved template IS the provider-sanctioned
  // send outside the window (WhatsApp slice), and its own
  // opt-in + spend preflight below gates it instead.
  if (
    operation !== 'template-message' &&
    conversation.policyExpiresAt &&
    Date.parse(String(conversation.policyExpiresAt)) <= now.getTime()
  )
    return failWith(
      'policy-expired',
      'The provider reply window for this conversation has expired; the action was not sent.',
    )

  const adapter = engagementAdapterFor(String(account.network))
  if (!adapter)
    return failWith(
      'adapter-not-registered',
      `No engagement adapter is registered for ${String(account.network)}; the action stays disabled.`,
    )

  const { target, item } = await targetForIntent(payload, intent, conversation)
  const context = engagementContextForAccount(account as Record<string, any>)
  const content = record(intent.content)
  const body = typeof content.body === 'string' ? content.body : ''

  // WhatsApp slice: opt-in + spend preflight at send time, then
  // the §9 ledger reservation under the action key — both
  // BEFORE dispatch, so a refused send never reaches the
  // provider and a dispatched send is always accounted. The
  // reservation settles on the outcome below.
  let whatsappBillable: WhatsAppBillable | null = null
  const settleSpend = async (status: 'settled' | 'unknown' | 'waived'): Promise<void> => {
    if (whatsappBillable)
      await settleWhatsAppSpend(payload, String(intent.actionKey), status).catch(() => undefined)
  }
  if (
    String(account.network) === 'whatsapp' &&
    (operation === 'reply-private' || operation === 'template-message')
  ) {
    const preflight = await whatsappSendPreflight(payload, {
      account,
      target,
      operation,
      now,
    })
    if (!preflight.ok) return failWith(preflight.kind, preflight.message)
    whatsappBillable = preflight.billable
    await reserveWhatsAppSpend(payload, {
      account,
      intentKey: String(intent.actionKey),
      category: preflight.billable.category,
      estimatedUsd: preflight.billable.estimatedUsd,
      note: preflight.billable.reason,
    })
  }

  let outcome: EngagementSendOutcome
  if (operation === 'reply-public')
    outcome = await adapter.replyPublic(context, target, body, String(intent.actionKey))
  else if (operation === 'template-message')
    outcome = adapter.templateMessage
      ? await adapter.templateMessage(
          context,
          target,
          {
            name: typeof content.templateName === 'string' ? content.templateName : '',
            language: typeof content.templateLanguage === 'string' ? content.templateLanguage : '',
            parameters: Array.isArray(content.templateParameters)
              ? content.templateParameters.map((value) => String(value))
              : [],
          },
          String(intent.actionKey),
        )
      : {
          kind: 'unsupported',
          reason: `The ${String(account.network)} adapter documents no template-message surface; the action stays disabled.`,
        }
  else if (operation === 'reply-private')
    outcome = adapter.replyPrivate
      ? await adapter.replyPrivate(context, target, body, String(intent.actionKey))
      : {
          kind: 'unsupported',
          reason: `The ${String(account.network)} adapter documents no private reply surface; the action stays disabled.`,
        }
  else if (operation === 'react')
    outcome = adapter.react
      ? await adapter.react(
          context,
          target,
          typeof content.reaction === 'string' ? content.reaction : '',
          String(intent.actionKey),
        )
      : {
          kind: 'unsupported',
          reason: `The ${String(account.network)} adapter documents no reaction surface; the action stays disabled.`,
        }
  else
    outcome = await adapter.moderate(
      context,
      target,
      operation === 'moderate-hide' ? 'hide' : 'delete',
    )

  if (outcome.kind === 'unsupported') {
    await settleSpend('waived')
    return failWith('unsupported', outcome.reason)
  }
  if (outcome.kind === 'failed') {
    // A definitive provider refusal bills nothing (§9: waived).
    await settleSpend('waived')
    return failWith('provider-failed', outcome.message, {
      retryAfterSeconds: outcome.retryAfterSeconds,
      providerCode: outcome.providerCode,
    })
  }
  if (outcome.kind === 'unknown') {
    // An unproven outcome stays charged at the estimate until
    // reconciled (§9) — the reservation is never silently freed.
    await settleSpend('unknown')
    await patchIntent(
      payload,
      intent,
      {
        state: 'unknown',
        receipt: { kind: 'unknown', message: outcome.message, quarantinedAt: now.toISOString() },
      },
      { kind: 'send-unknown', message: outcome.message, at: now.toISOString() },
    )
    return { status: 'unknown', note: 'quarantined' }
  }
  await settleSpend('settled')

  // Confirmed: only here does a genuine provider ID exist (A10).
  await patchIntent(
    payload,
    intent,
    {
      state: 'confirmed',
      completionKind: 'provider-confirmed',
      receipt: {
        kind: 'provider-confirmed',
        remoteId: outcome.remoteId,
        remoteUrl: outcome.remoteUrl ?? null,
        confirmedAt: now.toISOString(),
        provider: String(account.network),
      },
    },
    { kind: 'send-confirmed', remoteId: outcome.remoteId, at: now.toISOString() },
  )
  if (
    operation === 'reply-public' ||
    operation === 'reply-private' ||
    operation === 'template-message'
  ) {
    await projectOutboundItem(payload, {
      account,
      conversation,
      intent,
      remoteId: outcome.remoteId,
      remoteUrl: outcome.remoteUrl,
      body,
      completionKind: 'provider-confirmed',
      now,
    })
  } else if (operation === 'react') {
    // A reaction is not an item: nothing projects. The
    // conversation still records outbound activity so its
    // version and last-outbound marker stay truthful.
    await payload.update({
      collection: 'social-conversations',
      id: conversation.id,
      data: {
        lastOutboundAt: now.toISOString(),
        version: Number(conversation.version ?? 1) + 1,
      } as never,
      overrideAccess: true,
    })
  } else {
    await settleModerationOnItem(payload, item, operation, now)
  }
  return { status: 'confirmed', remoteId: outcome.remoteId }
}

export async function reconcileSocialActionIntent(
  payload: Payload,
  intentId: string,
  input: { now?: Date } = {},
): Promise<ExecuteActionIntentResult> {
  const now = input.now ?? new Date()
  const intent: any = await findById(payload, 'social-action-intents', intentId)
  if (!intent) throw new Error('Action intent not found.')
  if (intent.state !== 'unknown') return { status: String(intent.state), note: 'not-quarantined' }
  if (intent.operation !== 'reply-public' && intent.operation !== 'reply-private')
    return {
      status: 'unknown',
      note: 'reconciliation is defined for replies (public and private); moderation and reactions settle through reviewed manual disposition',
    }

  const account: any = await findById(payload, 'social-accounts', id(intent.account))
  const conversation: any = await findById(payload, 'social-conversations', id(intent.conversation))
  if (!account || !conversation) return { status: 'unknown', note: 'target-missing' }
  const adapter = engagementAdapterFor(String(account.network))
  if (!adapter) return { status: 'unknown', note: 'adapter-not-registered' }
  if (intent.operation === 'reply-private' && !adapter.reconcilePrivateReply)
    return {
      status: 'unknown',
      note: 'the adapter documents no private-reply reconciliation; the outcome stays quarantined',
    }

  const { target } = await targetForIntent(payload, intent, conversation)
  const content = record(intent.content)
  const body = typeof content.body === 'string' ? content.body : ''
  const claimedAt = [...attemptsOf(intent)].find((attempt) => attempt.kind === 'claim')?.at
  const reconcileInput = {
    sinceIso: typeof claimedAt === 'string' ? claimedAt : undefined,
  }
  const outcome =
    intent.operation === 'reply-private'
      ? await adapter.reconcilePrivateReply!(
          engagementContextForAccount(account as Record<string, any>),
          target,
          body,
          String(intent.actionKey),
          reconcileInput,
        )
      : await adapter.reconcileReply(
          engagementContextForAccount(account as Record<string, any>),
          target,
          body,
          String(intent.actionKey),
          reconcileInput,
        )
  if (outcome.kind !== 'confirmed') {
    await patchIntent(
      payload,
      intent,
      {},
      {
        kind: 'reconcile',
        outcome: outcome.kind,
        message: outcome.kind === 'unsupported' ? outcome.reason : outcome.message,
        at: now.toISOString(),
      },
    )
    return { status: 'unknown', note: 'still-quarantined' }
  }
  await patchIntent(
    payload,
    intent,
    {
      state: 'confirmed',
      completionKind: 'provider-confirmed',
      receipt: {
        kind: 'provider-confirmed',
        reconciled: true,
        remoteId: outcome.remoteId,
        remoteUrl: outcome.remoteUrl ?? null,
        confirmedAt: now.toISOString(),
        provider: String(account.network),
      },
    },
    { kind: 'reconcile-confirmed', remoteId: outcome.remoteId, at: now.toISOString() },
  )
  await projectOutboundItem(payload, {
    account,
    conversation,
    intent,
    remoteId: outcome.remoteId,
    remoteUrl: outcome.remoteUrl,
    body,
    completionKind: 'provider-confirmed',
    now,
  })
  return { status: 'confirmed', remoteId: outcome.remoteId }
}

export async function handoffSocialActionIntent(
  payload: Payload,
  intentId: string,
  input: { actorId: string; note?: string; now?: Date },
) {
  const now = input.now ?? new Date()
  const intent: any = await findById(payload, 'social-action-intents', intentId)
  if (!intent) throw new Error('Action intent not found.')
  if (!['approved', 'queued', 'unknown'].includes(String(intent.state)))
    throw new Error(`A ${intent.state} intent cannot move to manual handoff.`)
  return patchIntent(
    payload,
    intent,
    {
      state: 'manual-handoff',
      receipt: {
        kind: 'manual-handoff',
        note: input.note ?? 'Operator will perform this action in the native provider surface.',
        by: input.actorId,
        at: now.toISOString(),
      },
    },
    { kind: 'manual-handoff', by: input.actorId, at: now.toISOString() },
  )
}

/**
 * Reviewed manual disposition of a handed-off (or quarantined)
 * intent. The state stays `manual-handoff` and `completionKind`
 * becomes `operator-reported` — permanently distinguishable from
 * provider-confirmed (A10). If the operator supplies the remote
 * ID they created natively, the outbound item is projected with
 * the operator-reported receipt.
 */
export async function completeSocialActionIntentManually(
  payload: Payload,
  intentId: string,
  input: { actorId: string; note: string; remoteId?: string; remoteUrl?: string; now?: Date },
) {
  const now = input.now ?? new Date()
  const intent: any = await findById(payload, 'social-action-intents', intentId)
  if (!intent) throw new Error('Action intent not found.')
  if (!['manual-handoff', 'unknown'].includes(String(intent.state)))
    throw new Error(`A ${intent.state} intent cannot be completed manually.`)
  const updated = await patchIntent(
    payload,
    intent,
    {
      state: 'manual-handoff',
      completionKind: 'operator-reported',
      receipt: {
        kind: 'operator-reported',
        note: input.note,
        remoteId: input.remoteId ?? null,
        remoteUrl: input.remoteUrl ?? null,
        reportedBy: input.actorId,
        reportedAt: now.toISOString(),
      },
    },
    { kind: 'manual-completion', by: input.actorId, at: now.toISOString() },
  )
  if (
    input.remoteId &&
    (intent.operation === 'reply-public' ||
      intent.operation === 'reply-private' ||
      intent.operation === 'template-message')
  ) {
    const account: any = await findById(payload, 'social-accounts', id(intent.account))
    const conversation: any = await findById(
      payload,
      'social-conversations',
      id(intent.conversation),
    )
    if (account && conversation) {
      const content = record(intent.content)
      await projectOutboundItem(payload, {
        account,
        conversation,
        intent,
        remoteId: input.remoteId,
        remoteUrl: input.remoteUrl,
        body: typeof content.body === 'string' ? content.body : '',
        completionKind: 'operator-reported',
        now,
      })
    }
  }
  return updated
}
