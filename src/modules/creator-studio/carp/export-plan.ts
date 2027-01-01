// CARP-05B completion — the Studio export plan.
//
// One entry point between a Studio export request and the CARP-01
// contract: build the plan, and the caller follows exactly one
// route —
//   client   → runBrowserWork (browser-execution.ts) with the
//              journaled local execution,
//   server   → the product's existing guarded enqueue: the same
//              queueJobGuarded request media-edit-exports.ts makes
//              today (task creator-media-export, queue media-heavy,
//              input { exportId }), built by serverExportQueueRequest,
//   deferred → no executor right now; the decision carries the
//              contract's alternatives,
//   refused  → the contract rejected the work; reason codes say why.
// The plan is pure: no Payload, no queue, no browser. Executing a
// route stays with the caller, exactly where authority already
// lives.

import {
  computeWorkFingerprint,
  selectExecution,
  type ComputePolicy,
  type ExecutionDecision,
  type SelectionContext,
  type WorkSpec,
} from '../../core/compute-policy'
import { mediaEditQueue, mediaEditTaskSlug } from '../media-edit-recipe'

export type StudioExportRoute = 'client' | 'server' | 'deferred' | 'refused'

export type StudioExportPlan = {
  fingerprint: string
  decision: ExecutionDecision
  route: StudioExportRoute
}

export function planStudioExport(input: {
  spec: WorkSpec
  policy: ComputePolicy
  context: SelectionContext
}): StudioExportPlan {
  const decision = selectExecution(input.spec, input.policy, input.context)
  const route: StudioExportRoute =
    decision.outcome === 'rejected'
      ? 'refused'
      : decision.outcome === 'deferred'
        ? 'deferred'
        : decision.executor === 'client'
          ? 'client'
          : 'server'
  return { fingerprint: computeWorkFingerprint(input.spec), decision, route }
}

/** The guarded-queue request for a server-routed Studio export.
 * Identical in shape to the enqueue media-edit-exports.ts performs:
 * the caller passes it to queueJobGuarded (CARP-02) unchanged. */
export function serverExportQueueRequest(exportId: string): {
  task: typeof mediaEditTaskSlug
  queue: typeof mediaEditQueue
  input: { exportId: string }
} {
  return { task: mediaEditTaskSlug, queue: mediaEditQueue, input: { exportId } }
}
