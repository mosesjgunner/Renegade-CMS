# CSI-05B — Facebook Groups Adapter + Migration Adapter Registry

**Program:** CSI — Community Sovereignty & Universal Distribution; CSI-05 Migration & Portability Engine
**Deliverable:** CSI-05 charter §10 slice 05B (Facebook/Instagram authorized archives and
assisted group migration, source-specific fixture proof), on the §2/§7 assisted-workflow
scope. Acceptance core claimed: M03, M12, plus M02, M04, M08, M10/M11 as they apply.
**Scope of this document:** What was built, what it proves, and what it honestly does
not. 05B has two deliverables: (1) the adapter plug-in interface in the migration
module that 05C–05F adapters register into, with the 05A generic CSV/JSON adapter
becoming the first registered adapter through it, unchanged in behavior; (2) the
Facebook Groups adapter — an ASSISTED workflow over organizer-supplied material
only. Invitation sending is CSI-05H and is NOT in this pass; cutover/export is 05G.

## Baseline record

| Field           | Value                                                                                                                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository      | https://github.com/mosesjgunner/Renegade-CMS                                                                                                                                                               |
| Base commit     | `f8840727` — "Merge pull request #390" (refs/gh/main, re-fetched and confirmed at lane start)                                                                                                              |
| Branch          | `csi-05b-facebook-groups` (local only; pushes/merges are the owner's)                                                                                                                                      |
| Founding docs   | CSI-05 charter §§2, 4–7, 10, 11; CSI-05A pass file (foundation this builds on)                                                                                                                             |
| Dependency gate | CSI-05 §1: build ON the 05A migration engine and the portability framework. No parallel import engine, no second identity store, no new durable service, no new Payload collections, no new job task slug. |

## What the pass builds

### 1. The adapter plug-in interface (`src/modules/portability/migration/adapters.ts`)

A versioned adapter registry inside the migration module, with the settled shape:

- **An adapter is a pre-conversion, nothing more.** It turns supplied source
  material into the generic per-kind datasets the existing intake gate already
  processes, and it runs BEFORE that gate: normalization, the §5 forbidden-field
  refusal, the M02 dry run, pinned-plan approval and the allowlisted writers all
  apply to an adapter's output exactly as they apply to a direct CSV/JSON upload.
  The gate stays closed — no adapter writes canonical records, publishes, or sends.
- **`key` is the register key.** A project whose `sourceSystem` equals the key is
  served by that adapter, and the key is what lands in envelopes and writer
  provenance as `sourceSystem`.
- **`frameworkKey` is a parameter, not a constant.** Plan building cross-checks
  every dataset through the portability framework (`discoverImport` /
  `previewMapping` / `validateImportPlan`) under the adapter's registered
  framework key, so the framework's hard rules (no marketing enrollment, no
  financial finalization, review flags) bind every adapter equally. The three
  hard-coded `'json-csv'` sites are gone: `migration/service.ts` uses
  `adapter.frameworkKey`; `portability/workflow.ts` (the CE-05 portable restore)
  uses the named `GENERIC_IMPORT_ADAPTER_KEY` constant from
  `portability/contracts.ts`.
- **Registration contract** (documented in the module): `acceptedFormats`,
  `bundleKinds` (artifact kinds whose one supplied file the adapter splits into
  several datasets), `supportedKinds`, `defaultMappings` (operator mapping wins
  where given), optional `inspectBundle` for upload-time inventory, optional
  per-record `accessClassByExternalId` / `rightsByExternalId` /
  `authorNames` refinements on the conversion result, and the M03 obligation:
  every source record an adapter saw is accounted as converted, rejected,
  duplicate, or unresolved.
- **The generic CSV/JSON adapter is the first registered adapter** through this
  interface (`key: 'json-csv'`). Its pre-conversion is the identity (one uploaded
  file already IS one dataset of its declared kind; the operator supplies the
  mapping). Projects with a free-text source system (e.g. 05A's
  `'generic-export'`) resolve to no registered adapter and are served by the
  generic adapter with their recorded `sourceSystem` untouched — 05A behavior
  preserved verbatim, proven by the unmodified 05A suites passing against the
  refactored service.

### 2. The Facebook Groups adapter (`migration/facebook-groups.ts`, key `facebook-groups`)

Registered in the framework register (`IMPORT_ADAPTERS` in
`portability/contracts.ts`) as `implemented-contract` with its limitations stated
on the entry: assisted workflow only, supplied material only, candidates staged
never sent, announcements manual.

**Input** is a single JSON bundle in the documented supplied-material format
`renegade-facebook-group-supplied-export` v1 (schema in the module header):
the group owner's own group description/rules, the Space layout to recreate,
the organizer's own posts, member posts contributed from their own archives with
recorded consent, invitation candidates the organizer is entitled to contact,
suppressions, and announcement copy. Unknown formats/versions fail safely.

**Hard boundaries, enforced in code, not just copy:**

- No general member extraction: a candidate with no email is REJECTED with the
  reason named (a name alone is not an invitation channel). No scraping, no
  session cookies, no private APIs, no headless automation anywhere in the path.
- Authorship is verified against `suppliedBy.id` — never inferred from group
  admin status. A member's post crosses only from `memberContributedPosts`
  with `contributorConsent: true`; otherwise it is rejected and named.
- The §5 secret scan runs over the WHOLE bundle before any record is read:
  secret/session/token material anywhere refuses the file outright.
- Visibility only narrows (M08): every record's access class is capped at the
  group's own visibility (a "public" post inside a members-only group lands as
  members), and unknown stays unknown — staged private/review by the writers.
- Consent (M11): candidates carry their consent evidence through the existing
  consent classification; unknown = NOT subscribed, stored as evidence on the
  contact, never a subscription.
- Steps with no supported automated path produce **manual handoff tasks**
  (charter §7): post the transition announcement in the source group (with
  ready copy), and add the new-home link to the group description. Tasks are
  operator to-dos persisted per plan (`migration_manual_tasks`, migration
  `20261225_130000_csi05b_adapter_registry`), surfaced in the Migration Center,
  and are never recorded as provider-verified deliveries.

**Conversion outcomes** (per bundle): group → one `forum-section` (description
carries the rules); spaces → `forum` datasets (a generated "General discussion"
forum when no spaces are supplied); eligible posts → `post` datasets staged as
drafts, plus ONE generated welcome/landing post built from the group's own
description and rules (counted as generated, never as a source record);
organizer topics → `topic` datasets (a topic naming an unsupplied space is
UNRESOLVED, never placed in a fabricated home); replies ride with their
imported topic (an orphan reply is unresolved, never threaded into an invented
topic); candidates → `member` datasets (contacts flagged invitation candidates,
exactly as 05A); suppressions → `suppression` datasets. Non-portable fields
(e.g. like counts) and unknown bundle sections are reported as warnings in the
dry run — historical counts are never fabricated as local actions.

### 3. Operator surface (Migration Center)

- Project creation offers the registered adapters (generic CSV/JSON, Facebook
  Groups assisted, or a free-text source system served by the generic adapter).
- Bundle upload: the artifacts route accepts the `facebook-group-bundle` kind;
  the same pre-text hostile-input gate (`decodeMigrationUploadText`, extracted
  from `inspectMigrationUpload` with identical behavior) runs first, then the
  adapter's own bundle inventory (sections + source-record count). Source text
  is still never served back over HTTP.
- Plan building for a bundle needs no column mapping (adapter defaults apply;
  per-kind operator overrides remain possible through the API's
  `mappingsByKind`). The dry-run report names the adapter key and the manual
  tasks; the project view lists the tasks with their copy.

## Reuse (CSI-05 §1 gate — verified, not assumed)

- The entire 05A engine: ledger tables, plan/approval fingerprint, checkpointed
  runs, allowlisted writers, publish approval, Migration Center routes/UI.
- Framework: `discoverImport`/`previewMapping`/`validateImportPlan`/`checksum`
  in `src/modules/portability/contracts.ts` — now parameterized by adapter key.
- 05A hostile-input parsing (`parse.ts`), normalization + consent
  classification (`normalize.ts`), §5 forbidden-field discipline
  (`isForbiddenSourceField`, reused for the whole-bundle scan), the audience
  email normalizer, and the link-ledger idempotency key.

## Acceptance evidence (§11)

Fixture: `tests/fixtures/csi05b/facebook-group-bundle.json` — synthetic, no real
PII, 16 source records designed so every outcome class occurs.

- **M03** — unit + integration: source counts reconcile exactly.
  16 source records = 11 imported (1 suppression, 1 forum-section, 2 forums,
  2 members, 3 posts, 1 topic, 1 reply) + 3 rejected (a member's post with no
  contribution consent, a contributed post with consent missing, a candidate
  with no email) + 1 duplicate (same candidate email twice) + 1 unresolved
  (topic naming an unsupplied space). The 12th envelope is the generated
  welcome post, reported as generated. Every non-imported record is named in
  the dry-run report with its reason.
- **M12** — integration: the group owner builds the migration structure
  (group → forum-section with rules in the description; spaces → forums;
  welcome post staged as a draft) and the two manual handoff tasks are
  persisted on the plan and listed by the ledger before approval; the
  announcement task carries the bundle's copy. No Facebook posting is
  attempted or logged as delivered anywhere.
- **M02** — integration: canonical counts (contacts/content/discussions/
  forums/forum-sections) are byte-identical before and after the dry run;
  the report carries `canonicalWrites: 0`.
- **M04** — integration: identical rerun completes with 0 created / 12
  skipped; canonical counts and the 12 link rows are unchanged. Rebuilding
  the plan re-raises its manual tasks under the new plan version (4 rows,
  still exactly 2 kinds — no growing pile).
- **M08** — integration: the members-only group's thread is staged in
  moderation review with non-public visibility; after the separate publish
  approval it lands at `members` visibility, never public. Unit: the
  conversion caps a "public" post at the group's members visibility and
  keeps a private post private.
- **M10/M11** — integration: candidates are contacts with
  `invitationCandidate: true`, `member` null, zero member accounts created;
  the unknown-consent candidate is stored `consentState: 'unknown'` with
  `consentEvidence: 'none'`; the suppression lands as a suppression.
- **§5/§6** — unit + integration: a bundle carrying a `session_cookie`
  field is refused before any dry run; unknown format/version and a
  missing `suppliedBy.id` are refused; the adapter accepts the bundle
  kind only.

Suites: `tests/unit/csi05b-facebook-groups-adapter.test.ts` (16 tests),
`tests/integration/csi05b-facebook-groups.integration.test.ts` (4 tests,
migrations-built acceptance DB). The unmodified CSI-05A suites (13 unit +
4 integration) pass against the refactored service — the generic adapter's
no-behavior-change proof. Production build is CI's job and was not run
locally (this VM OOMs on it).

## Gauntlet (final tree, CI order, run locally)

- Fresh migrations: PASS (229 migrations applied from empty, incl.
  `20261225_130000_csi05b_adapter_registry`).
- Fixture seed: PASS.
- Upgrade migrations: PASS (no baseline-collection fields were added, so no
  `verify-upgrade-migration.ts` sentinel conversion was required).
- Format (`prettier --check .`, repo-wide): PASS.
- Lint (`eslint . --max-warnings=0`): PASS.
- Typecheck: PASS (locally required `NODE_OPTIONS=--max-old-space-size=6144`;
  the script's default heap OOMs on this 8 GB VM — an environment limit, not
  a code finding; CI's runner is the arbiter).
- Regression ratchets: PASS with NO new baseline entries — the pass adds no
  privileged calls (no new `overrideAccess`/raw-DB sites) and no new
  architecture-boundary edges (routes keep importing through the migration
  barrel; the new files are internal to the migration module). The
  presentation-bundles ratchet SKIPped locally (no `.next` tree; it runs
  against CI builds).
- Unit (canonical scope, `vitest run tests/unit`): PASS — 593 files,
  5385/5385 tests.
- Integration (migrations-built DB, full suite): 245 files — 235 passed,
  7 skipped, 1296/1344 tests passed, 47 skipped, with 3 file-level
  failures, each chased to ground:
  - `video-project-store` (1 test): fails IDENTICALLY on unmodified main
    `f8840727` under the same procedure, and PASSES on this tree once
    CI's pinned bundled ffmpeg is installed with `FFMPEG_PATH` /
    `FFPROBE_PATH` set exactly as CI sets them. Local-environment gap
    (a fresh worktree has no `vendor/ffmpeg`), not a code finding.
  - `rc322-federation-demo` and `rc415-identity-chain` (suite-level
    hook failures, all their tests skipped): a SiteSettings canonical
    origin conflict against a site an earlier suite in the 245-file
    shared-DB run had created. On a fresh migrations-built + seeded
    DB both files PASS on this tree (17/17 tests), and pass solo on
    unmodified main as well — shared-DB ordering state, not this
    change (which touches no site/settings/seed code).
  - Everything else green, including the CSI-05A and CSI-05B suites
    inside the full run.
- A VM replacement mid-gauntlet wiped `/tmp` and the PostgreSQL
  install; the cluster, role and acceptance databases were rebuilt
  from `18b-pg-install.sh` + `18b-mig.env` and the fresh/seed/upgrade
  stages re-run green on the rebuilt environment before the
  integration attribution checks above.

## Lane guards honored

No invitation sending (05H), no cutover/DNS/portable-export work (05G), no
Instagram archive adapter (the charter's 05B title pairs Facebook/Instagram
archives; this pass implements the Facebook Groups assisted slice the owner
sequenced — an Instagram supplied-archive adapter plugs into the same
registry as follow-on work, and the framework entry records Groups scope
only), no CMS/forum adapters (05C/05D), no Renegade ID, no federation, no
pricing changes, no second scheduler/identity store/durable service, no new
Payload collections, no new job task slug (so no jobs-enum migration was
needed). R1's parked test file (`soi09-analytics`) was not touched.

## Statuses (§12)

- Facebook Groups assisted migration (supplied bundle v1): **locally verified**
  (fixture proof only — no live Facebook anything exists or is claimed).
- Generic CSV/JSON adapter through the registry: **locally verified**
  (05A evidence carries through the refactor unchanged).
- Instagram authorized archives: **researched** (charter §2 P0 archive
  fixtures) — not implemented in this pass; the registry is where it plugs in.
- Facebook Pages API / any live provider path: **unsupported** by design in
  this slice — assisted/manual only, per charter §7 and audit C-7.
- Member extraction from Facebook Groups: **unsupported**, permanently —
  there is no lawful supported route and this pass does not build one.

## Honest gaps

- Production build, boot smoke and browser journeys were not run locally
  (VM memory); CI arbitrates them.
- The supplied-bundle format is Renegade's documented organizer format, not
  a Facebook-native export: Facebook offers no group export for the owner
  to download, so the organizer assembles the bundle from material they
  hold (their posts, group settings, contributed archives). The pass file
  and the adapter's operator instructions say this plainly; nothing here
  parses a Facebook "Download Your Information" archive.
- Media files are not transferred by the bundle (text + structure only);
  media manifests belong to the generic path and later slices.
- Manual tasks have no completion endpoint in this pass — they are listed
  as open to-dos; marking one done is an operator attestation a later
  slice can add without schema change (status column already exists).
