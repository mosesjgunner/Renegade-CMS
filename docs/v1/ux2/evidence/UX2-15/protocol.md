# UX2-15 — Study protocol: independent novice usability and accessibility validation

**Status: PREPARED / NOT RUN.** This protocol governs a study that has
not happened. Cohort sizes and thresholds below are **PROPOSED** until
the owner ratifies them (§2, §8). Sources: V1-UX-02 pack §UX2-15 and §6,
`docs/v1/UX-DEPENDENCY-CORRECTION.md` (Dec 9), UX2-00 RESULT §4,
`docs/v1/ux/UX-CRITICAL-TASKS-AND-GOALS.md`, and the UX-00 RESULT's
UX-16 protocol sketch.

## 1. Purpose and scope

The study supplies the two human receipts no automation can substitute
for:

1. **UX-16 human validation** — representative novices completing the
   critical journeys on the exact staging candidate, with assistance,
   errors and recoveries recorded honestly.
2. **V1-05 independent create/publish proof** — a separate, single
   independent human operator leg (create → publish → find the public
   URL), tracked separately from the cohort per the Dec 9 correction so
   it can run as soon as its own prerequisites exist. A passing V1-05
   receipt is **not** a UX-16 cohort result, a UX-17 verdict, or a
   managed-hosting launch proof.

Out of scope: live provider proof (real charges, real sends, real
publishing on customer sites), WCAG conformance claims from this study
alone, and any statistical claim — a small diagnostic sample shows where
novices fail; it does not estimate population rates.

## 2. Participant profile (PROPOSED — owner ratifies)

Two filed proposals exist; the owner chooses or amends before any
session is scheduled:

- **Pack proposal (V1-UX-02 §UX2-15):** at least **five**
  novice/representative participants, spanning **creator, merchant and
  visitor** tasks where feasible.
- **UX-00 proposal (Volume I):** **5–8 participants per primary creator
  cohort per round**, with **distinct operator coverage** and **distinct
  assistive-technology coverage** (participants who use AT as their
  everyday tool, not sighted participants borrowing a screen reader).

Whichever is ratified, the cohort definition must record:

- **Novice/representative test:** participants have not used Renegade
  before (or not the surfaces under test), are not members of the build
  team, and were not briefed on the journeys in advance. Lane workers,
  automated agents and study authors never count as participants.
- **Role coverage:** every role in `task-scripts.md` (creator, merchant,
  customer/visitor, member, moderator, operator) is exercised by at
  least one participant whose profile plausibly matches that role;
  one participant may cover several roles if the profile fits.
- **AT coverage:** the manual AT legs (`at-device-matrix.md`) are run by
  AT-equipped participants or as a dedicated manual pass by an
  AT-proficient tester — recorded as a separate receipt class (§9).
- **Repair-retest participants:** P0/P1 retests use independent
  participants where practicable (§7), not the participant who found
  the defect.

Small samples are **diagnostic, not statistical guarantees**; reports
state exact counts and sample limits (e.g. "4 of 5 unassisted, n=5"),
never bare percentages presented as population rates.

## 3. Consent and minimal personal data

- **Informed consent before any session**, covering: what will be
  recorded (task outcomes and timings, optionally screen/voice capture
  if the participant agrees), that participation is voluntary and may
  stop at any time without consequence, and how the evidence will be
  stored and for how long.
- **Pseudonymous IDs only.** Participants are recorded as `P-01`,
  `P-02`, … The scoring sheet and any filed evidence contain no names,
  email addresses, or other direct identifiers. The ID-to-person mapping,
  if one must exist for scheduling, is held by the owner outside the
  repository and is never committed.
- **Minimal data rule:** record only what the gate needs — completion,
  time, errors, wrong turns, recoveries, accessibility blockers, and the
  participant's own feedback about the product. No demographic data
  beyond the role/cohort attributes the ratified design requires.
- **Synthetic identities in-product:** participants act through seeded
  test accounts on the staging candidate (§4, `fixtures.md`). They never
  enter real payment credentials, real email addresses for sends, or any
  personal account.
- **Withdrawal:** a participant may withdraw at any time; their partial
  data is recorded as withdrawn, not silently dropped or completed by
  inference.
- **No unnecessary personal data in artifacts:** session notes quote
  product feedback, not personal circumstances. Screen/voice recordings,
  if consented to, are evidence held under the owner's evidence-retention
  decision, not committed to the repository; the repo receives the
  scoring sheet and summaries only.

## 4. Isolated staging candidate requirements (exact pinning)

A session's evidence is valid only against a candidate pinned **before**
the session, recording all of:

- **Build:** exact commit SHA and build artifact identity of the staging
  deployment (branch tip is not sufficient).
- **Fixture set:** the fixture version from `fixtures.md` (which seeded
  sites, which seeded content/accounts, which reset state), so a later
  reader can reproduce the starting conditions.
- **Roles:** the exact test accounts/roles issued to the participant
  (owner, creator, merchant, member, moderator, visitor-as-guest), with
  site/profile context and enabled-module profile (lean vs full) named.
- **Environment:** deployment profile (isolated staging; synthetic data;
  sandbox providers / non-live sinks for payments and email), browser
  and version, device class, viewport, network conditions where
  relevant, and any AT in use (cross-reference `at-device-matrix.md`).
- **Isolation:** the candidate touches no customer data, performs no
  real charges, sends no live email/SMS, and publishes nothing to a
  production site. Sandbox/test-mode providers only.
- **Change freeze for the study:** if product code changes after a
  session, that session's evidence stands for the pinned build only;
  affected tasks are re-run on the new pin (the UX2-16 re-pin rule
  applies in miniature). Receipts are never silently transferred across
  builds.

## 5. Session conduct

- **Outcomes only.** The facilitator gives the task as an outcome (the
  scripts in `task-scripts.md`), never the steps, menu names, or URLs.
  No tutorial, walkthrough, or hint is given **unless the participant
  asks** — and any help given converts that task's completion to
  **assisted** and is recorded as an intervention, not hidden.
- **Neutral facilitation.** The facilitator does not react to right or
  wrong turns, does not confirm "you're doing well", and answers
  questions about the _study_ freely but questions about the _product_
  only by recording them and, if the participant insists, assisting
  (recorded).
- **Think-aloud is invited, not required.** Verbalised confusion is
  feedback data; silence is not failure.
- **The participant drives.** The facilitator never touches the
  keyboard/mouse/AT except at the participant's request (recorded as
  assistance) or to end the session.
- **Time discipline.** Each task has a ratified time cap (§8 proposals);
  hitting the cap ends the task as **failed (time)** unless the
  participant is mid-recovery and the facilitator records an extension.
  Infrastructure provisioning and provider-approval time are excluded
  from task timing and reported separately (pack §6).
- **Failure is data.** A failed task is recorded with where it failed,
  not coached to success after the fact. Post-task, the facilitator may
  ask what the participant expected to happen.
- **Order and rotation:** task order follows `task-scripts.md`; where a
  participant covers multiple roles, role blocks may be rotated across
  participants to spread learning effects — the order used is recorded
  on the scoring sheet.

## 6. What gets recorded (per task, per participant)

The scoring instrument is `scoring-sheet.csv`. For every task attempt:

- Pseudonymous participant ID, task ID, candidate pin reference (§4),
  fixture/reset state, environment (browser/device/AT).
- **Completion:** `unassisted` / `assisted` / `failed` (a coaching
  intervention of any kind makes it assisted; it is never upgraded back).
- **Time** on task (wall clock, excluding excluded infrastructure time).
- **Errors:** actions that produced an error state or a wrong persisted
  outcome, counted, with a short factual description.
- **Wrong turns:** navigations/attempts down a path that cannot reach
  the goal, counted, with the path named.
- **Recoveries:** instances where the participant recognised a problem
  and reached a correct state without help (counted; a recovery after
  facilitator help is recorded under assistance instead).
- **Accessibility blockers:** any point where AT, keyboard, zoom,
  focus, contrast or target size prevented or degraded progress —
  recorded with criterion/surface/environment, cross-referenced to
  `at-device-matrix.md` when it matches a matrix leg.
- **Feedback:** the participant's own words about the task/product,
  minimally quoted.
- **Severity classification** of any defect surfaced, per the pack
  taxonomy (P0 active harm/data loss/security/financial harm; P1
  critical task impossible without undocumented expert intervention;
  P2 significant friction with workaround; P3 polish), evaluated on
  actual impact, feeding §7.

## 7. P0/P1 repair-and-retest loop

1. Any verified **P0 or P1** in a required supported journey **blocks
   the gate** (pack §2 severity contract). The session record names it
   as a finding (new `UX2F-###` ID via the UX2-16 delta ledger process)
   with reproduction from the session evidence.
2. The finding is routed to its owning repair lane; the study does not
   fix code.
3. After repair lands, the affected task is **retested with independent
   participants where practicable** (not solely the finder), on the new
   pinned candidate (§4 re-pin rule).
4. The gate can be marked satisfied only when no verified P0/P1 remains
   open in the required journeys and the retest receipts are filed.
5. A defect that makes a task impossible mid-study does not end the
   whole study: remaining tasks on unaffected journeys may proceed, and
   the blocked task is recorded failed/blocked with its finding ID.

## 8. Thresholds (PROPOSED — owner ratifies before the first session)

From pack §6 and `UX-CRITICAL-TASKS-AND-GOALS.md` — diagnostic targets
until ratified; existing stronger Volume I goals are not weakened:

- First publish from ready staging: **≤ 10 minutes** (median, novice
  cohort), no developer intervention in successful tasks.
- Create an initial campaign draft: **≤ 5 minutes**.
- Find the next action after a recoverable failure: **≤ 60 seconds**.
- Find a common task from the workspace: **≥ 90% unassisted** across the
  defined navigation tasks.
- Critical task completion: **≥ 90% unassisted overall**; **no observed
  P0**; every failed mandatory task investigated and retested; exact
  counts and sample limits reported.
- Zero accidental irreversible/financial actions in tested scenarios;
  zero silent loss of acknowledged saves; zero unexplained dead-end
  critical journeys.

## 9. P2/P3 disposition handling

- Every P2/P3 surfaced by the study receives an explicit written
  disposition in the lane RESULT that reports the study: fixed,
  accepted-with-rationale, or routed to a named later lane/gate — the
  same standard the pack applies to the delta ledger.
- P2s touching safety or critical acceptance constraints are still
  enforced per the pack severity contract; a P2 is a position in the
  queue, never a silent drop.
- Dispositions are recorded against finding IDs; the study lane does not
  close findings owned by other lanes.

## 10. Automated receipts stay separate from human receipts

- Human receipts (this study) and automated receipts (browser suites,
  drills, axe runs — e.g. UX2-13/UX2-14) are **separate evidence
  classes** in every document: separate rows in `journeys.csv`-style
  reporting, separate sections in RESULTs, never merged into a single
  pass count.
- An automated PASS never upgrades a human NOT RUN, and a human session
  never retroactively validates an automated claim about a different
  build.
- The manual AT/device legs (`at-device-matrix.md`) are a third,
  separately-labelled class: human-operated environment checks, distinct
  from both cohort task receipts and automated axe/keyboard sampling.
- UX2-14 settled the automated continuity drills (reload/reconnect/
  multi-tab at the server/API level) and explicitly left the human legs
  — the V1-05 proof, mobile-throttling experience, browser back-button
  behaviour as experienced by a person — to this study. Those legs are
  **NOT RUN** until sessions happen; nothing in UX2-14's PASSes counts
  toward them.
