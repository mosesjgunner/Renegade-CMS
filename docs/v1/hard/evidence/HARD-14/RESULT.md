# HARD-14 — Regression & Automation

**Pass:** V1-HARD-14 (master plan §HARD-14, E14-S1..S4 + the
HARD-12/HARD-13 filings). **Base:** `6474bf8` (fresh GitHub main at
lane start: HARD-12 #271 + the dots' #269 on top of `98ce6e7`).
**Branch:** `v1-hard-14-regression-automation`. One local commit,
parked — no push, no PR (owner's tap).

## What was built, control by control (HC-131..HC-144)

Full dispositions in `control-matrix.csv`. Headlines:

- **HC-131 coverage matrix** — `coverage-matrix.csv`: 27 rows
  (14 plan areas A01–A14, 13 fault rows F01–F13), each naming its
  test/receipt files and the negative assertion (what must NEVER
  happen). A posture test proves every named file exists and every
  row is present — the map cannot rot silently.
- **HC-132 fault suite** — `npm run test:faults` consolidates the
  HARD-08 lock exercises, HARD-11 fault exercises, and HARD-12
  drills behind one scratch-DB preflight. **Full run: 3/3 PASS.**
- **HC-133 gate classification** — `docs/v1/hard/hardening-gates.json`
  - `npm run verify:hardening-rc`: the PR gate stays the canonical
    `verify:release` with no drill/soak stages; RC-only receipts
    (fault suite, DR proof, restore rehearsal, 72h soak) are
    mandatory for a release verdict. The runner validates the
    manifest, ran the fault suite **PASS**, and reported the other
    three receipts **NOT RUN — gate incomplete**, never as a pass.
- **HC-134 soak harness** — `npm run test:soak`: durable-job mix
  through the shipped `runQueueOnce`, HC-111 sampling each cycle,
  periodic host-native backup + manifest verification, JSONL trend
  (RSS/heap, queue depths, job outcomes, disk headroom). Two short
  smokes on the acceptance DB: 6 cycles each, backups verified,
  clean exits. **The 72-hour run is NOT RUN** — it is an RC receipt
  for HARD-15/PERF-14, and no shorter run is called 72h proof.
  Smoke finding filed forward: one backup leg failed with tar
  exit 2 while archiving a live media directory whose temp files
  churned mid-read (cycle 2 of smoke 1; later cycles verified) —
  the shipped backup flow has the same exposure in production.
- **HC-135 no-retry posture** — pinned by test across vitest and
  Playwright configs, the release harness, and CI (no positive
  retry count, no continue-on-error, no retry wrapper).
- **HC-136 fixture-only unit network** — `tests/setup/unit-network-guard.ts`
  wired as a vitest setup file, scoped to `tests/unit/`: unstubbed
  non-loopback `fetch` throws. Proven by a temporary probe
  (external fetch rejected with the guard's message; probe
  deleted) and by the full unit suite passing with the guard
  active. Audit: no unit file fetches a non-loopback host; the
  suite's network surface is loopback test servers.
- **HC-137/HC-138 envelope adoption** (HARD-12 filing) — the
  HC-110 structured envelope now wraps the operations task
  outcomes (backup completed/refused, jobs retention, stale-claim
  recovery, execution-outbox dispatched/handled, webhook dispatch,
  forced-failure) and the email dispatch seam
  (`comms.email.dispatched`, outcome mapped from the dispatch
  result; `errorCode` only on rejection, per the envelope's own
  invariant). The operations heartbeat is deliberately left
  envelope-free: it is a 5-minute liveness signal already surfaced
  by the status probe and diagnostics, and enveloping it would add
  ~288 noise events a day per install — rationale recorded in the
  adoption test (5/5 PASS).
- **HC-139 queue-alert delivery** (HARD-12 filing) —
  `src/modules/operations/queue-alerts.ts`: edge-triggered
  transitions computed from the HC-111 sample history (a queue
  alerts when it _enters_ near-cap / sustained-near-cap / at-cap,
  never repeatedly while it stays there), delivered through the
  messaging gate as `admin-alert` email intents via the shipped
  enqueue/dispatch seams — consent, suppression, and
  `MESSAGING_HALT` all apply because it _is_ the standard send
  path. Recipient is `OPERATIONS_ALERT_EMAIL`, unset by default
  with no fallback: unconfigured means an envelope-logged skip.
  Wired best-effort into the sampler task (alert failure can never
  fail sampling). Unit 10/10; **integration 2/2 on the acceptance
  DB**, including the halt leg: intent recorded, provider
  `disabled`, submission `rejected`, mail sink untouched.
  `OPERATIONS_ALERT_EMAIL` documented in
  `docs/PRODUCTION_DEPLOYMENT.md`.
- **HC-140 vitest 4.x** (EX-3 trigger) — **landed**: vitest
  3.2.7 → **4.1.12**, carrying the GHSA-5xrq-9pxr-q743 fix. The
  full unit suite (484 files / 3,933 tests) and every other
  gauntlet stage run green on it. Installer note: this rig's
  npm 10.9.4 arborist crashes resolving vitest 4's peer set
  (`edgesOut` in `#loadPeerSet`, reproduced 3×); the lockfile was
  produced with npm 11, which is also CI's toolchain (Node 24);
  lockfileVersion unchanged (3).
- **HC-141 minimatch 11.x** (EX-2 trigger) — **landed**: scoped
  override inside the existing typescript-estree override
  (its brace-expansion pin preserved): minimatch 10.2.6 →
  **11.0.12**. OSV ground truth: 10.2.6 carried
  GHSA-c859-jr93-m5j4 and GHSA-g3hv-75wg-m249, both fixed **only**
  in 11.x — no fixed 10.x exists (the "10.2.11+" figure recorded
  in EX-2 was inaccurate). 11.0.12 queries clean; typescript-estree's
  sole call shape verified against it; full lint PASS.
- **HC-142 dompurify EX-1 review** — trigger not fired (monaco
  0.57.0 / Payload 3.90.2 unchanged), review performed anyway:
  **new advisory** GHSA-6688-9rhm-gjv2 (CVE-2026-109345) affects
  the pinned 3.4.15, fixed in 3.4.16; `IN_PLACE` reachability
  re-verified nil against the shipped bundle; monaco's ESM build
  vendors its own dompurify, so an npm override would be cosmetic.
  EX-1 kept with the review attached (`EX-1-REVIEW.md`); concrete
  fix target recorded: monaco-editor 0.58.0 pins dompurify 3.4.17.
- **HC-143 SBOM license completeness** (HARD-13 filing) —
  `scripts/sbom-license-overrides.json` (busboy@1.6.0,
  streamsearch@1.1.0 — MIT per the LICENSE files in their shipped
  packages) plus a durable gate at the lockfile level: every
  locked component declares a license or carries an override, and
  every override must still be needed. Boundary stated honestly:
  SBOM license _emission_ is HARD-13's unmerged generator work;
  this base's generator emits no license fields. See filed-forward
  item 2.
- **HC-144 baseline integrity** — 613 → **616 entries**,
  set-compared, **zero drops** (`BASELINE.md`). Expected
  all-merged union with HARD-13's branch: **618 entries**.

## Gauntlet (this tree, serialized)

| Stage                                                                                                  | Result                                                |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Format (repo-wide, pinned Prettier 3.6.2)                                                              | PASS                                                  |
| Lint (eslint, max-warnings 0)                                                                          | PASS                                                  |
| Typecheck (4 GB heap)                                                                                  | PASS                                                  |
| Unit (vitest 4.1.12 + HC-136 guard)                                                                    | **PASS — 484 files / 3,933 tests**                    |
| Integration, touched seams (hard14 queue alerts, operations-jobs, hard07 job actions, email isolation) | PASS — 4 files / 16 tests                             |
| Fault suite (`test:faults`)                                                                            | PASS — 3/3 legs                                       |
| RC runner (`verify:hardening-rc`)                                                                      | PASS for executed legs; 3 receipts honestly NOT RUN   |
| Soak smokes (2 min + 3 min)                                                                            | PASS — 6 cycles each, backups verified                |
| Production build + browser journeys                                                                    | **NOT RUN locally** (rig OOM history) — CI arbitrates |

Environment note: the VM was replaced mid-lane and PostgreSQL was
rebuilt from scratch (18b-pg-install.sh + role/DB from 18b-mig.env

- full 195-migration apply) before the integration and fault legs.

## Filed forward to HARD-15 (the final gate)

1. **72-hour soak receipt** — run `test:soak` at the standard
   profile on the frozen candidate (with PERF-14); the gate is
   incomplete without it.
2. **SBOM generator × override-table composition** — once
   HARD-13's license-emitting generator and this lane's override
   table share a tree, teach the generator to consult
   `scripts/sbom-license-overrides.json` so the emitted SBOM is
   complete for busboy/streamsearch too, and extend the HC-143
   gate to the emitted artifact.
3. **EX-1 / monaco bump decision** — monaco-editor 0.58.0 (pins
   dompurify 3.4.17, past the CVE-2026-109345 fix) is the ready
   upgrade path; an editor-surface change for its own pass,
   re-checked against OSV at freeze either way.
4. **EX-2 / EX-3 retirement paperwork** — both exceptions' fixes
   landed here (HC-140/HC-141); when HARD-13's branch unions,
   mark EX-2 and EX-3 retired in its EXCEPTIONS.md (EX-1 remains,
   per HC-142).
5. **Backup tar-churn observation** — the soak smoke recorded a
   tar exit 2 archiving a live media dir with churning temp files.
   Decide at the gate whether the shipped backup flow should
   tolerate vanishing temp files explicitly; today the failure is
   loud and the set is marked failed, which is safe but lossy.
6. **DR proof via the RC runner** — `verify:hardening-rc --with-dr`
   on the frozen candidate (this lane ran the runner without the
   flag; the proof itself last ran in HARD-13).
7. **Baseline union check** — after HARD-13 + HARD-14 (and
   PERF-11, which also touched the baseline from its own base)
   merge, set-compare the union: HARD-13+HARD-14 expectation is
   618 entries, zero drops; regenerate deliberately if the JSON
   merges do not compose.
