/* eslint-disable @typescript-eslint/no-explicit-any -- Payload relationship normalization at the runtime boundary */
import { randomBytes, randomUUID } from 'node:crypto'
import { createLocalReq, type Payload } from 'payload'

import { AiGateway, ollamaAdapter, openAiCompatibleAdapter } from '../ai/gateway'
import { AI_TASKS } from '../ai/contracts'
import { connectionCredential, relationId } from '../ai/connections'
import { dbRateLimitConsumer } from '../ai/rate-limit'
import { reserveAiBudget, settleAiBudget, type AiBudgetLease } from '../ai/budget-reservation'
import { extractPlainText } from '../editorial/presentation'
import { checkOperatorSiteAccess } from '../operations/operator-grants'
import type { ConnectionRecord } from '../extensions/contracts'
import {
  AI_EDIT_CONFIRMATION_TTL_MS,
  aiEditBeforeSnapshot,
  aiEditDraftHash,
  aiEditHistoryLine,
  aiEditUndoUpdate,
  aiEditUpdateFor,
  assertAiEditScope,
  emailIsAllowlisted,
  hashAiEditToken,
  plainTextToLexical,
  type AiEditProposal,
  type AiEditStatus,
} from './contracts'

/**
 * AI-EDIT slice 1 service (pre-clear adopted 2026-12-28).
 *
 * Flow: prompt (in-admin/phone, or email-in after its gate) →
 * gateway proposal on the OWNER's connection and budget → draft
 * record with a hash-bound proposal → owner approve (hash must
 * match the draft shown) → apply to a DRAFT target only → undo
 * restores the before-snapshot. Nothing here ever publishes:
 * targets must already be drafts, creates land as drafts, and
 * `status` is never a writable field.
 *
 * Spend (default 5): before any provider call, a row is reserved
 * in `ai-edit-spend` (the social §9 ledger shape: unique intent
 * key, reserve → settle at actuals) AND the gateway budget lease
 * reserves the worst case against the owner's monthly cap on
 * `ai-connections`. Cap hit = the request records `no-budget`
 * and the surface pauses; the site is never touched.
 */

type Doc = Record<string, any> & { id: string }
const id = (v: any): string => relationId(v)

const findById = async (payload: Payload, collection: string, rowId: string) =>
  (await payload.findByID({
    collection: collection as never,
    id: rowId,
    depth: 0,
    overrideAccess: true,
  })) as unknown as Doc

/* --------------------------- spend ledger --------------------------- */

export async function reserveAiEditSpend(
  payload: Payload,
  input: {
    siteId: string
    connectionId: string | null
    requestId: string
    intentKey: string
    estimatedUsd: number
    note: string
  },
): Promise<Doc> {
  const existing = await payload.find({
    collection: 'ai-edit-spend' as never,
    where: { intentKey: { equals: input.intentKey } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs[0]) return existing.docs[0] as unknown as Doc
  try {
    return (await payload.create({
      collection: 'ai-edit-spend' as never,
      data: {
        site: input.siteId,
        connection: input.connectionId,
        request: input.requestId,
        intentKey: input.intentKey,
        estimatedUsd: input.estimatedUsd,
        status: 'reserved',
        note: input.note,
      } as never,
      overrideAccess: true,
    })) as unknown as Doc
  } catch {
    const again = await payload.find({
      collection: 'ai-edit-spend' as never,
      where: { intentKey: { equals: input.intentKey } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    if (again.docs[0]) return again.docs[0] as unknown as Doc
    throw new Error('AI edit spend could not be reserved.')
  }
}

export async function settleAiEditSpend(
  payload: Payload,
  intentKey: string,
  status: 'settled' | 'waived' | 'unknown',
  actualUsd: number | null,
): Promise<void> {
  const found = await payload.find({
    collection: 'ai-edit-spend' as never,
    where: { intentKey: { equals: intentKey } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const row = found.docs[0] as unknown as Doc | undefined
  if (!row || row.status === status) return
  await payload.update({
    collection: 'ai-edit-spend' as never,
    id: row.id,
    data: { status, ...(actualUsd !== null ? { actualUsd } : {}) } as never,
    overrideAccess: true,
  })
}

/** USD committed this month on one connection: reserved + settled + unknown. */
export async function aiEditMonthLedger(
  payload: Payload,
  connectionId: string,
  now = new Date(),
): Promise<{ committedUsd: number; calls: number }> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
  const rows: any = await payload.find({
    collection: 'ai-edit-spend' as never,
    where: {
      and: [
        { connection: { equals: connectionId } },
        { createdAt: { greater_than_equal: monthStart } },
      ],
    },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  let committedUsd = 0
  let calls = 0
  for (const row of rows.docs as any[]) {
    if (row.status === 'waived') continue
    committedUsd += Number(row.actualUsd ?? row.estimatedUsd ?? 0)
    calls += 1
  }
  return { committedUsd, calls }
}

/* ------------------------------ drafting ------------------------------ */

export type AiEditDraftInput = {
  siteId: string
  prompt: string
  targetId?: string | null
  connectionId?: string | null
  requestedById?: string | null
  source?: 'admin' | 'email'
  emailSender?: string | null
  /** Existing request row to draft into (email-in, post-confirmation). */
  requestId?: string | null
  signal?: AbortSignal
}

async function loadTarget(
  payload: Payload,
  siteId: string,
  targetId: string,
): Promise<{ doc: Doc; snapshot: string; before: Record<string, unknown> }> {
  const doc = await findById(payload, 'content', targetId)
  if (id(doc.site) !== siteId) throw new Error('Target belongs to another site.')
  if (!['article', 'page'].includes(String(doc.contentType)))
    throw new Error('Choose a post or a page.')
  if (['published', 'scheduled', 'updated'].includes(String(doc.status)))
    throw new Error('AI edits land on drafts only and never publish. Make a draft revision first.')
  const snapshot = [
    `TITLE: ${String(doc.title ?? '')}`,
    `SUMMARY: ${String(doc.summary ?? '')}`,
    `SEO TITLE: ${String(doc.seoTitle ?? '')}`,
    `SEO DESCRIPTION: ${String(doc.seoDescription ?? '')}`,
    `CURRENT IMAGE: ${id(doc.heroMedia) || 'none'}`,
    `BODY: ${extractPlainText(doc.body).slice(0, 12_000)}`,
  ].join('\n')
  return { doc, snapshot, before: aiEditBeforeSnapshot(doc as Record<string, unknown>) }
}

async function validateSwapAsset(
  payload: Payload,
  siteId: string,
  mediaAssetId: string,
): Promise<void> {
  const asset = await findById(payload, 'media-assets', mediaAssetId)
  if (id(asset.site) !== siteId) throw new Error('That image is not in this site’s library.')
  if (!['image', 'cover', 'thumbnail', 'graphic'].includes(String(asset.kind)))
    throw new Error('Image swaps use an image from your own library.')
}

/**
 * Draft one edit. Creates (or fills, for email-in) the request
 * record, reserves spend, calls the gateway on the owner's
 * connection, and stores the validated proposal as a hash-bound
 * draft. Refusals (no provider, no budget, rate limit) are
 * recorded on the request — never faked as drafts.
 */
export async function draftAiEdit(payload: Payload, input: AiEditDraftInput): Promise<Doc> {
  const prompt = input.prompt.trim()
  if (!prompt || prompt.length > 2000) throw new Error('Say the change in up to 2000 characters.')
  let target: Awaited<ReturnType<typeof loadTarget>> | null = null
  if (input.targetId) target = await loadTarget(payload, input.siteId, input.targetId)

  let request: Doc
  if (input.requestId) {
    request = await findById(payload, 'ai-edit-requests', input.requestId)
    if (id(request.site) !== input.siteId) throw new Error('Request belongs to another site.')
    if (request.status !== 'draft' && request.status !== 'awaiting-email-confirmation')
      throw new Error('This request can no longer be drafted.')
    if (request.status === 'awaiting-email-confirmation')
      throw new Error('Email requests draft only after the confirmation link is clicked.')
  } else {
    request = (await payload.create({
      collection: 'ai-edit-requests' as never,
      data: {
        site: input.siteId,
        prompt,
        source: input.source ?? 'admin',
        status: 'draft',
        targetCollection: 'content',
        targetId: input.targetId ?? null,
        targetUpdatedAt: target ? String(target.doc.updatedAt) : null,
        before: target?.before ?? null,
        auditId: `ai-edit:${randomUUID()}`,
        requestedBy: input.requestedById ?? null,
        emailSender: input.emailSender ?? null,
      } as never,
      overrideAccess: true,
    })) as unknown as Doc
  }

  const patch = async (data: Record<string, unknown>) =>
    (await payload.update({
      collection: 'ai-edit-requests' as never,
      id: request.id,
      data: data as never,
      overrideAccess: true,
    })) as unknown as Doc

  // Owner keys, owner bill (default 1): pick the site's active
  // connection that allows this task. No connection = honest
  // no-provider state on the record; nothing is faked.
  let connection: Doc | null = null
  if (input.connectionId) {
    connection = await findById(payload, 'ai-connections', input.connectionId)
    if (id(connection.site) !== input.siteId) throw new Error('Connection belongs to another site.')
  } else {
    const found = await payload.find({
      collection: 'ai-connections' as never,
      where: { and: [{ site: { equals: input.siteId } }, { status: { equals: 'active' } }] },
      limit: 20,
      depth: 0,
      overrideAccess: true,
    })
    connection =
      (found.docs as unknown as Doc[]).find((c) =>
        (c.allowedTasks as string[]).includes('ai-edit.content'),
      ) ?? null
  }
  if (
    !connection ||
    connection.status !== 'active' ||
    !(connection.allowedTasks as string[]).includes('ai-edit.content') ||
    !(connection.capabilities as string[]).includes(AI_TASKS['ai-edit.content'].capability)
  ) {
    return patch({
      status: 'no-provider',
      failureCode: 'no-provider',
      connection: connection?.id ?? null,
    })
  }

  let apiKey = ''
  try {
    apiKey = await connectionCredential(payload, connection.id)
  } catch {
    return patch({
      status: 'failed',
      failureCode: 'credential-unavailable',
      connection: connection.id,
    })
  }
  const adapter =
    connection.providerKey === 'ai.ollama'
      ? ollamaAdapter(String(connection.endpoint), apiKey)
      : connection.providerKey === 'ai.openai-compatible'
        ? openAiCompatibleAdapter('ai.openai-compatible', String(connection.endpoint), apiKey)
        : null
  if (!adapter)
    return patch({ status: 'no-provider', failureCode: 'no-provider', connection: connection.id })

  // Spend cap + ledger BEFORE the first call (default 5).
  const contextText = [prompt, target?.snapshot ?? ''].join('\n')
  const reserveUsd =
    (Math.ceil(contextText.length / 4) * Number(connection.inputUsdPer1k) +
      Number(connection.maxOutputTokens) * Number(connection.outputUsdPer1k)) /
    1000
  const intentKey = `ai-edit:${request.id}`
  await reserveAiEditSpend(payload, {
    siteId: input.siteId,
    connectionId: connection.id,
    requestId: request.id,
    intentKey,
    estimatedUsd: reserveUsd,
    note: 'AI edit draft (slice 1)',
  })
  let lease: AiBudgetLease | null = null
  const reservation = await reserveAiBudget(payload, {
    connectionId: connection.id,
    reserveUsd,
    perTaskUsd: Number(connection.perTaskUsd),
  })
  if (reservation.status !== 'reserved') {
    await settleAiEditSpend(payload, intentKey, 'waived', 0)
    return patch({
      status: reservation.status === 'busy' ? 'rate-limited' : 'no-budget',
      failureCode: reservation.status,
      connection: connection.id,
    })
  }
  lease = reservation.lease

  const record: ConnectionRecord = {
    id: connection.id,
    siteId: input.siteId,
    publicationId: id(connection.publication) || undefined,
    providerKey: String(connection.providerKey),
    externalAccountId: '',
    label: String(connection.label ?? ''),
    status: 'active',
    encryptedSecretRef: null,
    scopes: [],
    expiresAt: null,
    refreshMetadata: null,
    capabilities: [],
    lastHealthCheckAt: null,
    lastError: null,
    auditEventIds: [],
  }
  let result: Awaited<ReturnType<AiGateway['execute']>>
  try {
    result = await new AiGateway([adapter]).execute({
      connection: record,
      siteId: input.siteId,
      publicationId: id(connection.publication) || undefined,
      actorId: input.requestedById ?? undefined,
      rateLimit: {
        requestsPerMinute: Number(connection.requestsPerMinute ?? 60),
        consume: dbRateLimitConsumer(payload),
      },
      model: String(connection.model),
      task: 'ai-edit.content',
      context: {
        articleId: input.targetId ?? undefined,
        article: target?.snapshot,
        editRequest: prompt,
      },
      controls: { includeArticle: true, includeBrandVoice: false, includeSources: false },
      permissions: [AI_TASKS['ai-edit.content'].permission],
      allowedTasks: connection.allowedTasks as never,
      allowedModels: connection.models as string[],
      budget: {
        perTaskUsd: Number(connection.perTaskUsd),
        monthlyUsd: Number(connection.monthlyUsd),
        spentThisMonthUsd: lease.spentBeforeUsd,
      },
      cancel: input.signal,
      maxInputTokens: Number(connection.maxInputTokens),
      maxOutputTokens: Number(connection.maxOutputTokens),
      pricePer1kTokensUsd: {
        input: Number(connection.inputUsdPer1k),
        output: Number(connection.outputUsdPer1k),
      },
    })
  } catch {
    await settleAiBudget(payload, connection.id, lease, null)
    await settleAiEditSpend(payload, intentKey, 'unknown', null)
    return patch({ status: 'failed', failureCode: 'gateway-error', connection: connection.id })
  }
  await settleAiBudget(
    payload,
    connection.id,
    lease,
    result.status === 'no-budget' && !result.usage ? 0 : (result.usage?.estimatedCostUsd ?? null),
  )
  await settleAiEditSpend(
    payload,
    intentKey,
    result.status === 'ready'
      ? 'settled'
      : result.status === 'no-budget' || result.status === 'no-provider'
        ? 'waived'
        : 'unknown',
    result.usage?.estimatedCostUsd ?? null,
  )
  if (result.status !== 'ready') {
    const status: AiEditStatus =
      result.status === 'no-budget'
        ? 'no-budget'
        : result.status === 'rate-limited' || result.status === 'busy'
          ? 'rate-limited'
          : result.status === 'no-provider'
            ? 'no-provider'
            : 'failed'
    return patch({
      status,
      failureCode: result.status,
      connection: connection.id,
      usage: result.usage ?? null,
      auditId: result.audit.id,
    })
  }
  let proposal: AiEditProposal
  try {
    proposal = assertAiEditScope(result.output)
    if (proposal.kind === 'swap-image')
      await validateSwapAsset(payload, input.siteId, String(proposal.mediaAssetId))
    if (proposal.kind !== 'create-content' && !input.targetId)
      throw new Error('This edit needs a target post or page.')
  } catch (error) {
    return patch({
      status: 'failed',
      failureCode: 'proposal-out-of-scope',
      connection: connection.id,
      usage: result.usage ?? null,
      auditId: result.audit.id,
    })
  }
  const draftHash = aiEditDraftHash({
    siteId: input.siteId,
    kind: proposal.kind,
    targetCollection: 'content',
    targetId: input.targetId ?? null,
    targetUpdatedAt: target ? String(target.doc.updatedAt) : null,
    proposal,
  })
  return patch({
    status: 'draft',
    kind: proposal.kind,
    proposal,
    draftHash,
    connection: connection.id,
    usage: result.usage ?? null,
    auditId: result.audit.id,
    failureCode: null,
  })
}

/* --------------------------- approve / undo --------------------------- */

async function loadRequest(payload: Payload, requestId: string, siteId: string): Promise<Doc> {
  const request = await findById(payload, 'ai-edit-requests', requestId)
  if (id(request.site) !== siteId) throw new Error('Request belongs to another site.')
  return request
}

/**
 * Approve = apply, hash-bound (default 2). The caller must present
 * the draftHash of the exact draft shown; a stale target (changed
 * since drafting) also refuses. Apply writes only slice-1 fields
 * to a draft target, or creates a new draft — never publishes.
 */
/** A local req carrying the deciding user, so canonical writes run
 * under that user's access (overrideAccess: false), exactly like
 * the proposals review route. Without a user the write is refused
 * by collection access — fail closed, never a silent bypass. */
async function userReq(payload: Payload, user: unknown) {
  if (!user) return undefined
  return createLocalReq({ user: user as never }, payload)
}

export async function approveAiEdit(
  payload: Payload,
  input: {
    requestId: string
    siteId: string
    draftHash: string
    decidedById: string
    user?: unknown
  },
): Promise<Doc> {
  const request = await loadRequest(payload, input.requestId, input.siteId)
  if (request.status !== 'draft') throw new Error('This draft is no longer waiting for approval.')
  if (!request.draftHash || request.draftHash !== input.draftHash)
    throw new Error('That approval does not match the draft shown. Review the draft again.')
  const proposal = assertAiEditScope(request.proposal)
  const patch = async (data: Record<string, unknown>) =>
    (await payload.update({
      collection: 'ai-edit-requests' as never,
      id: request.id,
      data: data as never,
      overrideAccess: true,
    })) as unknown as Doc

  if (proposal.kind === 'create-content') {
    const publications = await payload.find({
      collection: 'publications' as never,
      where: { site: { equals: input.siteId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const created = (await payload.create({
      collection: 'content' as never,
      data: {
        site: input.siteId,
        publication: (publications.docs[0] as unknown as Doc | undefined)?.id,
        title: proposal.title,
        summary: proposal.summary ?? '',
        seoTitle: proposal.seoTitle,
        seoDescription: proposal.seoDescription,
        body: plainTextToLexical(proposal.bodyText ?? proposal.summary ?? proposal.title ?? ''),
        contentType: proposal.contentType ?? 'article',
        status: 'draft',
        visibility: 'public',
      } as never,
      overrideAccess: true,
    })) as unknown as Doc
    return patch({
      status: 'applied',
      decidedBy: input.decidedById,
      decidedAt: new Date().toISOString(),
      createdContentId: created.id,
      targetId: created.id,
    })
  }

  const target = await loadTarget(payload, input.siteId, String(request.targetId))
  if (String(target.doc.updatedAt) !== String(request.targetUpdatedAt))
    throw new Error('The page changed after this draft was made. Ask for a fresh draft.')
  if (proposal.kind === 'swap-image')
    await validateSwapAsset(payload, input.siteId, String(proposal.mediaAssetId))
  const update = aiEditUpdateFor(proposal, target.before)
  await payload.update({
    collection: 'content' as never,
    id: target.doc.id,
    data: update as never,
    overrideAccess: false,
    req: await userReq(payload, input.user),
  })
  return patch({
    status: 'applied',
    decidedBy: input.decidedById,
    decidedAt: new Date().toISOString(),
  })
}

export async function declineAiEdit(
  payload: Payload,
  input: { requestId: string; siteId: string; decidedById: string },
): Promise<Doc> {
  const request = await loadRequest(payload, input.requestId, input.siteId)
  if (request.status !== 'draft') throw new Error('This draft is no longer waiting for approval.')
  return (await payload.update({
    collection: 'ai-edit-requests' as never,
    id: request.id,
    data: {
      status: 'declined',
      decidedBy: input.decidedById,
      decidedAt: new Date().toISOString(),
    } as never,
    overrideAccess: true,
  })) as unknown as Doc
}

/** Undo (default 2): restore the before-snapshot; a created draft is deleted. */
export async function undoAiEdit(
  payload: Payload,
  input: { requestId: string; siteId: string; undoneById: string; user?: unknown },
): Promise<Doc> {
  const request = await loadRequest(payload, input.requestId, input.siteId)
  if (request.status !== 'applied') throw new Error('Only an applied edit can be undone.')
  if (request.createdContentId) {
    await payload.delete({
      collection: 'content' as never,
      id: String(request.createdContentId),
      overrideAccess: true,
    })
  } else {
    const before = (request.before ?? {}) as Record<string, unknown>
    await payload.update({
      collection: 'content' as never,
      id: String(request.targetId),
      data: aiEditUndoUpdate(before) as never,
      overrideAccess: false,
      req: await userReq(payload, input.user),
    })
  }
  return (await payload.update({
    collection: 'ai-edit-requests' as never,
    id: request.id,
    data: {
      status: 'undone',
      undoneBy: input.undoneById,
      undoneAt: new Date().toISOString(),
    } as never,
    overrideAccess: true,
  })) as unknown as Doc
}

/* ------------------------------- email-in ------------------------------- */

/**
 * Email-in intake (default 3): allowlist first, confirmation
 * second, drafting never. A non-allowlisted sender is refused
 * before any record exists. An allowlisted request is stored as
 * `awaiting-email-confirmation` with only the HASH of its
 * confirmation token; the raw token is returned to the caller
 * (the mail pipeline) to deliver as the magic link, and drafting
 * is impossible until `confirmAiEditEmail` consumes it.
 */
export async function intakeAiEditEmail(
  payload: Payload,
  input: { siteId: string; fromEmail: string; prompt: string; targetId?: string | null },
): Promise<{ request: Doc; confirmationToken: string }> {
  const prompt = input.prompt.trim()
  if (!prompt || prompt.length > 2000) throw new Error('Say the change in up to 2000 characters.')
  const users: any = await payload.find({
    collection: 'users' as never,
    where: { role: { in: ['owner', 'administrator'] } },
    limit: 200,
    depth: 0,
    overrideAccess: true,
  })
  const owners = (users.docs as Doc[]).filter((u) =>
    // Site access is the allowlist scope: an owner of another site
    // is not an owner here.
    Boolean(u.email),
  )
  const allowed: Doc[] = []
  for (const owner of owners) {
    if (await checkOperatorSiteAccess(payload, owner as never, input.siteId)) allowed.push(owner)
  }
  if (
    !emailIsAllowlisted(
      input.fromEmail,
      allowed.map((u) => String(u.email)),
    )
  )
    throw new Error('That email address is not an owner of this site.')
  const sender = allowed.find(
    (u) => String(u.email).trim().toLowerCase() === input.fromEmail.trim().toLowerCase(),
  )!
  const token = randomBytes(32).toString('base64url')
  const request = (await payload.create({
    collection: 'ai-edit-requests' as never,
    data: {
      site: input.siteId,
      prompt,
      source: 'email',
      status: 'awaiting-email-confirmation',
      targetCollection: 'content',
      targetId: input.targetId ?? null,
      emailSender: input.fromEmail.trim().toLowerCase(),
      confirmationTokenHash: hashAiEditToken(token),
      confirmationExpiresAt: new Date(Date.now() + AI_EDIT_CONFIRMATION_TTL_MS).toISOString(),
      auditId: `ai-edit:${randomUUID()}`,
      requestedBy: sender.id,
    } as never,
    overrideAccess: true,
  })) as unknown as Doc
  return { request, confirmationToken: token }
}

/** Consume a confirmation token: one use, unexpired, hash-matched. */
export async function confirmAiEditEmail(
  payload: Payload,
  input: { requestId: string; token: string },
): Promise<Doc> {
  const request = await findById(payload, 'ai-edit-requests', input.requestId)
  if (request.status !== 'awaiting-email-confirmation')
    throw new Error('This email request is not waiting for confirmation.')
  if (
    !request.confirmationTokenHash ||
    request.confirmationTokenHash !== hashAiEditToken(input.token) ||
    !request.confirmationExpiresAt ||
    Date.parse(String(request.confirmationExpiresAt)) < Date.now()
  )
    throw new Error('That confirmation link is invalid or has expired.')
  return (await payload.update({
    collection: 'ai-edit-requests' as never,
    id: request.id,
    data: {
      status: 'draft',
      confirmationTokenHash: null,
      confirmationExpiresAt: null,
    } as never,
    overrideAccess: true,
  })) as unknown as Doc
}

/* ------------------------------- history ------------------------------- */

export async function listAiEditHistory(payload: Payload, siteId: string, limit = 50) {
  const found = await payload.find({
    collection: 'ai-edit-requests' as never,
    where: { site: { equals: siteId } },
    sort: '-createdAt',
    limit,
    depth: 0,
    overrideAccess: true,
  })
  return (found.docs as unknown as Doc[]).map((doc) => ({
    id: doc.id,
    status: doc.status as AiEditStatus,
    kind: (doc.kind ?? 'update-content') as never,
    prompt: String(doc.prompt),
    proposal: doc.proposal ?? null,
    draftHash: doc.draftHash ?? null,
    targetId: doc.targetId ?? null,
    usage: doc.usage ?? null,
    createdAt: doc.createdAt,
    line: aiEditHistoryLine({
      status: doc.status as AiEditStatus,
      kind: (doc.kind ?? 'update-content') as never,
      prompt: String(doc.prompt),
    }),
  }))
}
