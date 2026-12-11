# SITE-02 PX-09 — Result: forms and overlays

**Base:** fresh GitHub main `56033706ba0334e8e091974519da2c63934f6c4c`
(merge of PR #292), fetched and verified by this lane before the
worktree was cut.
**Branch:** `v1-site-02-px09-forms-overlays`
**Worktree:** `~/workspace/v1-site-02-px09-tree`
**Commit:** ONE parked local commit (composition + PX-09 layer) — see
the lane report for the SHA. No push, no PR.
**Progress log:** `~/workspace/rc3-wave3-logs/progress-site02-px09.md`
**Design:** `DESIGN.md` in this folder.

## Composition verification

Main already contained the PX-01..05 chain (merged PR #283). The
PX-06 layer was composed from parked commit `8b33898` as its 18-file
delta against the composed PX-05 commit `17a8795`: for every one of
the 18 files, main's blob was verified identical to the chain blob
(or absent on both sides) before checkout, so the composition is
byte-identical by construction; samples were additionally
cmp-verified. The PX-01..06 fixture suites ran green on the composed
tree before any PX-09 build (PX-01 18/18; PX-02..06 142 tests across
5 files) and again on the final tree (below).

## What was built (with proofs — PX-09 suite, 21 fixtures)

- **The embedded form journey** (`EmbeddedForm.tsx` island wrapping
  the canonical `publisher.form` block's unchanged server markup):
  JSON submit to the form's real endpoint with one idempotency key
  per answer set (minted on first submit, reused for retries of the
  same answers, rotated when answers change — fixture-proven),
  in-flight re-entry blocked and the submit control disabled
  (double-submit fixture: one fetch for two submits), success
  language only on a confirmed `received: true`, 422 field errors as
  a focusable summary with `aria-invalid` and focus moved to the
  first errored control (answers preserved), 429 and network
  failures answered honestly. Mirrors the dedicated form page's
  `PublicForm` semantics exactly.
- **The real lead journey, end to end** (integration suite,
  `px09_release_acceptance`, fresh migrations 195/195): a lead form
  with create-contact + create-task actions is published;
  `loadPublicForm` resolves it for its own site and returns null for
  a foreign site; one submission lands, a same-key replay returns
  the same submission (exactly one `form-submissions` row), a
  malformed email is refused with errors, a honeypot submission is
  rejected; `runFormActions` then lands the lead where the owner
  sees it — a `contacts` row at status `lead` and an open
  `form-intake` workflow task — with the submission's `actionState`
  journal all `completed` and its status advanced to `triaged`.
- **`publisher.announcement-bar`** — the announcement region's
  dedicated block, added to the slot allowlist in both bundled
  themes (fixture walks every template). Server-rendered message +
  CTA; the `AnnouncementBar` island adds session dismissal keyed by
  a content hash (dismissal persists per session, an edited message
  returns, focus is released to the body on dismiss — all
  fixture-proven); a configuration state renders when no message is
  written.
- **`publisher.popup`** — slot content inside a native `<dialog>`
  (closed = hidden by the UA stylesheet), `data-overlay-close`
  button, `modal`/`slide-in` presentations. Through the PX-06
  runtime (fixtures): click-open applies the overlay class, opens
  the dialog, moves focus inside; Escape closes and returns focus
  to the opener; the close button closes.
- **Frequency caps in the PX-06 runtime** — the popup emits
  `data-frequency`/`data-frequency-key`; automatic triggers (load,
  viewport-enter, scroll-progress) are capped per session (default)
  or once-ever (localStorage), a dismissed popup never auto-reopens,
  visitor-initiated opens are never capped, `always` emits no cap —
  all fixture-proven. Storage failures fail open by design.
- **No secret exposure** — the island's request body carries exactly
  `{values, honeypot, idempotencyKey}` (honeypot split out of
  values); a fixture poisons the hydrated definition with planted
  `apiKey`/`webhookSecret` values and proves neither the strings nor
  the key names reach the rendered markup; the island logs nothing.
- **starter.css PX-09 section** — bar, dialog (+ `::backdrop`,
  slide-in), and form-state styles; the slide-in keyframes exist
  only under `prefers-reduced-motion: no-preference`; the dialog's
  `display` is never overridden (fixture-pinned, since overriding
  it would unhide closed dialogs).
- **Registry growth exactly +2** (80 → 82); the PX-05 and PX-06
  count pins were updated in-lane per the registration rule.

## Gauntlet

- PX-01..06 fixtures on the composed tree before building: green
  (160 tests). On the final tree, PX-01..06 + PX-09: **181/181**.
- PX-09 unit suite: **21/21**. PX-09 integration suite: **1/1**
  (above; PostgreSQL rebuilt on this replaced VM via
  `18b-pg-install.sh`, dedicated `px09_release_acceptance` DB).
- Full unit suite: **4,290 passed / 2 failed of 4,292** — the 2
  failures were the RC4-03 contract tests for `publisher.popup`
  (heading contract), which ran before this lane's mid-run fix
  (the popup title is now the block's one heading, honouring
  `headingLevel`); re-run on the final tree: RC4-03 + PX-09 +
  S2-06 suites **269/269 green**.
- Typecheck (`NODE_OPTIONS=--max-old-space-size=4096`): **zero
  errors**. Lint (ESLint `--max-warnings=0`) on all touched files:
  **clean**. Repo-wide `format:check` (pinned Prettier 3.6.2) on
  the final tree: **clean** (the only two flagged files were this
  packet's new test files; formatted and re-verified).
- Privileged-call baseline: scanner **PASS**; the baseline file is
  untouched by this lane and the PX-09 layer adds no privileged
  calls (no `overrideAccess`, no `payload.db`, no `process.env`, no
  admin routes). One pre-existing ratchet-down candidate on main
  (an admin audience route's `processEnv` count below baseline) is
  reported by the scanner and is not this packet's change.
- **Production build: NOT RUN locally** (rig OOM; CI is the build
  arbiter, per the standing rule).
- **Browser journeys: NOT RUN** (no browser harness in this lane).
  The lead journey is proven at integration level and the island
  behaviors at happy-dom fixture level; nothing here claims a
  browser proof.

## Filed forward

- **Exit-intent** — not built: the frozen R1 trigger vocabulary has
  no exit-intent trigger; it arrives only through a recorded
  contract revision adding the trigger to the vocabulary, compiler,
  and runtime together.
- **PX-10 seam** — form outcomes already flow through the endpoint's
  `recordBrowserOutcome` `form_submit` telemetry; overlay open/close
  events are not recorded today. PX-10 consumes conversion events
  from those seams; no event stream was faked here.
- **Builder save-to-publish browser test for popups** — the popup's
  canvas limitation (dialog closed in the editor; edit via outline)
  is the PX-06 precedent; a Chromium component-harness proof remains
  filed with the SITE program's browser-test backlog.
- **Animated counters + sticky reveal** (PX-06's still-open P0
  effects) are untouched by this packet and remain filed where
  PX-06 left them.
