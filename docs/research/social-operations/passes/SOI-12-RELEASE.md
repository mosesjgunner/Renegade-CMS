# SOI-12 — Integrated productization, performance, hardening and release

**Date:** 2026-12-25 · **Base:** `ceda3964` (GitHub main at build start;
re-fetched before building — main had not moved) · **Branch:**
`soi-12-release` · **Gates:** charter §12 A39–A44.

**Verdict: CONDITIONAL GO** — see the release report
(`../SOI-12-RELEASE-REPORT.md`) for the verdict basis, the gate
table and the feature inventory. The conditions are four honest
gaps (A43 live smoke blocked on owner accounts; production build
is CI's; perf measured on the build VM, not the reference rig;
four locally failing integration files attributed below as
environmental/pre-existing). No code defect found by this pass is
left open.

## Audit first (what already existed)

The Social Command Center (`/admin/social`) already mounted, on
one page, panels for publishing/calendar, the unified inbox,
listening/streams, analytics, advocacy, inbound/network
reference and the assisted workbench. SOI-12 therefore extended
that page instead of building a second workspace:

- a workspace navigation strip in charter §10 order (Overview,
  Composer, Calendar, Inbox, Streams, Analytics, Advocacy, Ads
  shown as held text — SOI-11 is OFF — Settings),
- an Overview landing section at the top,
- section anchors on the existing panels.

What was genuinely missing, and is what this pass built: a
release-settings record, an onboarding wizard, an in-product
capability matrix, a workspace overview, an operations kill
switch, and the release evidence pack (this file, the release
report, the perf report, the owner runbook, the incident
playbook, and the capability-matrix refresh).

## What was built

1. **`social-release-settings` collection** (one row per site):
   demo-mode flag, operations-paused flag + timestamp,
   onboarding completion timestamp, inbound poll interval
   (default 5 min), inbound envelope retention days (default
   30), default listening alert daily cap (default 5).
   Deliberately **no tier/plan field** — see the open owner
   decision in the release report. Registered in the payload
   domain and the module registry (collection count 282 → 283;
   Lean profile unchanged at 86/1/30).
2. **Migration `20261225_120000_soi12_release`** — additive only,
   chained after the previous tail
   `20261224_150000_extension_runtime_connections`; creates the
   table, its FKs, the unique site index, and the
   `payload_locked_documents_rels` column. Chain is now 226
   migrations. No baseline-era collection gained a column, so
   the upgrade-harness sentinel rule was not triggered (the
   upgrade gate still ran — below).
3. **Release service** (`src/modules/social/release.ts`):
   scope-asserted settings read/upsert, onboarding completion,
   the eight-step onboarding model (connect, capabilities,
   scopes, cost, privacy, diagnostics, app-review, disconnect —
   plain words, settled rules stated), the capability-matrix
   builder (derived from the same reference data this repo's
   matrix document uses; every row's live-tested date is null —
   nothing is claimed live-verified), the workspace overview
   (counts only, never message bodies), and the kill switch.
4. **Three genuine wirings, no dead settings:**
   - new listening streams inherit the site's default alert
     daily cap when the caller set none (an explicit cap is
     never overwritten);
   - the inbound retention sweep additionally deletes a site's
     envelopes past its configured retention days (it can only
     shorten; the stamped per-envelope expiry stays the
     ceiling);
   - a successful inbound poll schedules the next run from the
     site's configured poll interval (default behavior
     byte-identical — 5 minutes — when no settings row exists).
5. **Kill switch:** engaging pauses the site's publishing scope
   through the existing queue pause and stamps the settings
   row; releasing clears the flag only — held queue items stay
   paused until a human resumes them (asserted by test).
6. **Route + panel:** `GET/POST /api/admin/social/release`
   behind the same operator-grant gate as the other social
   admin routes (settings, complete-onboarding,
   kill-switch-engage, kill-switch-release — no send action, no
   tier action, no Ads action), and `SocialReleasePanel` in the
   Command Center: overview counts, DEMO and OPERATIONS PAUSED
   banners, the wizard, the matrix table, the settings form.
7. **Tests:** unit suite for the release service (defaults,
   clamps, patch validation, no-tier-field guard, wizard
   coverage, matrix honesty) and a 9-test integration suite on
   the migrations-built DB: defaults without a row; persistence
   - onboarding stamp; foreign-scope refusal; alert-cap
     stamping; poll interval honored (15 vs default 5); retention
     shortening and never-extending (SQL-backdated envelopes);
     kill-switch hold + release-leaves-held; per-site demo-honest
     overview counts; canonical publishing history preserved
     across the release settings lifecycle.
8. **Perf probe** (`src/scripts/soi12-perf-probe.ts`) — see the
   perf report (`../SOI-12-PERF-REPORT.md`).
9. **Privileged-call baseline:** surgical, hand-justified
   entries only (release service overrideAccess 8; release
   route adminRoute 1; the inbound.ts count change for the
   retention wiring; the perf probe's three surfaces). The
   baseline file was never regenerated wholesale.

## Verification (local gauntlet, CI order)

Run against the migrations-built `soi12_release_acceptance`
database. All stages run; suites strictly one at a time.

| Stage                                                   | Result                                                                                                                                       |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh migrations (226-chain)                            | PASS                                                                                                                                         |
| Seed                                                    | PASS                                                                                                                                         |
| Upgrade migrations (baseline → current, zero data loss) | PASS                                                                                                                                         |
| Format (repo-wide, as CI)                               | PASS                                                                                                                                         |
| Lint                                                    | PASS (exit 0)                                                                                                                                |
| Typecheck (4096 MB heap)                                | PASS                                                                                                                                         |
| Regression ratchets                                     | PASS (self-consistency, privileged calls, import cycles, boundaries, RC4 ledger; presentation-bundles SKIP — no local build tree, CI's gate) |
| Unit                                                    | **5,367 / 5,367 passed, 592 files**                                                                                                          |
| Integration — SOI-12 suite                              | **9 / 9 passed**                                                                                                                             |
| Integration — neighbours (SOI-02/06/07/10)              | **48 / 48 passed**                                                                                                                           |
| Integration — full suite                                | 1,281 passed, 2 failed, 47 skipped of 1,330 (242 files) — four failing files, all attributed below                                           |

### The four failing integration files — attribution

1. `upgrade-migration.integration.test.ts` — **environmental,
   proven.** CI's verify-release deliberately deletes
   `UPGRADE_MIGRATION_DATABASE_URL` for the integration stage;
   the local env file kept it, which arms a code path CI never
   runs there. Re-run solo with the variable unset (CI's exact
   posture): passes.
2. `video-project-store.integration.test.ts` —
   **environmental.** This VM's distro `ffprobe` reports
   `avg_frame_rate '144/5'` where the test expects `'30/1'`; CI
   installs the repo's pinned bundled ffmpeg
   (`scripts/install-bundled-ffmpeg.mjs`) which this VM lacks.
   No video code is touched by this pass. Fails solo identically.
3. `rc322-federation-demo` + `rc415-identity-chain` —
   **pre-existing cross-suite state on a shared seeded DB, not
   this pass.** In the full run, an earlier suite claims the
   `localhost` canonical origin in the SiteSettings global, and
   these suites' own site setup then collides with it. Proof:
   both suites pass solo on **unmodified main** against a fresh
   seeded database (17/17), and pass on **this tree** against a
   fresh seeded database alongside the SOI-12 suite (26/26).
   This pass touches no site-settings, identity or federation
   code.

### Upgrade / rollback / backup proofs (A42)

- Fresh and upgrade migration gates green (above); the SOI-12
  integration suite asserts canonical publishing history is
  untouched by the release-settings lifecycle.
- **Rollback:** on a scratch database, the SOI-12 migration's
  `down()` dropped only `social_release_settings` and its rel
  column (SOI-10's table untouched); `up()` restored it. (A
  batch `migrate:down` also works mechanically and stops, by
  design, at the pre-existing guarded loyalty migration whose
  `down()` refuses without reconciliation — that guard is
  main's, not this pass's.)
- **Backup/restore:** `pg_dump` of the acceptance database
  restored into an empty database with zero errors; source and
  restored counts identical (228 migration rows, 4 sites, 2
  social accounts, 2 queue items, 1 conversation). The full
  product rehearsal (restored app answering its readiness
  endpoint) needs a production build and runs where builds run.
- **Module disable:** with the social module off, none of its
  collections/tasks register — the registry golden's Lean
  profile (86/1/30) is unchanged and green in the unit suite.

### Performance (A41)

Measured with the delivered probe on the build VM (host view:
4 vCPU AMD EPYC 9D25, 7.8 GiB; the cell is throttled to ~1.5
shared CPUs / ~6 GiB; PostgreSQL on the same box) — **not** the
charter's 4 GB / 2 vCPU reference rig. Workload: 10 accounts,
500 conversations, 10,000 interaction items, 50,000 listening
observations; 3 warm-ups + 30 measured calls per surface.

| Surface                        | p50     | p95                                                          |
| ------------------------------ | ------- | ------------------------------------------------------------ |
| Inbox list (page 50)           | 235 ms  | **271.5 ms** (provisional target ≤ 500 ms — met on this rig) |
| Inbox read (one thread)        | 8.6 ms  | 27.5 ms                                                      |
| Workspace overview             | 33.6 ms | 40.8 ms                                                      |
| Streams observations (page 50) | 26.2 ms | 32.2 ms                                                      |

Full methodology and limits: `../SOI-12-PERF-REPORT.md`.

## Honest gaps

- **Production build NOT run locally** (OOM on this VM, per the
  standing rule). GitHub CI is the arbiter for the build and for
  the browser journeys; neither is claimed here.
- **A43 live provider smoke: BLOCKED.** It needs one
  owner-approved account per priority network; no such accounts
  or credentials exist in this environment. Recorded blocked in
  the release report and the capability matrix; nothing is
  faked, and no surface is called live-verified anywhere in this
  delivery.
- **Perf on the reference rig: unproven.** Numbers above are
  this VM's, named as such.
- **Browser/accessibility journeys:** covered by the repo's
  existing harness patterns and CI, not re-run locally in this
  pass.
- **Build incident, disclosed:** the VM was replaced mid-pass
  (uptime reset; `/tmp` and the PostgreSQL install were lost).
  All worktree source survived; the environment was rebuilt from
  the repo's own install script and every gauntlet stage was
  re-run on the final tree afterward — the results above are
  post-recovery.
- **Tier limits:** untouched by design. The software remains
  ungated exactly as shipped; the enforcement question is
  recorded as an open owner decision in the release report.

## Files

New: the release-settings collection + migration, the release
service, the release route, the release panel, the perf probe,
unit + integration tests, the release report, perf report,
owner runbook, incident playbook, and this pass file. Modified:
Social collections index, payload domain, module registry,
migrations index, generated types, the Command Center (nav +
anchors), listening/inbound/inbound-poll wirings, the
registration golden + two registry/domain tests, the
privileged-call baseline (surgical), and the capability matrix
(SOI-12 refresh appended).
