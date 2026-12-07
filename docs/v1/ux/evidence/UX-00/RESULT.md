# V1-UX-00 — RESULT

## Tomorrow's session (Tue Dec 8 — your first sit-down with the finished product)

You are going to stand up your own site on the exact code that shipped
as RC4. Here is what you will hit, in order, honestly:

1. **Setup (`/setup`) is good.** Five short steps with a progress
   indicator: your owner account, the site's name and address, a
   starter look, features, then your passkey. The words are plain. It
   checks your browser can do passkeys before it starts.
2. **One warning may appear that you can ignore.** On steps 4–5 a
   message can pop up saying the setup "was changed in another tab" —
   even if you have no other tab open. It's a bug we found and logged
   (UXF-033); it does **not** stop setup. Keep going; your site still
   gets created. We're tracking the cause.
3. **Recovery codes: save them.** At the end you're shown a set of
   one-time recovery codes. That's your way back in if a passkey is
   ever lost. The screen makes you confirm you've saved them before it
   lets you continue — copy or download them somewhere safe.
4. **Guided setup (`/guided-setup`) may sit on "Loading your sites…"**
   for a bit the first time. It's loading, not broken. (It now at least
   shows its heading while it loads — fixed in this pass.)
5. **Your first post is already there.** A starter draft called "Your
   first draft" waits in Posts. Open it, type — **it saves by itself**
   as you go (that claim was checked; it's real).
6. **Publishing has no Publish button — this is the one to remember.**
   When the post is ready, look at the right-hand side of the editor
   for **Status**, change it from "draft" to **"published"**, and save.
   That's what puts it on your public site. Nothing else is required.
   Until you do that, the post's public address correctly says "not
   found" — drafts are private, and we verified that.
7. **Your public homepage** starts with a "Make this space yours"
   prompt and your article list — it's a starting point, not a finished
   design.

**Fixed before you sit down** (all in this delivery): every page now
has a proper browser title (13 public pages and all the operator pages
had none); a pile of too-light grey text was darkened to readable
contrast; the account "Deactivate" button no longer fires on one click
(it asks first now); deleting media now tells you it's permanent
before you confirm; removing a passkey names which passkey; the email
scheduler no longer claims times are UTC when they're your local time.

**Still open, on purpose:** refunds have no screen yet — the machinery
exists but you'd have to call the API by hand (that's the one P1; it's
first in line for the commerce UX lane, UX-10). The setup "another tab"
message above. And publishing deserving a real Publish button is filed
for UX-07 — tomorrow, Status → "published" is the move.

---

## What UX-00 was

The entry lane of V1-UX-01 (the adopted 1.0 whole-product UX &
accessibility program): inventory the whole experience surface,
baseline it with real measurements, rank the findings, define the
critical tasks, and propose the usability goals for ratification. Per
the owner's Dec 7 directive ("fix what can be fixed soundly inside
this delivery"), UX-00 also **landed the fixes that were coherent and
verifiable** instead of only filing them; every finding below carries
its disposition in `../UX-BACKLOG.md`.

Base: fresh GitHub main `2c8783f` (RC4-16 merge; RC4 complete, 17/17).
Vehicle for all live measurement: local dev server (`next dev`) +
Playwright/Chromium against the gate-prepared browser database — the
RC4-07/RC4-14 pattern; local production builds OOM on this rig, CI is
the build arbiter. Exact environment, fixtures, and raw outputs are in
`raw/measurements/` and the harness specs
(`tests/browser/v1-ux00-baseline.spec.ts`, `v1-ux00-first-run.spec.ts`,
`v1-ux00-fixes.spec.ts`).

## Inventory

- **155 surfaces** enumerated (`../UX-SURFACE-INVENTORY.csv`): 93/93
  `page.tsx` routes individually, 18 Payload admin custom views, 21
  non-route interactive surfaces, 13 operator CLI flows, editors,
  modals, runbooks. For each: roles, RC4 areas, module dependencies,
  disabled behavior, owning UX lane.
- **90/90 RC4 areas mapped** (`../UX-LEDGER.csv` + `.md`, checker:
  `scripts/check-v1-ux-ledger.mjs` — passing). 81 areas have at least
  one surface; 9 are backend-only (#21, #22, #25, #36, #55, #56, #61,
  #68, #75). UX-00 verdicts: BASELINED 10 · BASELINED-WITH-FINDINGS 16 ·
  STATIC-ONLY 55 · NOT-MEASURED 9.
- Dominant disabled pattern: module-gated surfaces **404 via
  `notFound()`** — the surface vanishes with no disabled notice. AI
  surfaces appear usable but are inert until a provider is configured.
  Both recorded as inventory facts for UX-01/UX-12.
- **28 journeys** across 8 roles (`../UX-JOURNEY-MATRIX.csv`),
  first-time vs recurring, high-risk operations flagged (R3/R4).

## Accessibility baseline (automated)

54 surface-states measured with axe-core (WCAG A/AA + 2.1/2.2 AA
tags), structure, reflow at 320/640, and a 15-stop keyboard sample —
34 public + 20 owner states (`../UX-ACCESSIBILITY-MATRIX.csv`):

- **19/54 states had zero violations**, including all 10 RC4-14 pages
  re-verified clean — RC4-14's result holds.
- Violations concentrated in four classes: missing document titles
  (25 states), muted-text contrast (stone-500 on the paper background
  measures 4.42:1), unlabeled form controls (critical; email composer
  10 nodes, social 7), and 320px reflow on desktop-first admin views.
- **After the UX-00 fixes** (fixes spec 20/20 + owner re-run,
  `raw/after-fixes/auth-summary.json`): every re-measured public page
  is clean on the fixed rules; owner states of /social-studio and
  /messages are fully clean; composer labels 10 → 0; social
  select-names 4 → 0; calendar contrast 27 → 5 nodes. Residuals are
  itemized in the backlog (UXF-027/029/030 residuals, UXF-034, UXF-035).

**Named automation-blind gaps (NOT passes):** axe `incomplete` items —
text over images/gradients — occurred on /social-studio and several
admin views and cannot be judged by automation; **dark-mode contrast
has never been measured anywhere** (all UX-00 runs are light mode);
full keyboard journeys and screen-reader behavior are not established
by a 15-stop tab sample.

## First-run evaluation

The full pump-out walk (install → setup → enrollment/recovery →
guided setup → starter draft → publish → public view) was executed as
a new owner; journal + 26 screenshots in `raw/measurements/firstrun/`
and `first-run-journal.json`. The path completes. Findings UXF-032
(no Publish button — publish is the Status select), UXF-033 (false
cross-tab conflict warning in setup), UXF-036 (consent banner over
the owner's first screen) are filed with workarounds in the backlog's
first-run section, which is also summarized in "Tomorrow's session"
above. Editor autosave copy ("it saves as you go") was verified
against `DraftAutosave` — a MATCH.

## Findings

36 findings (`../UX-BACKLOG.md`): **P0: 0 · P1: 1 · P2: 17 · P3: 18.**
13 fixed inside UX-00 (in whole or in their measured part).

- **The P1 — UXF-001:** refunds have a complete, proven server
  contract (preview, dual approval, idempotency, unknown state) but
  **no operator UI**; refunding today means hand-calling the API.
  Filed to UX-10/HARD-06 with full evidence. Not built here: a new
  financial-action surface gets its own lane's characterization and
  tests rather than a rushed addition to a baseline delivery.
- **No UX-P0.** Worker B's static sweep and the live walk agree: no
  path exists where a user can today destroy data, expose private
  content, or duplicate a financial action with no guard at all.
- Capability-label sweep: 17 claims — MATCH 3 · HONEST-LABELED 7 ·
  OVERSTATED 5 · UNVERIFIABLE 2. The overstatements (federation
  "OPT-IN LIVE", three WCAG conformance claims, the enterprise-identity
  link destination, the self-contradictory test-send sentence) are
  corrected in this delivery where they were copy/docs (UXF-003, 004,
  014, 021); the media-editor "Timeline" labeling (UXF-005) is filed
  to UX-08 because the surface's future is an open owner decision
  (Video Studio D1–D14) — proposed honest interim copy: name the panel
  what it is, e.g. "Edit plan (EDL) — edits render on the server",
  owner's call.

## Critical tasks & proposed goals

24 representative critical tasks (CT-01…CT-24) and the plan §7
usability gates restated against the baseline are in
`../UX-CRITICAL-TASKS-AND-GOALS.md`, every goal marked **PROPOSAL —
owner ratification required**. Human-cohort rows are NOT MEASURED.

## NOT RUN (and why)

- **Human usability testing — NOT RUN.** No participants exist. This
  is the program's largest evidence gap: nothing in UX-00 infers human
  task success from automation. Unblock: the UX-16 protocol (5–8
  participants per primary creator cohort per round, distinct operator
  and assistive-technology coverage) — recruitment is an owner-side
  action.
- **Screen-reader pass — NOT RUN** (carried from RC4-14). Unblock:
  UX-14/UX-16 with AT-equipped participants or a dedicated manual pass.
- **Dark-mode contrast — NOT MEASURED** (no vehicle run in dark mode).
- **Production-build measurement — NOT RUN locally** (OOM on this
  rig); CI arbitrates the build on the delivery PR.
- **Integration suite — NOT RUN in this lane** (no server-behavior
  changes; unit suite + typecheck + browser harnesses carry the
  regression weight). Local verification that did run: unit 3,518/3,518
  pass; typecheck clean; eslint clean on all touched files; repo-wide
  prettier check (see commit notes); UX ledger checker passes.

## Rig notes (for the next lane)

- A corrupted Turbopack persistent cache made exactly one endpoint
  (/social-studio) return 500 with a "task is missing" panic while all
  other routes compiled; the page code was valid. A full `rm -rf .next`
  cured it. If one endpoint 500s this way, wipe `.next` before
  suspecting code.
- Playwright wipes `test-results/` at startup — harness outputs live
  under `docs/v1/ux/evidence/UX-00/raw/measurements/` by design.
- Two VM replacements hit during UX-00 (Postgres + `/tmp` wiped); the
  second also killed a verification run mid-flight. Recovery: platform
  package replay → `pg_ctlcluster 16 main start` → role/DB recreate →
  `npm run db:migrate`.

## Handoff to UX-01+

- UX-01: terminology glossary + two-shells nav (UXF-016/017/018, 026
  done), migration gated-state title (UXF-027 residual).
- UX-02: setup draft conflict root cause (UXF-033), consent banner on
  operator pages (UXF-036).
- UX-03: deactivation pattern now exists to reuse (UXF-002 fixed);
  signed-out gating consistency.
- UX-05: save-state kit adoption + muted-text token decision +
  admin-center palette residuals (UXF-011, UXF-029 residual).
- UX-07: a real Publish action (UXF-032).
- UX-08: media-editor labeling (UXF-005, owner's naming call).
- UX-09: delivery-mode confirmation, dispatch feedback honesty,
  decline-reason prompt, social review summary, 1 residual label node
  (UXF-007, 008, 009, 025, 030 residual).
- UX-10: **refund operator UI (UXF-001, the P1).**
- UX-11: moderation consequence summary (UXF-013).
- UX-12: revoke modal title, GraphQL playground labeling (UXF-023,
  024).
- UX-13: migration confirms with site + counts (UXF-012).
- UX-14: admin-shell reflow (UXF-034), vendor target-size (UXF-035),
  dark-mode contrast vehicle, screen-reader pass.
- UX-16: human testing protocol — the only vehicle that can convert
  the proposed goals from NOT MEASURED to measured.
