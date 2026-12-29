# CARP-05B — prep notes (Agent B, prototype stage)

Status: PREP. Integrated 05B starts when Harbor's CARP-01 contract
merges. Everything here is prototype-shaped so it can be lifted into
the real tree without rework once the contract lands.

## What 05B is

Integrated browser execution for Video Studio work: the browser
becomes a real execution site (not just a preview), with a persistent
local work journal, under the architecture doc's rule that execution
is not authority — the server stays authoritative and client receipts
never claim `reference-verified`.

## Capability seam (prototype design)

One module boundary, three questions, asked in order:

1. **Reuse?** Does a compatible output already exist (digest match)?
   If yes, no execution anywhere.
2. **Remux?** Can the job be satisfied by stream-copy / remux
   (the proven path: 98.74% CPU reduction on synthetic AVC/AAC HLS)?
   If yes, prefer it over any encode.
3. **Encode where?** Client if the capability probe passes
   (WebCodecs config support + Worker + OPFS, per the 05A harness),
   else queued server execution.

The seam consumes the CARP-01 contract shapes (WorkSpec /
ExecutionDecision / Receipt, architecture doc §4) — B does not invent
its own. Refusal and deferral reason codes surface verbatim in the
receipt; B never paraphrases them away.

## Journal design (over existing patterns, no new storage)

- OPFS journal pattern already in the tree:
  `src/modules/podcast-studio/capture/journal-opfs.ts`.
- IndexedDB journal pattern already in the tree:
  `src/modules/creator-studio/capture-local.ts`.
- 05B journal = work journal, not capture journal: entries are
  WorkSpec id, decision taken, per-step receipts, output digests,
  and a resumable cursor. Append-only; a crash mid-job resumes from
  the last receipt, never restarts silently.
- The journal is local-only truth. Anything the server must know
  travels as receipts; the server can re-derive or reject.

## Capability probe (from 05A)

The 05A harness probes are the gate: H.264 encode/decode config
support, AAC-LC encode, Worker encode with bounded queue, OPFS
write/read byte-equality. On this VM the probe could not run (no
usable browser runtime — see CARP-05A receipt). A browser-capable
qualification environment remains a program-level dependency for
every B gate from 05B on; that flag was sent to Harbor with the
05A requirements.

## Mediabunny

Evaluated at 05A: v1.66.8, MPL-2.0, no runtime dependencies.
Recommendation stands: adopt pinned for 05B subject to A's
SBOM/licensing pass and an editor-bundle size measurement. The mux
leg of the seam is designed against its API shape but coded behind
the seam so a swap costs one module.

## Open inputs

- CARP-01 contract (Harbor) — shapes, reason codes, flag names.
- CARP-00 evidence/ADR (Harbor) — baseline + decisions that bind 05B.
- Browser-capable qualification environment (program level).

## First integrated steps when CARP-01 lands

1. Lift the seam into `src/modules/creator-studio/` beside the
   existing capture journal; wire the probe as the decision input.
2. Journal implementation over the OPFS pattern; crash-resume test
   with synthetic fixtures only.
3. Receipt emission in contract shape; refusal-code passthrough
   tests (absurd config, long-GOP source, missing codec).
4. Evidence receipt at `docs/carp/evidence/CARP-05B/RESULT.md`.
