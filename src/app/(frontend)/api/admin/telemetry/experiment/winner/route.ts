import { samePublicOrigin } from '@/modules/public/site-scope'
import { withExecutionLock } from '@/modules/operations/execution-lock'
import config from '@payload-config'
import { createLocalReq, getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { analyzeExperiment, approveWinner } from '@/modules/experiences/contracts'
import { getActivePublicExperiment } from '@/modules/experiences/public-experiment'
import { checkOperatorSiteAccess } from '@/modules/operations/operator-grants'
import { transactionPayload } from '@/modules/core/transaction-payload'

const isOperator = (user: { role?: string } | null | undefined) =>
  ['owner', 'administrator', 'staff'].includes(String(user?.role))

async function decide(request: Request) {
  const payload = await getPayload({ config })
  if (!(await samePublicOrigin(payload, request)))
    return NextResponse.json({ error: 'Origin denied.' }, { status: 403 })
  const auth = await payload.auth({ headers: request.headers })

  if (!auth.user || !isOperator(auth.user)) {
    return NextResponse.json(
      { error: 'Staff access required for experiment decisions.' },
      { status: 403 },
    )
  }

  const body = (await request.json().catch(() => ({}))) as {
    action?: 'approve' | 'rollback' | 'pause' | 'stop'
    experimentId?: string
    selectedVariantId?: string
    reason?: string
    siteId?: string
    overrideGuardrail?: boolean
  }

  const lifecycleAction = body.action === 'pause' || body.action === 'stop'
  if (
    !body.siteId ||
    !body.experimentId ||
    (!lifecycleAction && !body.selectedVariantId) ||
    !body.reason?.trim()
  ) {
    return NextResponse.json(
      {
        error:
          'siteId, experimentId, a documented decision reason, and (for winner decisions) selectedVariantId are required.',
      },
      { status: 400 },
    )
  }
  if (!(await checkOperatorSiteAccess(payload, auth.user, body.siteId)))
    return NextResponse.json({ error: 'Staff site access required.' }, { status: 403 })

  const experiment = await getActivePublicExperiment(payload, body.siteId)
  if (!experiment.dbId)
    return NextResponse.json(
      { error: 'No configured experiment exists for this site.' },
      { status: 404 },
    )
  const persisted = await payload
    .findByID({ collection: 'experiments', id: experiment.dbId, depth: 0, overrideAccess: true })
    .catch(() => null)
  const experimentSite = typeof persisted?.site === 'object' ? persisted.site?.id : persisted?.site
  if (
    !persisted ||
    String(experimentSite) !== body.siteId ||
    ![experiment.id, experiment.dbId].includes(body.experimentId)
  )
    return NextResponse.json({ error: 'Experiment not found for this site.' }, { status: 404 })
  if (body.selectedVariantId && !experiment.variants.some((v) => v.id === body.selectedVariantId)) {
    return NextResponse.json(
      { error: `Variant ${body.selectedVariantId} is not a valid variant of this experiment.` },
      { status: 400 },
    )
  }

  const rollback = body.action === 'rollback'
  if (rollback && experiment.state !== 'winner-selected')
    return NextResponse.json({ error: 'No winner to roll back.' }, { status: 409 })

  // RC4-08 (#36): pause/stop are first-class audited decisions. Until this
  // pass the only way to halt an experiment was a Payload admin edit,
  // which wrote no decision record and never set stoppedAt.
  if (lifecycleAction) {
    if (!['running', 'paused'].includes(experiment.state))
      return NextResponse.json(
        {
          error: `A ${experiment.state} experiment cannot be ${body.action === 'pause' ? 'paused' : 'stopped'}.`,
        },
        { status: 409 },
      )
  }

  // RC4-08 (#36): the winner guardrail is now enforced server-side. The
  // analysis is recomputed from the recorded events at decision time; if
  // it warns (e.g. fewer than 100 exposures in a variant — the state the
  // UI labels "Insufficient evidence: do not select a winner"), approval
  // is refused unless the operator explicitly overrides, and the override
  // is recorded in the persisted analysis snapshot.
  let analysis: ReturnType<typeof analyzeExperiment> | null = null
  if (body.action === 'approve' || lifecycleAction) {
    const events = await payload.find({
      collection: 'analytics-events',
      where: {
        and: [
          { site: { equals: body.siteId } },
          { eventType: { in: ['experiment_exposure', 'experiment_conversion'] } },
        ],
      },
      pagination: false,
      limit: 0,
      depth: 0,
      overrideAccess: true,
    })
    const stats = experiment.variants.map((variant) => {
      const props = (event: (typeof events.docs)[number]) =>
        event.properties as Record<string, unknown> | null
      return {
        id: variant.id,
        isControl: variant.isControl,
        exposures: events.docs.filter(
          (event) =>
            event.eventType === 'experiment_exposure' &&
            props(event)?.experimentId === experiment.id &&
            props(event)?.variantId === variant.id,
        ).length,
        conversions: events.docs.filter(
          (event) =>
            event.eventType === 'experiment_conversion' &&
            props(event)?.experimentId === experiment.id &&
            props(event)?.variantId === variant.id,
        ).length,
      }
    })
    analysis = analyzeExperiment(stats)
  }
  if (
    body.action === 'approve' &&
    analysis &&
    analysis.warnings.length > 0 &&
    body.overrideGuardrail !== true
  )
    return NextResponse.json(
      {
        error: `Statistical guardrail: ${analysis.warnings.join(' ')} Resubmit with overrideGuardrail to record an explicit override.`,
        warnings: analysis.warnings,
      },
      { status: 409 },
    )
  if (!rollback && !lifecycleAction) {
    const measured = await payload.find({
      collection: 'analytics-events',
      where: {
        and: [
          { site: { equals: body.siteId } },
          { eventType: { equals: 'experiment_conversion' } },
        ],
      },
      pagination: false,
      limit: 0,
      depth: 0,
      overrideAccess: true,
    })
    if (
      !measured.docs.some((event) => {
        const props = event.properties as Record<string, unknown> | null
        return props?.experimentId === experiment.id && props.variantId === body.selectedVariantId
      })
    )
      return NextResponse.json(
        { error: 'Measured conversions for this variant are required before approval.' },
        { status: 409 },
      )
  }

  // Contract validation: requires human approval and valid state
  try {
    if (!rollback && !lifecycleAction)
      approveWinner({
        state: experiment.state,
        selectedVariantId: body.selectedVariantId,
        humanApproved: true,
      })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Invalid experiment decision.' },
      { status: 400 },
    )
  }

  const now = new Date().toISOString()
  const actorId = String(auth.user?.id ?? 'system-operator')

  const transactionID = await payload.db.beginTransaction()
  if (transactionID === null || transactionID === undefined)
    return NextResponse.json(
      { error: 'Experiment decision transaction unavailable.' },
      { status: 503 },
    )
  const req = await createLocalReq({ user: auth.user }, payload)
  req.transactionID = transactionID
  req.context = { ...req.context, experimentDecision: true }
  const store = transactionPayload(payload, req)
  const decisionKind = lifecycleAction
    ? (body.action as 'pause' | 'stop')
    : rollback
      ? 'pause'
      : 'winner-selected'
  const nextState = lifecycleAction
    ? body.action === 'pause'
      ? 'paused'
      : 'stopped'
    : rollback
      ? 'paused'
      : 'winner-selected'
  try {
    // Persist the human decision and resulting state in the same transaction.
    await store.create({
      collection: 'experiment-decisions',
      data: {
        site: body.siteId,
        experiment: experiment.dbId,
        ...(body.selectedVariantId ? { selectedVariant: body.selectedVariantId } : {}),
        decision: decisionKind,
        reason: body.reason.trim(),
        actor: actorId,
        decidedAt: now,
        approvalRequired: true,
        approvedBy: actorId,
        approvedAt: now,
      },
      overrideAccess: true,
    } as never)

    // RC4-08 (#36): every decision persists the analysis it was made on.
    // experiment-analyses was previously never written by any code path.
    if (analysis) {
      await store.create({
        collection: 'experiment-analyses',
        data: {
          site: body.siteId,
          experiment: experiment.dbId,
          computedAt: now,
          result: {
            ...analysis,
            decision: decisionKind,
            guardrailOverride:
              body.action === 'approve' &&
              analysis.warnings.length > 0 &&
              body.overrideGuardrail === true,
          },
          warnings: analysis.warnings,
        },
        overrideAccess: true,
      } as never)
    }

    await store.update({
      collection: 'experiments',
      id: experiment.dbId,
      data: {
        state: nextState,
        stoppedAt: now,
      },
      overrideAccess: true,
    } as never)
    await payload.db.commitTransaction(transactionID)
  } catch {
    await payload.db.rollbackTransaction(transactionID)
    return NextResponse.json(
      { error: 'Experiment decision was not completed. Review persisted state before retrying.' },
      { status: 503 },
    )
  }

  return NextResponse.json({
    success: true,
    state: nextState,
    experimentId: body.experimentId,
    selectedVariantId: body.selectedVariantId ?? null,
    approvedBy: actorId,
    decidedAt: now,
    reason: body.reason.trim(),
  })
}

export async function POST(request: Request) {
  const payload = await getPayload({ config })
  return withExecutionLock(payload, 'public-experiment-decision', () => decide(request))
}
