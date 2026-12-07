# RC4-16 — Candidate Freeze + Exit Audit — RESULT

**Pass:** RC4-16, the final RC4 pass. **Branch:** `rc4-16-freeze-audit`.
**Candidate:** fresh GitHub main `9f336ca42c8bb8b55490ca2980c1593b1021ffe8` (merge of
PR #195, RC4-15) + the Phase A change set. **Freeze record:** `FREEZE.md` in this
directory (product-diff fingerprint
`da1a38e7acf633827109f52c233feb21c1b31562776a08658927f7364573bd21`, re-verified at
delivery — no product change after the freeze).

**Chartered scope:** pin the exact candidate; fresh install + real predecessor
upgrade; backup restore; full CI and Docker; provider receipts; security review;
SBOM/signature; 90/90 E3 ledger; independent exit audit. No product changes after
the freeze without re-running impacted gates. The gate FAILS OPENLY if it cannot
honestly pass — it did not pass, and this record says exactly why, area by area.

## 1. Phase A — pre-freeze closure (the only phase that changed product code)

### #83 Background job engine — RC4-15's FAIL, closed

Design (decided from the in-tree media-family pattern, no new machinery):

- **Single-flight drains.** `src/modules/operations/job-runner.ts` (new):
  `runQueueOnce` runs schedule handling + the queue drain inside a per-queue
  Postgres advisory lock (`renegade.jobs-run:${queue}`) on the existing
  `withExecutionLock` primitive. A second runner waits for the lock instead of
  interleaving Payload's per-row claim/release updates — the 40P01 deadlock class
  is removed structurally, and two workers can no longer double-claim a queue.
- **Stale-claim reconciler for operations/execution.**
  `recoverStaleOperationsJobs` in `src/modules/operations/tasks.ts` mirrors the
  media pattern (find → per-row reset with exponential `waitUntil` backoff,
  budget 4, then terminal `hasError`), wired as the operations drain's in-lock
  pre-step. `operations-backup` gets a 6-hour threshold so a legitimate backup is
  never mistaken for a corpse. Stranded jobs are reclaimed and their concurrency
  keys un-poisoned.
- **Guarded single-job runs.** `runJobByIdOnce` refuses (with a named reason)
  not-found / already-claimed / already-completed / terminally-errored /
  not-yet-due jobs instead of calling `payload.jobs.runByID` blind.
- The worker (`src/scripts/run-jobs-worker.ts`) routes every queue through
  `runQueueOnce`; `OPERATIONS_STALE_CLAIM_MS` follows the media env pattern.
  No new task slug, no migration, no config change, no node_modules patch.

Proof (executed, lead-verified on the frozen tree): the RC4-15 fault file flipped
from KNOWN GAP to positive proof — **7/7 PASS**, including in-process contention
run repeatedly (3× in the lead's verification plus the builder's runs),
cross-process contention (two child processes, both complete), the reclaim +
key-un-poisoning leg, and the runByID guard legs. New unit suites: 15/15
(`job-runner.test.ts`, `operations-stale-claim-recovery.test.ts`). Regression:
`operations-jobs.integration.test.ts` 3/3. The file passed again inside the full
Phase C integration gauntlet.

Recorded residuals: (a) terminally-exhausted `execution-outbox-handle` jobs can
leave `execution-events` rows in `dispatched` state (no re-dispatch path) —
follow-up, not a Phase A scope item; (b) the security review found a
check-then-act race in `runJobByIdOnce` (claim checks run outside the advisory
lock) — **latent**: it has no production caller in the candidate (test helpers
only). It is recorded as a freeze-noted follow-up with an explicit gate: **do not
wire `runJobByIdOnce` into any production path until the in-lock re-check lands**
(see `security-review.md` §7.2).

### #67 and #35 — deciding journeys executed

- **#67 Privacy & data governance:** `tests/integration/rc416-privacy-governance.integration.test.ts`
  (5/5): two-step member export/delete with operator finalize; foreign-member
  export refused 403; finalize-without-request 409; consent grant/withdraw with
  event purge and collect refusal; retention-sweep selectivity (legal hold,
  fresh rows, consent records survive); audit completeness. Characterizations
  recorded in the ledger: erasure retains discussion contributions and audit
  evidence by design; magic-link members export `email: null` by design.
- **#35 Privacy-conscious personalization:** `tests/integration/rc416-personalization-privacy.integration.test.ts`
  (5/5): opt-in variant assignment; **personalization-off purge** (exposure rows
  purged, plain `page_view` rows survive); determinism across withdraw/re-grant;
  cross-site isolation; dedupe with hash-only identifier storage.
- Both suites also passed inside the full Phase C integration gauntlet.
- **Evidence-discipline note:** the first delegated audit for these areas
  produced a detailed product map that **does not exist in this tree** (invented
  module paths and test files). It was caught by seam verification, discarded in
  full, and both suites were built against the real surfaces (independently
  corroborated by a second audit). Recorded in `FREEZE.md`.

### #84 grace window — characterized, NOT decided

Owner/product call, carried by name (§5). Current behavior is a hard cutover
(single `secretRef` swap; in-flight deliveries signed with the old secret fail
immediately). RC4-16 changes nothing here.

### Evidence hygiene

The two dangling references RC4-15 found are corrected: RC4-07's results now cite
`tests/unit/dist-07-queue-worker.test.ts` (#27); RC4-05's results now cite
`tests/browser/comm-02-profile-editor.spec.ts` +
`tests/integration/rc405-community-overhaul.integration.test.ts` (#38). A full
sweep of `docs/rc4/evidence/**` found no other dangling test-path references
(RC4-15's own `exists:false` records are truthful history and were left as
written). #67's ledger evidence path was also corrected (it pointed at RC3-25,
which does not cover the area).

### #88 bench re-execution

See §2 (Phase C). The envelope re-proof remains NOT RE-PROVEN.

## 2. Phase C — verification on the pinned candidate

| Leg                                     | Result                                                                                                                                                                                                                                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh install                           | **PASS** — fresh migrations from empty + fixture seed on the candidate (run twice: before and after the rig's VM replacement, both green).                                                                                                                                                  |
| Real predecessor upgrade                | **PASS** — `test:migrations:upgrade` carries the frozen shipped states (rc3 tag + RC4-01, both ending at migration `20261126_120000_rc3_ce_monetization`) forward to the candidate with its zero-data-loss proof.                                                                           |
| Backup → restore (candidate)            | **PASS** — the candidate's own backup set → database dropped + media deleted → restore from the set alone → journey replay assertions 4/4. Verdict line: `RC415_JOURNEY_RESTORE_PROOF: PASS` (the RC4-15 proof script, run against the candidate tree).                                     |
| Format                                  | **PASS** — repo-wide `format:check` on the final tree (the four RC4-16 evidence files it first flagged were formatted; whitespace-only).                                                                                                                                                    |
| Lint                                    | **PASS** — `eslint . --max-warnings=0`.                                                                                                                                                                                                                                                     |
| Typecheck                               | **PASS** — exit 0.                                                                                                                                                                                                                                                                          |
| Unit                                    | **3,517 passed / 1 failed / 3,518** — the one failure is a **test-construction flake**, proven empirically (§3).                                                                                                                                                                            |
| Integration                             | **976 passed / 1 failed / 20 skipped / 997** — the one failure is a **pre-existing cross-file test-isolation defect**, proven by clean-database re-run (§3). Both new RC4-16 suites and the flipped #83 fault file passed inside this gauntlet.                                             |
| Production build / smoke / browser gate | **NOT RUN locally** — the production build OOMs on this rig (~6 GB ceiling, as in RC4-07→15). CI arbitrates these stages on the delivery PR, as in every RC4 pass.                                                                                                                          |
| Docker leg (#77)                        | **NOT RUN** — no Docker daemon on this rig. The dispatch-triggered `rc1-17c.yml` workflow exercises `compose.production.yaml` only; the default `compose.yaml` one-command bring-up and the mid-upgrade Docker fault leg remain unexecuted. Blocker named for the owner's hosting decision. |
| Security review                         | **Executed** — independent read-only review filed as `security-review.md`. No critical or high findings; nothing blocks the freeze. Follow-ups itemized in §6.                                                                                                                              |
| SBOM                                    | **Regenerated** — CycloneDX, 1,015 components, sha256 `fce7db5c18009715ed89bf49f32c0eefd185d15402230ce763852959a94dd77f`, byte-identical to RC4-14's re-proof (Phase A changed no dependency).                                                                                              |
| Attestation / signing                   | **NOT RUN** — no workflow declares `attestations: write` + `id-token: write` and no attestation step exists in `.github/workflows/` (verified at the freeze). Adding one is a workflow change the delivery connector cannot push; owner web-UI item, open since RC4-03.                     |
| Provider receipts                       | **26 legs, all BLOCKED** — final inventory in `provider-receipts.md`, rendered from `PROVIDER-ACCEPTANCE.csv` with each blocker and owner action named. No leg carries a live PASS receipt; local/sandbox proofs behind them are development evidence only, per the charter.                |

**Rig incident (recorded, not hidden):** a VM replacement (~23:57 UTC) killed the
first gauntlet chain mid-integration and wiped PostgreSQL. Two integration runs
from that window are **invalid** (one ran against a dead database, one against an
empty one) and are discarded; the gauntlet was re-run in full on the restored rig
(PG 16.15 reinstalled, role/databases recreated, env passwords hash-verified
identical) and the counts above are from that valid run.

## 3. The two non-green test results — what they actually are

1. **Unit: `dist-01` AES-GCM tamper test (flake).** "Fails safely with corrupted
   ciphertext" expects `decryptSecret` to throw after replacing the tag's last
   two base64url characters with `AA`. The implementation is stock
   node:crypto AES-256-GCM and is sound (security review §3.1). Empirically, on
   the candidate's own functions, **22 of 4,000** such tampers (0.55%) decode to
   the identical tag bytes — the tamper is a no-op and decryption legitimately
   succeeds. Test-construction flake, ~1-in-180 per run; not a product defect.
   Follow-up: make the tamper flip a fully-significant character.
2. **Integration: `pre-04-reusable-composition` leg 5 (cross-file coupling).**
   On a shared-history database the leg fails with one incompatibility:
   `Referenced media "guided-media" does not exist in the target site` — a
   `/builder-*` page left in the shared demo site by
   `page-builder-acceptance.integration.test.ts`, whose hero block references
   media that suite never creates. Pre-04's site-wide export includes the
   leftover page and the dry-run import's media-existence check — correct
   product behavior — flags it. **On a clean database the file passes 5/5**
   (executed). Pre-existing on main, order/history-dependent (CI's fresh-cache
   file order passes it); not caused by Phase A; not a product defect.
   Follow-up: isolate the two suites' fixtures (or have page-builder-acceptance
   clean up its page).

## 4. Phase D — the final ledger

Rendered in `docs/rc4/RC4-90-AREA-LEDGER.csv` / `.md` (`check:rc4-ledger` PASS;
MD and CSV agree on all 90 statuses):

- **PASS — E3 rendered: 63 areas.** Includes the three areas RC4-16 itself
  closed (#83 FAIL→PASS; #35, #67 NOT RUN→PASS) and #90 (IN PROGRESS→PASS: the
  unified chain re-proven on the candidate; the outside-operator pilot remains
  NOT RUN and is named as an exclusion in #90's ledger note — it sits outside
  the area's E3 requirement text).
- **BLOCKED: 26 areas** — #15, #16, #26, #27, #29, #31, #45, #46, #47, #48, #49,
  #50, #51, #53, #54, #56, #57, #58, #59, #61, #63, #64, #69, #70, #77, #78.
  Every one is blocked on an owner account, key, authorization, or external
  peer — **not on a software failure**. The blockers are named per area in the
  ledger and in `provider-receipts.md`.
- **IN PROGRESS: 1 area** — #88: bench re-executed on the candidate
  (route-level SQL calls/rows byte-identical to RC4-14; soak 0 errors); the
  cgroup memory-envelope re-proof is NOT RE-PROVEN (no standalone build artifact
  on this rig) and the slow-query mean was not re-measured → PERF-00.

**The charter gate (90/90 evidence-backed E3) is NOT met: 63/90.** What is
proven is the candidate's functional completeness on local evidence — every
locally executable acceptance leg in the program has now been executed green on
the frozen candidate, including the one area that had ever failed (#83) and the
two that had never been run (#35, #67). What remains is authorization, not
software: 26 areas wait on the owner's accounts/keys/decisions and one waits on
a build-capable rig.

## 5. Owner calls carried by name (undecided by this pass)

Standing-enforcement flip (stays OFF) · `guestConsentPolicy` warn→block ·
federation public-leg labeling (call #5) · Neo4j keep/cut/halfway ·
import-collision default (call #3) · **#84 webhook rotation grace window** ·
branch protection (A09) · PeerTube adoption. Plus the authorizations that
unblock §4's BLOCKED areas: Apple ID + Spotify accounts (and the public HTTPS
host that precedes them), the held hosting purchase + supplier/reseller
application (#78, and the Docker-capable rig for #77), Twilio (#31), Printful
(#51), live-money authorizations (#46–#50, #53), a compatible browser wallet
(#54), a public IPFS sample + owner node (#56), BYO AI keys (#57–#59), a live
translation provider (#61), an external OIDC IdP (#64), a second independent
deployed install (#63, #70), a public federation peer (#69), digest transports
(#45), per-platform social app scopes (#26, #27), and the newsletter HELD
release (#29 — owner's word, Nov 18, 2026).

## 6. Follow-ups (fix forward, priority order)

From the security review (`security-review.md` §9), plus this pass's findings:

1. `runJobByIdOnce`: re-read + re-check claim state **inside** the advisory
   lock; gate any production adoption on it.
2. Member recovery-code consumption: DB compare-and-set on `usedAt` (mirror
   `consumeIdentityToken`) to close the cross-process replay window.
3. Member-auth rate limiting: durable/shared limiter before multi-process
   production (the process-local `Map` is the last Y-1 remainder).
4. Terminally-exhausted `execution-outbox-handle` jobs: a re-dispatch path for
   `execution-events` rows left `dispatched` (Phase A residual).
5. Localization webhook engine: `timingSafeEqual` in its verifier; stop
   returning plaintext secrets in the rotate-secret response.
6. `redact()`: extend key/value patterns to `apiKey`/`encryptionKey`-style
   names; privileged-baseline justification for the checkout-initiate route
   corrected at the next ratchet touch.
7. Test quality: the `dist-01` tamper construction (§3.1) and the
   pre-04/page-builder-acceptance fixture coupling (§3.2).
8. Comms-security requirements 1, 2, 3, 8 remain PARTIAL (RC4-07's own filed
   record, unchanged) — they belong to V1-HARD-01's HARD-03, and req 8 to the
   managed-hosting surface (#78).

## 7. Independent exit audit

The exit audit was performed by an agent that built no part of Phase A,
instructed to refute these verdicts. Its report is filed **verbatim** at
`exit-audit.md` in this directory. **Its headline: GATE FAIL — OPEN, verified
tally 63/90** — the same tally rendered above. The auditor independently
recomputed the freeze fingerprint (exact match), re-ran the three deciding
suites solo (fault file 7/7; the two RC4-16 suites 5/5 each), spot-checked 12
BLOCKED areas (all blockers real), verified both §3 diagnoses (including its
own flake simulation: 14/4,000), and confirmed the security review's
no-blocker conclusion. It raised two records defects, both corrected before
delivery without changing any verdict: #67's ledger `evidence_path` second
component now reads `docs/rc3/evidence/RC3-21/RESULT.md`, and the
`next-env.d.ts` typecheck artifact was reverted. No verdict disagreements.
