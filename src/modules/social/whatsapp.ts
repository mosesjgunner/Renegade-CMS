/* eslint-disable @typescript-eslint/no-explicit-any -- Payload relationship normalization at the runtime boundary */
import type { Payload } from 'payload'

import { socialFetch } from './dispatch-boundary'
import {
  engagementContextForAccount,
  type EngagementContext,
  type EngagementTarget,
} from './engagement'
import type { NormalizedInboundItem } from './inbound'
import {
  classifyWhatsAppBillable,
  templateParameterCount,
  WHATSAPP_PRICING_AS_OF,
  whatsappKeywordKind,
  type WhatsAppBillable,
} from './whatsapp-rules'

/**
 * WhatsApp slice — payload-touching service (pre-clear adopted
 * 2026-12-19; CONTRACTS §§1/4/5/9).
 *
 * Owns the three records the slice adds on top of SOI-02/04/05:
 *   - opt-in state (`social-whatsapp-opt-ins`): captured at
 *     projection time from inbound messages and STOP/START
 *     keywords, or recorded by an operator; a template send
 *     refuses anyone without an opted-in row, and an
 *     opted-out/blocked row refuses every send;
 *   - approved templates (`social-whatsapp-templates`): synced
 *     from the owner's own WABA — creating and submitting
 *     templates stays in Meta's tools, marketing templates are
 *     refused at sync, unapproved templates are never stored;
 *   - the spend ledger (`social-api-spend`, the CONTRACTS §9
 *     record SOI-13A built): every WhatsApp send reserves
 *     against the action key before dispatch and settles on the
 *     outcome — confirmed settles at the estimate, a definitive
 *     failure waives, an unknown outcome stays charged at the
 *     estimate until reconciled. The owner-set hard cap lives
 *     on the account's `transportBudget.monthlyCapUsd`, the
 *     same posture as the X cap (Q2): no cap recorded, no paid
 *     send path activates.
 *
 * Phone numbers are PII: this module never logs one, and list
 * surfaces mask them (whatsapp-rules.maskPhoneNumber).
 */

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

/* ------------------------------ opt-ins ------------------------------ */

export type WhatsAppOptInStatus = 'opted-in' | 'opted-out' | 'blocked'
export type WhatsAppOptInSource = 'inbound-message' | 'operator-recorded' | 'import'

export async function recordWhatsAppOptIn(
  payload: Payload,
  input: {
    account: any
    phoneNumber: string
    status: WhatsAppOptInStatus
    source: WhatsAppOptInSource
    participantId?: string
    note?: string
    now?: Date
  },
): Promise<any> {
  const now = input.now ?? new Date()
  const existing = await findOne(payload, 'social-whatsapp-opt-ins', {
    and: [
      { account: { equals: input.account.id } },
      { phoneNumber: { equals: input.phoneNumber } },
    ],
  })
  const data = {
    status: input.status,
    source: input.source,
    recordedAt: now.toISOString(),
    ...(input.participantId ? { participant: input.participantId } : {}),
    ...(input.note ? { note: input.note } : {}),
  }
  if (existing)
    return payload.update({
      collection: 'social-whatsapp-opt-ins',
      id: existing.id,
      data: data as never,
      overrideAccess: true,
    })
  return payload.create({
    collection: 'social-whatsapp-opt-ins',
    data: {
      site: id(input.account.site),
      account: input.account.id,
      phoneNumber: input.phoneNumber,
      retentionCategory: 'operational',
      ...data,
    } as never,
    overrideAccess: true,
  })
}

export async function whatsAppOptInFor(
  payload: Payload,
  accountId: string,
  phoneNumber: string,
): Promise<any | null> {
  return findOne(payload, 'social-whatsapp-opt-ins', {
    and: [{ account: { equals: accountId } }, { phoneNumber: { equals: phoneNumber } }],
  })
}

/**
 * Projection hook (registered for `whatsapp` in
 * engagement-whatsapp.ts): opt-in capture lands WITH the
 * projection, so a stop is effective before any later send is
 * attempted. A first inbound message records the engagement
 * basis (source `inbound-message`); a STOP keyword flips the
 * record to opted-out and a START keyword flips it back —
 * immediately, at projection time. A plain message NEVER
 * resurrects an opted-out or blocked record.
 */
export async function applyWhatsAppInboundHook(
  payload: Payload,
  input: {
    account: any
    item: NormalizedInboundItem
    participantId?: string
    now: Date
  },
): Promise<void> {
  const { account, item } = input
  if (!item.participant) return
  const phoneNumber = item.participant.providerActorId
  if (!phoneNumber) return
  const keyword = whatsappKeywordKind(item.body ?? '')
  if (keyword === 'stop') {
    await recordWhatsAppOptIn(payload, {
      account,
      phoneNumber,
      status: 'opted-out',
      source: 'inbound-message',
      participantId: input.participantId,
      note: 'STOP keyword received; honored at projection time.',
      now: input.now,
    })
    return
  }
  if (keyword === 'start') {
    await recordWhatsAppOptIn(payload, {
      account,
      phoneNumber,
      status: 'opted-in',
      source: 'inbound-message',
      participantId: input.participantId,
      note: 'START keyword received; opt-in restored.',
      now: input.now,
    })
    return
  }
  const existing = await whatsAppOptInFor(payload, id(account.id), phoneNumber)
  if (!existing)
    await recordWhatsAppOptIn(payload, {
      account,
      phoneNumber,
      status: 'opted-in',
      source: 'inbound-message',
      participantId: input.participantId,
      note: 'First inbound message from this contact.',
      now: input.now,
    })
}

/* --------------------------- template sync --------------------------- */

const graphBase = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  return (
    credentials.graphBase ||
    credentials.service ||
    'https://graph.facebook.com/v20.0'
  ).replace(/\/+$/, '')
}

const accessToken = (context: EngagementContext): string => {
  const credentials = context.credentials ?? {}
  const token = credentials.accessToken || credentials.pageToken || ''
  if (!token)
    throw new Error('Reconnect the WhatsApp account with an access token for the Cloud API.')
  return token
}

export type WhatsAppTemplateSyncResult = {
  synced: number
  removed: number
  skippedMarketing: number
  skippedNotApproved: number
}

/**
 * Sync the account's approved utility/authentication templates
 * from the owner's own WABA. Local rows that no longer come
 * back approved are removed — the stored set is the sendable
 * set, never a museum of what Meta once approved.
 */
export async function syncWhatsAppTemplates(
  payload: Payload,
  account: any,
  now = new Date(),
): Promise<WhatsAppTemplateSyncResult> {
  const context = engagementContextForAccount(account as Record<string, any>)
  const credentials = context.credentials ?? {}
  const wabaId = credentials.wabaId || credentials.waba_id || ''
  if (!wabaId)
    throw new Error(
      'Template sync requires the WhatsApp Business Account id (wabaId) in the account credentials.',
    )
  const fetched: any[] = []
  let url: string | null =
    `${graphBase(context)}/${wabaId}/message_templates?fields=name,language,category,status,components&limit=100`
  for (let page = 0; page < 5 && url; page += 1) {
    const response: Response = await socialFetch(url, {
      headers: { Authorization: `Bearer ${accessToken(context)}` },
    })
    const data: any = await response.json().catch(() => null)
    if (!response.ok)
      throw new Error(
        `WhatsApp template sync failed: HTTP ${response.status} ${String(data?.error?.message ?? '')}`.trim(),
      )
    fetched.push(...((data?.data ?? []) as any[]))
    url = typeof data?.paging?.next === 'string' ? data.paging.next : null
  }

  const result: WhatsAppTemplateSyncResult = {
    synced: 0,
    removed: 0,
    skippedMarketing: 0,
    skippedNotApproved: 0,
  }
  const sendableKeys = new Set<string>()
  for (const template of fetched) {
    const name = typeof template?.name === 'string' ? template.name : ''
    const language = typeof template?.language === 'string' ? template.language : ''
    if (!name || !language) continue
    if (String(template?.status ?? '') !== 'APPROVED') {
      result.skippedNotApproved += 1
      continue
    }
    const category = String(template?.category ?? '').toUpperCase()
    if (category === 'MARKETING') {
      result.skippedMarketing += 1
      continue
    }
    if (category !== 'UTILITY' && category !== 'AUTHENTICATION') {
      result.skippedNotApproved += 1
      continue
    }
    const body = (template.components ?? []).find(
      (component: any) => String(component?.type ?? '') === 'BODY',
    )
    const bodyText = typeof body?.text === 'string' ? body.text : ''
    const key = `${name}:${language}`
    sendableKeys.add(key)
    const existing = await findOne(payload, 'social-whatsapp-templates', {
      and: [
        { account: { equals: account.id } },
        { name: { equals: name } },
        { language: { equals: language } },
      ],
    })
    const data = {
      category: category === 'UTILITY' ? 'utility' : 'authentication',
      bodyText,
      parameterCount: templateParameterCount(bodyText),
      syncedAt: now.toISOString(),
    }
    if (existing)
      await payload.update({
        collection: 'social-whatsapp-templates',
        id: existing.id,
        data: data as never,
        overrideAccess: true,
      })
    else
      await payload.create({
        collection: 'social-whatsapp-templates',
        data: {
          site: id(account.site),
          account: account.id,
          name,
          language,
          retentionCategory: 'operational',
          ...data,
        } as never,
        overrideAccess: true,
      })
    result.synced += 1
  }

  const stored: any = await payload.find({
    collection: 'social-whatsapp-templates',
    where: { account: { equals: account.id } },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  for (const row of stored.docs as any[]) {
    if (!sendableKeys.has(`${String(row.name)}:${String(row.language)}`)) {
      await payload.delete({
        collection: 'social-whatsapp-templates',
        id: row.id,
        overrideAccess: true,
      })
      result.removed += 1
    }
  }
  return result
}

export async function findWhatsAppTemplate(
  payload: Payload,
  accountId: string,
  name: string,
  language: string,
): Promise<any | null> {
  return findOne(payload, 'social-whatsapp-templates', {
    and: [
      { account: { equals: accountId } },
      { name: { equals: name } },
      { language: { equals: language } },
    ],
  })
}

/* ---------------------------- spend ledger ---------------------------- */

export type WhatsAppMonthLedger = {
  /** USD committed this month: reserved + settled + unknown, at actual ?? estimate (§9). */
  committedUsd: number
  /** Committed service replies this month (the free-tier counter). */
  serviceReplies: number
  /** Committed sends this month that carry a charge (estimate or actual above zero). */
  billableSends: number
}

export async function whatsappMonthLedger(
  payload: Payload,
  accountId: string,
  now = new Date(),
): Promise<WhatsAppMonthLedger> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
  const rows: any = await payload.find({
    collection: 'social-api-spend',
    where: {
      and: [
        { account: { equals: accountId } },
        { network: { equals: 'whatsapp' } },
        { createdAt: { greater_than_equal: monthStart } },
      ],
    },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  let committedUsd = 0
  let serviceReplies = 0
  let billableSends = 0
  for (const row of rows.docs as any[]) {
    if (row.status === 'waived') continue
    const amount = Number(row.actualUsd ?? row.estimatedUsd ?? 0)
    committedUsd += amount
    if (amount > 0) billableSends += 1
    if (row.actionCategory === 'service-reply') serviceReplies += 1
  }
  return { committedUsd, serviceReplies, billableSends }
}

/**
 * Reserve one send against the §9 ledger under the intent's
 * action key. The key is unique: a re-execution finds the
 * existing row instead of reserving twice (CONTRACTS §9 — no
 * retry may double-spend).
 */
export async function reserveWhatsAppSpend(
  payload: Payload,
  input: {
    account: any
    intentKey: string
    category: 'service-reply' | 'template-message'
    estimatedUsd: number
    note: string
  },
): Promise<any> {
  const existing = await findOne(payload, 'social-api-spend', {
    intentKey: { equals: input.intentKey },
  })
  if (existing) return existing
  try {
    return await payload.create({
      collection: 'social-api-spend',
      data: {
        site: id(input.account.site),
        account: input.account.id,
        network: 'whatsapp',
        actionCategory: input.category,
        transport: 'direct-api',
        intentKey: input.intentKey,
        estimatedUsd: input.estimatedUsd,
        status: 'reserved',
        pricingAsOf: WHATSAPP_PRICING_AS_OF,
        note: input.note,
      } as never,
      overrideAccess: true,
    })
  } catch {
    // Unique-key race: the row exists, which is the guarantee.
    return findOne(payload, 'social-api-spend', { intentKey: { equals: input.intentKey } })
  }
}

/**
 * Settle a reservation on the send outcome: confirmed →
 * `settled` at the estimate (the provider bills the install
 * owner's own Meta account; the estimate is the ledger's
 * actual until the owner reconciles against Meta's invoice),
 * definitive failure → `waived`, unknown → `unknown` (charged
 * at the estimate until reconciled, §9).
 */
export async function settleWhatsAppSpend(
  payload: Payload,
  intentKey: string,
  status: 'settled' | 'unknown' | 'waived',
): Promise<void> {
  const row = await findOne(payload, 'social-api-spend', {
    intentKey: { equals: intentKey },
  })
  if (!row || row.status === status) return
  await payload.update({
    collection: 'social-api-spend',
    id: row.id,
    data: { status } as never,
    overrideAccess: true,
  })
}

/* ----------------------------- send preflight ----------------------------- */

export type WhatsAppPreflight =
  | { ok: true; phoneNumber: string; billable: WhatsAppBillable }
  | { ok: false; kind: string; message: string }

/**
 * The WhatsApp send preflight, run by the action-intent
 * executor at send time (never trusted from approval time):
 * opt-in state first, then billable classification, then the
 * hard cap. Any refusal settles the intent failed with the
 * reason and nothing is sent.
 */
export async function whatsappSendPreflight(
  payload: Payload,
  input: {
    account: any
    target: EngagementTarget
    operation: 'reply-private' | 'template-message'
    now?: Date
  },
): Promise<WhatsAppPreflight> {
  const now = input.now ?? new Date()
  const phoneNumber = input.target.authorProviderId ?? input.target.threadRemoteId
  if (!phoneNumber)
    return {
      ok: false,
      kind: 'target-missing',
      message: 'The WhatsApp target carries no recipient identity; nothing was sent.',
    }
  const optIn = await whatsAppOptInFor(payload, id(input.account.id), phoneNumber)
  if (optIn?.status === 'blocked')
    return {
      ok: false,
      kind: 'opt-in-blocked',
      message: 'This contact has blocked the business number; no send is attempted.',
    }
  if (optIn?.status === 'opted-out')
    return {
      ok: false,
      kind: 'opt-in-blocked',
      message:
        'This contact opted out; sends are refused until they opt in again (a START keyword or a new recorded opt-in).',
    }
  if (input.operation === 'template-message' && optIn?.status !== 'opted-in')
    return {
      ok: false,
      kind: 'opt-in-missing',
      message:
        'No recorded opt-in exists for this contact; template messages require one (Meta policy and the adopted pre-clear). Nothing was sent.',
    }

  const budget = record(input.account.transportBudget)
  const rate = (value: unknown): number | undefined =>
    typeof value === 'number' && value > 0 ? value : undefined
  const ledger = await whatsappMonthLedger(payload, id(input.account.id), now)
  const billable = classifyWhatsAppBillable({
    kind: input.operation === 'template-message' ? 'template' : 'service-reply',
    monthServiceReplies: ledger.serviceReplies,
    templateRateUsd: rate(budget.whatsappTemplateRateUsd),
    serviceRateUsd: rate(budget.whatsappServiceRateUsd),
  })
  if (billable.billable) {
    const cap = rate(budget.monthlyCapUsd)
    if (cap === undefined)
      return {
        ok: false,
        kind: 'budget-cap-missing',
        message:
          'No hard monthly spend cap is recorded for this account (transportBudget.monthlyCapUsd); paid WhatsApp sends stay off until the owner sets one. Nothing was sent.',
      }
    if (ledger.committedUsd + billable.estimatedUsd > cap)
      return {
        ok: false,
        kind: 'budget-cap',
        message: `This send (estimated $${billable.estimatedUsd.toFixed(4)}) would exceed the account's monthly cap of $${cap.toFixed(2)} (already $${ledger.committedUsd.toFixed(4)} committed this month). Nothing was sent.`,
      }
  }
  return { ok: true, phoneNumber, billable }
}
