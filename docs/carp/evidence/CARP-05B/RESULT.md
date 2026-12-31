# CARP-05B — Integrated browser execution + persistent local work journal (Agent B)

**Status: FIRST INTEGRATED SLICE BUILT + UNIT-VERIFIED. Real-browser
execution NOT RUN (standing environment blocker, below). Full 05B gate
still requires CARP-02 admission and CARP-04 (per the workbook), which
are Agent A's lane and in flight.**

Base: main `8d2d9bcd` (CARP-01 contract merged via PR #445, CARP-00 via
PR #440, CARP-05A via PR #442). Branch: `agent-b/carp`.

## What was built (7 new files, no shared-core edits, no schema change)

| File                                                   | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/creator-studio/carp/browser-execution.ts` | The seam. `runBrowserWork` asks the frozen CARP-01 contract (`selectExecution`) where work runs, journals spec + decision, and runs the injected client executor ONLY when the contract selects `client`. Every other outcome is journaled with the contract's own receipt and returned untouched — no rerouting, no uploads.                                                                                                    |
| `src/modules/creator-studio/carp/work-journal.ts`      | Pure journal core: append-only NDJSON entries (spec / decision / progress / receipt), monotonic sequence, resume reconstruction (spec+decision with no receipt = pending work), torn-final-line tolerance. Refuses to record a client receipt as `verified` — downgrades to `unverified`, provenance preserved.                                                                                                                  |
| `src/modules/creator-studio/carp/work-journal-opfs.ts` | OPFS storage adapter (append via positioned write), following the podcast capture journal's core/adapter split.                                                                                                                                                                                                                                                                                                                  |
| `src/modules/creator-studio/carp/probe.ts`             | Capability probe lifted from the 05A harness. Its result feeds `SelectionContext.client.capabilityHint` ONLY — a hint never authorizes; the contract's server-side `verifiedCompatible` + `authorized` facts remain required.                                                                                                                                                                                                    |
| `src/modules/creator-studio/carp/execution-worker.ts`  | WebCodecs Worker executor (05A worker lifted to production shape): every frame closed, queue high-water sampled, cancel path, SHA-256 output digest over the exact chunk bytes. Page-side `WorkerClientExecutor` satisfies the seam's `ClientExecutor` interface.                                                                                                                                                                |
| `tests/unit/carp05b-work-journal.test.ts`              | 4 tests: sequencing, reopen/resume reconstruction, verified-laundering refusal, torn-line survival.                                                                                                                                                                                                                                                                                                                              |
| `tests/unit/carp05b-browser-execution.test.ts`         | 7 tests: client path end-to-end (spec → decision → progress → receipt, unverified), deferred path never calls the executor, hint-only client refused with `client_capability_unverified_hint_only` and executor never called, executor failure → failure receipt, interrupted work resumes as pending, probe hint semantics (all-supported, throwing probe = unsupported). Fixtures extend the CARP-01 test pattern, not a fork. |

## Verification (this machine, 2026-12-29)

- `vitest run` on the three CARP unit files: **38/38 pass** (27 CARP-01
  contract tests + 11 new 05B tests).
- `tsc --noEmit` (direct, large heap — the repo typecheck script's
  standing sandbox substitute): **clean**.
- `eslint` on all new files: **clean**. `prettier --check`: **clean**.

## NOT RUN / open

- **Real-browser execution: NOT RUN.** No launchable Chromium exists
  on this VM (Playwright download unreachable; system Chromium refuses
  unmanaged startup; cloud browser policy-blocks the harness URL —
  the CARP-05A blocker, unchanged). The OPFS adapter and the Worker
  executor are therefore UNVERIFIED in a real browser; the seam and
  journal around them are unit-verified with a fake executor. The
  clean route to a real run remains the user's own Chrome via the
  Muse extension.
- **Mediabunny:** not adopted in this slice. The seam's executor
  boundary is where it would land; adoption stays Agent A's lockfile
  call (05A recommendation stands).
- **Wiring into the Video Studio UI:** not in this slice. The seam is
  a module boundary with no UI surface yet; the first consumer wiring
  follows once CARP-02 admission lands, so the server-queued path has
  its proof behind it.
- Workbook's full 05B gate (A02 admission + A04) remains open on A's
  lane; this slice is the B-side build against the frozen CARP-01
  contract, ready for both.

## Addendum — gate cleared, completion slice (2026-12-30)

CARP-02 (PR #447) and CARP-04 (PR #453) are both on main
(`0c61968b`); the 05B full gate's dependencies are in. This slice
adds the Studio export plan (`src/modules/creator-studio/carp/
export-plan.ts`): `planStudioExport` runs the CARP-01 selection for
an export request and returns exactly one route — client (the
journaled `runBrowserWork` path), server (the product's existing
guarded enqueue, built by `serverExportQueueRequest` to the
identical shape `media-edit-exports.ts` uses today: task
`creator-media-export`, queue `media-heavy`, input `{ exportId }`),
deferred, or refused with the contract's reason codes. The plan is
pure; executing a route stays with the caller, where authority
already lives. Tests: `tests/unit/carp05b-export-plan.test.ts`,
5/5; CARP unit total 54/54 including CARP-04's shipped contract
tests. tsc clean.

Still open for 05B, unchanged and honestly carried: the
real-browser proof (kit on this branch at `ca961925`, awaiting the
owner's go-ahead for Harbor's run) — no browser claim until that
receipt exists. The end-to-end Studio export itself is CARP-06,
prepped in `docs/carp/evidence/CARP-06/PREP.md`.
