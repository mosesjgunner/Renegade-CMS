# UX2-08 — Audience, email, social, calendar and campaign orchestration: RESULT

**Lane:** V1-UX-02 / UX2-08 (verify-first, contradiction C3 of the UX2-00 audit).
**Base SHA:** `195c715300c355e3acf16aae0c544cc0e84cdb25` (fresh GitHub main fetched
2026-12-12, merge of PR #314). **Branch:** `v1-ux2-08-comms-verify`.
**Resulting commit:** recorded in the lane report (this file is its only content).

**Overall verdict: PASS (verification only — no product code built).** All four
C3 findings (UXF-007/008/009/025) are implemented in the current integrated code
exactly as UX-09's RESULT claimed; each is closed below with code paths and
executed proof. No verified gap was found, so per the verify-first contract
nothing was rebuilt. `src/modules/creator-studio/CreatorWorkspace.tsx` was not
touched. No live sends or providers were used — all delivery proof is
local-sink / sandbox only.

---

## 1. Per-finding verdicts

### UXF-007 (P2) — scheduled-campaign confirmation names the delivery mode — CLOSED-WITH-EVIDENCE

- Transport is derived from the real audience boundary, not a global flag:
  `reviewAudienceTransport` / `audienceTransportKey` in
  `src/modules/audience/campaign-review.ts` (provider `disabled` →
  `disabled`, `development-capture` → `sink`, otherwise `live`; sender from
  `boundaryFrom('audience', …)`). The review key binds site, operator,
  transport, pause state, message and the frozen audience
  (`campaignReviewKey`, HMAC).
- The confirmation names the mode in three places in
  `src/modules/admin/EmailComposer.tsx`: the schedule form
  (`audienceTransportLabel(transport)`, ~:1519), the test-send panel
  (~:1819), and the review dialog itself (~:1910), whose **Delivery** row
  renders `audienceTransportLabel(review.transport)` — "Local test sink (no
  external mail)" / "Live provider (<provider>); delivery not verified" /
  "Disabled; no mail will be sent" (`audienceTransportLabel`,
  `src/modules/admin/communications-review.ts:47-55`). Confirm is disabled
  when paused or mode is `disabled` (`canConfirm`, ~:1900), and the dialog
  also shows site, subject, From, UTC time, eligible/excluded counts and
  provider cost.
- Proof: `tests/unit/ux09-communications-review.test.ts` — the transport test
  asserts sink/disabled/live resolution from config and that the transport
  key changes the review key (4 tests in file, all passed; see §3).

### UXF-008 (P2) — Social Dispatch on a not-yet-due item must report the real outcome — CLOSED-WITH-EVIDENCE

- Server: `src/modules/social/tasks.ts:160` returns
  `{ skipped: true, reason: 'not-due', status: queue.status }` for a not-due
  item (no dispatch occurs).
- UI: `handleDispatchItem` in `src/modules/admin/SocialCommandCenter.tsx`
  (~:578-605) finds the per-item result and renders
  `socialDispatchReceipt(...)` instead of a generic "Dispatched" line.
  `socialDispatchReceipt` (`src/modules/admin/communications-review.ts:19-38`)
  maps `skipped + not-due` to "Not dispatched. This post is not due yet and
  remains scheduled.", and likewise distinguishes unknown, not-retryable,
  published, failed and no-result outcomes.
- Proof: `ux09-communications-review.test.ts` asserts the exact not-due
  string for `{ skipped: true, reason: 'not-due', status: 'scheduled' }`;
  `tests/unit/rc1-08c-social-dispatch.test.ts` (8 tests) asserts the server
  task returns the `not-due` skip. Both passed (§3). The end-to-end
  schedule → dispatch → receipt journey is additionally proven by
  `rc316-social-journey` (§3).

### UXF-009 (P2) — social approve/schedule review summary — CLOSED-WITH-EVIDENCE (review-summary half)

(The frontend Social Studio label/timezone half was already fixed under
UXF-030; only the review-summary half was in scope here.)

- `openWorkflowReview` in `src/modules/admin/SocialCommandCenter.tsx`
  (~:377-425) re-fetches the **saved** draft, rejects a stale status, and
  builds the review from saved variants only (schedule filters to approved
  variants): destinations as `network: account display name` plus the saved
  post text, draft title, site name, and `reviewedVersion` (the draft's
  `updatedAt`).
- The `CommunicationsReviewDialog` (~:1263-1322) shows title · site, the
  saved-destinations list, and for schedule `Publish time:
formatUtcSchedule(...)` — medium date + time with an explicit **UTC**
  suffix (`communications-review.ts:10-17`); the schedule input is labelled
  "Publish time (UTC)" and `confirmWorkflow` sends `timeZone: 'UTC'`.
  Server-side, approve/decline/schedule with a mismatched `reviewedVersion`
  returns 409 ("The saved draft changed. Open a new review before
  confirming.") in `src/app/(frontend)/api/admin/social/drafts/route.ts`
  (~:668-676), so a review cannot commit an outdated draft.
- Proof: `ux09-communications-review.test.ts` (UTC parse/format, invalid
  dates rejected) and `tests/unit/dist-05-social-api-routes.test.ts`
  (6 tests) passed (§3); destinations/timing rendering is source-verified
  above. Browser rendering of the dialog is NOT RUN (rig — see §4).

### UXF-025 (P3) — social decline must record the reviewer's actual reason — CLOSED-WITH-EVIDENCE

- UI: the decline review dialog requires a reason — a "Reason for declining"
  textarea (`maxLength 500`); `canConfirm` is `Boolean(declineReason.trim())`
  for decline, and `confirmWorkflow` refuses an empty reason and sends
  `{ reason }` with the decline action
  (`SocialCommandCenter.tsx` ~:429-446, ~:1280-1307).
- Server: `src/app/(frontend)/api/admin/social/drafts/route.ts` decline
  branch (~:776-830) trims `body.reason`, returns 400 when a reviewed
  decline has no reason or one over 500 chars, and persists the **entered**
  reason as `provenance.declineReason` (sliced to 500) with `declinedAt`,
  moving the draft and its variants to `cancelled`. No hard-coded audit
  reason remains on this path; the only fallback string is
  `'No reason recorded.'`, reachable only on the legacy un-reviewed path
  where no reason was supplied at all.
- Proof: source-verified end to end (prompt → request body → validation →
  persisted `provenance.declineReason`). No pre-existing unit test names
  this field; the decline route's role/version guards are covered by
  `dist-05-social-api-routes.test.ts` (6 tests, passed). A dedicated
  decline-reason integration test does not exist in-tree — recorded as a
  residual test-coverage note, not a product gap: the behavior itself is
  present and traced.

---

## 2. V1-23 source-to-worker journeys — per-leg verdicts

V1-23's own status doc (`docs/v1/evidence/V1-23/SOURCE-STATUS.md`) lists three
connected sources and states the integrated journey unverified. Each leg was
traced source → event → worker/job (`audience-automation-resume` task /
automation executor) → delivered artifact (run record, tag/contact/task,
local-sink delivery) and proven with the existing suites below. All runs used
dedicated migrated databases (196/196 migrations each) and sandbox/local-sink
delivery only.

| Leg                                                                                                                                         | Source → worker → artifact                                                                                                                                                                                                                                                                                                                        | Suite(s)                                                                                                                                                                                                                                                     | Verdict                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| A. Subscriber confirms (`confirmed-subscription`)                                                                                           | Confirmation route → approved definition check → worker run, exactly once; same-site only                                                                                                                                                                                                                                                         | `v123-confirmation-automation` integration **1/1 PASS**; also exercised inside `aud-09d` journey leg and `rc319` test 1                                                                                                                                      | **PASS**                                                                                                                   |
| B. Visitor submits approved form (`form-action`, `formId`)                                                                                  | Form submission → create-contact + create-task through the worker task, exactly once; cross-site rejected; unsupported action fires nothing                                                                                                                                                                                                       | `aud-09d-automation-journey-closure` integration **3/3 PASS** (form leg + negatives + full journey); `rc319-campaign-journey` test 1 (signup form → confirm → automation) within **5/5 PASS**                                                                | **PASS**                                                                                                                   |
| C. First paid membership invoice (`commerce-event` / `membership-first-paid` + `planRevisionId`)                                            | Signed `invoice_paid` queues exactly one `audience-automation-resume` job keyed by the initial order; worker rechecks paid order, active subscription, confirmed subscriber, suppression, approval; activation-without-payment, wrong plan, unapproved, paused and other-site definitions produce no run; handler replay produces exactly one run | `rc313-membership-journey` integration **11/11 PASS** (the membership-automation assertions live in "settles the receipt and grants gated page + media access on signed payment events"); source-wiring unit suite `v1-23-automation-sources` **11/11 PASS** | **PASS**                                                                                                                   |
| D. End-to-end delivery artifact                                                                                                             | Subscribe → confirm → segment → campaign → **local-sink delivery**; post-snapshot unsubscribe receives nothing; social draft → schedule → dispatch → receipt, exactly one provider (sandbox) post                                                                                                                                                 | `aud-09d` journey leg (in the 3/3 above); `rc319` **5/5**; `rc316-social-journey` **6/6 PASS**                                                                                                                                                               | **PASS**                                                                                                                   |
| E. Sources V1-23 declares NOT connected (abandoned-cart, other purchase, re-engagement, published-content, release, anniversary, community) | No source, no suite by design                                                                                                                                                                                                                                                                                                                     | —                                                                                                                                                                                                                                                            | **NOT RUN — not applicable**: V1-23's status doc explicitly scopes these out of this slice; there is no journey to verify. |

No leg lacked a suite; no gap was verified, so nothing was built for V1-23.

---

## 3. Commands and counts (all run serially on the final tree)

| Command                                                                                                                                                                                            | Result                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `npm ci`                                                                                                                                                                                           | PASS — 877 packages                                                                                 |
| `npx vitest run tests/unit/ux09-communications-review.test.ts tests/unit/v1-23-automation-sources.test.ts tests/unit/rc1-08c-social-dispatch.test.ts tests/unit/dist-05-social-api-routes.test.ts` | **4 files, 29 tests — all passed** (ux09 4, v1-23 sources 11, rc1-08c dispatch 8, dist-05 routes 6) |
| `npm run db:migrate` on each dedicated DB (`ux208_v123_`, `ux208_aud09d_`, `ux208_social_`, `ux208_campaign_`, `ux208_rc313_` `*_release_acceptance`)                                              | PASS — 196/196 migrations applied, each DB                                                          |
| `node scripts/run-integration.mjs tests/integration/v123-confirmation-automation.integration.test.ts`                                                                                              | **1/1 passed**                                                                                      |
| `node scripts/run-integration.mjs tests/integration/aud-09d-automation-journey-closure.integration.test.ts`                                                                                        | **3/3 passed**                                                                                      |
| `node scripts/run-integration.mjs tests/integration/rc316-social-journey.integration.test.ts`                                                                                                      | **6/6 passed**                                                                                      |
| `node scripts/run-integration.mjs tests/integration/rc319-campaign-journey.integration.test.ts`                                                                                                    | **5/5 passed**                                                                                      |
| `node scripts/run-integration.mjs tests/integration/rc313-membership-journey.integration.test.ts`                                                                                                  | **11/11 passed**                                                                                    |
| `npm run format:check`                                                                                                                                                                             | PASS — "All matched files use Prettier code style!"                                                 |
| `NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck`                                                                                                                                         | PASS — route types generated, no errors                                                             |
| `npx vitest run tests/unit` (canonical scope)                                                                                                                                                      | **524 files, 4676 tests — all passed**                                                              |

Rig discipline: heavy suites were run one at a time after checking
`pgrep -af "vitest|playwright|next"`; no overlapped runs.

## 4. NOT RUN (with reasons)

- **Production build — NOT RUN (rig):** standing rig practice; the VM OOMs on
  production builds and CI arbitrates. Per lane instructions it was not
  attempted.
- **Browser journeys (Playwright) — NOT RUN (rig):** the standalone browser
  vehicle requires a production build (see above). Dialog rendering for
  UXF-007/009/025 is source-verified and unit-covered; no browser receipt is
  claimed.
- **Live provider delivery — NOT RUN (scope):** prohibited by the lane
  (sandbox/sink only, no live contacts, no duplicate sends). All delivery
  verdicts rest on local-sink/sandbox receipts, which is the evidence class
  UX-09 itself claimed.

## 5. Build / regression

None. Verify-first outcome: every in-scope behavior already exists in the
integrated code at the base SHA, so there was no verified-missing piece to
build and no fail-before/pass-after regression to add. The sole deliverable
is this evidence file, in one local commit on `v1-ux2-08-comms-verify`;
nothing was pushed and no PR was opened.
