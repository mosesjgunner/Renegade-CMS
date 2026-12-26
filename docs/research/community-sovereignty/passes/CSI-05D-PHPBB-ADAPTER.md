# CSI-05D — phpBB Adapter (third registered migration adapter)

**Program:** CSI — Community Sovereignty & Universal Distribution; CSI-05 Migration & Portability Engine
**Deliverable:** CSI-05 charter §10 slice 05D (forum adapters), phpBB only in this pass.
Acceptance core claimed: M03, plus M02, M04, M08, M10/M11 as they apply.
**Scope of this document:** What was built, what it proves, and what it honestly does
not. 05D registers ONE new adapter — phpBB — through the plug-in interface CSI-05B
built, against that seam exactly as merged: the adapter pre-converts supplied material
into the generic datasets BEFORE the existing intake gate (inspection → dry run →
pinned approval → writers); the gate stays closed and nothing bypasses it; the
framework cross-check takes the adapter's registered key (`phpbb-export`) as a
parameter. The seam held unchanged — no interface change was needed for phpBB.
Invitation SENDING is CSI-05H's already-built machinery and is NOT part of this pass;
cutover/export is 05G. (CSI-05C builds the Discourse adapter in parallel against the
same seam; the charter's other forum rows — XenForo, vBulletin — are later slices and
are NOT in this pass.)

## Baseline record

| Field           | Value                                                                                                                                                                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Repository      | https://github.com/mosesjgunner/Renegade-CMS                                                                                                                                                                                                           |
| Base commit     | `fb0c8702` — "Merge pull request #400" (refs/gh/main, re-fetched and confirmed at lane start)                                                                                                                                                          |
| Branch          | `csi-05d-phpbb` (local only; pushes/merges are the owner's)                                                                                                                                                                                            |
| Founding docs   | CSI-05 charter §§2, 4–7, 10, 11; CSI-05A pass file (foundation); CSI-05B pass file (the seam this registers into)                                                                                                                                      |
| Dependency gate | CSI-05 §1: build ON the 05A migration engine, the 05B adapter registry and the portability framework. No parallel import engine, no second identity store, no new durable service, no new Payload collections, no new job task slug, no new migration. |

## What the pass builds

### The phpBB adapter (`src/modules/portability/migration/phpbb.ts`, key `phpbb`)

Registered in `MIGRATION_ADAPTERS` after the generic CSV/JSON adapter and the
Facebook Groups adapter, and in the framework register (`IMPORT_ADAPTERS` in
`portability/contracts.ts`) under the pre-existing `phpbb-export` key, whose status
flips from `contract-only` to `implemented-contract` with its limitations stated on
the entry.

**Input** is a single JSON file in the documented supplied format
`renegade-phpbb-supplied-export` v1 (schema in the module header). The format call,
stated plainly: a phpBB board's native full backup is a database dump (SQL, often
gzipped) — that route is closed twice over (charter §6 forbids running imported SQL
dumps; the intake gate refuses archives outright). So, exactly like 05B/05C, the
owner supplies a structured export they assemble from material they legitimately
hold — their own board's backup-derived data, exported per table to JSON with the
documented column names. No scraping, no live phpBB connection, no remote fetching
anywhere in the path.

**Hard boundaries, enforced in code, not just copy:**

- The §5 secret scan runs over the WHOLE export before any record is read: a real
  phpBB users table carries `user_password` hashes and session keys, and credential
  or session material anywhere in the file (a `user_password`, a `session_cookie`,
  any password/hash/token/session field in any spelling) refuses the file outright,
  before any dry run — exactly as 05B refuses a `session_cookie` field.
- Unknown formats/versions fail safely; an export that does not identify its board
  (`board.name`) is refused.
- Deleted records (phpBB `visibility` 2, on topics and posts) are rejected and
  named; bot/ignore accounts (`user_type` 2) are rejected and named — they are not
  people and cannot become invitation candidates.
- Visibility only narrows (M08): a restricted forum (read access limited to named
  groups) caps everything inside it at `members`; unapproved/reapprove content
  (visibility 0/3) caps at `private`; unknown stays unknown — staged private/review
  by the writers. Members-only content never becomes public.
- Consent (M11): the ONLY consent evidence is an explicit opt-in the owner recorded
  on the supplied member record (`invitationConsent: true` or an ISO opt-in date →
  subscribed-with-evidence through the existing consent classification; `false` → an
  explicit opt-out). Anything else, or its absence, supplies no consent value at all,
  so normalization stores unknown = NOT subscribed, never assumed. Suppressions land
  as their own dataset, first in writer order, per the house pattern.
- Steps with no supported automated path produce **manual handoff tasks**
  (charter §7): post the transition announcement on the source board (ready copy —
  the owner's supplied announcement text when given, a generated default otherwise),
  and move attached files into the Renegade media library by hand. Tasks are
  persisted per plan (`migration_manual_tasks`, from 05B's migration), surfaced in
  the Migration Center, and are never recorded as provider-verified deliveries.

**Conversion outcomes** (per export): categories → `forum-section` datasets;
forums → `forum` datasets inside their category's section (subforums keep their
parent link; a forum naming an unsupplied category is UNRESOLVED, never placed in an
invented section); topics → `topic` datasets with the topic's first post
(`first_post_id`, else its earliest post) riding as the topic body; later posts →
`reply` datasets (threaded only where the export records `reply_to_post_id`);
members → `member` datasets (contacts flagged invitation candidates, exactly as
05A/05B — zero accounts created, member link null); suppressions → `suppression`
datasets; attachments → UNRESOLVED, each named, with the manual media task (media is
never fetched remotely). The generic `post` kind is deliberately unused: phpBB has
no standalone posts. Post text is carried as its BBCode source into the staged
drafts for operator review. Non-portable fields (post counts, extension data) and
unknown sections are reported as warnings in the dry run — historical counts are
never fabricated as local actions. Staff standing (founder / ADMINISTRATORS group)
is reported as a warning, never imported as a local privilege.

### Operator surface (Migration Center)

- Project creation offers the registered adapters (generic CSV/JSON, Facebook
  Groups assisted, phpBB owner-supplied export, or a free-text source system served
  by the generic adapter).
- Bundle upload: the artifacts route accepts the `phpbb-bundle` kind through the
  registry (`adapterForBundleKind`), the hostile-input text gate runs first, then
  the adapter's own inventory (sections + source-record count). Source text is
  still never served back over HTTP.
- Plan building for a bundle needs no column mapping (adapter defaults apply;
  per-kind operator overrides remain possible through the API's `mappingsByKind`).
  The dry-run report names the adapter key (`phpbb`) and the manual tasks; the
  project view lists the tasks with their copy.

## Reuse (CSI-05 §1 gate — verified, not assumed)

- The entire 05A engine and the 05B registry: ledger tables (incl.
  `migration_manual_tasks` — this pass needs NO new migration), plan/approval
  fingerprint, checkpointed runs, allowlisted writers, publish approval,
  Migration Center routes/UI.
- Framework: `discoverImport`/`previewMapping`/`validateImportPlan`/`checksum` in
  `src/modules/portability/contracts.ts` — cross-checked under this adapter's
  registered key `phpbb-export`, as a parameter, exactly as 05B left it.
- 05A hostile-input parsing (`parse.ts`), normalization + consent classification
  (`normalize.ts`), §5 forbidden-field discipline (`isForbiddenSourceField`, reused
  for the whole-export scan), the audience email normalizer, and the link-ledger
  idempotency key. No new Payload collection (so no module-registry claim and no
  registry golden change), no new job task slug, no columns on any existing
  collection — the upgrade-migration sentinel rule is not triggered (the upgrade
  gate was still run; see below).

## Acceptance evidence (§11)

Fixture: `tests/fixtures/csi05d/phpbb-export.json` — synthetic, no real PII,
32 source records designed so every outcome class occurs.

- **M03** — unit + integration: source counts reconcile exactly.
  32 source records = 18 imported (1 suppression, 2 forum-sections, 5 forums,
  3 members, 4 topics, 3 replies) + 4 first posts merged into their topics
  (counted as merged, named in the dry-run warnings, never double-counted)
  - 4 rejected (a deleted topic, a deleted post, a candidate with no email,
    a bot/ignore account) + 1 duplicate (same member email twice) + 5 unresolved
    (a topic naming an unsupplied forum, a reply in that topic, a reply to an
    absent topic, 2 attachments). Every non-imported record is named in the
    dry-run report with its reason.
- **M02** — integration: canonical counts (contacts/content/discussions/
  forums/forum-sections) are byte-identical before and after the dry run;
  the report carries `canonicalWrites: 0`.
- **M04** — integration: identical rerun completes with 0 created / 18
  skipped; canonical counts and the 18 link rows are unchanged. Rebuilding
  the plan re-raises its manual tasks under the new plan version (4 rows,
  still exactly 2 kinds — no growing pile).
- **M08** — integration: the restricted forum's thread is staged in
  moderation review at `members` visibility; after the separate publish
  approval it lands at `members`, never public. The unapproved topic stays
  `private` even after publish approval. Unit: the conversion caps a topic
  in a restricted forum at members and an unapproved topic/reply at private.
- **M10/M11** — integration: candidates are contacts with
  `invitationCandidate: true`, `member` null, zero member accounts created;
  the one explicit opt-in is stored `consentState: 'subscribed'` with
  `consentEvidence: 'source-export'`; the two members with no recorded
  opt-in are stored `consentState: 'unknown'` with `consentEvidence: 'none'`
  (dry-run consent tally: 1 subscribed-with-evidence, 0 unsubscribed,
  2 unknown); the suppression lands as a suppression.
- **§5/§6** — unit + integration: an export carrying a `user_password`
  field is refused before any dry run; a `session_cookie` anywhere in the
  file is refused the same way; unknown format/version and a missing
  `board.name` are refused; the adapter accepts the bundle kind only.

Suites: `tests/unit/csi05d-phpbb-adapter.test.ts` (15 tests),
`tests/integration/csi05d-phpbb.integration.test.ts` (4 tests,
migrations-built acceptance DB). The unmodified CSI-05A (13 unit + 4
integration) and CSI-05B (16 unit) suites pass against this tree — the
registry's no-behavior-change proof for the existing adapters. Production
build is CI's job and was not run locally (this VM OOMs on it).

## Gauntlet (final tree, CI order, run locally)

- Fresh migrations: PASS (229 migrations applied from empty, tail
  `20261225_130000_csi05b_adapter_registry` — this pass adds no migration;
  the chain is unchanged).
- Fixture seed: PASS.
- Upgrade migrations: PASS (no baseline-collection fields were added, so
  no `verify-upgrade-migration.ts` sentinel conversion was required;
  rehearsal passed with zero data loss).
- Format (`prettier --check .`, repo-wide): PASS.
- Lint (`eslint . --max-warnings=0`): PASS.
- Typecheck: PASS (locally required `NODE_OPTIONS=--max-old-space-size=6144`;
  the script's default heap OOMs on this VM — an environment limit, not a
  code finding; CI's runner is the arbiter).
- Regression ratchets: PASS with NO new baseline entries — the pass adds
  no privileged calls and no new architecture-boundary edges (routes keep
  importing through the migration barrel; the new file is internal to the
  migration module). The presentation-bundles ratchet SKIPped locally
  (no `.next` tree; it runs against CI builds).
- Unit (canonical scope, `vitest run tests/unit`): PASS — 600 files,
  5421/5421 tests, including the new CSI-05D suite (15/15), CSI-05A
  (13/13), CSI-05B (16/16) and portability-contracts (8/8).
- Integration (migrations-built DB): targeted migration suites PASS
  12/12 (CSI-05D 4/4, CSI-05A 4/4, CSI-05B 4/4). Full suite: 249 files —
  236 passed, 7 skipped, 1305/1357 tests passed, 48 skipped, with
  6 file-level failures, each chased to ground:
  - `video-project-store` (1 test): the known local-environment gap —
    it fails identically on unmodified main under the same procedure
    (05B/SOI-12 lanes' attribution) and passes once CI's pinned bundled
    ffmpeg is present; this worktree has no `vendor/ffmpeg`. No video
    code is touched by this pass.
  - `rc322-federation-demo` and `rc415-identity-chain` (suite-level
    hook failures in the shared-DB run): on a fresh migrations-built +
    seeded DB both files PASS solo on this tree (17/17 tests) — the
    known shared-DB SiteSettings ordering collision; this pass touches
    no site/settings/seed code.
  - `rc409-commerce-integrity` (1 test): PASS solo on this tree
    (11/11) — a timeout under the full run's load (the full run took
    53 minutes on this 1.5-shared-CPU VM), not a code finding.
  - `upgrade-migration` (1 test): the integration wrapper's 60 s
    child-process timeout on this VM; the upgrade script itself PASSes
    standalone in this gauntlet (see above), exactly the SOI-12 lane's
    attribution for the same file.
  - `rc08b-promotions` (1 test): a pure 120 s test timeout — no
    assertion failure — in both the full run (120,072 ms) and a solo
    re-run (138 s file), in an unrelated subsystem (RC08B promotion
    exports) this pass does not touch; the test sits at its timeout
    limit on this throttled VM. Recorded as an environment-speed
    failure, not attributed to this change; CI's runner is the arbiter.
  - Everything else green, including the CSI-05A, CSI-05B and CSI-05D
    suites inside the full run.
- Two VM replacements landed during the gauntlet (one killed the first
  full-integration run at ~15 minutes — that run is invalid and was
  re-run in full on the rebuilt environment; PostgreSQL and the
  per-lane acceptance databases were rebuilt and the fresh/seed stages
  re-run green before the re-run). Every number above is from the
  final tree.

## Lane guards honored

No invitation sending (05H — its machinery is reused by reference only, not
touched), no cutover/DNS/portable-export work (05G), no Discourse adapter
(05C, building in parallel), no XenForo/vBulletin adapters (later 05D-family
slices), no Renegade ID, no federation, no pricing changes, no second
scheduler/identity store/durable service, no new Payload collections, no new
migration, no new job task slug. No baseline-collection fields were added, so
no `verify-upgrade-migration.ts` sentinel conversion was required.

## Statuses (§12)

- phpBB migration (supplied structured export v1): **locally verified**
  (fixture proof only — no live phpBB anything exists or is claimed).
- XenForo / vBulletin adapters: **researched** (charter §2) — not
  implemented in this pass; the registry is where they plug in.
- phpBB native backup / database-dump import: **unsupported** by design —
  charter §6 forbids imported SQL dumps and the intake gate refuses
  archives; the owner-supplied structured export is the supported path.

## Honest gaps

- Production build, boot smoke and browser journeys were not run locally
  (VM memory); CI arbitrates them.
- The supplied-export format is Renegade's documented owner format, not a
  phpBB-native download: phpBB offers no structured per-table JSON export
  for the owner to download, so the owner assembles the file from their own
  board's data (admin tooling or a read-only export of their own database).
  The pass file and the adapter's operator instructions say this plainly;
  nothing here parses a phpBB backup dump.
- Post text crosses as BBCode source, staged as drafts for operator
  review; BBCode-to-local-rich-text rendering conversion is not built in
  this pass and is not fabricated.
- Media files are not transferred by the export (attachment references
  only); moving them is the plan's manual media task.
- Manual tasks have no completion endpoint in this pass (05B's standing
  gap, unchanged) — they are listed as open to-dos; the status column
  already exists for a later slice.
- A VM replacement mid-gauntlet wiped the PostgreSQL install and `/tmp`;
  the cluster was rebuilt (the OS-intent replay restored PostgreSQL 16;
  per-lane acceptance databases were recreated from `18b-mig.env`'s
  pattern as `csi05d-mig.env`) and the fresh/seed/upgrade stages were
  re-run green on the rebuilt environment. An EDQUOT at lane start was
  relieved only via the documented valves (npm/OS caches cleared;
  `node_modules`/`.next` removed from merged passes' worktrees only —
  active lanes' trees untouched, nothing force-removed).
