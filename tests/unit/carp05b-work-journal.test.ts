import { describe, expect, it } from 'vitest'

import {
  computeWorkFingerprint,
  makeReceipt,
  resolveComputePolicy,
  selectExecution,
  type SelectionContext,
  type WorkSpec,
} from '../../src/modules/core/compute-policy'
import {
  MemoryWorkJournalStorage,
  WorkJournal,
} from '../../src/modules/creator-studio/carp/work-journal'

// Fixture pattern extends tests/unit/carp01-compute-policy.test.ts —
// same spec()/ctx() shapes, not a fork of the contract fixtures.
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

const on = resolveComputePolicy({ version: 1, enabled: true, mode: 'client-preferred' })
const at = '2026-12-29T21:30:00.000Z'

describe('CARP-05B work journal', () => {
  it('journals spec, decision and receipt with monotonic sequence numbers', async () => {
    const storage = new MemoryWorkJournalStorage()
    const { journal } = await WorkJournal.open(storage)
    const workSpec = spec()
    const fingerprint = computeWorkFingerprint(workSpec)
    const decision = selectExecution(workSpec, on, ctx())
    await journal.appendSpec(workSpec, fingerprint, at)
    await journal.appendDecision(decision, at)
    await journal.appendReceipt(makeReceipt(workSpec, decision), at)

    const state = await journal.state()
    expect(state.entries.map((entry) => entry.kind)).toEqual(['spec', 'decision', 'receipt'])
    expect(state.entries.map((entry) => entry.seq)).toEqual([1, 2, 3])
    expect(state.receipts).toHaveLength(1)
    expect(state.pending).toHaveLength(0)
    expect(state.lastSeq).toBe(3)
  })

  it('reconstructs pending work on reopen: spec+decision without a receipt resumes', async () => {
    const storage = new MemoryWorkJournalStorage()
    const first = await WorkJournal.open(storage)
    const workSpec = spec()
    const fingerprint = computeWorkFingerprint(workSpec)
    const decision = selectExecution(workSpec, on, ctx())
    await first.journal.appendSpec(workSpec, fingerprint, at)
    await first.journal.appendDecision(decision, at)

    // Simulate a browser restart: a fresh journal over the same storage.
    const reopened = await WorkJournal.open(storage)
    expect(reopened.state.pending).toHaveLength(1)
    expect(reopened.state.pending[0].spec).toEqual(workSpec)
    expect(reopened.state.pending[0].decision.fingerprint).toBe(fingerprint)
    expect(reopened.state.receipts).toHaveLength(0)

    // The resumed journal continues the sequence, it does not restart it.
    const entry = await reopened.journal.appendProgress(fingerprint, 'attempt-1', 'resumed', at)
    expect(entry.seq).toBe(3)
  })

  it('never journals a client receipt as verified', async () => {
    const storage = new MemoryWorkJournalStorage()
    const { journal } = await WorkJournal.open(storage)
    const workSpec = spec()
    const decision = selectExecution(workSpec, on, ctx())
    const laundered = makeReceipt(workSpec, decision, {
      status: 'verified',
      provenance: 'client',
    })
    await journal.appendReceipt(laundered, at)
    const state = await journal.state()
    expect(state.receipts[0].verification.status).toBe('unverified')
    expect(state.receipts[0].verification.provenance).toBe('client')
  })

  it('survives a torn final line: earlier entries stay intact and sequence resumes past it', async () => {
    const storage = new MemoryWorkJournalStorage()
    const { journal } = await WorkJournal.open(storage)
    const workSpec = spec()
    const fingerprint = computeWorkFingerprint(workSpec)
    await journal.appendSpec(workSpec, fingerprint, at)
    await storage.appendLine('{"kind":"decision","seq":2,"at":"2026-12-29T21:3') // torn write

    const reopened = await WorkJournal.open(storage)
    expect(reopened.state.entries).toHaveLength(1)
    expect(reopened.state.entries[0].kind).toBe('spec')
    const entry = await reopened.journal.appendProgress(fingerprint, 'attempt-1', 'after-torn', at)
    expect(entry.seq).toBe(2)
  })
})
