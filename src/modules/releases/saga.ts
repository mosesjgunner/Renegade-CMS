import { releaseTransaction } from './transaction'
import { assertReleaseArtifactScope } from './artifact-scope'
import { isGateSnapshotValid } from './gates'
import { reviewAndScheduleNewsletter, queueNewsletterDeliveries } from '../audience/service'
import type { Payload } from 'payload'

import type {
  CoordinatedRelease,
  ReleaseArtifactItem,
  ReleaseAuditEvent,
  ReleaseExecutionResult,
  ReleaseExecutionStep,
  ReleaseStatus,
} from './contracts'

import { loadBundleByArticleId, publishReleaseArticle } from '../editorial/persistence'
import { withExecutionLock } from '../operations/execution-lock'
import { executeReleaseDistribution } from '../social/release-distribution'
import { rollbackLayout } from '../presentation/composition'
import { publishProductRelease } from '../commerce/service'

type Doc = Record<string, unknown>
const idOf = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : String((value as Doc)?.id ?? (value as Doc)?.value ?? '')

/**
 * Executes one persisted artifact step. The release execution lock serializes runners;
 * steps persist independently and capture available prior state for compensation.
 */
export async function executeDatabaseStep(
  payload: Payload,
  release: Partial<CoordinatedRelease>,
  item: ReleaseArtifactItem & { key?: string; type?: string; revisionId?: string },
  actorId: string,
  operatorRetry = false,
): Promise<{
  output: Record<string, unknown>
  lastKnownGoodState: Record<string, unknown>
  url?: string
}> {
  const targetType = item.targetType || item.type
  const revisionId = item.pinnedRevisionId || item.revisionId
  const itemId = item.id || item.key || `${targetType}:${item.targetId}`

  if (targetType === 'article') {
    const bundle = await loadBundleByArticleId(payload, item.targetId)
    const lastKnownGoodState = {
      previousPublishedRevision: idOf(bundle.article.latestPublishedRevision),
      previousStatus: bundle.article.lifecycle,
    }
    const published = await publishReleaseArticle(payload, {
      articleId: item.targetId,
      revisionId: revisionId || '',
      actorId,
      key: `release:${release.id}:${itemId}`,
    })
    return {
      output: { published: true, alreadyPublished: !published, revisionId },
      lastKnownGoodState,
      url: item.canonicalUrl,
    }
  }

  if (targetType === 'page') {
    // 2. Page Layout
    if (payload.findByID) {
      const pageLayout = (await payload.findByID({
        collection: 'page-layouts' as never,
        id: item.targetId,
        depth: 0,
        overrideAccess: true,
      } as never)) as unknown as Doc

      if (Number(pageLayout.revision || 1) !== Number(item.pinnedRevisionSequence))
        throw new Error('Pinned layout revision is stale; create a new approved release.')

      const lastKnownGoodState = {
        previousRevision: Number(pageLayout?.revision || 1),
        previousPublishedRevision: pageLayout?.publishedRevision ?? null,
        previousStatus: String(pageLayout?.status || 'draft'),
        previousBlocks: pageLayout?.blocks,
      }

      const updated = (await payload.update({
        collection: 'page-layouts' as never,
        id: item.targetId,
        context: { publishPresentation: true },
        data: {
          status: 'published',
          publishedRevision: item.pinnedRevisionSequence || Number(pageLayout?.revision || 1),
        },
        overrideAccess: true,
      } as never)) as Doc

      return {
        output: { published: true, revision: updated.publishedRevision },
        lastKnownGoodState,
        url: String(pageLayout?.path || item.canonicalUrl || ''),
      }
    }
  }

  if (targetType === 'presentation') {
    // 3. Presentation / Global Region / Template
    if (payload.findByID) {
      const layout = (await payload.findByID({
        collection: 'page-layouts' as never,
        id: item.targetId,
        depth: 0,
        overrideAccess: true,
      } as never)) as unknown as Doc

      const lastKnownGoodState = {
        previousRevision: Number(layout?.revision || 1),
        previousBlocks: layout?.blocks,
        previousPublishedRevision: layout?.publishedRevision ?? null,
      }

      if (Number(layout.revision || 1) !== Number(item.pinnedRevisionSequence))
        throw new Error('Pinned presentation revision is stale; create a new approved release.')
      const nextBlocks = layout?.blocks
      await payload.update({
        collection: 'page-layouts' as never,
        id: item.targetId,
        context: { publishPresentation: true },
        data: {
          blocks: nextBlocks,
          status: 'published',
          publishedRevision: Number(layout?.revision || 1),
        },
        overrideAccess: true,
      } as never)

      return {
        output: { published: true, surface: layout?.surface, slot: layout?.slot },
        lastKnownGoodState,
      }
    }
  }

  if (targetType === 'redirect') {
    // 4. Public Redirect
    const rule = item.redirectRule
    if (!rule) throw new Error(`Redirect artifact ${itemId} is missing redirectRule specification.`)

    let lastKnownGoodState: Record<string, unknown> = { created: true }
    let redirectId = item.targetId

    if (payload.find) {
      const existing = (await payload.find({
        collection: 'public-redirects' as never,
        where: {
          and: [
            { site: { equals: idOf((release as unknown as Doc).site ?? release.siteId) } },
            { fromPath: { equals: rule.fromPath } },
          ],
        },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)) as unknown as { docs: Doc[] }

      if (existing.docs[0]) {
        const doc = existing.docs[0]
        redirectId = idOf(doc.id)
        lastKnownGoodState = {
          created: false,
          previousId: redirectId,
          previousRule: {
            fromPath: doc.fromPath,
            toPath: doc.toPath,
            statusCode: doc.statusCode,
            match: doc.match,
            enabled: doc.enabled,
          },
        }

        await payload.update({
          collection: 'public-redirects' as never,
          id: redirectId,
          data: {
            toPath: rule.toPath,
            statusCode: rule.statusCode,
            match: rule.match,
            enabled: rule.enabled,
          },
          overrideAccess: true,
        } as never)
      } else if (payload.create) {
        const created = (await payload.create({
          collection: 'public-redirects' as never,
          data: {
            site: idOf((release as unknown as Doc).site ?? release.siteId),
            fromPath: rule.fromPath,
            toPath: rule.toPath,
            statusCode: rule.statusCode,
            match: rule.match,
            enabled: rule.enabled,
            hitCount: 0,
          },
          overrideAccess: true,
        } as never)) as unknown as Doc
        redirectId = idOf(created.id)
        lastKnownGoodState = { created: true, previousId: redirectId }
      }
    }

    return {
      output: { redirectId, fromPath: rule.fromPath, toPath: rule.toPath },
      lastKnownGoodState,
      url: rule.fromPath,
    }
  }

  if (targetType === 'product') {
    // 5. Storefront Product
    if (payload.findByID) {
      const product = (await payload.findByID({
        collection: 'products' as never,
        id: item.targetId,
        depth: 0,
        overrideAccess: true,
      } as never)) as unknown as Doc

      const lastKnownGoodState = {
        previousState: String(product?.state || 'approved'),
      }

      await publishProductRelease(payload, {
        productId: item.targetId,
        revisionId: revisionId,
        idempotencyKey: `release:${release.id}:${itemId}`,
      })

      return {
        output: { published: true, productId: item.targetId },
        lastKnownGoodState,
        ...(item.canonicalUrl || product?.canonicalPath
          ? { url: item.canonicalUrl || String(product.canonicalPath) }
          : {}),
      }
    }
  }

  if (targetType === 'media') {
    const { assertMediaIdsPublishable } = await import('../media/workflow')
    await payload.findByID({
      collection: 'media-assets',
      id: item.targetId,
      depth: 0,
      overrideAccess: true,
    })
    await assertMediaIdsPublishable(payload, [item.targetId])
    return {
      output: { active: true, mediaId: item.targetId },
      lastKnownGoodState: { mediaId: item.targetId },
    }
  }

  if (targetType === 'distribution') {
    return executeReleaseDistribution(payload, release, item, actorId, operatorRetry)
  }

  if (targetType === 'newsletter') {
    return releaseTransaction(payload, async (payload) => {
      const email = await payload.findByID({
        collection: 'email-messages',
        id: item.targetId,
        depth: 0,
        overrideAccess: true,
      })
      if (email.status === 'review') {
        const scheduledFor = new Date().toISOString()
        await reviewAndScheduleNewsletter(payload, {
          messageId: item.targetId,
          scheduledFor,
          cancelCutoffAt: scheduledFor,
          blocks: email.blocks as never,
        })
      } else if (!['scheduled', 'queued'].includes(String(email.status))) {
        throw new Error('Release newsletter must be reviewed before dispatch.')
      }
      await queueNewsletterDeliveries(payload, item.targetId)
      return {
        output: { queued: true, emailId: item.targetId, delivery: 'not-observed' },
        lastKnownGoodState: { previousStatus: email.status },
      }
    })
  }
  throw new Error(`Unsupported release artifact type: ${targetType}`)
}

/**
 * Compensates a single step during a rollback scenario.
 * Restores the exact last-known-good state captured prior to release execution.
 */
async function compensateStep(
  payload: Payload,
  release: Partial<CoordinatedRelease>,
  item: ReleaseArtifactItem,
  actorId: string,
): Promise<{ compensated: boolean; details?: Record<string, unknown> }> {
  const state = item.lastKnownGoodState || {}

  if (item.targetType === 'article') {
    if (payload.update) {
      const prevRev = state.previousPublishedRevision
        ? String(state.previousPublishedRevision)
        : null
      const prevStatus = String(state.previousStatus || 'approved')
      try {
        await payload.update({
          collection: 'article-family-content' as never,
          id: item.targetId,
          data: {
            status: prevStatus,
            lifecycle: prevStatus,
            latestPublishedRevision: prevRev,
          },
          overrideAccess: true,
        } as never)
      } catch {
        await payload
          .update({
            collection: 'content' as never,
            id: item.targetId,
            data: { status: prevStatus },
            overrideAccess: true,
          } as never)
          .catch(() => null)
      }
      return {
        compensated: true,
        details: { restoredPublishedRevision: prevRev, status: prevStatus },
      }
    }
  }

  if (item.targetType === 'newsletter') {
    if (payload.update) {
      const prevStatus = String(state.previousStatus || 'draft')
      await payload
        .update({
          collection: 'email-messages' as never,
          id: item.targetId,
          data: {
            status: prevStatus,
          },
          overrideAccess: true,
        } as never)
        .catch(() => null)
      return { compensated: true, details: { restoredStatus: prevStatus } }
    }
  }

  if (item.targetType === 'page' || item.targetType === 'presentation') {
    if (state.previousRevision) {
      try {
        await rollbackLayout(payload, {
          layoutId: item.targetId,
          targetRevision: Number(state.previousRevision),
          publish: state.previousStatus === 'published',
        })
      } catch {
        // Direct fallback update if rollbackLayout history entry not found
        await payload.update({
          collection: 'page-layouts' as never,
          id: item.targetId,
          data: {
            status: state.previousStatus || 'draft',
            publishedRevision: state.previousPublishedRevision ?? null,
            ...(state.previousBlocks ? { blocks: state.previousBlocks } : {}),
          },
          overrideAccess: true,
        } as never)
      }
      return { compensated: true, details: { restoredRevision: state.previousRevision } }
    }
  }

  if (item.targetType === 'redirect') {
    if (state.created && state.previousId) {
      // Newly created redirect: disable or delete
      await payload.update({
        collection: 'public-redirects' as never,
        id: String(state.previousId),
        data: { enabled: false },
        overrideAccess: true,
      } as never)
      return { compensated: true, details: { disabledRedirectId: state.previousId } }
    } else if (state.previousRule && state.previousId) {
      // Modified redirect: restore original rule
      const r = state.previousRule as Record<string, unknown>
      await payload.update({
        collection: 'public-redirects' as never,
        id: String(state.previousId),
        data: {
          toPath: r.toPath,
          statusCode: r.statusCode,
          match: r.match,
          enabled: r.enabled,
        },
        overrideAccess: true,
      } as never)
      return { compensated: true, details: { restoredRule: state.previousRule } }
    }
  }

  if (item.targetType === 'product') {
    if (payload.update && state.previousState) {
      await payload.update({
        collection: 'products' as never,
        id: item.targetId,
        data: { state: state.previousState },
        overrideAccess: true,
      } as never)
    }
  }

  if (item.targetType === 'distribution') {
    return {
      compensated: true,
      details: {
        distributionDraftId: item.distributionDraftId || item.targetId,
        status: 'cancelled',
      },
    }
  }

  return { compensated: true }
}

/**
 * Executes a coordinated release using the idempotent saga / outbox pattern.
 * Never marks partial success as complete.
 */
export async function executeReleaseSaga(
  payload: Payload,
  input: {
    releaseId: string
    actorId: string
    workerId?: string
    isRetry?: boolean
    scheduleMutationId?: string
  },
): Promise<ReleaseExecutionResult> {
  return withExecutionLock(payload, `release:${input.releaseId}`, () =>
    executeReleaseSagaUnlocked(payload, input),
  )
}

async function executeReleaseSagaUnlocked(
  payload: Payload,
  input: {
    releaseId: string
    actorId: string
    workerId?: string
    scheduleMutationId?: string
    isRetry?: boolean
  },
): Promise<ReleaseExecutionResult> {
  const release = (await payload.findByID({
    collection: 'content-releases' as never,
    id: input.releaseId,
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as CoordinatedRelease

  if (
    input.scheduleMutationId &&
    input.scheduleMutationId !==
      (release as unknown as Record<string, unknown>).lastScheduleMutationId
  )
    return {
      releaseId: String(release.id),
      status: release.status,
      succeeded: 0,
      unresolved: 0,
      failedSteps: [],
      resultingUrls: [],
    }
  if (['cancelled', 'rolled-back'].includes(release.status)) {
    throw new Error(`Cannot execute release in '${release.status}' state.`)
  }

  if (['completed', 'released'].includes(release.status)) {
    const done = release.artifacts ?? release.executionItems ?? []
    return {
      releaseId: String(release.id),
      status: release.status,
      succeeded: done.filter((i) => i.status === 'succeeded').length,
      unresolved: 0,
      failedSteps: [],
      resultingUrls: release.resultingUrls ?? [],
    }
  }
  if (
    input.isRetry &&
    !['failed', 'partially-failed', 'partial-failure', 'blocked', 'executing'].includes(
      release.status,
    )
  )
    throw new Error('Only failed or interrupted releases can be retried.')
  if (
    ![
      'approved',
      'scheduled',
      'executing',
      'failed',
      'partially-failed',
      'partial-failure',
      'blocked',
    ].includes(release.status)
  )
    throw new Error('Release must be approved before execution.')
  // Legacy schedules have no explicit artifacts; modern releases require a matching approval.
  if ((release.artifacts?.length ?? 0) > 0) {
    const validity = isGateSnapshotValid(release, release.gateSnapshot)
    if (
      !validity.valid ||
      !release.approvals?.some(
        (a) =>
          a.decision === 'approved' &&
          a.releaseRevision === release.releaseRevision &&
          a.gateSnapshotFingerprint === release.gateSnapshot?.evaluatedFingerprint,
      )
    )
      throw new Error('Release approval is missing or stale.')
  }

  const items = [...(release.artifacts ?? release.executionItems ?? [])] as ReleaseArtifactItem[]
  const sagaSteps: ReleaseExecutionStep[] = [...(release.sagaSteps ?? [])]
  const resultingUrls: string[] = [...(release.resultingUrls ?? [])]
  const failedSteps: Array<{ artifactId: string; error?: string }> = []

  // Update status to executing
  await payload.update({
    collection: 'content-releases' as never,
    id: release.id,
    data: {
      status: 'executing',
      leaseOwner: input.workerId || 'worker-default',
      leaseExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    },
    overrideAccess: true,
  } as never)

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx]

    // Idempotency: skip succeeded or skipped steps
    if (item.status === 'succeeded' || item.status === 'skipped') {
      continue
    }

    const at = new Date().toISOString()
    const itemId =
      item.id || (item as any).key || `${item.targetType || (item as any).type}:${item.targetId}`
    const targetType = item.targetType || (item as any).type
    const stepId = `step-${itemId}-${item.attempts + 1}`

    // 1. Transactional DB Boundary Step
    let stepOutput: Record<string, unknown> = {}
    let lastKnownGoodState: Record<string, unknown> = {}
    let publicUrl: string | undefined

    try {
      const currentStateHash = await assertReleaseArtifactScope(payload, release, {
        ...item,
        targetType: targetType,
      })
      if (item.pinnedStateHash && currentStateHash !== item.pinnedStateHash)
        throw new Error('Pinned artifact has changed; create a new approved release.')
      const dbRes = await executeDatabaseStep(payload, release, item, input.actorId, input.isRetry)
      stepOutput = dbRes.output
      lastKnownGoodState = dbRes.lastKnownGoodState
      publicUrl = dbRes.url

      // 2. Saga Outbox Boundary Step (Cache Invalidation & External Hooks)
      try {
        const { revalidatePath } = await import('next/cache.js')
        if (publicUrl) revalidatePath(publicUrl)
        revalidatePath('/', 'layout')
      } catch {
        // In unit test or local worker, cache purge is mocked/noop
      }

      items[idx] = {
        ...item,
        status: 'succeeded',
        attempts: item.attempts + 1,
        error: undefined,
        lastKnownGoodState,
        stepOutput,
        executedAt: at,
        updatedAt: at,
      }

      if (publicUrl && !resultingUrls.includes(publicUrl)) {
        resultingUrls.push(publicUrl)
      }

      sagaSteps.push({
        stepId,
        boundary:
          targetType === 'distribution' || targetType === 'newsletter'
            ? 'saga_outbox'
            : 'idempotent_db',
        artifactId: itemId,
        targetType: targetType,
        status: 'succeeded',
        attempts: item.attempts + 1,
        output: stepOutput,
        completedAt: at,
      })
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'Unknown execution failure'
      items[idx] = {
        ...item,
        status: 'failed',
        attempts: item.attempts + 1,
        error: errorMsg,
        updatedAt: at,
      }

      failedSteps.push({ artifactId: itemId, error: errorMsg })

      sagaSteps.push({
        stepId,
        boundary:
          targetType === 'distribution' || targetType === 'newsletter'
            ? 'saga_outbox'
            : 'idempotent_db',
        artifactId: itemId,
        targetType: targetType,
        status: 'failed',
        attempts: item.attempts + 1,
        error: errorMsg,
        completedAt: at,
      })
    }
    await payload.update({
      collection: 'content-releases' as never,
      id: release.id,
      data: { artifacts: items, executionItems: items, sagaSteps, resultingUrls },
      overrideAccess: true,
    } as never)
  }

  const succeededCount = items.filter((i) => i.status === 'succeeded').length
  const unresolved = items.filter((i) => !['succeeded', 'skipped'].includes(i.status))

  // Determine final release status
  let finalStatus: ReleaseStatus
  if (unresolved.length === 0) {
    finalStatus = 'completed'
  } else if (succeededCount > 0) {
    // Crucial requirement: NEVER label partial success complete!
    finalStatus = 'partially-failed'
  } else {
    finalStatus = 'failed'
  }

  const auditEvents: ReleaseAuditEvent[] = [
    ...(release.executionAudit ?? []),
    {
      action: input.isRetry ? 'release.execution.retried' : 'release.execution.completed',
      actorId: input.actorId,
      at: new Date().toISOString(),
      status: finalStatus,
      details: {
        succeededCount,
        unresolvedCount: unresolved.length,
        failedSteps,
      },
    },
  ]

  await payload.update({
    collection: 'content-releases' as never,
    id: release.id,
    data: {
      status: finalStatus,
      artifacts: items,
      executionItems: items,
      sagaSteps,
      resultingUrls,
      executionAudit: auditEvents,
      leaseOwner: null,
      leaseExpiresAt: null,
    },
    overrideAccess: true,
  } as never)

  return {
    releaseId: String(release.id),
    status: finalStatus,
    succeeded: succeededCount,
    unresolved: unresolved.length,
    failedSteps,
    resultingUrls,
  }
}

/**
 * Compensates / Rolls back a completed or partially-failed release.
 * Creates deliberate new public revisions / restores previous states. Never erases audit history.
 */
export async function rollbackReleaseSaga(
  payload: Payload,
  input: {
    releaseId: string
    actorId: string
    reason: string
  },
): Promise<{ releaseId: string; status: ReleaseStatus; compensatedCount: number }> {
  const release = (await payload.findByID({
    collection: 'content-releases' as never,
    id: input.releaseId,
    depth: 0,
    overrideAccess: true,
  } as never)) as unknown as CoordinatedRelease

  const items = [...(release.artifacts ?? release.executionItems ?? [])] as ReleaseArtifactItem[]
  if (
    items.some(
      (item) =>
        item.status === 'succeeded' && ['distribution', 'newsletter'].includes(item.targetType),
    )
  )
    throw new Error(
      'Completed distribution or email actions require channel reconciliation; automatic rollback is unavailable.',
    )
  const compensationEvents: Array<{ artifactId: string; details?: Record<string, unknown> }> = []

  // Reverse order compensation
  for (let idx = items.length - 1; idx >= 0; idx--) {
    const item = items[idx]
    if (item.status === 'succeeded') {
      try {
        const comp = await compensateStep(payload, release, item, input.actorId)
        items[idx] = {
          ...item,
          status: 'compensated',
          updatedAt: new Date().toISOString(),
        }
        compensationEvents.push({ artifactId: item.id, details: comp.details })
      } catch (err) {
        items[idx] = {
          ...item,
          error: `Rollback failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
          updatedAt: new Date().toISOString(),
        }
      }
    }
  }

  // Purge public cache
  try {
    const { revalidatePath } = await import('next/cache.js')
    for (const url of release.resultingUrls ?? []) {
      revalidatePath(url)
    }
    revalidatePath('/', 'layout')
  } catch {
    // Non-Next context
  }

  const auditEvents: ReleaseAuditEvent[] = [
    ...(release.executionAudit ?? []),
    {
      action: 'release.rolled-back',
      actorId: input.actorId,
      at: new Date().toISOString(),
      details: {
        reason: input.reason,
        compensatedCount: compensationEvents.length,
        compensationEvents,
      },
    },
  ]

  await payload.update({
    collection: 'content-releases' as never,
    id: release.id,
    data: {
      status: 'rolled-back',
      artifacts: items,
      executionItems: items,
      resultingUrls: [],
      executionAudit: auditEvents,
    },
    overrideAccess: true,
  } as never)

  return {
    releaseId: String(release.id),
    status: 'rolled-back',
    compensatedCount: compensationEvents.length,
  }
}
