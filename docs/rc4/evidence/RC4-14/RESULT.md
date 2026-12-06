# RC4-14 — Performance & Accessibility — RESULT

Pass: RC4-14. Base: fresh GitHub main `148b930` (Merge PR #192,
RC4-13). Branch: `rc4-14-performance-accessibility`. One local
commit; the owner's tap delivers.

Claims in this RESULT are matched to the proof named beside them.
Anything not proven is labeled NOT RUN, with the reason. Per the
staging brief's guardrails, this pass MEASURES and records: it does
not ratify V1-PERF-01's provisional budgets (PERF-00's job, on the
frozen candidate), defers no RC4 gate into 1.0, and infers no
human-participant result from automation.

## 0. Scope reconciled from the ledger (fresh main)

Exactly the three `primary_pass = RC4-14` rows:

- **#87 Accessibility infrastructure** — RC3 exit E1, status IN
  PROGRESS (RC4-03 harness evidence). Requirement: repair the actual
  browser suite; WCAG 2.2 AA scoped audit — keyboard / screen reader
  / zoom / contrast / touch / field errors.
- **#88 Performance optimization** — RC3 exit E1, status NOT RUN.
  Requirement: fresh-profile load+soak, slow-query baseline, mixed
  workload, caps and regression budgets.
- **#89 Development & maintainability** — RC3 exit E3, status IN
  PROGRESS. Requirement: retain E3 — re-prove lint/types/test/
  provenance, ratchet internal cycles, no new undocumented
  privileged calls (PASS-PLAN adds the A07 dependency-graph ratchet).

All three rows move to (or remain) **IN PROGRESS** with this RESULT
as evidence. Exit levels do not change inside a pass; E3 claims
belong to RC4-16. Carried gaps, recorded and NOT absorbed: #83/#84
(jobs/webhooks, RC4-02, still NOT RUN) are RC4-16 audit work; the
outside operator pilot is RC4-15's.

## 1. #87 — Accessibility: the scoped audit, executed

**Vehicle (named honestly).** Local browser evidence ran against a
dev server with gate-style database preparation (fresh migrations +
fixture seed on the dedicated browser database), the established
RC4-07 method — the production build is rig-blocked locally (§4),
and the production browser gate is CI's to arbitrate. Dev-mode
artifacts are named where they occur.

**The audit (tests/browser/uxi12-accessibility.spec.ts, axe-core
with the WCAG 2.x A/AA + 2.1/2.2 AA tag sets, on the real rendered
pages) — 10 surfaces: `/`, `/articles`, `/videos`, `/events`,
`/store`, `/donate`, `/cart`, `/login`, `/member-auth`, `/setup`.
Per-page raw reports: `evidence/RC4-14/uxi12/`.**

- **Axe: ZERO violations on all 10 pages** — no serious, no
  critical, none at any impact. This includes color-contrast,
  which only a real layout engine can judge (RC4-03's happy-dom
  component contracts had to leave it "incomplete"; here it is a
  real pass over the rendered pages).
- **Structure:** exactly one `<h1>` and a `<main>` landmark on
  every page; `<html lang>` present.
- **Zoom/reflow:** no horizontal scrolling at 640px or 320px CSS
  widths (200% / 400% zoom equivalents) on any page.
- **Touch targets:** no non-link control under the WCAG 2.2 AA
  24px minimum on any page. Finding recorded (not gated, per the
  spec's WCAG 2.5.8 reasoning): 4–5 inline text links per page
  under 24px height — the inline-link exemption class; named here
  for the UX program's backlog.
- **Keyboard:** the 25-stop tab walk found a visible focus
  indicator on **every product element on every page**. The single
  counted miss per page is `<nextjs-portal>` — the Next.js
  dev-overlay host element, which exists only under `next dev`
  and never in the production build the gate runs. Named as a
  dev-run artifact with the per-page tab-stop evidence in the
  uxi12 JSON; no product or spec change was made for it (masking
  a dev-only element in the spec would weaken the production
  gate for zero production benefit).
- **Field errors (public):** an invalid member-auth submission
  exposes the error completely — `aria-invalid="true"`,
  `aria-describedby` → "Enter a valid email address, like
  name@example.com.", the same text in a `role="alert"` node, and
  focus stays on the input (`evidence/RC4-14/uxi12/validation.json`).

**The browser-suite repair, proven by execution.** The ledger's
named residual — the RC3-03 Playwright spec "has never executed" —
is closed: `tests/browser/rc3-03-field-errors.spec.ts` (admin
editor field-level errors: custom HeadlineField, native field,
nested array subfield; alert + aria wiring + focus-to-field +
correction persists after reload) **ran and passed 3/3** in a solo
local run (3.4 min). A first, parallel-contended run failed two of
its tests on timing (a form stuck in its submitting state; an
attribute read racing its render) — per the playbook those were
treated as unproven, and the solo re-run is the verdict: the
field-error contract holds. This is the spec's first recorded
execution; whether the full 34-spec gate is green on the
production artifact is CI's arbitration on this PR.

**Screen-reader pass: NOT RUN.** A screen-reader pass requires a
human participant driving a real screen reader; none was
available, and per the V1-UX-01 honesty rule it is not inferred
from automation. The automated structural proxies a screen reader
depends on (landmarks, labels, live-region/alert wiring, focus
order and indication) are the axe + keyboard + field-error
results above, labeled as proxies, not as a screen-reader pass.
The human leg is named input to V1-UX-01.

**One product fix landed in this pass for #87**, from the static
half of the audit: the `headingLevel` finding RC4-03 recorded
for RC4-04 (whose RESULT never mentions it) was still open.
Seven components declared the `headingLevel` field but ignored
the prop — `publisher.newsletter-cta`, `publisher.donation`,
and `publisher.product-showcase` hardcoded `<h3>`;
`publisher.columns` hardcoded `<h2>`; and
`publisher.album-and-gallery`, `publisher.form`, and
`publisher.custom-embed` hardcoded `<h2>` through the shared
`compositionShell` — so an author who set a different level in
the builder silently got the default tag, breaking the heading
outline they asked for. RC4-03's own contract test codified the
defect (its `BESPOKE_H3`/`SHELL_H2` sets asserted the shipped
tags instead of the prop contract). The fix resolves the
declared prop through a shared `headingTag()` helper in the
same file, with the previously shipped tag as the default —
existing content, which uses defaults, renders identically;
only an explicitly set level now takes effect. The contract
test was updated in the same delivery: the codification sets
are gone, and the headingLevel-honouring test now covers every
heading-bearing component using a level that differs from its
default. Negative control executed: the updated test fails on
the pre-fix code in exactly the seven affected components
(7 failed / 147 passed) and passes 154/154 on the fixed tree.
The browser audit itself found no rendered defect on the
scoped surfaces; the pass's remaining #87 deliverable is the
executed audit + the executed field-error spec, with the two
named non-product findings (inline-link sizes; the dev-portal
artifact) recorded above.

## 2. #88 — Performance: fresh-profile baselines, measured

Full write-up: `docs/rc4/RC4-PERFORMANCE.md`; raw JSON in this
evidence directory. Method: `tests/rc4-14/bench.mjs` over HTTP
against a dedicated fresh-profile database (fresh migrations +
fixture seed only — 1 site, 1 published article, 1 member, 1 staff
user, 1 media asset, 0 orders), every window paired with
`pg_stat_statements` so each route reports **SQL calls AND rows
returned** (the owner's scorecard rule). Profiles: all-modules
(`RENEGADE_MODULES=all`) and the Lean floor (default set). Server
vehicle was `next dev` (production build rig-blocked, §4):
**latency figures are dev-profile and are not production numbers;
call/row counts are data-path facts.**

Headline results:

- **Schedule-health (RC2-H-06 bottleneck #1): ~123 SQL
  calls/request** all-modules, **~24/request** Lean — against
  **~1,235/request** at RC2-H-06. (The intermediate post-H-07
  anchor for this route was 85 statements/request on the
  H-07-era tree and module set; this pass's figure sits between
  the two anchors, consistent with module growth since H-07.)
  The N+1 is an order of magnitude smaller; a residual per-item
  `sites`/`member_site_roles` re-fetch fan-out (~19 each per
  request, all-modules) is recorded as the PERF lanes' first
  optimization candidate. Statement counts are the durable
  measure here; the bench's first hit per route is a partially
  warmed process hit, not a fresh-process cold start
  (cold-start instrumentation has been absent since H-06 and
  stays absent in this pass).
  **Not fixed here** — this pass measures; optimization against
  the baseline is the PERF program's chartered work, and a fix
  here would be an unbaselined behavior-sensitive refactor.
- **Public article is the heaviest public surface**: ~126 calls /
  ~123 rows per request (repeated author/site/category/
  publication selects). Public home ~36 calls / ~22 rows;
  `/articles` ~80/~60; content REST read ~40/~42; social queue
  list ~5/~4.
- **Slow-query baseline:** over 5 rounds of the full route mix,
  the highest mean execution time of any normalized query is
  **0.49 ms**; totals are dominated by call volume of small
  selects, not by any expensive plan. The cost profile at fresh
  volume is fan-out-driven. (`slow-query-baseline.txt`.)
- **Mixed-workload soak:** 120 s × 4 concurrent workers cycling
  all 9 routes — 137 requests, **0 errors**, 7,288 SQL calls /
  6,226 rows. Dev-server RSS 1,240–1,428 MB is a dev-mode figure
  and is **not** the production envelope.
- **Lean gating re-verified:** `/events`, `/store`, and the
  social-queue list return 404 under the floor module set
  (correct gating, matching RC2-H-06's observation); the
  not-found path itself costs 221 calls / 166 rows (events/store)
  — recorded, since a gated route should be cheap to refuse.

**NOT RUN for #88 (blocker: the production build, §4):**
production-profile latency (cold first-hit + warm percentiles
against the standalone server), the **memory-envelope re-proof**
under cgroup caps (the RC2-H-06 systemd-scope method needs the
standalone artifact), and bundle sizes. The RC2-H-06 envelope
numbers (Lean fits a hard 1 GB cap as a stress fixture; Standard
peaked 929 MB at 2 GB; practical floor the 2 GB class) remain the
latest measured envelope and are carried as **NOT RE-PROVEN** —
named inputs to RC4-16's freeze (full CI + Docker on the
candidate) and to PERF-00. Regression baselines recorded in
RC4-PERFORMANCE.md for PERF-00 to ratify or replace; nothing here
ratifies a budget.

## 3. #89 — Maintainability: re-proof + the two ratchets

Re-proof (lead re-run on the final tree; counts in §5): lint
PASS at gate strictness (`eslint . --max-warnings=0`; the config's
named off-list is part of the honest claim and unchanged),
typecheck PASS (`next typegen` + `tsc --noEmit`, root tsconfig,
`strict: true`; noted limitation carried from the audit:
`packages/` and `services/` sit outside the root program's
include), unit and integration suites PASS.

**Provenance re-proven.** `npm run generate:sbom` run twice on
this tree: **byte-identical** outputs, sha256
`fce7db5c18009715ed89bf49f32c0eefd185d15402230ce763852959a94dd77f`,
**1,015 components**, reconciling exactly with the lockfile
(packages − root − `link:` entries = 1,015 — the invariant
`tests/unit/rc403-sbom.test.ts` asserts, re-run green). RC4-03
recorded 1,014 components on its lockfile; the +1 is lockfile
drift across passes 04–13, not an SBOM change. Build provenance
(`build-provenance.json` carrying `sbomSha256` +
`artifactTreeSha256`) is produced by `scripts/build.mjs` inside
the build stage — exercised by CI's build, not locally (§4).
**Attestation/signing: NOT RUN** (needs workflow permissions the
connector cannot grant) — carried from RC4-03 to RC4-16,
explicitly not closed here.

**A07 dependency-graph ratchet — landed.**
`scripts/check-import-cycles.mjs` + `tests/unit/rc414-import-cycle-ratchet.test.ts`
extend the RC2-DEBT-12 graph machinery (unchanged, still green)
from collections+modules to **all of `src/` (1,509 files)**:
**9 accepted cycle clusters / 36 member files**, each with a
written justification in `docs/rc4/import-cycle-baseline.json`.
The test fails on any cycle beyond the baseline and on any stale
baseline entry (the ratchet only tightens; baseline regeneration
is a deliberate `--write-baseline` edit). **Negative control
executed by the lead:** a planted two-file cycle failed the test;
removing it returned green. The gate home is the unit stage —
deliberately no `verify-release.ts` or CI-workflow change.

**Privileged-call inventory — landed.**
`scripts/scan-privileged-calls.mjs` + `tests/unit/rc414-privileged-calls.test.ts`
baseline the four privileged classes in
`docs/rc4/privileged-call-baseline.json` — **582 file entries,
every one carrying a justification**: `overrideAccess: true`
353 files / 2,526 occurrences; `payload.db.` 49 / 138;
`process.env.` 99 / 250; admin route handlers 81 / 81. The test
fails on any new file in a class, any count above baseline, or
any entry lacking a justification; decreases pass and are
reported as ratchet-down candidates. **Negative control
executed:** a planted undocumented `overrideAccess: true` failed
the test; removal returned green. (Scan counts vs the audit's
grep counts: overrideAccess and adminRoute match exactly;
payloadDb 138 vs 137 and processEnv 250 vs 231 — the scan counts
multiline occurrences the line-grep missed; the scan is the
stricter instrument and its counts govern the baseline.)

**Hygiene, re-grepped on the final tree:** TODO/FIXME/HACK **0**;
`@ts-ignore`/`@ts-expect-error`/`@ts-nocheck` **0**;
`eslint-disable` 181 and `as any` 488 — unchanged classes, named
so the type-safety claim reads as "tsc strict passes," not
"no any-casts."

## 4. The rig limit, recorded (build / smoke / browser gate)

The production build was attempted **twice, solo**, on the
unmodified tree: both runs were OOM-killed at "Creating an
optimized production build …" (attempt 2 with
`NODE_OPTIONS=--max-old-space-size=2560`), the documented ~6 GB
cell ceiling that has bounded every RC4 pass's local build
(RC4-07→13; RC3-24 recorded the same). No VM replacement occurred
(uptime continuous). Therefore the production **build, boot
smoke, and browser gate are CI's to arbitrate on this PR**, and
every local number in this RESULT that depends on the production
artifact is labeled NOT RUN instead of estimated. Local
PostgreSQL ran at stock defaults throughout (verified via SHOW;
never raised).

## 5. Gauntlet (CI order, serial, lead-run on the final tree)

Baseline on the unmodified tree @148b930 first (all PASS: fresh
migrations, seed, upgrade migrations, format, lint, typecheck,
unit 408 files / 3,487 tests, integration 161 files passed /
5 skipped, 942 tests passed / 16 skipped, 0 failed) — the final
tree's numbers:

Final tree (baseline + this pass's changes, including the §1
`headingLevel` fix): fresh migrations PASS; seed PASS; upgrade
migrations PASS; format:check PASS (repo-wide, pinned Prettier);
lint PASS (`--max-warnings=0`); typecheck PASS; **unit 410
files / 3,502 tests, 0 failed** (baseline 408 / 3,487; the +2
files are the two #89 ratchet tests, the +15 tests are the
ratchets plus the extended headingLevel coverage); **integration
161 files passed / 5 skipped, 943 tests passed / 15 skipped,
0 failed** (baseline 942 passed / 16 skipped). Production build,
boot smoke, and the browser gate are CI's arbitration (§4).

One rig event during the final run, recorded for honesty: a VM
replacement killed the first final unit run ~1m42s in (partial
log, all tests passing to that point, no summary; integration
had not started). PostgreSQL was reinstalled and the role +
acceptance databases recreated at stock defaults (verified via
SHOW: max_locks_per_transaction 64, max_connections 100; both
env files confirmed in agreement on the role password before
the re-runs). Every stage above was then re-run solo on the
final tree; the numbers in this section are from those re-runs,
not from the interrupted attempt.

## 6. Files in this pass

- `src/modules/presentation/themes/components.tsx`,
  `tests/unit/rc403-a11y-component-contracts.test.ts` — the #87
  `headingLevel` fix (prop wired through seven components via a
  shared helper; the RC4-03 contract test's codification of the
  defect removed and its honouring test extended to every
  heading-bearing component).
- `tests/rc4-14/bench.mjs`, `tests/rc4-14/make-session.ts` — the
  measurement harness (calls + rows per window; both profiles).
- `scripts/check-import-cycles.mjs`, `scripts/scan-privileged-calls.mjs`,
  `docs/rc4/import-cycle-baseline.json`,
  `docs/rc4/privileged-call-baseline.json`,
  `tests/unit/rc414-import-cycle-ratchet.test.ts`,
  `tests/unit/rc414-privileged-calls.test.ts`, `package.json`
  (two `check:` script registrations) — the #89 ratchets.
- `docs/rc4/RC4-PERFORMANCE.md` — the measured baseline PERF-00
  consumes.
- `docs/rc4/evidence/RC4-14/` — this RESULT, `results.json`, the
  bench JSONs, the slow-query baseline, the uxi12 per-page
  reports.
- `docs/rc4/RC4-90-AREA-LEDGER.csv` / `.md` — rows 87–89 only;
  `npm run check:rc4-ledger` PASS.

## 7. Residual owner decisions

None new. Carried by name: PERF-00 budget ratification (on the
frozen candidate, with this baseline as input); the human
screen-reader/usability legs (V1-UX-01 — real participants or
NOT RUN); attestation/signing and the envelope re-proof
(RC4-16's freeze, which runs the full CI + Docker gauntlet);
#83/#84 closure (RC4-16 audit). No standing-enforcement change,
no license change, no new required service — measurement used
local tooling only (pg_stat_statements is a rig-side measurement
setting on a disposable acceptance database; the product never
depends on it).
