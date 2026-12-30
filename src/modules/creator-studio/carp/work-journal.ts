/**
 * CARP-05B — persistent local work journal (pure core).
 *
 * An append-only NDJSON journal of everything the browser execution
 * seam did: the WorkSpec it was handed, the Decision the CARP-01
 * contract returned, progress while a client executor ran, and the
 * final Receipt. The journal is how interrupted browser work resumes:
 * on startup the journal is replayed and any spec+decision pair with
 * no receipt is pending work, exactly as it was left.
 *
 * This file is the policy core only — entry shapes, sequencing and
 * resume reconstruction. Storage is an injected interface; the OPFS
 * adapter in `work-journal-opfs.ts` is the browser implementation and
 * the in-memory implementation below serves tests. Mirrors the split
 * the podcast capture journal already uses (core in `journal.ts`,
 * bytes in `journal-opfs.ts`).
 *
 * Receipts recorded here are the CARP-01 contract's receipts,
 * unmodified. A client executor's receipt is never journaled with
 * verification status `verified` — that status is the server's to
 * grant, and this module refuses to write it (see `appendReceipt`).
 */

import type { Decision, Receipt, WorkSpec } from '../../core/compute-policy'

export type WorkJournalEntry =
  | {
      kind: 'spec'
      seq: number
      at: string
      fingerprint: string
      attemptId: string
      spec: WorkSpec
    }
  | {
      kind: 'decision'
      seq: number
      at: string
      fingerprint: string
      attemptId: string
      decision: Decision
    }
  | {
      kind: 'progress'
      seq: number
      at: string
      fingerprint: string
      attemptId: string
      note: string
      data?: Record<string, unknown>
    }
  | {
      kind: 'receipt'
      seq: number
      at: string
      fingerprint: string
      attemptId: string
      receipt: Receipt
    }

/** Line-oriented storage: one JSON entry per line, append-only. */
export interface WorkJournalStorage {
  appendLine(line: string): Promise<void>
  readLines(): Promise<string[]>
}

export class MemoryWorkJournalStorage implements WorkJournalStorage {
  private lines: string[] = []

  async appendLine(line: string): Promise<void> {
    this.lines.push(line)
  }

  async readLines(): Promise<string[]> {
    return [...this.lines]
  }
}

export type PendingWork = {
  spec: WorkSpec
  decision: Decision
}

export type JournalState = {
  entries: readonly WorkJournalEntry[]
  /** The latest receipt per fingerprint, in journal order. */
  receipts: readonly Receipt[]
  /** Spec+decision pairs with no receipt yet — work to resume. */
  pending: readonly PendingWork[]
  lastSeq: number
}

const parseEntries = (lines: string[]): WorkJournalEntry[] => {
  const entries: WorkJournalEntry[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as WorkJournalEntry
      if (
        parsed &&
        (parsed.kind === 'spec' ||
          parsed.kind === 'decision' ||
          parsed.kind === 'progress' ||
          parsed.kind === 'receipt') &&
        typeof parsed.seq === 'number'
      ) {
        entries.push(parsed)
      }
      // A torn final line (crash mid-append) is skipped, never fatal:
      // everything before it is intact and the seq counter below
      // resumes past it.
    } catch {
      // Same rule as a malformed entry: skip the line, keep the rest.
    }
  }
  return entries.sort((a, b) => a.seq - b.seq)
}

export const reconstructJournalState = (entries: readonly WorkJournalEntry[]): JournalState => {
  const specs = new Map<string, WorkSpec>()
  const decisions = new Map<string, Decision>()
  const receipts: Receipt[] = []
  const receipted = new Set<string>()
  for (const entry of entries) {
    if (entry.kind === 'spec') specs.set(entry.fingerprint, entry.spec)
    if (entry.kind === 'decision') decisions.set(entry.fingerprint, entry.decision)
    if (entry.kind === 'receipt') {
      receipts.push(entry.receipt)
      receipted.add(entry.fingerprint)
    }
  }
  const pending: PendingWork[] = []
  for (const [fingerprint, spec] of specs) {
    const decision = decisions.get(fingerprint)
    if (decision && !receipted.has(fingerprint)) pending.push({ spec, decision })
  }
  return {
    entries,
    receipts,
    pending,
    lastSeq: entries.length ? entries[entries.length - 1].seq : 0,
  }
}

type EntryWithoutSeq<T> = T extends unknown ? Omit<T, 'seq'> : never

export class WorkJournal {
  private constructor(
    private readonly storage: WorkJournalStorage,
    private nextSeq: number,
  ) {}

  /** Open a journal over existing storage, replaying what is there. */
  static async open(
    storage: WorkJournalStorage,
  ): Promise<{ journal: WorkJournal; state: JournalState }> {
    const state = reconstructJournalState(parseEntries(await storage.readLines()))
    return { journal: new WorkJournal(storage, state.lastSeq + 1), state }
  }

  private async append(entry: EntryWithoutSeq<WorkJournalEntry>): Promise<WorkJournalEntry> {
    const full = { ...entry, seq: this.nextSeq } as WorkJournalEntry
    this.nextSeq += 1
    await this.storage.appendLine(JSON.stringify(full))
    return full
  }

  appendSpec(spec: WorkSpec, fingerprint: string, at: string): Promise<WorkJournalEntry> {
    return this.append({
      kind: 'spec',
      at,
      fingerprint,
      attemptId: spec.attempt.attemptId,
      spec,
    })
  }

  appendDecision(decision: Decision, at: string): Promise<WorkJournalEntry> {
    return this.append({
      kind: 'decision',
      at,
      fingerprint: decision.fingerprint,
      attemptId: decision.attemptId,
      decision,
    })
  }

  appendProgress(
    fingerprint: string,
    attemptId: string,
    note: string,
    at: string,
    data?: Record<string, unknown>,
  ): Promise<WorkJournalEntry> {
    return this.append({ kind: 'progress', at, fingerprint, attemptId, note, data })
  }

  /**
   * Journal a receipt. Client-side code must never record a receipt
   * as `verified`: verification is a server act (CARP-01 ADR §6.1/§6.6).
   * A `verified` receipt passed here is downgraded to `unverified`
   * with its provenance preserved, so the journal can never be used
   * to launder a client result into a verified one.
   */
  appendReceipt(receipt: Receipt, at: string): Promise<WorkJournalEntry> {
    const safe: Receipt =
      receipt.verification.status === 'verified'
        ? {
            ...receipt,
            verification: {
              status: 'unverified',
              provenance: receipt.verification.provenance ?? 'client',
            },
          }
        : receipt
    return this.append({
      kind: 'receipt',
      at,
      fingerprint: safe.fingerprint,
      attemptId: safe.attemptId,
      receipt: safe,
    })
  }

  /** Re-read the whole journal and reconstruct current state. */
  async state(): Promise<JournalState> {
    return reconstructJournalState(parseEntries(await this.storage.readLines()))
  }
}
