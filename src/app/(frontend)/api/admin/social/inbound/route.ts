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
    } | null
    if (!body?.accountId || !body.action)
      return NextResponse.json({ error: 'action and accountId are required.' }, { status: 400 })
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
      await payload.jobs.queue({
        task: 'social-inbound-poll',
        queue: 'operations',
        input: { accountId: body.accountId, stream: body.stream },
      })
      return NextResponse.json({ queued: true })
    }
    return NextResponse.json({ error: `Unknown action ${body.action}.` }, { status: 400 })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Inbound action failed.' },
      { status: 500 },
    )
  }
}
