# SITE-03 CX-03 — Launch Control Center: RESULT

**Branch:** `v1-site-03-cx03-launch-center`
**Base:** fresh GitHub main `79d586612dae7e0d9825ef7412bcacba6f70ade3` (merge of PR #294)
**Delivery:** ONE parked local commit. No push, no PR (owner's tap).

## What was built

A Site Health / launch control center in the site admin — one
customer-facing surface (`/admin/launch-control`, Payload admin view
`launchControl`, registered only when the quality module is enabled,
the rendered-quality gate) that joins the existing engines into a
single launch preflight and verdict. New code:

- `src/modules/site-health/contracts.ts` — report/finding types and
  the pure launch gate (`computeLaunchState`).
- `src/modules/site-health/service.ts` — `runLaunchPreflight`,
  `buildLaunchReport`, `acknowledgeLaunchFinding`.
- `src/modules/admin/LaunchControlCenter.tsx` — the admin view
  (RenderedQualityCenter pattern + admin primitives).
- API routes (staff-gated: `payload.auth` role check +
  `checkOperatorSiteAccess`/`resolveRedirectSite`; 503 when the
  quality module is disabled, the discovery-audit precedent):
  - `GET /api/admin/site-health` — the report.
  - `POST /api/admin/site-health/run` — run the preflight.
  - `POST /api/admin/site-health/issues/[id]/acknowledge` —
    acknowledge an advisory with a recorded reason.
- `src/payload.config.ts` — view registration only (+7 lines).

## Engines joined (no new check engines, no second findings store)

- **Quality findings store** (`quality-scans/issues/waivers`):
  preflight findings persist via `persistQualityFindings` under a
  scan with `targetType: 'site'`, `summary.type: 'launch_preflight'`;
  acknowledgement delegates to `ignoreQualityIssue`/`waiveQualityIssue`,
  which refuse `publication_blocking` by contract. The gate counts
  blocking findings in open/uncertain/**ignored** as still blocking —
  an ignore recorded elsewhere cannot silently clear the launch gate;
  blockers clear only by repair + re-scan resolution.
- **DISC-05 rendered-output audit**: its persisted findings
  (`targetType: 'rendered_audit'`) surface in the same report with
  source labelling; post-launch mode shows the latest rendered-audit
  scan time. The audit itself is unchanged and still runs through its
  own bounded, SSRF-guarded route.
- **Publishing state**: `page-layouts` status/revision/
  publishedRevision + `readPublishedPresentation` — pending-changes
  list (never-published, edited-since-publish) is derived, never a
  second publish mechanism; the surface reads current state only.
- **Canonical forms**: `loadPublicForm` + `validateIntakeActions`
  (form-runtime) — a form referenced by a published layout that has
  no intake action, or cannot load publicly, is a launch blocker
  with a reason-specific message.
- **Starter provenance**: `contentMatchesInstallChecksum` (content)
  and `starterBaselineBlocks` + `blocksMatch` (layouts) — published
  pages still carrying pristine starter sample content are blockers.
- **Site settings** (`resolveSiteSettings`): public origin, launch
  switch, indexing mode, sitemap size — computed live at report time,
  never persisted as findings.
- **Operations HTTPS diagnosis** (`diagnoseHttps`, node DNS/TLS
  probes, `expectedAddresses: []`): reports not-configured /
  attention / handoff / observed-ok states. It never claims a domain
  is verified — without operator-supplied expected addresses the
  install cannot honestly verify one.

## Genuinely new rules (the preflight's own)

- `launch-placeholder-content` (blocking) — pristine starter content
  or layout still live.
- `launch-form-intake-missing` (blocking) — live form, no intake
  action configured.
- `launch-form-not-live` (blocking) — live form reference that
  `loadPublicForm` cannot serve, with the mirrored reason.
- `launch-staging-exposure` (blocking tripwire) — anonymous
  `payload.find` with `overrideAccess: false` over draft layouts; any
  draft that comes back blocks the launch. (First integration run
  caught this probe missing the explicit `overrideAccess: false` —
  local API defaults to override — fixed and re-proven.)
- `launch-homepage-missing` (warning) — pages published, none at `/`.

Every finding carries severity, affected route (in the remediation
location), a plain-language explanation, and a repair link to the
owning surface. Heuristic checks say so (the report labels derived
checks and the domain leg's limits in plain language).

## Post-launch mode (CX-06 fold-in)

The same surface when ≥1 page is published: open blockers as the
alert list, held form submissions count, latest rendered-audit scan,
failed indexing events, and a restore-drill link to
`/admin/operations` labelled as operator tooling. No email alerting
is claimed — none exists for these events.

## Gauntlet (all on the final tree unless noted)

- Base gauntlet (pre-build, untouched base): SITE PX-01..09 unit
  suites + long-form-quality + DISC-05 suites — 13 files / 266 tests
  PASS.
- New unit suite `tests/unit/site03-cx03-launch-center.test.ts`:
  7/7 PASS (gate arithmetic incl. ignored-blocker-still-blocks;
  in-memory preflight/report/acknowledge: seeded blockers detected,
  blockers refuse ignore AND waive, advisory acknowledge-with-reason
  persists, fixes resolve blockers on re-run, staging-exposure
  tripwire, pristine starter layout + missing homepage).
- New integration suite
  `tests/integration/site03-cx03-launch-center.integration.test.ts`
  on dedicated `cx03_release_acceptance` DB: 3/3 PASS — seeded
  blockers (a) DISC-05 broken page persisted through
  `persistRenderedAuditLifecycle`, (b) pristine starter content,
  (c) published form with no intake action, flagged with route +
  repair link; state refuses "ready"; blocker acknowledge refused
  and stays open; advisory acknowledged with reason; (d) draft
  layout asserted not publicly reachable twice (no tripwire finding
  - direct anonymous read returns 0); repairs clear exactly the
    preflight blockers on re-run while the audit blocker still gates.
- Full unit suite: 511 files / 4,387 tests PASS.
- `format:check` (pinned Prettier 3.6.2, repo-wide): PASS.
- Lint (repo-wide, `--max-warnings=0`): PASS.
- Typecheck (`NODE_OPTIONS=--max-old-space-size=4096`): zero errors.
- `check:privileged-calls`: PASS. Baseline 622 → 627 keys (+5, zero
  drops, zero count changes): 3 new `adminRoute` entries (the three
  site-health routes), 1 `overrideAccess` for the acknowledge route,
  1 `overrideAccess` (count 5) for the site-health service — each
  with a file-specific justification. Main's one pre-existing
  ratchet-down candidate (campaign route `processEnv`) was preserved
  untouched, not dropped.

## NOT RUN — labelled honestly

- **Production build: NOT RUN locally** (rig OOM history; CI is the
  build arbiter).
- **Browser journeys: NOT RUN** — no harness covers the new admin
  view; the view follows the proven RenderedQualityCenter pattern
  and its data path is integration-proven, but no browser proof is
  claimed.

## Filed forward

- Browser journey for the launch center (join the filed-forward
  PX-era builder browser-journey item from CX-00).
- Hosted domain/TLS verification stays a handoff state until the
  provisioning plane exists (CX-05's block); the surface is ready to
  show a real verification the day an operator-supplied address list
  exists.
