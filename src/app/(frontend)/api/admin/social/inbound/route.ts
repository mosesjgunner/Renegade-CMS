import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import {
  checkOperatorRecordAccess,
  resolveOperatorGrantContext,
} from '@/modules/operations/operator-grants'
import { computeInboundCapabilitySnapshot } from '@/modules/social/inbound-capabilities'
import { verifySocialAccountInbound } from '@/modules/social/inbound-capabilities'
import { toRedactedSocialAccountView } from '@/modules/social/account-view'
import {
  approveSocialActionIntent,
  cancelSocialActionIntent,
  completeSocialActionIntentManually,
  createSocialActionIntent,
  executeSocialActionIntent,
  handoffSocialActionIntent,
  queueSocialActionIntent,
  reconcileSocialActionIntent,
} from '@/modules/social/action-intents'
import {
  recordWhatsAppOptIn,
  syncWhatsAppTemplates,
  whatsappMonthLedger,
  whatsAppOptInFor,
} from '@/modules/social/whatsapp'
import { maskPhoneNumber, whatsappWindowState } from '@/modules/social/whatsapp-rules'
import '@/modules/social/engagement-register'
import { queueJobGuarded } from '@/modules/operations/job-admission'

/**
 * SOI-02 — inbound diagnostics + account verification (the
 * connection capability check surface, CONTRACTS §1/§6).
 *
 * GET returns, per account the operator may see: the per-action
 * capability snapshot (documented ∩ granted ∩ operator-permitted ∩
 * policy ∩ budget, with the honest reason for every blocked action)
 * and the account's sync checkpoints (status, last success, last
 * complete coverage — stale data reads as stale, never as current).
 * POST `verify-account` re-evaluates one account and records the
 * outcome on its diagnostics; POST `poll-now` queues a bounded poll
 * job for one stream. Secrets never leave the server: account rows
 * pass through the redacted view, and verification results carry
 * reasons, never credentials.
 */

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

export async function GET(request: Request) {
  try {
    const payload = await getPayload({ config: configPromise })
    const auth = await payload.auth({ headers: request.headers })
    const grant = await resolveOperatorGrantContext(payload, auth?.user)
    if (!grant.authorized) return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })

    const { searchParams } = new URL(request.url)
    const siteId = searchParams.get('siteId')
    if (siteId && !grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId))
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator access to this site.' },
        { status: 403 },
      )
    const where = siteId
      ? { site: { equals: siteId } }
      : grant.isGlobalOwner
        ? undefined
        : { site: { in: grant.authorizedSiteIds } }

    const accounts = await payload.find({
      collection: 'social-accounts',
      where,
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })
    const checkpoints = await payload.find({
      collection: 'social-sync-checkpoints',
      where,
      limit: 200,
      depth: 0,
      overrideAccess: true,
    })
    const checkpointsByAccount = new Map<string, Record<string, unknown>[]>()
    for (const checkpoint of checkpoints.docs as unknown as Record<string, unknown>[]) {
      const accountId = String(
        (checkpoint.account as { id?: unknown })?.id ?? checkpoint.account ?? '',
      )
      const list = checkpointsByAccount.get(accountId) ?? []
      list.push({
        stream: checkpoint.stream,
        status: checkpoint.status,
        lastSuccessAt: checkpoint.lastSuccessAt ?? null,
        lastCompleteCoverageAt: checkpoint.lastCompleteCoverageAt ?? null,
        nextRunAt: checkpoint.nextRunAt ?? null,
        backlog: checkpoint.backlog ?? 0,
        lastError: checkpoint.lastError ?? null,
      })
      checkpointsByAccount.set(accountId, list)
    }

    return NextResponse.json({
      accounts: (accounts.docs as unknown as Record<string, unknown>[]).map((account) => {
        const view = toRedactedSocialAccountView(account)
        const snapshot = computeInboundCapabilitySnapshot(account)
        return {
          ...view,
          inboundCapabilities: snapshot.actions,
          inboundVerification: record(record(account.diagnostics).inboundVerification),
          syncCheckpoints: checkpointsByAccount.get(String(account.id)) ?? [],
        }
      }),
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to query inbound state.' },
      { status: 500 },
    )
  }
}

export async function POST(request: Request) {
  try {
    const payload = await getPayload({ config: configPromise })
    const auth = await payload.auth({ headers: request.headers })
    const grant = await resolveOperatorGrantContext(payload, auth?.user)
    if (!grant.authorized) return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })

    const body = (await request.json().catch(() => null)) as {
      action?: string
      accountId?: string
      stream?: string
      conversationId?: string
      targetItemId?: string
      operation?: string
      intentId?: string
      note?: string
      remoteId?: string
      remoteUrl?: string
      replyBody?: string
      reaction?: string
      templateName?: string
      templateLanguage?: string
      templateParameters?: string[]
      optInStatus?: string
    } | null
    if (!body?.action) return NextResponse.json({ error: 'action is required.' }, { status: 400 })

    // SOI-03 action-intent family: the actor is the signed-in
    // staff user; access is checked against the intent's account.
    const INTENT_ACTIONS = [
      'create-intent',
      'approve-intent',
      'queue-intent',
      'execute-intent',
      'reconcile-intent',
      'handoff-intent',
      'complete-intent-manual',
      'cancel-intent',
    ]
    if (INTENT_ACTIONS.includes(body.action)) {
      const actorId = String(auth?.user?.id ?? '')
      if (!actorId) return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })
      let intentAccountId = body.accountId
      if (!intentAccountId && body.intentId) {
        const intent = (await payload
          .findByID({
            collection: 'social-action-intents',
            id: body.intentId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)) as unknown as Record<string, unknown> | null
        if (!intent)
          return NextResponse.json({ error: 'Action intent not found.' }, { status: 404 })
        intentAccountId = String((intent.account as { id?: unknown })?.id ?? intent.account ?? '')
      }
      if (!intentAccountId)
        return NextResponse.json(
          { error: 'accountId (or an intentId that resolves one) is required.' },
          { status: 400 },
        )
      const intentAllowed = await checkOperatorRecordAccess(
        payload,
        auth?.user,
        'social-accounts',
        intentAccountId,
      )
      if (!intentAllowed)
        return NextResponse.json(
          { error: 'Forbidden. You do not have operator access to this account.' },
          { status: 403 },
        )
      switch (body.action) {
        case 'create-intent': {
          if (!body.conversationId || !body.targetItemId || !body.operation)
            return NextResponse.json(
              { error: 'conversationId, targetItemId and operation are required.' },
              { status: 400 },
            )
          const intent = await createSocialActionIntent(payload, {
            accountId: intentAccountId,
            conversationId: body.conversationId,
            targetItemId: body.targetItemId,
            operation: body.operation,
            body: body.replyBody,
            reaction: body.reaction,
            template:
              body.operation === 'template-message'
                ? {
                    name: body.templateName ?? '',
                    language: body.templateLanguage ?? '',
                    parameters: body.templateParameters ?? [],
                  }
                : undefined,
            actorId,
          })
          return NextResponse.json({ intent })
        }
        case 'approve-intent': {
          if (!body.intentId)
            return NextResponse.json({ error: 'intentId is required.' }, { status: 400 })
          const intent = await approveSocialActionIntent(payload, body.intentId, actorId)
          return NextResponse.json({ intent })
        }
        case 'queue-intent': {
          if (!body.intentId)
            return NextResponse.json({ error: 'intentId is required.' }, { status: 400 })
          const intent = await queueSocialActionIntent(payload, body.intentId)
          return NextResponse.json({ intent })
        }
        case 'execute-intent': {
          if (!body.intentId)
            return NextResponse.json({ error: 'intentId is required.' }, { status: 400 })
          const result = await executeSocialActionIntent(payload, body.intentId, {
            workerId: `operator:${actorId}`,
          })
          return NextResponse.json({ result })
        }
        case 'reconcile-intent': {
          if (!body.intentId)
            return NextResponse.json({ error: 'intentId is required.' }, { status: 400 })
          const result = await reconcileSocialActionIntent(payload, body.intentId)
          return NextResponse.json({ result })
        }
        case 'handoff-intent': {
          if (!body.intentId)
            return NextResponse.json({ error: 'intentId is required.' }, { status: 400 })
          const intent = await handoffSocialActionIntent(payload, body.intentId, {
            actorId,
            note: body.note,
          })
          return NextResponse.json({ intent })
        }
        case 'complete-intent-manual': {
          if (!body.intentId || !body.note)
            return NextResponse.json({ error: 'intentId and note are required.' }, { status: 400 })
          const intent = await completeSocialActionIntentManually(payload, body.intentId, {
            actorId,
            note: body.note,
            remoteId: body.remoteId,
            remoteUrl: body.remoteUrl,
          })
          return NextResponse.json({ intent })
        }
        case 'cancel-intent': {
          if (!body.intentId)
            return NextResponse.json({ error: 'intentId is required.' }, { status: 400 })
          const intent = await cancelSocialActionIntent(payload, body.intentId, actorId)
          return NextResponse.json({ intent })
        }
      }
    }

    if (!body.accountId)
      return NextResponse.json({ error: 'accountId is required.' }, { status: 400 })
    const allowed = await checkOperatorRecordAccess(
      payload,
      auth?.user,
      'social-accounts',
      body.accountId,
    )
    if (!allowed)
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator access to this account.' },
        { status: 403 },
      )

    if (body.action === 'verify-account') {
      const snapshot = await verifySocialAccountInbound(payload, body.accountId)
      return NextResponse.json({ snapshot })
    }
    if (body.action === 'poll-now') {
      if (!body.stream)
        return NextResponse.json({ error: 'stream is required for poll-now.' }, { status: 400 })
      await queueJobGuarded(payload, {
        task: 'social-inbound-poll',
        queue: 'operations',
        input: { accountId: body.accountId, stream: body.stream },
      })
      return NextResponse.json({ queued: true })
    }
    // WhatsApp slice operator actions. The phone number is
    // resolved server-side from the conversation's participant
    // and only ever returned masked (pre-clear #9: phone
    // numbers are PII).
    if (body.action.startsWith('whatsapp-')) {
      const account = (await payload
        .findByID({
          collection: 'social-accounts',
          id: body.accountId,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => null)) as unknown as Record<string, unknown> | null
      if (!account || String(account.network) !== 'whatsapp')
        return NextResponse.json(
          { error: 'This action needs a WhatsApp account.' },
          { status: 400 },
        )
      if (body.action === 'whatsapp-sync-templates') {
        const result = await syncWhatsAppTemplates(payload, account)
        return NextResponse.json({ result })
      }
      if (!body.conversationId)
        return NextResponse.json(
          { error: 'conversationId is required for this action.' },
          { status: 400 },
        )
      const conversation = (await payload
        .findByID({
          collection: 'social-conversations',
          id: body.conversationId,
          depth: 1,
          overrideAccess: true,
        })
        .catch(() => null)) as unknown as Record<string, unknown> | null
      if (!conversation)
        return NextResponse.json({ error: 'Conversation not found.' }, { status: 404 })
      const participants = Array.isArray(conversation.participants)
        ? (conversation.participants as Record<string, unknown>[])
        : []
      const phoneNumber = String(participants[0]?.remoteId ?? '')
      if (body.action === 'whatsapp-record-opt-in') {
        const status =
          body.optInStatus === 'opted-out' || body.optInStatus === 'blocked'
            ? body.optInStatus
            : 'opted-in'
        const optIn = await recordWhatsAppOptIn(payload, {
          account,
          phoneNumber,
          status,
          source: 'operator-recorded',
          participantId: participants[0]?.id ? String(participants[0].id) : undefined,
        })
        return NextResponse.json({ optIn })
      }
      if (body.action === 'whatsapp-thread-state') {
        const templates = await payload.find({
          collection: 'social-whatsapp-templates',
          where: { account: { equals: body.accountId } },
          limit: 100,
          depth: 0,
          overrideAccess: true,
        })
        const optIn = await whatsAppOptInFor(payload, body.accountId, phoneNumber)
        const ledger = await whatsappMonthLedger(payload, body.accountId)
        const budget = record(account.transportBudget)
        const month = {
          ...ledger,
          capUsd:
            typeof budget.monthlyCapUsd === 'number' && budget.monthlyCapUsd > 0
              ? budget.monthlyCapUsd
              : null,
        }
        return NextResponse.json({
          whatsapp: {
            phoneMasked: maskPhoneNumber(phoneNumber),
            window: whatsappWindowState(
              typeof conversation.policyExpiresAt === 'string'
                ? conversation.policyExpiresAt
                : null,
              new Date(),
            ),
            policyExpiresAt: conversation.policyExpiresAt ?? null,
            optIn: optIn
              ? { status: optIn.status, source: optIn.source, recordedAt: optIn.recordedAt }
              : null,
            templates: (templates.docs as unknown as Record<string, unknown>[]).map((template) => ({
              id: template.id,
              name: template.name,
              language: template.language,
              category: template.category,
              bodyText: template.bodyText ?? '',
              parameterCount: Number(template.parameterCount ?? 0),
            })),
            month,
          },
        })
      }
    }
    return NextResponse.json({ error: `Unknown action ${body.action}.` }, { status: 400 })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Inbound action failed.' },
      { status: 500 },
    )
  }
}
