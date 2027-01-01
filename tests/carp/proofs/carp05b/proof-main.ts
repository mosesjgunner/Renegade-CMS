// CARP-05B browser proof — page-side driver.
//
// Runs the PRODUCTION 05B modules (bundled from src/ by esbuild, see
// README.md) in a real browser:
//   1. capability probe (probe.ts)
//   2. a full runBrowserWork pass (browser-execution.ts) with the real
//      WorkerClientExecutor (execution-worker.ts) encoding 90
//      synthetic frames, journaled into the real OPFS work journal
//      (work-journal.ts + work-journal-opfs.ts)
//   3. an interruption phase: a second spec+decision is journaled
//      with NO receipt, the journal is reopened from OPFS, and the
//      pending-work reconstruction must find it
// The SelectionContext's server-side facts (verifiedCompatible,
// authorized) are supplied by this harness standing in for the
// server, and are labelled as such in the output — the proof shows
// the client machinery works; it does not fake a server.
// Result lands on window.__CARP05B__ and as JSON in #out.

import {
  computeWorkFingerprint,
  resolveComputePolicy,
  selectExecution,
  type SelectionContext,
  type WorkSpec,
} from '../../../../src/modules/core/compute-policy'
import { runBrowserWork } from '../../../../src/modules/creator-studio/carp/browser-execution'
import { WorkerClientExecutor } from '../../../../src/modules/creator-studio/carp/execution-worker'
import { probeCapabilities } from '../../../../src/modules/creator-studio/carp/probe'
import { WorkJournal } from '../../../../src/modules/creator-studio/carp/work-journal'
import { OpfsWorkJournalStorage } from '../../../../src/modules/creator-studio/carp/work-journal-opfs'

type ProofResult = {
  pass: string
  environment: Record<string, unknown>
  probe: unknown
  run: Record<string, unknown>
  resume: Record<string, unknown>
  checks: Record<string, boolean>
  failures: string[]
  done: boolean
}

const result: ProofResult = {
  pass: 'tests/carp/proofs/carp05b',
  environment: {},
  probe: null,
  run: {},
  resume: {},
  checks: {},
  failures: [],
  done: false,
}
;(window as unknown as { __CARP05B__: ProofResult }).__CARP05B__ = result

const check = (name: string, ok: boolean, detail?: string) => {
  result.checks[name] = ok
  if (!ok) result.failures.push(detail ?? name)
}

const AVC = {
  codec: 'avc1.640028',
  width: 1280,
  height: 720,
  framerate: 30,
  bitrate: 2_500_000,
  avc: { format: 'avc' },
}

const spec = (attemptId: string, digest: string): WorkSpec => ({
  specVersion: 1,
  operation: 'creator-studio.export',
  siteId: 'site-proof',
  projectId: 'project-proof',
  source: {
    digest,
    bytes: 4_800_000,
    durationSeconds: 3,
    width: 1280,
    height: 720,
    frames: 90,
    channels: 2,
  },
  recipe: {
    id: 'web-video-v1',
    version: 2,
    normalized: { codec: 'avc1.640028', bitrate: 2_500_000, quality: 23 },
    outputProfile: 'web-baseline',
  },
  engineVersion: 'carp-client-1',
  attempt: { attemptId, fencingToken: `fence-${attemptId}` },
})

const now = () => new Date().toISOString()

async function main(): Promise<void> {
  result.environment = {
    userAgent: navigator.userAgent,
    secureContext: window.isSecureContext,
  }

  const probe = await probeCapabilities({ videoEncode: AVC })
  result.probe = probe
  check('probe-video-encode-supported', probe.supported.videoEncode === true)

  const policy = resolveComputePolicy({ version: 1, enabled: true, mode: 'client-preferred' })
  const context: SelectionContext = {
    siteId: 'site-proof',
    deploymentProfile: 'Standard',
    optedIn: true,
    client: {
      present: true,
      hasSource: true,
      capabilityHint: probe.capabilityHint,
      // Harness-supplied stand-ins for the server-side facts, labelled
      // in the receipt output. The contract still makes the decision.
      verifiedCompatible: probe.supported.videoEncode === true,
      authorized: true,
    },
    serverWorker: { present: false, healthy: false, admitted: false },
    serverEnabled: true,
    offline: false,
  }

  const storage = new OpfsWorkJournalStorage()
  const { journal } = await WorkJournal.open(storage)
  const executor = new WorkerClientExecutor(() => new Worker('./proof-worker.js') as never)
  const workSpec = spec('attempt-proof-1', 'sha256:' + 'a'.repeat(64))
  const outcome = await runBrowserWork({
    spec: workSpec,
    policy,
    context,
    journal,
    executor,
    now,
  })
  result.run = {
    executor: outcome.decision.executor,
    outcome: outcome.decision.outcome,
    reasonCodes: outcome.decision.reasonCodes,
    clientResult: outcome.clientResult ?? null,
    receiptVerification: outcome.receipt.verification,
    receiptFailure: outcome.receipt.failure,
  }
  check('decision-selected-client', outcome.decision.executor === 'client')
  check('client-execution-produced-output', !!outcome.clientResult)
  check('receipt-journaled-unverified', outcome.receipt.verification.status === 'unverified')
  const afterRun = await journal.state()
  check('journal-has-one-receipt', afterRun.receipts.length === 1)
  check('journal-no-pending-after-run', afterRun.pending.length === 0)

  // Interruption phase: journal a second unit of work with no
  // receipt, reopen the journal from OPFS, and require the pending
  // reconstruction to find exactly it.
  const orphan = spec('attempt-proof-2', 'sha256:' + 'b'.repeat(64))
  const orphanFingerprint = computeWorkFingerprint(orphan)
  const orphanDecision = selectExecution(orphan, policy, context)
  await journal.appendSpec(orphan, orphanFingerprint, now())
  await journal.appendDecision(orphanDecision, now())
  const reopened = await WorkJournal.open(storage)
  result.resume = {
    pendingCount: reopened.state.pending.length,
    pendingFingerprint: reopened.state.pending[0]?.decision.fingerprint ?? null,
    expectedFingerprint: orphanFingerprint,
    totalEntries: reopened.state.entries.length,
  }
  check(
    'resume-reconstructs-pending-from-opfs',
    reopened.state.pending.length === 1 &&
      reopened.state.pending[0].decision.fingerprint === orphanFingerprint,
  )
}

main()
  .catch((error: unknown) => {
    result.failures.push(error instanceof Error ? error.message : String(error))
  })
  .finally(() => {
    result.done = true
    const out = document.querySelector('#out')
    if (out) out.textContent = JSON.stringify(result, null, 2)
  })
