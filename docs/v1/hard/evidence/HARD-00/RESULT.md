# V1-HARD-00 — Baseline, risk register and traceability — RESULT

## Verdict

**P0: 0. P1: 0.** No live critical or high issue was found; the
stop-and-report rule was not triggered. HARD-00's job was to make the
program's foundations _true_: every carried claim the HARD lanes depend
on was re-verified against the code at main `19a799f`, and the record is
in `STATE-OF-RECORD.md`. Of the claims checked: the RC4-07 comms claims
(7), the RC4-08/RAI-00 claims (4) and the RC4-16 claims (6) are
**CONFIRMED**, with **two material corrections** — both in the program's
favor:

1. The HARD plan §2 still describes RC4-08/RAI-00 as "declarations
   without enforcement." That was the pre-RC4-08 finding; enforcement was
   built at the dispatch seams and negative-tested. Reclassified in the
   state-of-record — carrying the stale row forward would have been a
   false P1.
2. RC4-16's headline follow-up (the `runJobByIdOnce` check-then-act
   race) is **already fixed** in this tree (commit `6c648b1`; the job is
   re-read and claim checks re-run inside the advisory lock). Still no
   production caller; the audit's precondition for wiring it in is
   satisfied. Closed — do not re-open.

Seventeen findings are filed to their owning lanes (register below):
**8 × P2, 9 × P3**. Four are new from this lane (HF-11…HF-14, audit
coverage); the rest are verified-still-open items from RC4-07/08/16 that
now carry exact code locations, so no HARD lane has to re-derive them.

## What this lane produced

- `STATE-OF-RECORD.md` — every carried claim, CONFIRMED / CORRECTED /
  NOT RE-VERIFIED, with code evidence. Includes the exact RC4-07
  partials table (requirements 1/2/3/8 PARTIAL + 5 live-ingestion) that
  is HARD-03's closure list, and the RC4-08 boundary statements HARD-04
  must not overclaim.
- `THREAT-MODEL.md` — assets, 9 trust boundaries, 8 attacker classes,
  surface inventory at this commit (349 API route files, 27 collections
  - 1 global, ~40 registry-gated modules), control map by owning lane,
    and the 90-area family mapping.
- `control-ledger.csv` — 25 baseline controls with observed state and
  status (VERIFIED-BASELINE / PARTIAL / NOT-RUN / OWNER-PENDING).
- **Privileged-call baseline regenerated** (the lane's one code-adjacent
  change): the repo scanner found exactly one decrease —
  `src/modules/admin/MediaLibrary.tsx` lost its last `overrideAccess`
  call (1→0). Baseline regenerated through the repo's own tooling
  (`--write-baseline`); the diff is exactly that entry (588 → 587).
  Scanner re-run: **PASS, zero upward drift, no ratchet-down
  candidates.** The baseline is current at `19a799f`.

## Owner decision register — verified, none enacted

The register in the HARD plan (§2) and the Dec 6 one-pager agree on all
five decisions — same recommended defaults, same acceptance shape:

| #   | Decision                 | Recommended default                                                                                                             | Status                                                                                                                                                                                               |
| --- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A09 branch protection    | PRs only, canonical required checks, current-base validation, no routine bypass, no force push/deletion                         | **OPEN — not enacted.** Merges still land on the owner's tap (e.g. PR #198 merged on red CI). Acceptance (inspect effective rules + disposable-branch test) belongs to HARD-13 once the owner rules. |
| 2   | Neo4j                    | Optional, isolated; never a mandatory base-install dependency; core works with it absent                                        | OPEN. The owner's graph use case (Civic Ledger / knowledge graphs) is noted in the one-pager; the shape (core / optional module / Foundation-side) is his call.                                      |
| 3   | Import-collision default | Non-destructive; report collisions + dependents; explicit per-class (slug / unique key / identity) skip-rename-overwrite policy | OPEN. Detection + preflight machinery exists (RC4-02); the defaults are unchosen.                                                                                                                    |
| 4   | Standing enforcement     | Shadow/dry-run first, then deliberate opt-in; final default only by owner ruling                                                | OPEN. The model (option C, one identity per-site standing) was decided Nov 12, 2026; enforcement stays OFF until he rules the flip.                                                                  |
| 5   | Federation labeling      | Label local / sandbox / remote-verified / experimental accurately; no remote-interop claim without proof                        | OPEN. Local-peer leg proven (RC4-12); the public leg is blocked on hosting and stays labeled unproven.                                                                                               |

No decision was enacted, pre-empted, or quietly defaulted by this lane.

## Findings register (all filed; none fixed here beyond the baseline regeneration)

| ID    | Sev | Owner           | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----- | --- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HF-01 | P2  | HARD-05         | Community-directory limiter still keys on the raw first `x-forwarded-for` (`api/community/directory/route.ts:24`) — the one live remainder of the RC4-07 Y-1 spoofable-header pattern. Member-auth and the ActivityPub inbox have since been converted to `audienceClientKey`; this route has not. Bounded (public read throttling), but Y-1 must not be marked fully closed until it is converted.                                                                                                                  |
| HF-02 | P3  | HARD-03         | Legacy in-memory social queue path (`worker.ts processQueueBatch` / `queue.ts`) does not consult `MESSAGING_HALT`. No production caller today (tests only); risk is a future re-wiring resurrecting an un-halted path.                                                                                                                                                                                                                                                                                               |
| HF-03 | P2  | HARD-04         | Two AI enforcement conditionals: (1) the in-memory agent runtime still executes keyless `idempotency:'required'` calls (disclosed by RC4-08 as deliberate; the durable seam refuses) — a mutating tool mounted there would inherit the hole; (2) gateway rate limiting applies only when the caller supplies `input.rateLimit` — the sole production caller does, but the gateway class does not fail closed when the limiter is absent. Acceptance should inventory every dispatch caller or make the seams refuse. |
| HF-04 | P3  | HARD-00 → 03/04 | Framing corrections carried into the state-of-record: plan §2's stale RC4-08 row (corrected); "twelve adapters" = code-level honesty, six networks manual-handoff live; `MESSAGING_HALT` requires the exact string `'true'` (a mistyped value silently does not halt — runbook/test decision for HARD-03/14); newsletter HELD is a default + owner word, not a lock against the operator.                                                                                                                            |
| HF-05 | P2  | HARD-01         | Member recovery-code consumption has no DB compare-and-set — an in-process lock only — leaving a cross-process double-mint window (RC4-16 §1.4, verified still open). The audit trail would show a double-mint as two `used` events, but prevention is the control.                                                                                                                                                                                                                                                  |
| HF-06 | P2  | HARD-02         | Member-auth rate limiting is process-local (`integrations/rate-limit.ts` in-memory Map): the effective limit multiplies across processes, and one shared bucket serves all clients under the untrusted-proxy posture (RC4-16 §1.6 remainder).                                                                                                                                                                                                                                                                        |
| HF-07 | P2  | HARD-02         | `redact()` misses `apiKey`/`encryptionKey`-style key names and their values (`core/logging.ts` regex), and covers only the structured `log()` helper; duplicate local redactors exist in editorial/extensions. No actual secret emission was found — this is coverage, not a leak.                                                                                                                                                                                                                                   |
| HF-08 | P2  | HARD-02         | Master encryption-key rotation has no documented procedure; 3 of 4 envelope modules are single-key (no keyring), so rotating the key orphans existing envelopes absent an out-of-band re-encryption. The extensions module's keyring is the model; the AI gateway doc already names its re-encryption procedure.                                                                                                                                                                                                     |
| HF-09 | P2  | HARD-03         | The RC4-07 closure list, verified exact: req 1 (telecom/email credential envelope storage), req 2 (send-path `senderReadiness()` consultation), req 3 (telecom per-provider rate-limit enforcement), req 8 (frequency-quota enforcement in send paths — "closest to ABSENT"; treat as P1-adjacent for managed hosting), + req 5 live ingestion (telecom webhook route for inbound STOP/delivery events). Full table in `STATE-OF-RECORD.md`.                                                                         |
| HF-10 | P2  | HARD-02         | Localization webhook verifier compares HMACs with `===` (not `timingSafeEqual`), and its rotate route returns the full subscription object — including plaintext secrets — in the JSON response (`editorial/localization/webhooks.ts:146,155`; `api/admin/webhooks/route.ts` rotate-secret case). Staff-gated, in-memory engine only.                                                                                                                                                                                |
| HF-11 | P2  | HARD-12         | **New.** The highest-privilege changes are not audit-evidenced: site-role grants (`member-site-roles`) and `isGlobalOwner` flips produce no event in either audit system (`operator-grants.ts` has no audit write). Community group roles _are_ audited — the pattern exists to copy.                                                                                                                                                                                                                                |
| HF-12 | P2  | HARD-12         | **New.** Backup/restore has no dedicated audit event (actor + manifest hash); the trail is job/execution records only. A non-job restore path exists — `src/scripts/operational-restore.ts` (host CLI, no audit references) — which is why this is P2, not P3.                                                                                                                                                                                                                                                       |
| HF-13 | P3  | HARD-12         | **New.** Imports produce a thorough content report but no actor attribution (who ran it, when, into which site) in any audit system.                                                                                                                                                                                                                                                                                                                                                                                 |
| HF-14 | P3  | HARD-12         | **New.** Generic settings changes have no audit trail beyond record timestamps. Highest-value subset to wire first: comms/messaging settings, federation/network settings, payment/provider configuration.                                                                                                                                                                                                                                                                                                           |
| HF-15 | P3  | HARD-12         | Audit fragmentation: 4 systems (identity collection, staff SQL table, community SQL table, domain-embedded logs); the Security Center merges auth events only. A unified read view is the cheap fix.                                                                                                                                                                                                                                                                                                                 |
| HF-16 | P3  | HARD-13         | Baseline hygiene bundle: scanner decrease report prints `undefined -> 0` for full drop-outs (`comparePrivilegedCalls` missing-field bug — cosmetic, pass/fail unaffected); checkout-initiate baseline justification still misdescribes its gate as auth-first (RC4-16 follow-up #4). (The ratchet-down itself was actioned in this lane — see above.)                                                                                                                                                                |
| HF-17 | P3  | Owner           | Carried owner items: webhook-rotation no-grace-window (policy call, RC4-15 D5 — characterized, not a code defect); release attestation NOT RUN (workflow permissions — owner web-UI item since RC4-03).                                                                                                                                                                                                                                                                                                              |

## Gauntlet (this lane)

Run solo on this VM at the final tree (sibling PERF-00 lane active on
the same box; no two suites ran concurrently; no leg showed resource
signatures):

- **format:check on shipped files: PASS** — Prettier clean on all three
  evidence documents + the regenerated baseline JSON. (The CSV ledger
  has no Prettier parser, same as the existing RC4/UX ledger CSVs.)
- **lint: PASS** — `eslint . --max-warnings=0`, exit 0.
- **typecheck: PASS** — `node scripts/typecheck.mjs`, exit 0.
- **unit: PASS — 3,563 / 3,563 tests, 425 files, exit 0.** (Includes
  the privileged-calls ratchet test, `rc414-privileged-calls`, against
  the regenerated baseline.)
- **Privileged-call scanner: PASS** — run live twice (before and after
  regeneration), exit 0 both times.
- **Integration: NOT RUN** — justified below.
- **Production build / smoke: NOT RUN locally** — CI arbitrates.

## NOT RUN / limits

- Production build and smoke: **NOT RUN locally** (VM ~6 GB; production
  builds OOM here by design) — CI arbitrates on the delivery PR.
- Integration suite: **NOT RUN** — this lane changed no product code
  (one baseline JSON entry removed + docs). The scanner (the baseline's
  own checker) was run live, twice. If the delivery review wants the
  privileged-calls unit test executed, it runs inside the unit suite
  below.
- Live provider legs: unchanged — 26 BLOCKED on owner authorizations;
  nothing in this lane upgrades any of them.
- SBOM byte-identity: NOT RE-VERIFIED (see state-of-record).
- Human/operator legs: none apply to a foundations lane.
