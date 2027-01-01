/**
 * CARP-05B — integrated browser execution seam.
 *
 * One entry point (`runBrowserWork`) takes a CARP-01 WorkSpec, asks
 * the frozen contract (`selectExecution` in
 * `src/modules/core/compute-policy.ts`) where the work runs, journals
 * the spec and the decision, and — only when the contract selects
 * `client` — runs the injected client executor and journals its
 * progress and receipt. Every other outcome (reuse, remux, server
 * queue, deferred, rejected) is journaled with its receipt and handed
 * back untouched: this seam never reroutes a decision, never uploads
 * anything, and never marks a client result verified.
 *
 * The executor is injected so the seam's decision/journal behaviour is
 * unit-testable without a browser; `execution-worker.ts` is the real
 * WebCodecs executor that satisfies the same interface in a Worker.
 */

import {
  computeWorkFingerprint,
  makeReceipt,
  selectExecution,
  type Decision,
  type Receipt,
  type ResolvedComputePolicy,
  type SelectionContext,
  type WorkSpec,
} from '../../core/compute-policy'
import type { WorkJournal } from './work-journal'

export type ClientExecutionResult = {
  /** Digest of the produced output, as computed by the executor. */
  outputDigest: string
  bytes: number
  /** Free-form, secret-free measurements (wall time, chunk counts…). */
  measurements?: Record<string, unknown>
}

export interface ClientExecutor {
  execute(
    spec: WorkSpec,
    decision: Decision,
    onProgress: (note: string, data?: Record<string, unknown>) => Promise<void>,
  ): Promise<ClientExecutionResult>
}

export type BrowserWorkOutcome = {
  decision: Decision
  receipt: Receipt
  /** Present only when the client executor actually ran. */
  clientResult?: ClientExecutionResult
}

const failureReceipt = (
  spec: WorkSpec,
  decision: Decision,
  code: string,
  reason: string,
): Receipt =>
  makeReceipt(spec, decision, { status: 'unverified', provenance: 'client' }, { code, reason })

/**
 * Run one unit of work through the contract and (when selected) the
 * browser. `now` is injected so journals are deterministic in tests.
 */
export async function runBrowserWork(args: {
  spec: WorkSpec
  policy: ResolvedComputePolicy
  context: SelectionContext
  journal: WorkJournal
  executor: ClientExecutor
  now: () => string
}): Promise<BrowserWorkOutcome> {
  const { spec, policy, context, journal, executor, now } = args
  const fingerprint = computeWorkFingerprint(spec)
  const decision = selectExecution(spec, policy, context)

  await journal.appendSpec(spec, fingerprint, now())
  await journal.appendDecision(decision, now())

  if (decision.executor !== 'client' || decision.outcome !== 'selected') {
    // Not ours to run: reuse/remux/server/deferred/rejected are all
    // recorded with the contract's own receipt and returned as-is.
    const receipt = makeReceipt(spec, decision)
    await journal.appendReceipt(receipt, now())
    return { decision, receipt }
  }

  try {
    const clientResult = await executor.execute(spec, decision, async (note, data) => {
      await journal.appendProgress(fingerprint, decision.attemptId, note, now(), data)
    })
    const receipt = makeReceipt(spec, decision, {
      status: 'unverified',
      provenance: 'client',
    })
    await journal.appendProgress(
      fingerprint,
      decision.attemptId,
      'client-execution-complete',
      now(),
      {
        outputDigest: clientResult.outputDigest,
        bytes: clientResult.bytes,
        ...(clientResult.measurements ?? {}),
      },
    )
    await journal.appendReceipt(receipt, now())
    return { decision, receipt, clientResult }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const receipt = failureReceipt(spec, decision, 'client_execution_failed', reason)
    await journal.appendReceipt(receipt, now())
    return { decision, receipt }
  }
}
