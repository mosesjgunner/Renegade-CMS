import { describe, expect, it, vi } from 'vitest'

import {
  resolveComputePolicy,
  type SelectionContext,
  type WorkSpec,
} from '../../src/modules/core/compute-policy'
import {
  runBrowserWork,
  type ClientExecutor,
} from '../../src/modules/creator-studio/carp/browser-execution'
import { probeCapabilities } from '../../src/modules/creator-studio/carp/probe'
import {
  MemoryWorkJournalStorage,
  WorkJournal,
} from '../../src/modules/creator-studio/carp/work-journal'

// Fixture pattern extends tests/unit/carp01-compute-policy.test.ts.
const spec = (over: Partial<WorkSpec> = {}): WorkSpec => ({
  specVersion: 1,
  operation: 'creator-studio.export',
  siteId: 'site-1',
  projectId: 'project-1',
  revision: 'r1',
  source: {
    digest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    bytes: 4_800_000,
    durationSeconds: 12,
    width: 1280,
    height: 720,
    frames: 360,
    channels: 2,
  },
  recipe: {
    id: 'web-video-v1',
    version: 2,
    normalized: { codec: 'h264', quality: 23, profile: 'baseline' },
    outputProfile: 'web-baseline',
  },
  engineVersion: 'carp-client-1',
  attempt: { attemptId: 'attempt-1', fencingToken: 'fence-1' },
  ...over,
})

const ctx = (over: Partial<SelectionContext> = {}): SelectionContext => ({
  siteId: 'site-1',
  deploymentProfile: 'Standard',
  optedIn: true,
  client: {
    present: true,
    hasSource: true,
    capabilityHint: true,
    verifiedCompatible: true,
    authorized: true,
  },
  serverWorker: { present: true, healthy: true, admitted: true },
  serverEnabled: true,
  offline: false,
  ...over,
})

const clientPreferred = resolveComputePolicy({
  version: 1,
  enabled: true,
  mode: 'client-preferred',
})
const now = () => '2026-12-29T21:30:00.000Z'

const openJournal = async () => {
  const storage = new MemoryWorkJournalStorage()
  const { journal } = await WorkJournal.open(storage)
  return journal
}

const fakeExecutor = (fail = false): ClientExecutor => ({
  execute: vi.fn(async (_spec, _decision, onProgress) => {
    await onProgress('half-way', { framesDone: 45 })
    if (fail) throw new Error('encoder exploded')
    return { outputDigest: 'sha256:bbbb', bytes: 123_456, measurements: { wallMs: 42 } }
  }),
})

describe('CARP-05B browser execution seam', () => {
  it('runs the client executor when the contract selects client, and journals spec → decision → progress → receipt (unverified)', async () => {
    const journal = await openJournal()
    const executor = fakeExecutor()
    const outcome = await runBrowserWork({
      spec: spec(),
      policy: clientPreferred,
      context: ctx(),
      journal,
      executor,
      now,
    })
    expect(outcome.decision.executor).toBe('client')
    expect(outcome.clientResult?.outputDigest).toBe('sha256:bbbb')
    expect(outcome.receipt.verification.status).toBe('unverified')
    expect(outcome.receipt.verification.provenance).toBe('client')
    expect(outcome.receipt.failure).toBeNull()
    expect(executor.execute).toHaveBeenCalledTimes(1)

    const state = await journal.state()
    expect(state.entries.map((entry) => entry.kind)).toEqual([
      'spec',
      'decision',
      'progress',
      'progress',
      'receipt',
    ])
    expect(state.pending).toHaveLength(0)
  })

  it('never calls the executor when the contract defers (no admitted server worker, offline client-less)', async () => {
    const journal = await openJournal()
    const executor = fakeExecutor()
    const outcome = await runBrowserWork({
      spec: spec(),
      policy: clientPreferred,
      context: ctx({
        client: undefined,
        serverWorker: { present: false, healthy: false, admitted: false },
      }),
      journal,
      executor,
      now,
    })
    expect(outcome.decision.outcome).not.toBe('selected')
    expect(outcome.clientResult).toBeUndefined()
    expect(executor.execute).not.toHaveBeenCalled()
    const state = await journal.state()
    expect(state.receipts).toHaveLength(1)
    expect(state.receipts[0].executor).toBe(outcome.decision.executor)
  })

  it('never calls the executor for a hint-only client: the contract refuses, the seam obeys', async () => {
    const journal = await openJournal()
    const executor = fakeExecutor()
    const outcome = await runBrowserWork({
      spec: spec(),
      policy: clientPreferred,
      context: ctx({
        client: {
          present: true,
          hasSource: true,
          capabilityHint: true,
          verifiedCompatible: false,
          authorized: true,
        },
        serverWorker: { present: false, healthy: false, admitted: false },
      }),
      journal,
      executor,
      now,
    })
    expect(outcome.decision.executor).not.toBe('client')
    expect(outcome.decision.reasonCodes).toContain('client_capability_unverified_hint_only')
    expect(executor.execute).not.toHaveBeenCalled()
  })

  it('journals a failure receipt when the client executor throws', async () => {
    const journal = await openJournal()
    const outcome = await runBrowserWork({
      spec: spec(),
      policy: clientPreferred,
      context: ctx(),
      journal,
      executor: fakeExecutor(true),
      now,
    })
    expect(outcome.clientResult).toBeUndefined()
    expect(outcome.receipt.failure).toEqual({
      code: 'client_execution_failed',
      reason: 'encoder exploded',
    })
    const state = await journal.state()
    expect(state.receipts).toHaveLength(1)
    expect(state.receipts[0].failure?.code).toBe('client_execution_failed')
  })

  it('leaves interrupted work pending: journal written before a crash resumes as pending', async () => {
    const storage = new MemoryWorkJournalStorage()
    const { journal } = await WorkJournal.open(storage)
    const hangingExecutor: ClientExecutor = {
      execute: async (_spec, _decision, onProgress) => {
        await onProgress('started', {})
        return new Promise(() => {}) // never settles — the "crash"
      },
    }
    const running = runBrowserWork({
      spec: spec(),
      policy: clientPreferred,
      context: ctx(),
      journal,
      executor: hangingExecutor,
      now,
    })
    running.catch(() => {})
    // Let the seam journal spec+decision+progress before the crash.
    await new Promise((resolve) => setTimeout(resolve, 25))
    const reopened = await WorkJournal.open(storage)
    expect(reopened.state.pending).toHaveLength(1)
    expect(reopened.state.receipts).toHaveLength(0)
  })
})

describe('CARP-05B capability probe', () => {
  it('reports a hint only when every probed config is supported', async () => {
    const surface = {
      isSecureContext: true,
      VideoEncoder: { isConfigSupported: async () => ({ supported: true }) },
      VideoDecoder: { isConfigSupported: async () => ({ supported: false }) },
      navigator: { hardwareConcurrency: 8, storage: { getDirectory: () => {} } },
    }
    const partial = await probeCapabilities(
      { videoEncode: { codec: 'avc1.640028' }, videoDecode: { codec: 'avc1.640028' } },
      surface as never,
    )
    expect(partial.supported).toEqual({ videoEncode: true, videoDecode: false })
    expect(partial.capabilityHint).toBe(false)
    expect(partial.environment.hasOPFS).toBe(true)

    const full = await probeCapabilities(
      { videoEncode: { codec: 'avc1.640028' } },
      surface as never,
    )
    expect(full.capabilityHint).toBe(true)
  })

  it('treats a throwing probe as unsupported, never as supported', async () => {
    const surface = {
      isSecureContext: false,
      VideoEncoder: {
        isConfigSupported: async () => {
          throw new Error('nope')
        },
      },
      navigator: {},
    }
    const result = await probeCapabilities({ videoEncode: { codec: 'x' } }, surface as never)
    expect(result.supported.videoEncode).toBe(false)
    expect(result.capabilityHint).toBe(false)
  })
})
