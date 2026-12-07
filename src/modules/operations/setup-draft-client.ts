/**
 * UXF-033 — client-side setup-draft saver.
 *
 * The server draft protocol (setup-draft.ts) is optimistic concurrency:
 * a save must present the stored version, and a stale version is a 409.
 * The setup form used to fire saves without awaiting them and advance
 * its version ref only in the success handler, so two saves issued
 * before the first response returned both presented the same version —
 * the server rightly accepted one and 409'd the other, and the user saw
 * a false "changed in another tab" warning in a single tab. A late
 * restore response could also rewind the version ref and wedge every
 * later save behind the same banner.
 *
 * This module is the fix, kept client-safe (no node: imports — the
 * server module pulls in node:crypto and must stay out of the client
 * bundle). Every restore and save is serialized through one internal
 * promise chain, so this saver never has two requests in flight and
 * every save presents the saver's current version at send time.
 *
 * Conflict handling on a 409: resync once. If the stored draft carries
 * THIS saver's operationId, the winning write was this tab's own (e.g.
 * a success response was lost) — adopt the stored version and retry
 * the pending save once. If the stored draft is gone (expired or
 * cleared), retry once from version 0. Only a stored draft owned by a
 * DIFFERENT operationId is a genuine another-tab conflict: the saver
 * latches, reports via onConflict, and later saves return 'conflict'
 * without touching the network, so the protection stays intact until
 * reload. Non-409 failures are 'failed' with no latch and no version
 * change — draft persistence is a checkpoint, not a gate.
 */

/** The slice of a setup draft the client needs; defined locally so the
 * server module (and its node:crypto import) stays out of this bundle. */
export type SetupDraftSnapshot = {
  version: number
  operationId: string
  currentStep: number
  answers?: Record<string, unknown>
  ownerEmail?: string
}

export type SetupDraftSaveRequest = {
  ownerEmail?: string
  answers: Record<string, unknown>
  currentStep: number
}

export type SetupDraftTransport = {
  get: () => Promise<{ draft: SetupDraftSnapshot | null }>
  put: (
    input: SetupDraftSaveRequest & { operationId: string; version: number },
  ) => Promise<{ ok: true; draft: SetupDraftSnapshot } | { ok: false; status: number }>
}

export type SetupDraftSaveResult = 'saved' | 'conflict' | 'failed'

export type SetupDraftSaver = {
  /** The version the next save will present. Read-only; for tests. */
  readonly version: number
  restore: () => Promise<SetupDraftSnapshot | null>
  save: (input: SetupDraftSaveRequest) => Promise<SetupDraftSaveResult>
}

export function createSetupDraftSaver({
  operationId,
  transport,
  onConflict,
}: {
  operationId: string
  transport: SetupDraftTransport
  onConflict?: () => void
}): SetupDraftSaver {
  let version = 0
  let conflicted = false
  let chain: Promise<unknown> = Promise.resolve()
  let restorePromise: Promise<SetupDraftSnapshot | null> | null = null

  /** Serialize every operation: tasks run one at a time, in call order. */
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = chain.then(task, task)
    chain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  function latchConflict(): 'conflict' {
    if (!conflicted) {
      conflicted = true
      onConflict?.()
    }
    return 'conflict'
  }

  async function putOnce(input: SetupDraftSaveRequest): Promise<SetupDraftSaveResult> {
    let result: Awaited<ReturnType<SetupDraftTransport['put']>>
    try {
      result = await transport.put({ ...input, operationId, version })
    } catch {
      return 'failed'
    }
    if (result.ok) {
      version = result.draft.version
      return 'saved'
    }
    return result.status === 409 ? 'conflict' : 'failed'
  }

  async function saveNow(input: SetupDraftSaveRequest): Promise<SetupDraftSaveResult> {
    if (conflicted) return 'conflict'
    const first = await putOnce(input)
    if (first !== 'conflict') return first

    // 409: resync before deciding whose write won.
    let stored: SetupDraftSnapshot | null
    try {
      stored = (await transport.get()).draft
    } catch {
      return 'failed'
    }
    if (stored && stored.operationId !== operationId) return latchConflict()
    // Our own winning write (lost response) or no draft at all (expired
    // or cleared): adopt the fresh version and retry exactly once.
    version = stored ? stored.version : 0
    const retry = await putOnce(input)
    if (retry === 'conflict') return latchConflict()
    return retry
  }

  async function restoreNow(): Promise<SetupDraftSnapshot | null> {
    let draft: SetupDraftSnapshot | null
    try {
      draft = (await transport.get()).draft
    } catch {
      return null
    }
    if (!draft) return null
    // A restore response that resolves after a save succeeded can carry
    // a pre-save snapshot; it must never move the version backwards.
    if (draft.version < version) return null
    version = draft.version
    return draft
  }

  return {
    get version() {
      return version
    },
    restore() {
      if (!restorePromise) restorePromise = enqueue(restoreNow)
      return restorePromise
    },
    save(input) {
      return enqueue(() => saveNow(input))
    },
  }
}
