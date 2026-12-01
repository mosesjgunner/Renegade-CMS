# RC4-03 — Delivery/CI/UX spine — RESULT

Pass: RC4-03 (Wave 1, third spine). Base: fresh GitHub main
`4b49713` (PR #161 merge, RC4-02). Branch:
`rc4-03-delivery-spine`. One PR, owner's merge tap.

Claims in this RESULT are matched to the proof named beside them.
Anything not proven is labeled NOT RUN, with the reason.

## 1. The red CI is diagnosed and fixed (mission 1)

**Diagnosis (from the owner's screenshot of the Actions log, run on
main after PR #161 merged).** Failing step: "Run canonical
clean-clone release verification" (`npm run verify:release`).
Failing sub-stage: `verify:release [upgrade migration acceptance]`
(`npm run test:migrations:upgrade`). Error: "Upgrade rehearsal state
rc3 (migrate) failed (1)" — `src/scripts/verify-upgrade-migration.ts`,
`verifyUpgradeRehearsalState` — over a pg error: **"out of shared
memory", SQLSTATE 53200, hint "You might need to increase
max_locks_per_transaction"** (lock.c, LockAcquireExtended).

**Reproduction (local, before any fix).** This rig's PostgreSQL was
rebuilt at **stock defaults** (max_locks_per_transaction=64,
max_connections=100 — verified via SHOW; CI's postgres:17.6-alpine
service runs the same defaults). `npm run test:migrations:upgrade`
on the unmodified tree failed in ~45 seconds with the identical
signature: the baseline leg passed, then the rc3 child died at
verify-upgrade-migration.ts:679 — the migrate phase's opening
`DROP SCHEMA IF EXISTS public CASCADE` — with pg 53200.

**Root cause (measured).** The baseline leg leaves the full product
schema in the shared upgrade database. That schema is **2,498
relations (378 tables, 2,089 indexes, 30 sequences, 1 view) plus
1,244 types** (counted on the migrated database). A single
DROP SCHEMA CASCADE statement must lock essentially all of it at
once, exceeding the default lock table (64 × 100 = 6,400 entries).
Local runs passed only because this rig's PostgreSQL had been
hand-raised to max_locks_per_transaction=512 (51,200 entries) during
rig rebuilds. Payload's `migrate()` runs each migration in its own
transaction and was never the problem — the fresh stage and the
baseline leg both pass at defaults.

**Fix (script-side; no workflow change, no raised server setting).**
New shared helper `src/scripts/reset-public-schema.ts`: drops
tables in chunks of 50 (each chunk is one statement, so its lock
demand is bounded by the chunk plus CASCADE dependents), then runs
the original DROP SCHEMA CASCADE over the small residue (types,
functions, standalone sequences, views) and recreates the schema.
All three gate reset sites use it: verify-fresh-migration.ts (1),
verify-upgrade-migration.ts (2 — baseline leg and rehearsal migrate
phase).

**Proof at stock defaults (PostgreSQL 16.15, 64/100):**

- Upgrade stage, full: **PASS** — baseline leg + rc3 state +
  rc4-01 state, zero data loss, idempotent re-runs (exit 0).
- Fresh stage: **PASS twice consecutively** — the second run resets
  the full schema the first run built (the latent local re-run case
  the old one-shot DROP would also have failed).
- The same stages pass again inside the full ordered gauntlet (§7).
- CI proof: the PR's `verify` board — see §7.

**Product finding for RC4-13 (recorded, not fixed here).** The
pattern is not gate-only thinking: any operator-side step that
drops or resets a full Renegade schema in one statement on a
stock-configured PostgreSQL can hit the same 53200 wall — e.g. a
self-hoster on default PostgreSQL restoring or re-provisioning an
rc3-state install whose runbook includes a full-schema drop. The
batched-reset helper in this pass is the reusable pattern; the
installer/operations documentation should either state a
max_locks_per_transaction requirement where a one-shot drop is
truly needed, or adopt the batched pattern. The legacy RC1 harness
scripts under `tests/rc1-*/run-local.mjs` contain the same one-shot
DROP SCHEMA pattern; they are historical evidence harnesses outside
the canonical gate and were NOT changed by this pass.

**Exec bit.** `scripts/rc402-backup-restore-proof.sh`: the PR #161
snapshot push dropped its executable bit (remote 100644 vs local
100755, same blob). This pass restores the bit in git and adds a
header note documenting the mode-independent invocation
(`bash scripts/rc402-backup-restore-proof.sh`), so the proof never
depends on the bit surviving transport. The remote mode after this
pass's push is verified and recorded in §7.

## 2. Deterministic clean-clone gate (mission 2)

The canonical gate (`npm run verify:release` →
scripts/verify-clean-clone.mjs → `npm ci` → verify-release.ts) now
runs the same stages locally and in CI with every input pinned:

- Dependencies: `npm ci` from the committed lockfile (unchanged).
- Database: **stock-configured PostgreSQL is sufficient and is now
  the verified configuration** — no raised settings anywhere
  (§1). The requirement is recorded in
  `src/scripts/verification-contract.ts`.
- Audio engine: checksum-pinned per binary (§6); CI installs it
  with the same installer customers get (unchanged flow).
- Browser: the browser stage (§3) self-prepares its database,
  browser binary, and fixtures from the gate environment — no
  workflow-file change was needed, so local and CI run byte-identical
  stage code.
- Node: CI pins Node 24 (setup-node); the lockfile pins everything
  under it.

Residual environment delta, stated plainly: CI's PostgreSQL is
17.6-alpine; this rig runs PostgreSQL 16.15. The lock semantics the
gate depends on are identical, and the gate's stages pass on both
(CI history + §7). The gate does not otherwise depend on the server
version.

## 3. Browser journeys in the canonical gate — closes A06 (mission 3)

- New stage script `src/scripts/verify-browser.ts`, wired into
  verify-release.ts as the **browser journeys** stage after the
  smoke stage (`test:browser:gate`). It:
  1. Creates the dedicated browser acceptance database
     (`renegade_browser_release_acceptance`, derived from the gate's
     DATABASE_URL) if missing — gate credentials own the acceptance
     databases in both environments.
  2. Prepares it with the gate's own machinery as child processes:
     fresh migration acceptance (reset + migrate + schema
     assertions), then the fixture seed.
  3. Ensures the pinned Playwright Chromium: a headless **launch
     probe** is the readiness check (Playwright's headless mode uses
     a separate headless-shell binary, so probing an executable path
     would certify the wrong file); on failure it installs, probes
     again, and attempts the system-dependency install exactly once.
  4. Runs the existing suite unchanged (`npm run test:browser`,
     29 spec files under tests/browser).
- `playwright.config.ts` now tolerates a missing `.env` (a clean
  clone has none; the gate injects the environment directly).
  Previously the config threw on the missing file before any spec
  could load — one of the reasons the suite could not be gated.

**Proof.**

- Database preparation: **PASS locally** — the stage's exact child
  processes against a freshly created browser database at stock
  defaults: 180 migrations applied, fixture seed completed.
- Chromium install/launch on this rig: **NOT RUN** — the Playwright
  CDN transfer stalls through this rig's network proxy (measured:
  0 bytes in 45 s on a direct curl of the Chrome-for-Testing zip;
  Playwright's own downloader died on a TLS stall timeout). This is
  a rig network limitation, not a stage defect; GitHub runners fetch
  the same CDN routinely. The stage's install/probe logic is
  code-reviewed; its first full exercise is the PR's CI run.
- The Playwright suite run itself: **NOT RUN locally** (needs the
  production standalone build — §7 build note — and the browser
  above). CI is the arbiter; the board state is recorded in §7 and
  the PR body. Any spec-level failures the first gated run exposes
  will be fixed forward on this PR or named here in a round note —
  they are not pre-judged.

## 4. Immutable artifacts, SBOM, scans, attestations (mission 4)

- **SBOM.** New `scripts/generate-sbom.mjs` (no new dependencies):
  deterministic CycloneDX 1.5 from package-lock.json — 1,014
  components (1,015 `packages` entries minus the root; zero `link:`
  entries), purl-encoded (scoped names as `pkg:npm/%40…`),
  integrity hashes converted to hex, dev-only packages scoped
  `optional`, sorted by purl, no timestamps or serials. Two runs are
  byte-identical (sha256
  `b39bf1bdcbeb10c76cea8847676bace10c8e020b99ad0fd46ca78e37f6782831`).
  Unit proof: `tests/unit/rc403-sbom.test.ts` (real lockfile +
  synthetic fixture) — 2/2, re-run by the coordinator.
- **Build provenance.** `scripts/build.mjs` now generates the SBOM
  before the Next build, records `sbomSha256` in
  build-provenance.json, copies `sbom.cdx.json` into the standalone
  artifact, and — after pruning — writes `artifact-manifest.json`
  into the standalone tree: a per-file SHA-256 manifest (paths
  sorted, the two manifest files themselves excluded) plus
  `treeSha256`, which is also recorded as `artifactTreeSha256` in
  the standalone copy of build-provenance.json. A built artifact is
  therefore content-verifiable end to end: source SHA + lockfile
  hash + SBOM hash + per-file tree hash. Generated root artifacts
  (sbom.cdx.json, release-audit.json) are gitignored alongside
  build-provenance.json, so a build does not dirty the tree or skew
  the clean-tree flag.
  Local exercise of the artifact-manifest path: **NOT RUN** — the
  local production build OOMs on this rig (§7); the code is
  line-reviewed and `node --check`-clean, and its first full
  exercise is the CI build stage on this PR.
- **Scans.** New `scripts/generate-audit-report.mjs`, wired as a
  **never-gating informational stage** at the end of
  verify-release.ts: it writes release-audit.json from `npm audit`
  and always exits 0 (advisory counts change as new advisories
  publish; gating on them would make the gate non-deterministic —
  the report is the evidence). It explicitly detects an audit that
  returned no report (error JSON without metadata) and writes
  `{status: "NOT RUN", reason}` instead of zero-filled counts —
  a bug the first version of the script had and its author caught.
  On this rig `npm audit` is refused by the registry proxy
  (403 policy_denied), so the local report is NOT RUN with that
  reason recorded; the successful-parse path is exercised wherever
  the audit endpoint is reachable (CI).
- **Attestations/signing: NOT RUN, not claimed.** Cryptographic
  build attestation (e.g. GitHub's attest-build-provenance) requires
  workflow permissions (`attestations: write`, `id-token: write`)
  and a workflow step — a `.github/workflows` change the connector
  cannot push. The content-addressed provenance above is what the
  current machinery honestly supports; a workflow attestation step
  is an owner web-UI upload item if he wants it, and RC4-16's
  freeze (whose scope includes "SBOM/signature") is where it
  belongs.

## 5. Accessibility component contracts (mission 5)

New `tests/unit/rc403-a11y-component-contracts.test.ts` — **147
tests, all passing** (coordinator re-run). Component-level contracts
only; the WCAG-scoped site audit remains RC4-14.

- Coverage: **all 53** components in the shipped presentation
  registry (`starterComponents`, src/modules/presentation/themes/
  components.tsx) plus `PublicNavigationBar` and `PublicLayout` —
  55 renders. A coverage test fails if a future registry component
  is neither covered nor explicitly excluded; the exclusions table
  is empty — nothing had to be excluded. Commerce blocks are
  contract-checked in their server-rendered initial state (their
  post-fetch markup needs a live catalog API — integration
  territory, named in the test).
- Method: renderToStaticMarkup into happy-dom; explicit contracts
  (heading level + non-empty text, img alt, link href + discernible
  text, button discernible text, named nav landmarks, labelled form
  controls, no positive tabindex, no duplicate ids), plus axe-core
  with the WCAG 2 A/AA tag set over every fragment.
- Result: **zero contract violations and zero axe violations**; no
  component source was changed. Caveat recorded in the test header:
  happy-dom has no layout engine, so layout-dependent axe rules
  (color-contrast, link-in-text-block) report as "incomplete",
  never as violations — only `violations` are asserted.
- **Finding for RC4-04 (recorded, not fixed here):**
  `publisher.newsletter-cta`, `publisher.donation`, and
  `publisher.product-showcase` declare the shared `headingLevel`
  field but their bespoke renders ignore it and hardcode `<h3>`;
  `publisher.columns` hardcodes `<h2>`. The contracts encode the
  shipped levels. Wiring the prop through changes rendered heading
  structure on live pages — a publishing-family behavior change
  (RC4-04 owns these components), not an attribute-level fix, so it
  is filed here rather than silently changed or silently hidden.

## 6. FFmpeg A05 remainder — closes A05 (mission 6)

`scripts/install-bundled-ffmpeg.mjs` hardened end to end; the
owner's mirror and the archive checksum contract are unchanged
(linux-x64 still downloads the `ffmpeg-bundle-7.0.2` release asset,
SHA-256 `abda8d77…cf67`, 41,888,096 bytes — re-verified against the
live mirror in this pass).

- **Per-binary verification.** `scripts/ffmpeg-bundle.json` now
  pins the SHA-256 of each extracted binary per platform; both are
  verified after extraction, before activation. Pins were computed
  from the real pinned bundles in this pass: linux-x64 ffmpeg
  `e7e7fb30…eb99`, ffprobe `4f231a19…450d` (from the owner's
  mirror, archive hash re-verified); linux-arm64 ffmpeg
  `6bb182d0…fb8ce`, ffprobe `d17ae9b4…7a2e8` (archive re-verified
  against its existing pin `f4149bb2…` at the upstream URL). A
  per-binary mismatch is a hard failure
  (FFMPEG_BUNDLE_BINARY_MISMATCH) — re-downloading cannot fix a
  manifest/archive disagreement.
- **Bounded streaming downloads.** The archive is streamed to disk
  with an incremental SHA-256 and byte count — never buffered whole
  in memory (the previous implementation held the full archive in
  an ArrayBuffer). A byte count that disagrees with the declared
  Content-Length is still a failed download, and a body cut short
  in transit surfaces as a stream failure: both stay retryable
  download failures under the existing 3-attempt bound.
- **Explicit timeouts.** Each download attempt is bounded by
  AbortSignal.timeout (default 300,000 ms;
  FFMPEG_BUNDLE_DOWNLOAD_TIMEOUT_MS overrides). A stalled server
  can no longer hang an install forever.
- **Atomic activation.** Verified binaries are staged beside the
  targets and renamed into place (rename within a directory is
  atomic): an interrupted install leaves the old binary or the new
  one, never a torn file. Behavior checks (ffmpeg version + required
  filters, ffprobe version) now run on the extracted binaries
  BEFORE activation, so a bad build installs nothing (the previous
  flow copied first, verified after, and deleted on failure).
- **Version-string fast path hardened.** The already-installed
  check no longer trusts the version string alone: when per-binary
  pins are known, both installed binaries are re-hashed against
  their pins (and both must report the pinned version) before the
  download is skipped. Sol's A05 "version-string fast path" point
  is closed by the hash, not by the string.
- **Proof.** Unit suite `tests/unit/ffmpeg-bundle-install.test.ts`:
  **10/10** — the 7 pre-existing cases (install/skip, checksum
  fail-closed, flaky checksum/HTTP/truncated/wrong-size retries,
  3-strikes) plus 3 new: per-binary pins verified + fail-closed on
  a disagreeing binary; fast path re-hash (a tampered installed
  ffprobe that still reports the pinned version is detected and
  reinstalled); a stalled download times out (3 attempts, bounded
  time, nothing installed). Real-bundle end-to-end: the hardened
  installer installed the owner's actual mirror bundle into a
  scratch dir (archive + per-binary hashes verified, both binaries
  report 7.0.2-static), and a second run took the hash-verified
  fast path. (On this rig the install needs TMPDIR on a disk-backed
  path — /tmp is a 512 MB tmpfs — a rig constraint, unchanged from
  the previous installer's behavior.)

## 7. Verification

Local gauntlet in CI order on the final tree, against the
stock-configured PostgreSQL of §1 (fresh migrations and the seed
ran against the release acceptance database; the upgrade stage
against the upgrade acceptance database):

- Fresh migrations — PASS (180 migrations).
- Fixture seed — PASS.
- Upgrade migrations — PASS (baseline + rc3 + rc4-01 legs).
- Format (`prettier --check .`, repo-wide, pinned prettier) — PASS
  (final tree; two files from this pass needed a prettier pass
  during the run and were re-checked clean).
- Lint (`eslint . --max-warnings=0`) — PASS.
- Typecheck — PASS.
- Unit — **380 files / 3,221 passed** (RC4-02: 378 / 3,069; the
  growth is exactly this pass's suites: +147 a11y, +3 ffmpeg,
  +2 SBOM).
- Integration — **136 files passed / 5 skipped; 785 tests passed /
  15 skipped, exit 0** (RC4-02: 786 passed / 14 skipped — the same
  800 total; the one-test delta is a single environment-gated test
  moving from passed to its designed skip on this twice-rebuilt rig
  — the live-media suites skip by their own `skipIf` when their
  service preconditions (control port / icecast) are absent; zero
  failures in both runs). The first integration attempt in this
  pass was killed mid-run by a VM replacement and is invalid; the
  numbers here are the solo re-run to completion after rig
  recovery, preceded by fresh + seed re-runs on the rebuilt cluster
  (both PASS) to restore the exact pre-integration state.
- Production build + smoke — NOT RUN locally: three build attempts
  on this rig died in the optimization phase (canonical Turbopack
  twice, silently — the documented OOM pattern on this ~8 GB box,
  also seen in RC4-01; a webpack trial is not viable — the codebase
  is Turbopack-targeted and webpack fails on `node:` scheme handling
  in this graph, which is a builder mismatch, not a product
  defect). CI is the build arbiter, as in RC4-01/02.
- Browser journeys — preparation proven (§3); suite run NOT RUN
  locally (build + browser download, §3). CI-arbitrated.
- `npm run check:rc4-ledger` — PASS with §8's moves.

CI board (PR, `verify` job): **FAILURE** on both PR #162 heads
(runs 46440108398 @ `e255c5c`, 46440226362 @ `e0511ef`) and on
main's merge commit (run 46440289015); the `accept` job was
SUCCESS. Steps 1–7 succeeded in every run (including the hardened
FFmpeg installer step, ~3s); step 8 (`verify:release`) failed
after 21m52s / 21m57s / 24m06s respectively. The owner merged
PR #162 before the board finished (merge commit `bc256ee`,
14:33:28Z), so this line was still a placeholder at merge time;
it is filled here by the round-2 fix-forward delivery (§10),
which names the failing stage from the owner's log screenshot —
the browser journeys stage (§3), at Playwright collection — and
records its fix. Every §1–§6 claim above stands as written; the
§1 lock fix held in CI (the gate now runs ~22 minutes past the
stage that used to die at ~93 seconds).

Trees: local `5c7120124eeebd246e0b4e8f2cc59de500b93c91` · remote
after snapshot push `cab0355959e7432246cf9939a350cd51cbb1f03e` ·
expected merged tree `cab0355959e7432246cf9939a350cd51cbb1f03e`
(merge-tree run against the REMOTE branch ref + fresh main, exit
0). The remote tree differs from the local tree in exactly one
entry: the proof script's mode (below); every file's content is
byte-identical, including the ledger CSV's CRLF line endings.
Proof script remote mode: **100644** — the connector's snapshot
push dropped the exec bit again (the local commit carries 100755,
same blob). This is the second consecutive pass (PR #161, this
PR) where push-files demonstrably cannot carry the bit, so it is
recorded here plainly rather than silently accepted: the bit
cannot be delivered through the connector. The proof does not
depend on it — §1's header note makes the invocation
mode-independent (`bash scripts/rc402-backup-restore-proof.sh`),
and no gate stage executes the script by path.

Rig incidents, both recovered with no work lost: a VM replacement
killed the first local build attempt's successor runs (PostgreSQL
reinstalled, cluster/role/databases recreated at stock defaults);
a second VM replacement killed the integration stage mid-run — that
run is invalid and was re-run solo to completion after recovery
(the stages before it had completed on the final tree and stand).

## 8. PASS-PLAN coverage — stated plainly

This delivery covers RC4-03's chartered scope: the CI diagnosis +
fix (§1), the deterministic clean-clone gate (§2), browser journeys
in the canonical gate (§3, closes A06), SBOM/scans + artifact
provenance (§4 — attestations named NOT RUN with their blocker),
accessibility component contracts (§5), and the FFmpeg A05
remainder (§6, closes A05).

Not in this delivery, named so they are not lost: cryptographic
attestation (workflow-permission-bound, §4); the headingLevel
wiring fix (RC4-04, §5); the stock-PostgreSQL operator finding
(RC4-13, §1); the WCAG-scoped site audit (RC4-14, §5); the legacy
RC1 harness DROP SCHEMA sites (§1).

## 9. Ledger movement

Per the RC4-00 gate discipline (levels are the pinned RC3 exit
record and do not change; progress is expressed via status +
evidence):

- **#87 Accessibility infrastructure → IN PROGRESS**, evidence
  this RESULT: the area's E3 requirement begins "repair actual
  browser suite" — the suite is now in the canonical gate (§3) and
  component-level contracts are proven (§5); the WCAG 2.2 AA scoped
  audit remains RC4-14.
- **#89 Development & maintainability → IN PROGRESS**, evidence
  this RESULT: the deterministic gate, the diagnosed-and-fixed CI
  failure, and build provenance/SBOM (§§1–2, §4) are this area's
  RC4-03 dependency evidence; its E3 re-proof by replay completes
  at RC4-14/RC4-16 per the ledger's requirement text.
- **Not moved, deliberately: #76/#77/#82** (installation,
  provisioning, updates) — the FFmpeg installer hardening (§6) is
  supporting evidence for the install machinery, but those areas'
  deciding journeys belong to RC4-13 and were not run here.
- No other rows moved. `npm run check:rc4-ledger` passes (MD and
  CSV edited consistently; CSV line endings preserved).

## 10. Round 2 — the browser-stage failure, named and fixed

Fix-forward delivery on top of main `bc256ee` (PR #162 merge),
branch `rc4-03-board-fix`. One PR; the owner's merge tap closes
RC4-03's definition of done (a green `verify` board).

**The failure, named from evidence.** The owner's screenshot of
run 46440289015 (main, step 8, log lines 8244–8309) shows the
failing stage is the one §3 added: `verify:release [browser
journeys]` (`npm run test:browser:gate` → `verify-browser.ts` →
`npm run test:browser` → `playwright test`). Playwright died at
collection, before any journey ran: **"Cannot find module
'…/node_modules/next/link' imported from
…/src/modules/presentation/themes/components.tsx — Did you mean
to import next/link.js?"** at `eval (<anonymous>:1:1)`, exit 1.
Everything upstream in the gate passed in that run (24m06s).

**Import chain (verified statically and by single-spec
reproduction).** 23 of the 29 spec files (and `global-setup.ts`)
import `@payload-config` and `@/modules/*` services in the
Playwright process to seed and arrange data through Payload's
local API; the journeys themselves run over HTTP against the
standalone server. `@payload-config` is `src/payload.config.ts`,
whose domain registrations pull in the collections and globals —
including `src/collections/PageLayouts.ts` and
`src/globals/SiteSettings.ts`, which import
`src/modules/presentation/registry.tsx`, which imports
`./themes/components`, whose first import is
`import Link from 'next/link'`.

**Root cause.** The repo root is `"type": "module"`, so
Playwright loads the `.ts` specs through Node's native ESM
loader, whose strict subpath resolution does not perform the
extension guessing that Next's bundler (and Vitest) apply:
`next/link` names the file `node_modules/next/link.js` without an
exports-map entry to bridge it, so resolution fails. The app
graph is ESM throughout (`src/payload.config.ts` itself uses
`import.meta.url`), so running the specs as CommonJS is not an
option — that experiment was tried and fails on `import.meta`
instead. The defect is the test runner's resolution layer, not
the app source and not any individual spec.

**Fix (test/config layer only; 2 files).**

- `package.json` — the `test:browser` script now sets
  `NODE_OPTIONS=--import=tsx` (via the existing cross-env). tsx
  is a pinned runtime dependency (4.20.5) already used by every
  gate script; its ESM loader resolves extensionless package
  subpaths the way the rest of the repo's tooling does. The
  Playwright process tree (runner, workers, global setup) gets
  the loader; collection and execution see the app graph exactly
  as Vitest and the gate scripts do.
- `playwright.config.ts` — the webServer environment no longer
  inherits `NODE_OPTIONS`. The standalone server is the
  production artifact and must start pristine: tsx is not part
  of the standalone tree, and the inherited flag kills a bare
  `node` process at startup with ERR_MODULE_NOT_FOUND (verified
  locally from a directory where tsx does not resolve). The
  loader is for the test process, never for the artifact under
  test.

No spec was deleted, skipped, or downgraded; the stage still
gates. No app source was changed (`components.tsx`'s
`next/link` import is canonical and builds under Next).

**Local proof (this tree).**

- Reproduction before the fix: `playwright test --list` failed
  with the identical error and `at eval` frame, exit 1.
- After the fix, through the exact gate entry point
  (`npm run test:browser -- --list`, gate environment):
  **exit 0 — 73 tests in 29 files collected**, zero module
  errors. Collection is the phase that failed in CI.
- Format (`prettier --check .`, repo-wide): PASS. Lint
  (`eslint . --max-warnings=0`): PASS. Typecheck: PASS. (Two
  type errors in the config change were caught by the typecheck
  and fixed before this line was written; the numbers above are
  the final tree.)
- The full suite run is **NOT RUN locally**, for the two rig
  reasons already on record in §3/§7: the production standalone
  build OOMs on this rig, and the Playwright Chromium download
  stalls through the rig's network proxy. CI is the arbiter of
  the run itself; the board state is recorded below when it
  finishes. A VM replacement interrupted the first local lint
  attempt; the lint result above is the solo re-run after
  recovery, and the interrupted run is invalid and disregarded.

**Trees and board (round 2).** Local tree:
`fe52dd111ce0fb7ca5bcfd423fb979d0f40e51d8` · remote after
snapshot push: `fe52dd111ce0fb7ca5bcfd423fb979d0f40e51d8`
(byte-identical to local; no transport normalization observed
on these three files) · expected merged tree (merge-tree
against the REMOTE branch ref + fresh main, exit 0):
`fe52dd111ce0fb7ca5bcfd423fb979d0f40e51d8` · CI board (this
PR, `verify` job): ROUND2_BOARD
