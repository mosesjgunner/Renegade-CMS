import { describe, expect, it, vi } from 'vitest'

import {
  createSetupDraftSaver,
  type SetupDraftSaveRequest,
  type SetupDraftSnapshot,
  type SetupDraftTransport,
} from '../../src/modules/operations/setup-draft-client'
import { planSetupDraftSave, type SetupDraft } from '../../src/modules/operations/setup-draft'

const now = new Date('2026-12-07T12:00:00.000Z')
const OWN_OPERATION = 'operation-own-0001'
const FOREIGN_OPERATION = 'operation-foreign-1'

const saveRequest = (overrides: Partial<SetupDraftSaveRequest> = {}): SetupDraftSaveRequest => ({
  ownerEmail: 'owner@example.test',
  answers: { name: 'Renegade Dispatch', slug: 'renegade-dispatch' },
  currentStep: 1,
  ...overrides,
})

function toSnapshot(draft: SetupDraft): SetupDraftSnapshot {
  return {
    version: draft.version,
    operationId: draft.operationId,
    currentStep: draft.currentStep,
    answers: draft.answers as Record<string, unknown>,
    ...(draft.ownerEmail ? { ownerEmail: draft.ownerEmail } : {}),
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

/**
 * Fake transport whose server side is the REAL save planner over a
 * mutable stored-draft cell. Responses can be held behind a gate so
 * tests can force the overlap that used to produce false conflicts.
 */
class FakeDraftServer {
  stored: SetupDraft | null = null
  putCount = 0
  getCount = 0
  maxPutsInFlight = 0
  dropNextPutResponse = false
  gate: Promise<void> | null = null
  private putsInFlight = 0

  readonly transport: SetupDraftTransport = {
    get: async () => {
      this.getCount += 1
      return { draft: this.stored ? toSnapshot(this.stored) : null }
    },
    put: async (input) => {
      this.putCount += 1
      this.putsInFlight += 1
      this.maxPutsInFlight = Math.max(this.maxPutsInFlight, this.putsInFlight)
      try {
        if (this.gate) await this.gate
        const plan = planSetupDraftSave(this.stored, input, now)
        if (!plan.ok) return { ok: false as const, status: 409 }
        this.stored = plan.draft
        if (this.dropNextPutResponse) {
          this.dropNextPutResponse = false
          // The server applied the write; the client never sees it.
          throw new Error('response lost')
        }
        return { ok: true as const, draft: toSnapshot(plan.draft) }
      } finally {
        this.putsInFlight -= 1
      }
    },
  }

  seed(operationId: string, versionTarget: number): void {
    let draft: SetupDraft | null = null
    for (let version = 0; version < versionTarget; version += 1) {
      const plan = planSetupDraftSave(draft, { ...saveRequest(), operationId, version }, now)
      if (!plan.ok) throw new Error('seed save should succeed')
      draft = plan.draft
    }
    this.stored = draft
  }
}

describe('setup draft client saver', () => {
  it('serializes concurrent saves: versions thread 1→2→3 and the last save wins', async () => {
    const server = new FakeDraftServer()
    const gate = deferred<void>()
    server.gate = gate.promise
    const saver = createSetupDraftSaver({ operationId: OWN_OPERATION, transport: server.transport })

    const results = Promise.all([
      saver.save(saveRequest({ currentStep: 1, answers: { name: 'One' } })),
      saver.save(saveRequest({ currentStep: 2, answers: { name: 'Two' } })),
      saver.save(saveRequest({ currentStep: 3, answers: { name: 'Three' } })),
    ])
    gate.resolve()
    await expect(results).resolves.toEqual(['saved', 'saved', 'saved'])

    expect(server.maxPutsInFlight).toBe(1)
    expect(saver.version).toBe(3)
    expect(server.stored?.version).toBe(3)
    expect(server.stored?.currentStep).toBe(3)
    expect(server.stored?.answers.name).toBe('Three')
  })

  it('recovers from a lost success response: the next save resyncs its own operationId and retries', async () => {
    const server = new FakeDraftServer()
    server.dropNextPutResponse = true
    const onConflict = vi.fn()
    const saver = createSetupDraftSaver({
      operationId: OWN_OPERATION,
      transport: server.transport,
      onConflict,
    })

    // The write lands server-side (version 1) but the response is lost.
    await expect(saver.save(saveRequest({ currentStep: 1 }))).resolves.toBe('failed')
    expect(server.stored?.version).toBe(1)
    expect(saver.version).toBe(0)

    // The next save presents the stale version, takes the 409, resyncs,
    // sees its OWN operationId, adopts version 1 and retries to version 2.
    await expect(saver.save(saveRequest({ currentStep: 2 }))).resolves.toBe('saved')
    expect(saver.version).toBe(2)
    expect(server.stored?.version).toBe(2)
    expect(server.stored?.currentStep).toBe(2)
    expect(onConflict).not.toHaveBeenCalled()
  })

  it('latches a genuine foreign-tab conflict and stops hitting the network', async () => {
    const server = new FakeDraftServer()
    server.seed(FOREIGN_OPERATION, 1)
    const onConflict = vi.fn()
    const saver = createSetupDraftSaver({
      operationId: OWN_OPERATION,
      transport: server.transport,
      onConflict,
    })

    await expect(saver.save(saveRequest({ currentStep: 2 }))).resolves.toBe('conflict')
    expect(onConflict).toHaveBeenCalledTimes(1)
    // The foreign draft is untouched: no retry overwrote it.
    expect(server.stored?.operationId).toBe(FOREIGN_OPERATION)
    expect(server.stored?.version).toBe(1)
    expect(server.putCount).toBe(1)

    await expect(saver.save(saveRequest({ currentStep: 3 }))).resolves.toBe('conflict')
    expect(server.putCount).toBe(1)
    expect(onConflict).toHaveBeenCalledTimes(1)
  })

  it('restore adopts the stored version, and a late restore never moves it backwards', async () => {
    const server = new FakeDraftServer()
    server.seed(FOREIGN_OPERATION, 2)
    const saver = createSetupDraftSaver({ operationId: OWN_OPERATION, transport: server.transport })

    const restored = await saver.restore()
    expect(restored?.version).toBe(2)
    expect(saver.version).toBe(2)

    await expect(saver.save(saveRequest({ currentStep: 3 }))).resolves.toBe('saved')
    expect(saver.version).toBe(3)

    // A second saver whose restore GET resolves with a pre-save snapshot
    // (version 1) after its own saves already reached version 2.
    const racing = new FakeDraftServer()
    const staleSnapshot = { ...toSnapshot(server.stored!), version: 1 }
    const racingTransport: SetupDraftTransport = {
      get: async () => ({ draft: staleSnapshot }),
      put: racing.transport.put,
    }
    const racingSaver = createSetupDraftSaver({
      operationId: OWN_OPERATION,
      transport: racingTransport,
    })
    await expect(racingSaver.save(saveRequest({ currentStep: 1 }))).resolves.toBe('saved')
    await expect(racingSaver.save(saveRequest({ currentStep: 2 }))).resolves.toBe('saved')
    expect(racingSaver.version).toBe(2)
    await expect(racingSaver.restore()).resolves.toBeNull()
    expect(racingSaver.version).toBe(2)
  })

  it('retries at version 0 when the resync finds the draft expired or cleared', async () => {
    let stored: SetupDraft | null = null
    const seedPlan = planSetupDraftSave(
      null,
      { ...saveRequest(), operationId: OWN_OPERATION, version: 0 },
      now,
    )
    if (!seedPlan.ok) throw new Error('seed save should succeed')
    stored = seedPlan.draft

    const presentedVersions: number[] = []
    let putCalls = 0
    const transport: SetupDraftTransport = {
      get: async () => {
        // By resync time the draft is gone (expired/cleared).
        stored = null
        return { draft: null }
      },
      put: async (input) => {
        putCalls += 1
        presentedVersions.push(input.version)
        if (putCalls === 1) return { ok: false, status: 409 }
        const plan = planSetupDraftSave(stored, input, now)
        if (!plan.ok) return { ok: false, status: 409 }
        stored = plan.draft
        return { ok: true, draft: toSnapshot(plan.draft) }
      },
    }
    const saver = createSetupDraftSaver({ operationId: OWN_OPERATION, transport })

    await expect(saver.save(saveRequest({ currentStep: 2 }))).resolves.toBe('saved')
    expect(presentedVersions).toEqual([0, 0])
    expect(saver.version).toBe(1)
    expect(stored?.version).toBe(1)
  })
})
