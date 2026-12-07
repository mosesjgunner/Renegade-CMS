# V1-UX-00 — Representative critical tasks and PROPOSED usability goals

Status: **PROPOSAL — for owner ratification.** Per the V1-UX-01 plan
(§5 UX-00 acceptance, §7), usability goals are ratified with the owner
after the UX-00 baseline. Nothing in this file is an enacted gate.
Targets below are the plan's §7 proposed gates, restated against the
UX-00 baseline evidence; where the baseline shows a target is already
met or unmeasurable, that is stated rather than the target being
silently adjusted.

## Representative critical tasks

The measurement set for UX-16 human testing and for every later lane's
before/after comparison. Task prompts describe outcomes, not steps
(plan §6). Each task names its persona, the mistake/recovery variant
that must be exercised, and the proof vehicle. The set expands the
plan's §6 matrix to cover every ledger area family; per-area coverage
is in `UX-JOURNEY-MATRIX.csv`.

| ID    | Task (outcome)                                                                                          | Persona                     | Mistake / recovery variant                | Proof vehicle                                               |
| ----- | ------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------- | ----------------------------------------------------------- |
| CT-01 | Install and enroll as owner                                                                             | Operator                    | Invalid config; interrupted setup         | Live isolated install + recovery (UX-02)                    |
| CT-02 | Choose a starter and publish a first page                                                               | First-time creator          | Back/refresh during draft                 | Browser + persisted draft/live states (UX-02/07)            |
| CT-03 | Find and edit an existing article                                                                       | Editor                      | Conflict with another editor              | Browser + revision assertions (UX-07)                       |
| CT-04 | Change theme/navigation, then revert                                                                    | Creator                     | Preview then revert                       | Before/after public rendering (UX-07/14)                    |
| CT-05 | Upload and use a photo in content                                                                       | Creator                     | Unsupported file; interrupted upload      | Bytes/checksums + UI state (UX-08)                          |
| CT-06 | Produce an episode/media output                                                                         | Creator                     | Processing failure and retry              | Job trace + actual output (UX-08)                           |
| CT-07 | Configure and test a newsletter                                                                         | Audience manager            | Wrong sender; missing consent             | Synthetic sink + review states (UX-09)                      |
| CT-08 | Schedule a social/campaign item                                                                         | Creator                     | Timezone error; quota; pause              | Actual queue + sink (UX-09)                                 |
| CT-09 | Create a product and complete a purchase                                                                | Merchant + customer         | Stale cart; duplicate submission          | Order/payment sandbox (UX-10)                               |
| CT-10 | Refund a supported order                                                                                | Merchant                    | Ambiguous provider outcome                | Ledger + reconciliation (UX-10)                             |
| CT-11 | Join a space and post                                                                                   | Member                      | Public/private confusion                  | Role-scoped visibility (UX-11)                              |
| CT-12 | Report and moderate content                                                                             | Moderator                   | Wrong site; accidental bulk action        | Audit + state assertions (UX-11)                            |
| CT-13 | Configure an optional provider                                                                          | Owner                       | Expired/revoked key                       | Safe diagnostic + recovery (UX-12)                          |
| CT-14 | Use a supported AI tool                                                                                 | Creator                     | Quota/timeout; proposed mutation          | Gateway + visible status (UX-12)                            |
| CT-15 | Find and fix a SEO/discovery issue                                                                      | Creator                     | Capability unconfigured                   | Scope + correction path (UX-12)                             |
| CT-16 | Import existing content                                                                                 | Operator                    | Collision; stale plan                     | Dry run + DB state (UX-13)                                  |
| CT-17 | Back up and restore elsewhere                                                                           | Operator                    | Corrupt archive; missing key              | Fresh-host restore receipts (UX-13)                         |
| CT-18 | Upgrade the installation                                                                                | Operator                    | Interrupted migration                     | Runbook + recovered state (UX-13)                           |
| CT-19 | Export own content                                                                                      | Owner                       | Missing asset; partial failure            | Portable artifact + integrity (UX-13)                       |
| CT-20 | Complete a public read / checkout / auth flow by keyboard only, at 200% zoom, on a phone-width viewport | Visitor / member            | Keyboard trap; zoom reflow loss           | Manual + browser accessibility (UX-14)                      |
| CT-21 | Recover account access with a recovery code                                                             | Member / staff              | Lost passkey; expired invitation          | Browser + auth state (UX-03)                                |
| CT-22 | Issue a refund / send a broadcast — the R3 review                                                       | Merchant / audience manager | Wrong audience or amount caught at review | Review-state assertions (UX-09/10)                          |
| CT-23 | Permanently delete content and a member record — the R4 path                                            | Owner / moderator           | Wrong object selected                     | Confirmation names exact object + consequence (UX-06/11/13) |
| CT-24 | Resume interrupted work after connection loss                                                           | Creator                     | Network drop mid-edit; tab closure        | Draft persistence assertions (UX-07/15)                     |

## Proposed usability goals (PROPOSAL — owner ratification required)

From plan §7, unchanged in substance; baseline column added by UX-00.

| Metric                                                   | Proposed gate                                                                                                                            | UX-00 baseline position                                                                                                                                                                                                                  |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First published page from a ready, enrolled installation | Median ≤ 10 min for the novice cohort; no developer intervention in successful tasks                                                     | NOT MEASURED — human testing NOT RUN (no participants). Automated install+enroll journey passes (RC4 evidence + UX-00 enrollment run), which is not a novice timing.                                                                     |
| Find a common task from the workspace                    | ≥ 90% unassisted completion across defined navigation tasks in the measured cohort                                                       | NOT MEASURED — human testing NOT RUN. Static IA findings in the UX-00 backlog are the interim signal.                                                                                                                                    |
| Critical task completion                                 | ≥ 90% unassisted overall; no observed P0; every failed mandatory task investigated and retested; exact counts and sample limits reported | NOT MEASURED — human testing NOT RUN. Automated journey proofs (RC4-15) establish the tasks are _possible_, not that novices complete them unassisted.                                                                                   |
| Routine save/publish status accuracy                     | 100% of tested critical actions accurately distinguish pending / success / failure                                                       | Partially evidenced by automated state assertions (RC4 passes); human-observed accuracy NOT MEASURED. Static gaps filed in the backlog.                                                                                                  |
| Accidental irreversible / financial action               | Zero in tested scenarios                                                                                                                 | Automated negative tests exist for several money paths (RC4-09/15); human scenario testing NOT RUN.                                                                                                                                      |
| Silent loss of acknowledged saves                        | Zero in tested scenarios                                                                                                                 | NOT MEASURED with humans; draft-persistence automated proofs cited in UX-07's handoff.                                                                                                                                                   |
| Recoverable validation failure losing input              | Zero in critical flows (security-sensitive fields excepted)                                                                              | Field-error contract proven for sampled forms (RC4-03/14); whole-form inventory is UX-06.                                                                                                                                                |
| Unexplained dead-end critical journey                    | Zero                                                                                                                                     | Static sweep result: see backlog (dead-end findings, if any, are filed per surface).                                                                                                                                                     |
| WCAG 2.2 AA                                              | All applicable A/AA criteria in claimed supported scope pass with manual + automated proof                                               | Automated baseline: see `UX-ACCESSIBILITY-MATRIX.csv`. Manual proof (screen reader, full keyboard journeys) NOT RUN — no participants. Conformance is therefore NOT claimed.                                                             |
| Automated critical accessibility violations              | Zero (necessary, not sufficient)                                                                                                         | See accessibility matrix roll-up in RESULT.md.                                                                                                                                                                                           |
| Responsive reflow                                        | No loss of content/function at the applicable 320 CSS px test; exceptions documented                                                     | Automated reflow sampled per surface in the accessibility matrix.                                                                                                                                                                        |
| Public Core Web Vitals                                   | LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 at p75 where field evidence exists; lab proxy labeled separately                                    | No field evidence exists. Lab numbers from a dev server are not a proxy and are not reported as one; PERF owns the production measurement.                                                                                               |
| Performance / security regressions                       | Zero unapproved regressions against PERF/HARD contracts                                                                                  | Governed by PERF/HARD lanes. UX-00's in-lane fixes (owner directive, Dec 7 2026) are copy/label/metadata/contrast changes with regression coverage in `tests/browser/v1-ux00-fixes.spec.ts`; no PERF/HARD contract surface was modified. |

## What ratification means

The owner accepts, amends, or rejects each proposed gate. Until then
these are engineering proposals recorded by UX-00, and no lane may
claim a pass against them. Human testing (UX-16 protocol: 5–8
participants per primary creator cohort per round, distinct
operator and assistive-technology coverage, neutral prompts, exact
counts with sample limitations) is the only vehicle that can turn the
NOT MEASURED rows into measurements.
