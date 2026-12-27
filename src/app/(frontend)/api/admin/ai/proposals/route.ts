import { createHash, randomUUID } from 'node:crypto'
import { tryWithExecutionLock } from '@/modules/operations/execution-lock'
import config from '@payload-config'
import { getPayload } from 'payload'
import { loadConfig } from '@/modules/core/config'
import { aiContextReviewKey, workflowContextControls } from '@/modules/ai/context-review'
import { NextResponse } from 'next/server'
import {
  AiGateway,
  buildInspectableContext,
  ollamaAdapter,
  openAiCompatibleAdapter,
} from '@/modules/ai/gateway'
import { AI_TASKS, type AiProposal, type AiTaskKey } from '@/modules/ai/contracts'
import {
  AI_WORKFLOW_TASKS,
  loadAiWorkflowTarget,
  type AiWorkflowTask,
} from '@/modules/ai/workflows'
import { connectionCredential, relationId } from '@/modules/ai/connections'
import { dbRateLimitConsumer } from '@/modules/ai/rate-limit'
import { decodeProposalValue, encodeProposalValue } from '@/modules/ai/persistence'
import {
  reserveAiBudget,
  settleAiBudget,
  type AiBudgetLease,
} from '@/modules/ai/budget-reservation'
import type { ConnectionRecord } from '@/modules/extensions/contracts'
import {
  checkOperatorRecordAccess,
  checkOperatorSiteAccess,
} from '@/modules/operations/operator-grants'
import { isSiteDesignTask, type SiteDesignInput } from '@/modules/presentation/ai-design-target'

export const runtime = 'nodejs'
type Doc = Record<string, unknown> & { id: string }
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })

export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!auth.user || !['owner', 'administrator', 'staff'].includes(String(auth.user.role)))
    return fail('Editor access required.', 403)
  let target: Awaited<ReturnType<typeof loadAiWorkflowTarget>>
  let task: AiWorkflowTask
  let body: {
    task?: string
    targetId?: string
    connectionId?: string
    siteId?: string
    selection?: string
    design?: SiteDesignInput
    contextReviewKey?: string
    reviewedProvider?: { endpoint?: string; model?: string }
  }
  try {
    body = await request.json()
    if (!AI_WORKFLOW_TASKS.includes(body.task as AiWorkflowTask) || !body.targetId || !body.siteId)
      return fail('Choose a workflow, target, and site.')
    if (!(await checkOperatorSiteAccess(payload, auth.user, body.siteId)))
      return fail('Staff site access required.', 403)
    task = body.task as AiWorkflowTask
    if (
      isSiteDesignTask(task) &&
      !(await checkOperatorRecordAccess(payload, auth.user, 'page-layouts', body.targetId))
    )
      return fail('Layout access denied.', 403)
    if (
      isSiteDesignTask(task) &&
      (!body.contextReviewKey ||
        !body.connectionId ||
        !body.reviewedProvider?.endpoint ||
        !body.reviewedProvider.model)
    )
      return fail('Review the exact source and provider before requesting a design.', 409)
    target = await loadAiWorkflowTarget(
      payload,
      task,
      body.targetId,
      body.selection,
      body.siteId,
      body.design,
    )
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'Target could not be loaded.')
  }
  if (target.siteId !== body.siteId) return fail('Target belongs to another site.', 403)
  const controls = workflowContextControls(task)
  const { prompt } = buildInspectableContext(AI_TASKS[task], target.context, controls)
  const isDesign = isSiteDesignTask(task)
  const nonce =
    isDesign && typeof body.contextReviewKey === 'string'
      ? body.contextReviewKey.split('.')[0]
      : undefined
  if (isDesign && (!nonce || !/^[0-9a-f-]{36}$/i.test(nonce)))
    return fail('Preview the current design context before sending it.', 409)
  const mac = aiContextReviewKey(loadConfig().payloadSecret, {
    siteId: target.siteId,
    task,
    targetId: String(target.doc.id),
    updatedAt: target.updatedAt,
    contextText: prompt,
    ...(nonce ? { actorId: String(auth.user.id), nonce } : {}),
  })
  const expectedReviewKey = nonce ? nonce + '.' + mac : mac
  if (body.contextReviewKey !== undefined && body.contextReviewKey !== expectedReviewKey)
    return fail(
      'The source changed since preview. Preview the current context before sending it.',
      409,
    )
  let connection: Doc | null = null
  if (body.connectionId) {
    try {
      connection = (await payload.findByID({
        collection: 'ai-connections' as never,
        id: body.connectionId,
        depth: 0,
        overrideAccess: true,
      })) as Doc
    } catch {
      return fail('Connection not found.', 404)
    }
    if (
      relationId(connection.site) !== target.siteId ||
      (connection.publication && relationId(connection.publication) !== target.publicationId)
    )
      return fail('Connection belongs to another site or publication.', 403)
    if (
      body.contextReviewKey &&
      (body.reviewedProvider?.endpoint !== String(connection.endpoint) ||
        body.reviewedProvider?.model !== String(connection.model))
    )
      return fail(
        'The provider settings changed since review. Refresh and review the destination again.',
        409,
      )
    if (!(connection.allowedTasks as string[]).includes(task))
      return fail('Task is disabled on this connection.', 403)
  }
  const actorId = String(auth.user.id)
  const requestKey = isDesign
    ? createHash('sha256')
        .update(
          JSON.stringify([actorId, target.siteId, task, body.contextReviewKey, connection?.id]),
        )
        .digest('hex')
    : null
  if (requestKey) {
    const result = await tryWithExecutionLock(payload, 'ai-design-request:' + requestKey, () =>
      executeProposal(
        payload,
        request,
        target,
        task,
        connection,
        controls,
        prompt,
        actorId,
        requestKey,
      ),
    )
    return result.acquired
      ? result.value
      : fail('This reviewed request is in progress. Check proposal history before retrying.', 409)
  }
  return executeProposal(
    payload,
    request,
    target,
    task,
    connection,
    controls,
    prompt,
    actorId,
    null,
  )
}

async function executeProposal(
  payload: Awaited<ReturnType<typeof getPayload>>,
  request: Request,
  target: Awaited<ReturnType<typeof loadAiWorkflowTarget>>,
  task: AiWorkflowTask,
  connection: Doc | null,
  controls: ReturnType<typeof workflowContextControls>,
  prompt: string,
  actorId: string,
  requestKey: string | null,
) {
  const active =
    connection?.status === 'active' &&
    (connection.capabilities as string[]).includes(AI_TASKS[task].capability)
  let adapter = null
  if (active && connection) {
    try {
      const apiKey = await connectionCredential(payload, connection.id)
      adapter =
        connection.providerKey === 'ai.ollama'
          ? ollamaAdapter(String(connection.endpoint), apiKey)
          : connection.providerKey === 'ai.openai-compatible'
            ? openAiCompatibleAdapter('ai.openai-compatible', String(connection.endpoint), apiKey)
            : null
    } catch {
      return fail('Connection credential is unavailable. Ask an operator to reconnect.', 503)
    }
  }
  // Claim a durable intent before the external provider boundary. A repeat of
  // the same reviewed request can never spend again: completed rows replay,
  // interrupted rows remain explicitly uncertain until a fresh preview.
  let intent: Doc | null = null
  if (requestKey) {
    const previous = await payload.db.pool.query(
      "SELECT id FROM ai_proposals WHERE site_id = $1 AND requested_by_id = $2 AND context_preview->>'designRequestKey' = $3 LIMIT 1",
      [target.siteId, actorId, requestKey],
    )
    if (previous.rows[0]?.id) {
      const prior = (await payload.findByID({
        collection: 'ai-proposals' as never,
        id: String(previous.rows[0].id),
        depth: 0,
        overrideAccess: true,
      })) as Doc
      return NextResponse.json({
        proposal: {
          id: prior.id,
          task,
          status: prior.status,
          original: decodeProposalValue(prior.original),
          output: decodeProposalValue(prior.output),
          contextPreview: prior.contextPreview,
          usage: prior.usage,
          auditId: prior.auditId,
          targetUpdatedAt: prior.targetUpdatedAt,
        },
        replayed: true,
      })
    }
    intent = (await payload.create({
      collection: 'ai-proposals' as never,
      data: {
        site: target.siteId,
        connection: connection?.id ?? null,
        task,
        targetCollection: target.collection,
        targetId: target.doc.id,
        targetUpdatedAt: target.updatedAt,
        status: 'requesting',
        original: encodeProposalValue(target.original),
        contextPreview: {
          designRequestKey: requestKey,
          providerKey: connection?.providerKey ?? null,
          model: connection?.model ?? null,
          controls,
        },
        auditId: randomUUID(),
        requestedBy: actorId,
      } as never,
      overrideAccess: true,
    })) as Doc
  }
  const record: ConnectionRecord = {
    id: connection?.id ?? 'unconfigured',
    siteId: target.siteId,
    publicationId: target.publicationId ?? undefined,
    providerKey: String(connection?.providerKey ?? 'none'),
    externalAccountId: '',
    label: String(connection?.label ?? 'No provider'),
    status: active ? 'active' : 'disabled',
    encryptedSecretRef: null,
    scopes: [],
    expiresAt: null,
    refreshMetadata: null,
    capabilities: [],
    lastHealthCheckAt: null,
    lastError: null,
    auditEventIds: [],
  }
  let lease: AiBudgetLease | null = null
  let budgetStatus: 'busy' | 'no-budget' | null = null
  if (adapter && connection) {
    const reserveUsd =
      (Math.ceil(prompt.length / 4) * Number(connection.inputUsdPer1k) +
        Number(connection.maxOutputTokens) * Number(connection.outputUsdPer1k)) /
      1000
    const reservation = await reserveAiBudget(payload, {
      connectionId: connection.id,
      reserveUsd,
      perTaskUsd: Number(connection.perTaskUsd),
    })
    if (reservation.status === 'reserved') lease = reservation.lease
    else budgetStatus = reservation.status
  }
  const budget = connection
    ? {
        perTaskUsd: Number(connection.perTaskUsd),
        monthlyUsd: Number(connection.monthlyUsd),
        spentThisMonthUsd: lease?.spentBeforeUsd ?? 0,
      }
    : { perTaskUsd: 1, monthlyUsd: 1, spentThisMonthUsd: 0 }
  let result: AiProposal
  if (budgetStatus) {
    const preview = buildInspectableContext(AI_TASKS[task], target.context, controls).preview
    result = {
      status: budgetStatus,
      task,
      original: null,
      output: null,
      contextPreview: preview,
      audit: {
        id: `ai:${randomUUID()}`,
        redacted: true,
        providerKey: String(connection?.providerKey),
        model: String(connection?.model),
      },
    }
  } else
    try {
      result = await new AiGateway(adapter ? [adapter] : []).execute({
        connection: record,
        siteId: target.siteId,
        publicationId: target.publicationId ?? undefined,
        actorId,
        rateLimit: {
          requestsPerMinute: Number(connection?.requestsPerMinute ?? 60),
          consume: dbRateLimitConsumer(payload),
        },
        model: String(connection?.model ?? ''),
        task,
        context: target.context,
        controls,
        permissions: [AI_TASKS[task].permission],
        allowedTasks: connection?.allowedTasks as AiTaskKey[] | undefined,
        allowedModels: active && connection ? (connection.models as string[]) : undefined,
        budget,
        cancel: request.signal,
        maxInputTokens: connection ? Number(connection.maxInputTokens) : undefined,
        maxOutputTokens: connection ? Number(connection.maxOutputTokens) : undefined,
        pricePer1kTokensUsd: connection
          ? {
              input: Number(connection.inputUsdPer1k),
              output: Number(connection.outputUsdPer1k),
            }
          : undefined,
      })
    } catch {
      if (lease && connection) await settleAiBudget(payload, connection.id, lease, null)
      if (intent)
        await payload.update({
          collection: 'ai-proposals' as never,
          id: intent.id,
          data: { status: 'request-uncertain', failureCode: 'request-uncertain' } as never,
          overrideAccess: true,
        })
      return fail('AI proposal could not be prepared. Check task and connection settings.')
    }
  if (lease && connection)
    await settleAiBudget(
      payload,
      connection.id,
      lease,
      result.status === 'no-budget' && !result.usage ? 0 : (result.usage?.estimatedCostUsd ?? null),
    )
  result.contextPreview = {
    ...result.contextPreview,
    providerKey: record.providerKey,
    model: connection?.model ?? null,
    maxInputTokens: connection?.maxInputTokens ?? null,
    maxOutputTokens: connection?.maxOutputTokens ?? null,
    targetUpdatedAt: target.updatedAt,
    dependencyVersion: target.dependencyVersion,
    controls,
    ...(requestKey ? { designRequestKey: requestKey } : {}),
  }
  const persistence = {
    site: target.siteId,
    connection: connection?.id ?? null,
    task,
    targetCollection: target.collection,
    targetId: target.doc.id,
    targetUpdatedAt: target.updatedAt,
    status: result.status,
    original: encodeProposalValue(target.original),
    output: encodeProposalValue(result.output),
    contextPreview: result.contextPreview,
    usage: result.usage ?? null,
    auditId: result.audit.id,
    requestedBy: actorId,
    failureCode: result.status === 'ready' ? null : result.status,
  }
  const saved = (
    intent
      ? await payload.update({
          collection: 'ai-proposals' as never,
          id: intent.id,
          data: persistence as never,
          overrideAccess: true,
        })
      : await payload.create({
          collection: 'ai-proposals' as never,
          data: persistence as never,
          overrideAccess: true,
        })
  ) as Doc
  return NextResponse.json({
    proposal: {
      id: saved.id,
      task,
      status: result.status,
      original: target.original,
      output: result.output,
      contextPreview: result.contextPreview,
      usage: result.usage,
      audit: result.audit,
      targetUpdatedAt: target.updatedAt,
    },
  })
}

export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!auth.user || !['owner', 'administrator', 'staff'].includes(String(auth.user.role)))
    return fail('Editor access required.', 403)
  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId')
  if (!siteId) return fail('Choose a site.')
  if (!(await checkOperatorSiteAccess(payload, auth.user, siteId)))
    return fail('Staff site access required.', 403)
  const results = await payload.find({
    collection: 'ai-proposals' as never,
    where: { site: { equals: siteId } },
    sort: '-createdAt',
    limit: 50,
    depth: 0,
    overrideAccess: true,
  })
  return NextResponse.json({
    proposals: (results.docs as Doc[]).map((doc) => ({
      id: doc.id,
      task: doc.task,
      targetCollection: doc.targetCollection,
      targetId: doc.targetId,
      status: doc.status,
      original: decodeProposalValue(doc.original),
      output: decodeProposalValue(doc.output),
      contextPreview: doc.contextPreview,
      usage: doc.usage,
      auditId: doc.auditId,
      requestedBy: relationId(doc.requestedBy),
      decidedBy: relationId(doc.decidedBy) || null,
      decidedAt: doc.decidedAt,
      createdAt: doc.createdAt,
      failureCode: doc.failureCode,
      application: doc.application,
    })),
  })
}
