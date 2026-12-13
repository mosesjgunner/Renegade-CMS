# UX2-15 — Independent novice usability and accessibility validation: RESULT

**Lane verdict: PREPARED / NOT RUN.**

**The human gate itself remains BLOCKED.** The UX-16 human-validation
carry-forward and the independent V1-05 create/publish proof are
**BLOCKED / NOT RUN**, exactly as filed in
`docs/v1/UX-DEPENDENCY-CORRECTION.md` (Dec 9) and carried by UX2-00
RESULT §4. They stay blocked until three owner-side prerequisites exist:
(1) consenting representative participants, (2) an isolated staging
candidate pinned to an exact build, and (3) owner ratification of the
cohort and the success thresholds.

**No participants were recruited, simulated, or counted. No session was
run. No human result is claimed anywhere in this directory.** Automated
agents, lane workers, and the study authors are not participants, and no
automated receipt from any other lane is presented here as human
evidence.

**Lane:** V1-UX-02 / UX2-15 (preparation lane only).
**Base SHA:** `195c715300c355e3acf16aae0c544cc0e84cdb25` — GitHub main
fetched fresh 2026-12-13, merge of PR #314.
**Branch:** `v1-ux2-15-human-prep`. One local commit, parked — no push,
no PR. **No product code changed**; the only files added are this
evidence directory.

---

## 1. What this lane prepared

All instruments are in this directory:

| File                  | Contents                                                                                                                                                                                                                                                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protocol.md`         | The study protocol: proposed participant profile, consent and minimal-personal-data rules, staging-candidate pinning, session conduct, recording set, P0/P1 repair-and-retest loop, P2/P3 dispositions, and the automated/human receipt separation rule                                                               |
| `task-scripts.md`     | Outcome-only task scripts per role (creator incl. the independent V1-05 create → publish → find-public-URL leg, merchant purchase/refund and booking, visitor discover → join → interact, operator recovery, podcast/catalog, subscribe/campaign, join/moderate), each with its success definition and seeded fixture |
| `scoring-sheet.csv`   | The scoring instrument: one row per task with columns for pseudonymous participant ID, completion (unassisted/assisted/failed), time, errors, wrong turns, recoveries, accessibility blockers and notes. **Empty — no data rows are filled; no results exist to record**                                              |
| `fixtures.md`         | The seeded-fixture plan: the three TP-SEED sites (minimal blog / creator-community / merchant), what each session needs pre-seeded, and how fixtures reset between participants                                                                                                                                       |
| `at-device-matrix.md` | The manual assistive-technology / real-device checklist inherited from UX-14 and UX2-13's escalations (NVDA/Firefox, VoiceOver/Safari, TalkBack/Chrome, real 200% zoom, real devices), each leg with its environment requirement and current BLOCKED status                                                           |

## 2. What this lane deliberately did NOT do

- **No recruitment.** Finding and consenting participants is an
  owner-side action (UX-00 RESULT: "recruitment is an owner-side
  action"). No invitation, screening, or scheduling was attempted.
- **No staging candidate was stood up.** No build was pinned as the
  study candidate, no fixture was seeded for a session, and no session
  environment was provisioned. `fixtures.md` is a plan, not a receipt.
- **No threshold was ratified.** The cohort size and the measurable
  goals in `protocol.md` §2/§8 are **PROPOSED** (drawn from pack §6 and
  `docs/v1/ux/UX-CRITICAL-TASKS-AND-GOALS.md`, both explicitly
  proposals). The owner ratifies, amends, or rejects them; until then no
  lane may claim a pass against them.
- **No AT or real-device leg was run.** Every leg in
  `at-device-matrix.md` is BLOCKED on physical environments this lane
  does not have; none was simulated or substituted with automation.
- **No finding was closed.** This lane produces no P0/P1 verdict on any
  product surface. In particular the UX2F-004 P0 (CreatorWorkspace
  unsaved-work loss, owned by UX2-03/UX2-05) is untouched by this lane;
  if it is still open when the study runs, the protocol (§7) requires it
  to be repaired and retested before the affected creator task can count
  toward the gate.

## 3. Gate state after this lane (unchanged, restated)

| Gate                                   | State                                                                                                                                          | Unblocks when                                                                                                                           |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| UX-16 human validation                 | **BLOCKED / NOT RUN**                                                                                                                          | Consenting participants + pinned staging candidate + ratified cohort/thresholds; sessions run per `protocol.md`                         |
| V1-05 independent create/publish proof | **BLOCKED / NOT RUN** — tracked separately from the UX-16 cohort (per the Dec 9 correction, it can run as soon as its own prerequisites exist) | One independent human operator + pinned staging build/artifact, deployment profile, test role and fixture (correction §V1-05 steps 1–4) |
| Manual AT / real-device evidence       | **BLOCKED** (all legs, `at-device-matrix.md`)                                                                                                  | Physical AT/device environments become available                                                                                        |
| UX-17 independent acceptance           | NOT RUN — owned by UX2-16 on the frozen artifact; it consumes this lane's eventual receipts                                                    | UX2-16                                                                                                                                  |
| V1-39 release gate                     | **HOLD** — unchanged; not this lane's verdict to move                                                                                          | Required proof set incl. the two gates above                                                                                            |

## 4. Owner-side remainders (the complete list)

1. **Participants.** Recruit and consent at least the ratified cohort
   (proposal: ≥5 novice/representative participants spanning creator,
   merchant and visitor tasks; see `protocol.md` §2 for the two filed
   cohort proposals the owner must choose between). Include AT-equipped
   participants or a dedicated manual AT pass for the
   `at-device-matrix.md` legs.
2. **Staging candidate.** Authorize and provision an isolated staging
   environment; pin its exact build SHA/artifact, deployment profile,
   fixture set and test roles (`protocol.md` §4). Synthetic data only —
   no customer data, no real transactions, no live sends.
3. **Ratification.** Ratify (or amend) the cohort composition and the
   thresholds in `protocol.md` §2/§8 before the first session, so the
   study is measured against gates that existed before it ran.
4. **Session scheduling and conduct** then proceed per `protocol.md`;
   results are recorded in `scoring-sheet.csv` copies held as consented
   evidence, and any P0/P1 found enters the repair-and-retest loop
   (`protocol.md` §7) before the gate can be marked.

## 5. Prior instruments referenced and extended (not duplicated)

- `docs/v1/ux/UX-CRITICAL-TASKS-AND-GOALS.md` — the CT-01…CT-24
  critical-task set and the proposed usability goals. `task-scripts.md`
  cross-references CT IDs instead of restating a second task set, and
  `protocol.md` §8 carries its proposed goals forward as PROPOSED.
- `docs/v1/ux/evidence/UX-00/RESULT.md` — human usability testing and
  screen-reader pass both NOT RUN; the UX-16 protocol shape (5–8
  participants per primary creator cohort per round, distinct operator
  and AT coverage, neutral prompts, exact counts) is carried into
  `protocol.md` §2 as one of the two proposals for owner ratification.
- `docs/v1/ux/evidence/UX-01/RESULT.md` — moderated tree testing NOT
  RUN; its navigation naming/grouping questions remain human-validation
  material and are noted in `task-scripts.md` (T-VIS-01 notes).
- `docs/v1/ux/evidence/UX-14/public-accessibility.md` — the manual
  AT/device checklist ("Unverified / manual evidence still needed") is
  the direct ancestor of `at-device-matrix.md`.
- UX2-00 `journeys.csv` (37 journeys) — the journey set the human tasks
  draw from; every task script cites its J-/JX- IDs.
- UX2-13 RESULT §5 — the three BLOCKED environment escalations
  (real devices, real 200% zoom, NVDA/VoiceOver/TalkBack matrix) are
  inherited verbatim into `at-device-matrix.md`.
- UX2-14 RESULT §1/§5/§6 — the drills settled the automated continuity
  half; the legs it left to humans or to this lane (mobile throttling,
  browser back-button leg, V1-05 proof) are accounted for in
  `protocol.md` §9 and `at-device-matrix.md`.

## 6. Verification (this lane)

Docs-only change; no code, no tests executed against product behaviour.

| Command                                   | Result                                                                                                                                                                                                                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run format:check` (repo-wide, as CI) | **PASS** — "All matched files use Prettier code style!" Run on the final tree using the Prettier 3.6.2 binary from the sibling `ux2-03-tree` `node_modules` (the version pinned in `package.json`; this tree has no `node_modules` and `npm ci` was not run — no code changes) |
| `npm run typecheck`                       | **NOT RUN** — docs-only change, no code touched                                                                                                                                                                                                                                |
| Unit suite (`npx vitest run tests/unit`)  | **NOT RUN** — docs-only change, no code touched                                                                                                                                                                                                                                |
| Production build                          | **NOT RUN** — docs-only change; also standing rig practice (CI arbitrates)                                                                                                                                                                                                     |
| Human study sessions                      | **NOT RUN** — the subject of this lane; BLOCKED per §3                                                                                                                                                                                                                         |

## 7. Verdict restated

**UX2-15 preparation: PREPARED. The UX-16 human gate and the V1-05
independent create/publish proof: BLOCKED / NOT RUN.** This lane may not
be marked PASS: per the pack, the lane's acceptance is the gates being
"explicitly satisfied or BLOCKED, no substitution of automated results"
— they are BLOCKED, with the complete preparation apparatus above ready
for the owner-side prerequisites in §4.
