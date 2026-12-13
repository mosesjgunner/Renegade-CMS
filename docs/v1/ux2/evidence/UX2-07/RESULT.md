# UX2-07 — Fan, community, rooms and membership UX (V1-UX-02 Volume II closure)

**Verdict: PASS (verification lane).** The V1-20 integrated room journey,
unproven in its own receipt (`docs/v1/evidence/V1-20/RESULT.md`: BLOCKED —
"room reconnect, polls, durable readback and digests open"), is proven
against current integrated code by the repo's existing suites, consolidated
here without forking. UXF-013 is **verify-first CLOSED — behavior already
present** in integrated code; nothing was built. No product code changed in
this lane; the only commit content is this evidence file.

- **Branch:** `v1-ux2-07-room-journey`
- **Base SHA:** `195c715300c355e3acf16aae0c544cc0e84cdb25` (fresh `refs/gh/main`,
  Merge PR #314)
- **Resulting commit:** recorded in the lane report (single local commit
  containing only this file; never pushed).
- **Hard exclusion honored:** `src/modules/creator-studio/CreatorWorkspace.tsx`
  untouched (no product file touched at all).

## Method

Existing suites were run as-is via the repo integration runner
(`node scripts/run-integration.mjs`, serial, `--no-file-parallelism`) on
dedicated migrated databases (`ux207_<suite>_release_acceptance`, each
`npm run db:migrate` → **196/196 migrations applied**). One setup error was
hit and discarded: a shell expansion-order mistake pointed the first rc315b
attempt at an unrelated unmigrated database (PostgreSQL `42P01`,
relation-does-not-exist — a setup error, not a product result); the suite
was rerun solo on the correct migrated DB and passed.

## 1. V1-20 integrated room journey — per-leg verdicts

| #   | Leg                                                                                           | Verdict                                                                                        | Evidence (suite · counts)                                                                                                                                                                                                                                                                                                                                            |
| --- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Guest → member (join provisions standing)                                                     | PASS                                                                                           | `rc415-composite-community-offline` · "join: POST /api/community/join provisions the member's standing on site A" (suite 5/5)                                                                                                                                                                                                                                        |
| 2   | Join authorized room; group privacy / join modes / role ladder                                | PASS                                                                                           | `rc315b-groups-rooms` · 18/18 — open/request/invite join modes, private-hidden groups invisible to non-members, role ladder + last-owner protection                                                                                                                                                                                                                  |
| 3   | Post / attach in room                                                                         | PASS (post + recap/attachment-by-reference); browser-media attachment leg NOT RUN — see leg 12 | `rc315b` lounge post/cursor tests; `rc415` "post: POST /api/community/posts creates a reply that the route's GET returns"                                                                                                                                                                                                                                            |
| 4   | RECONNECT / interrupted-session recovery                                                      | PASS (service level)                                                                           | `rc315b` "converges a slow reader through 120 messages in exact order", "serves standing members… cursors monotonic", lossless idempotent cursor polling over Postgres; `rc415` offline conflict journey (register → server moves → submit conflicted → replay → keep-mine lands as draft) 5/5. Browser-level network-interruption reconnect: NOT RUN (rig — see §3) |
| 5   | POLLS                                                                                         | PASS                                                                                           | `rc405-community-overhaul` · "polls: author creates, members vote and change votes, close ends voting"; "feature switches bite: polls off blocks creation…" (suite in 42/42 cluster)                                                                                                                                                                                 |
| 6   | DURABLE READBACK (posted content survives reload/reconnect, reads back from durable state)    | PASS                                                                                           | `rc315b` cursor polling over Postgres is lossless/idempotent, from-join floor for late joiners, removed source renders tombstone never content; `rc415` HTTP post→GET readback                                                                                                                                                                                       |
| 7   | Notification → reply                                                                          | PASS                                                                                           | `rc315a-thread-notifications` + `notifications-canonical-read` (in 42/42 cluster); `comm-00` join/post/moderate HTTP journey                                                                                                                                                                                                                                         |
| 8   | DIGEST (local/sandbox leg only)                                                               | PASS                                                                                           | `comm-00-community-pass` · "daily digest preference creates zero immediate emails for 10 comments, then one digest at [the scheduled time]"; `comm-06c-digests-and-outbox` unit suite (in 4676-test unit gate). **External digest DELIVERY (real email) stays with its existing owner and is NOT claimed here**                                                      |
| 9   | Report → moderator action → correct participant visibility                                    | PASS                                                                                           | `rc415` "moderate: a second member's report opens the case and staff remove the post over HTTP"; `rc315b` "lets a room member report a room message and refuses non-members"; UXF-013 surface (§2)                                                                                                                                                                   |
| 10  | Paid/private access + revocation enforced; no forbidden leakage                               | PASS                                                                                           | `cre07-rooms` 6 passed · "rechecks paid and invitation access on issued tokens", site-scoped theaters/chat/media; `rc315b` removal/revocation bite on the very next read and write, group-scoped bans leave site standing untouched; `community-cross-site-boundaries` (42/42 cluster)                                                                               |
| 11  | Empty room, permission change mid-session, removed message, failed send with durable readback | PASS                                                                                           | Empty/from-join floor + recap tombstone legs in `rc315b`; permission change mid-session: `rc315b` "holds zero roster rows and follows membership changes immediately"; failed send/offline: `rc415` conflict-replay journey (no silent loss, no publish on replay)                                                                                                   |
| 12  | Browser-media attachment check inside CRE-07                                                  | NOT RUN (by design of the suite)                                                               | 1 of 7 CRE-07 tests is `it.skipIf(!process.env.CRE07_BROWSER_PORT)` — the same browser-dependent skip recorded in V1-20's own receipt; requires a live browser media fixture this rig does not provide                                                                                                                                                               |

Integration totals: **rc315b 18/18 · cre07-rooms 6 passed / 1 skipped
(env-gated browser-media) · rc415-composite 5/5 · comm cluster
(comm-00, community-cross-site-boundaries, notifications-canonical-read,
rc315a-thread-notifications, rc405-community-overhaul) 42/42 across 5
files.** All runs solo on dedicated migrated DBs.

## 2. UXF-013 (P2) — verify-first verdict: ALREADY IMPLEMENTED, closed with evidence

Backlog claim: moderation "Execute Decision" executes bans/removals with no
pre-execution consequence summary; target shown as raw ID + JSON dump.
Contradiction C3 (UX2-00 audit) noted UX-11's RESULT describes an explicit
action review. Verified against current integrated code — **the UX-11
behavior is present and load-bearing; the backlog description is stale. No
build was needed or done.**

Code evidence:

- `src/modules/community/moderation-review.ts` — `reviewActions` maps every
  action to a human label, a scope, and a plain-language `consequence`
  (e.g. `lock_thread` → "full discussion", `reinstate` → "all active
  sanctions", `ban_member`/`suspend_posting` scope `site_global`);
  `moderationEvidence()` projects bounded public evidence and withholds
  private/unclassified content (no raw snapshot JSON, no target/author IDs).
- `src/modules/admin/CommunityModerationCenter.tsx` — the decision form's
  submit handler (`openReview`) only stages a `Decision`; execution happens
  solely from the `CommunityActionReview` confirmation ("Confirm moderation
  decision" / "Apply decision"), which displays the action label, the site
  **by name** (`site.siteName`), scope in plain language ("Affected member
  on this site" / "Entire discussion" / "Reported item and its case"), the
  audit reason, and `reviewActions[decision.action].consequence` **before**
  confirming. The queue shows the target via `evidence.title` /
  `moderationTargetLabel(targetType)` with a bounded excerpt — never a raw
  ID or JSON dump. The POST body carries `reviewed: true`, so the server
  path requires the review step.
- Proof runs: unit `tests/unit/ux11-moderation-review.test.ts` (2 tests —
  consequence/scope alignment to the engine, evidence projection strips
  IDs and withholds private bodies) inside the full unit gate below;
  PostgreSQL reviewed-decision race coverage in
  `community-cross-site-boundaries.integration.test.ts` (42/42 cluster);
  the Chromium spec `tests/browser/v1-ux11-moderation-review.spec.ts`
  exists in-tree (browser run NOT RUN — §3).

## 3. Verification commands (final tree, run serially)

| Command                                                    | Result                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm ci`                                                   | PASS (exit 0)                                                                                                                                                                                                                                                                                                                                                           |
| `npm run db:migrate` ×4 dedicated DBs                      | PASS — 196/196 migrations each                                                                                                                                                                                                                                                                                                                                          |
| Integration suites (above)                                 | PASS — 18/18, 6+1skip/7, 5/5, 42/42                                                                                                                                                                                                                                                                                                                                     |
| `npx vitest run tests/unit`                                | PASS — **524 files, 4676 tests, all passed**                                                                                                                                                                                                                                                                                                                            |
| `NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck` | PASS (exit 0)                                                                                                                                                                                                                                                                                                                                                           |
| `npm run format:check`                                     | PASS — "All matched files use Prettier code style!"                                                                                                                                                                                                                                                                                                                     |
| Browser (Playwright room/moderation specs)                 | **NOT RUN (rig)** — the in-tree Playwright vehicle (`playwright.config.ts`) runs the production standalone server (`.next/standalone/server.js`); no dev-server vehicle exists in-tree for these specs, and the production build is not run on this rig (OOM history; CI arbitrates). The UX-11 spec's server-side counterpart is covered by the integration race above |
| Production build                                           | **NOT RUN (rig)** — OOM history on this VM; CI arbitrates                                                                                                                                                                                                                                                                                                               |

## 4. Residual / not claimed

- Browser-level room reconnect under a representative network interruption
  (UX-11/14/15 overlay expectation) remains proven only at service/cursor
  level (leg 4); the browser leg is NOT RUN for the rig reason above, not
  waived.
- External digest email delivery remains with its existing owner; only the
  local/sandbox digest leg is proven here (leg 8).
- V1-20's other BLOCKED dependencies (V1-02/V1-04/V1-05/V1-27 scoped
  acceptance) are outside this lane and unchanged by this evidence.
