# CSI-05E — bbPress Adapter

**Program:** CSI — Community Sovereignty & Universal Distribution; CSI-05 Migration & Portability Engine
**Deliverable:** CSI-05 charter §2 (WordPress / BuddyPress / bbPress row, P0 community
extension) and §10 follow-on sequencing as ruled for the conveyor of 9: the bbPress
forum adapter, registered through the CSI-05B adapter plug-in interface on the
CSI-05A migration engine. Acceptance core claimed: M03, plus M02, M04, M08,
M09, M10/M11 as they apply.
**Scope of this document:** What was built, what it proves, and what it honestly
does not. This pass is ONE adapter: bbPress forums → Renegade forums. Invitation
sending is CSI-05H and is NOT in this pass; cutover/export is 05G; the Discourse
adapter is 05C and the phpBB adapter is 05D, building in parallel on the same seam.

**This is not a WordPress migration.** bbPress lives inside WordPress — its
forums, topics and replies are WordPress custom post types and its users are
WordPress users — but this adapter moves ONLY the bbPress forum data. WordPress
pages, blog posts, comments, themes, plugins, menus, media library and site
settings are a different product surface (the WordPress WXR/legacy pipeline),
are not read by this adapter, and are named as a manual handoff task on every
plan so nobody mistakes this import for a whole-site move.

## Baseline record

| Field           | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository      | https://github.com/mosesjgunner/Renegade-CMS                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Base commit     | `fb0c8702` — "Merge pull request #400" (refs/gh/main, re-fetched and confirmed at lane start; CSI-05B merged beneath it via PR #399)                                                                                                                                                                                                                                                                                                                                                          |
| Branch          | `csi-05e-bbpress` (local only; pushes/merges are the owner's)                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Founding docs   | CSI-05 charter §§2, 4–7, 10, 11; CSI-05A pass file (foundation); CSI-05B pass file (registry + shape template)                                                                                                                                                                                                                                                                                                                                                                                |
| Dependency gate | CSI-05 §1: build ON the 05A migration engine and the 05B registry. No parallel import engine, no second identity store, no new durable service, no new Payload collections, no new job task slug, **no new migration** (the 05B manual-tasks table already serves this adapter).                                                                                                                                                                                                              |
| Migration tail  | `20261225_130000_csi05b_adapter_registry` (chain of 229) — unchanged by this pass; the adapter needs no new tables.                                                                                                                                                                                                                                                                                                                                                                           |
| Prep found      | The charter §2 bbPress row (WXR / owner-supplied snapshots) and the framework register's pre-existing `bbpress-export` contract-only entry in `src/modules/portability/contracts.ts` (preserves: forums, topics, replies; limitations: "plugin fields are reported"). No bbPress-specific Cosmo prep document exists in the repo; `01-PROVIDER-CAPABILITY-RECORD.md` has no bbPress section. The adapter was shaped from the 05B pass file and the in-flight 05C Discourse adapter's pattern. |

## What the pass builds

### The bbPress adapter (`src/modules/portability/migration/bbpress.ts`, key `bbpress`)

Registered through the 05B interface exactly as 05B specified it — a
pre-conversion and nothing more. It turns supplied source material into the
generic per-kind datasets the existing intake gate already processes, and it
runs BEFORE that gate: normalization, the §5 forbidden-field refusal, the M02
dry run, pinned-plan approval and the allowlisted writers all apply to its
output exactly as they apply to a direct CSV/JSON upload. The gate stays
closed — the adapter writes no canonical records, publishes nothing, and sends
nothing. Its framework cross-check runs under its registered framework key
(`bbpress-export`, a parameter, never a constant), whose register entry this
pass moves from `contract-only` to `implemented-contract` with its limitations
stated on the entry.

**The 05B seam held unchanged.** No shared seam code was modified: the
registry contract in `adapters.ts` gained one registration entry (the same
edit every adapter makes), and the only other shared files touched are the
ones 05B/05C established as per-adapter registration points — the
`MigrationArtifactKind` union (one new bundle kind), the migration barrel
(one export line), the framework register entry itself, the Migration
Center's adapter choices/bundle-kind handling (generalized from the
Facebook-only shape exactly as the parallel 05C lane generalized it), and
the portability-contracts test's status lists. If a parallel lane's
recomposition requires union-merging those registration points, that is the
accepted delivery-time lap, not a seam change.

**Input** is a single JSON bundle in the documented supplied-material format
`renegade-bbpress-supplied-export` v1 (schema in the module header): the
site identity, forums, topics, replies, users, and an optional owner-supplied
suppression list. The input-format call is recorded plainly, as 05B/05C did
for theirs: WordPress's native exporter produces WXR — an XML file — and the
engine's hostile-input gate refuses XML outright; a database dump is likewise
closed (charter §6 forbids running imported SQL). So the owner assembles the
structured export from tooling they control (WP-CLI
`wp post list --post_type=forum,topic,reply --format=json`,
`wp user list --format=json`, or an equivalent admin export plugin).
Unknown formats/versions fail safely. ONLY material the owner legitimately
holds crosses: no scraping, no credential/session material.

**Hard boundaries, enforced in code, not just copy:**

- The §5 secret scan runs over the WHOLE bundle before any record is read:
  secret/session/token material anywhere (e.g. a `session_cookie` field)
  refuses the file outright, before any dry run — exactly as 05B refuses it.
- Members → invitation candidates ONLY: staged as contacts with `member`
  null, ZERO accounts created. WordPress roles (keymaster, administrator,
  moderator, …) are reported as a warning and never imported as local
  privileges. A user with no email is REJECTED with the reason named (a
  username alone is not an invitation channel). People are never merged on
  email alone: a second account sharing an address is a named duplicate,
  first wins.
- Consent discipline (M11): only explicit opt-in counts as consent
  evidence. A record carrying explicit evidence (`consent: true`, an
  opt-in marker, or an opt-in date) crosses with it; everyone else
  supplies no consent value and normalization stores unknown = NOT
  subscribed. A bbPress membership/registration is never treated as
  marketing consent. Suppressions land before any member record (§4
  ordering, enforced by the writer order).
- Visibility only narrows (M08): a private bbPress forum caps everything
  inside it at members; a hidden forum caps at private; anything
  ambiguous stays unknown — staged private/review by the writers.
- Steps with no supported automated path produce **manual handoff tasks**
  (charter §7), persisted per plan on the 05B `migration_manual_tasks`
  table and surfaced in the Migration Center before approval, never
  recorded as provider-verified deliveries: (1) post the transition
  announcement in the source forums (ready copy included); (2) move
  uploaded files into the Renegade media library by hand (the import
  never fetches remote media); (3) move the rest of the WordPress site
  separately — the plain not-a-WordPress-migration scope task.

**Conversion outcomes** (per bundle): the installation → one
`forum-section`; forums → `forum` datasets (nested forums keep their
parent link; a forum naming an unsupplied parent imports at the top level
with a warning, never under an invented parent); topics → `topic`
datasets whose own content is the opening body (bbPress has no separate
opening post, so nothing is merged or double-counted); replies → `reply`
datasets, flat under their topic (bbPress core has no reply-to-reply
threading, so none is invented); users → `member` datasets (contacts
flagged invitation candidates, exactly as 05A); suppressions →
`suppression` datasets; plus ONE generated welcome post built from the
site's own description (05B precedent: counted as generated, never as a
source record, staged as a draft by the writers). Spam, trashed, pending
and draft topics/replies are rejected and named; a topic naming an
unsupplied forum and replies whose topic was not imported are unresolved,
never placed in invented homes. Closed topics still import (closed is a
state, not a deletion); stickiness and non-portable plugin fields (e.g.
`like_count`, `bbp_forum_topic_count`) are reported as warnings —
historical counts are never fabricated as local actions.

### Operator surface (Migration Center)

- Project creation offers the registered adapters (generic CSV/JSON,
  Facebook Groups assisted, bbPress, or a free-text source system served
  by the generic adapter).
- Bundle upload: the artifacts route accepts the `bbpress-bundle` kind
  through the registry's generic `adapterForBundleKind` path (no route
  change was needed); the same pre-text hostile-input gate runs first,
  then the adapter's own bundle inventory (sections + source-record
  count). Source text is still never served back over HTTP.
- Plan building for a bundle needs no column mapping (adapter defaults
  apply; per-kind operator overrides remain possible through the API's
  `mappingsByKind`). The dry-run report names the adapter key and the
  manual tasks; the project view lists the tasks with their copy.

## Reuse (CSI-05 §1 gate — verified, not assumed)

- The entire 05A engine: ledger tables, plan/approval fingerprint,
  checkpointed runs, allowlisted writers, publish approval, Migration
  Center routes/UI.
- The 05B registry: `adapters.ts` contract, the whole-bundle forbidden-field
  scan discipline (`isForbiddenSourceField`), the manual-tasks table and
  store path from migration `20261225_130000_csi05b_adapter_registry`.
- Framework: `discoverImport`/`previewMapping`/`validateImportPlan`/
  `checksum` in `src/modules/portability/contracts.ts` — parameterized by
  adapter key since 05B.
- 05A hostile-input parsing (`parse.ts`), normalization + consent
  classification (`normalize.ts`), and the audience email normalizer.

## Acceptance evidence (§11)

Fixture: `tests/fixtures/csi05e/bbpress-export.json` — synthetic, no real
PII, 23 source records designed so every outcome class occurs.

- **M03** — unit + integration: source counts reconcile exactly.
  23 source records = 16 imported (1 suppression, 1 forum-section,
  4 forums, 3 members, 4 topics, 3 replies) + 3 rejected (a spam topic,
  a spam reply, a candidate with no email) + 1 duplicate (same candidate
  email twice) + 3 unresolved (a topic naming an unsupplied forum, a
  reply inside the rejected spam topic, a reply whose topic is absent).
  The 17th envelope is the generated welcome post, reported as
  generated. Every non-imported record is named in the dry-run report
  with its reason.
- **M02** — integration: canonical counts (contacts/content/discussions/
  forums/forum-sections) are byte-identical before and after the dry
  run; the report carries `canonicalWrites: 0`.
- **M04** — integration: identical rerun completes with 0 created / 17
  skipped; canonical counts and the 17 link rows are unchanged.
  Rebuilding the plan re-raises its manual tasks under the new plan
  version (6 rows, still exactly 3 kinds — no growing pile).
- **M08** — integration: the private forum's thread is staged in
  moderation review with non-public visibility; after the separate
  publish approval it lands at `members` visibility, never public. The
  hidden forum's topic stays `private` even after publish approval.
  Unit: the conversion caps topics/replies at their forum's access
  class (public forum → public, private → members, hidden → private).
- **M09** — integration: the topic's own content is its discussion's
  opening post, replies follow in order, and historical attribution
  resolves to the source author's display name (a guest author record,
  never an account).
- **M10/M11** — integration: candidates are contacts with
  `invitationCandidate: true`, `member` null, zero member accounts
  created; the one candidate whose own record carries explicit opt-in
  evidence (an opt-in date) is stored `consentState: 'subscribed'` with
  `consentEvidence: 'source-export'`; the others are stored
  `consentState: 'unknown'` with `consentEvidence: 'none'`; the
  suppression lands as a suppression. WordPress roles created no local
  roles.
- **§5/§6** — unit + integration: a bundle carrying a `session_cookie`
  field is refused before any dry run; unknown format/version and a
  missing `site.title` are refused; the adapter accepts the bundle kind
  only. A WXR-shaped format string is refused with the
  not-a-WordPress-migration explanation in the message.

Suites: `tests/unit/csi05e-bbpress-adapter.test.ts` (16 tests),
`tests/integration/csi05e-bbpress.integration.test.ts` (4 tests,
migrations-built acceptance DB). The unmodified CSI-05A and CSI-05B
suites pass against this tree — the registry's no-behavior-change proof
for the new registration.

## Gauntlet (final tree, CI order, run locally)

- Fresh migrations: PASS (229 migrations applied from empty, tail
  `20261225_130000_csi05b_adapter_registry` — this pass adds none).
- Fixture seed: PASS.
- Upgrade migrations: PASS (no baseline-collection fields were added, so no
  `verify-upgrade-migration.ts` sentinel conversion was required; the gate
  was run standalone and passed with zero data loss).
- Format (`prettier --check .`, repo-wide): PASS.
- Lint (`eslint . --max-warnings=0`): PASS.
- Typecheck: PASS (locally required `NODE_OPTIONS=--max-old-space-size=6144`;
  a first attempt was OOM-killed while three parallel lanes were running
  their own gauntlets on this 8 GB VM — an environment limit, not a code
  finding; the solo re-run passed. CI's runner is the arbiter).
- Regression ratchets: PASS with NO new baseline entries — the pass adds no
  privileged calls (no new `overrideAccess`/raw-DB sites) and no new
  architecture-boundary edges (routes keep importing through the migration
  barrel; the new file is internal to the migration module). The
  presentation-bundles ratchet SKIPped locally (no `.next` tree; it runs
  against CI builds).
- Unit (canonical scope, `vitest run tests/unit`): PASS — 600 files,
  5422/5422 tests, including the new CSI-05E suite (16 tests) and the
  unmodified CSI-05A/05B suites.
- Integration (migrations-built DB, full suite): 249 files — 238 passed,
  7 skipped, 1307/1357 tests passed, 48 skipped, with 4 file-level
  failures, each chased to ground and each identical to the set already
  attributed on the CSI-05B/CSI-05H lanes:
  - `video-project-store` (1 test): the distro ffprobe reports a
    frame-rate string of `144/5` where the test expects `30/1`; CI's
    pinned bundled ffmpeg is the arbiter (a fresh worktree has no
    `vendor/ffmpeg`). Local-environment gap, not a code finding.
  - `upgrade-migration` (1 test): the suite's 60 s child-process
    timeout on this VM (the test itself ran 60,156 ms); the standalone
    `test:migrations:upgrade` script PASSES on this tree.
  - `rc322-federation-demo` and `rc415-identity-chain` (suite-level
    hook failures, their tests skipped): a SiteSettings canonical
    origin conflict against a site an earlier suite in the 249-file
    shared-DB run had created. On a fresh migrations-built + seeded
    DB both files PASS on this tree (17/17 tests) — shared-DB
    ordering state, not this change (which touches no site/settings/
    seed code).
  - Everything else green, including the CSI-05A (4/4), CSI-05B (4/4)
    and CSI-05E (4/4) suites inside the full run.
- Three VM replacements landed during this lane (one wiped `/tmp` and
  the PostgreSQL install mid-gauntlet; one wiped a just-launched
  full-integration run before it started). The cluster, role and
  acceptance databases were rebuilt from `18b-pg-install.sh` +
  `18b-mig.env` each time, and the fresh/seed/upgrade stages were
  re-run green on the rebuilt environment before the final
  integration run reported above. EDQUOT (the invisible home quota)
  bit once at worktree creation; the documented valves freed space
  (caches, plus `node_modules`/`.next` and three clean worktrees of
  already-merged CSI-05A/05B lanes — never `--force`, no active lane
  touched).

## Lane guards honored

No invitation sending (05H), no cutover/DNS/portable-export work (05G),
no Discourse adapter (05C), no phpBB adapter (05D), no WordPress/WXR
migration (a different product surface — named, not built), no Renegade
ID, no federation, no pricing changes, no second scheduler/identity
store/durable service, no new Payload collections, no new job task slug,
and **no new migration** — the adapter needs no new tables, so none was
added and the chain tail stays `20261225_130000_csi05b_adapter_registry`.
No baseline-`20260914_110000` collection gained a column, so no
`verify-upgrade-migration.ts` sentinel conversion was required (the
upgrade gate was run anyway and passed). R1's parked test file
(`soi09-analytics`) was not touched.

## Statuses (§12)

- bbPress supplied-export migration (`renegade-bbpress-supplied-export`
  v1): **locally verified** (fixture proof only — no live WordPress
  anything exists or is claimed).
- Generic CSV/JSON and Facebook Groups adapters through the registry:
  **locally verified** (05A/05B evidence carries through; their suites
  pass unmodified on this tree).
- WordPress (WXR) migration: **unsupported by this adapter, by design** —
  a different product surface; the WXR/legacy pipeline is where it
  belongs, and every plan's scope task says so.
- BuddyPress (groups, activity streams, profiles beyond bbPress
  forums): **researched** (charter §2 row) — not implemented in this
  pass; bbPress forums are the community data this adapter claims.
- Any live provider path (WordPress REST API connection, wordpress.com
  export): **unsupported** by design in this slice — supplied export
  only.

## Honest gaps

- Production build, boot smoke and browser journeys were not run
  locally (VM memory); CI arbitrates them.
- The supplied-bundle format is Renegade's documented owner format,
  not a bbPress-native download: bbPress offers no one-click forum
  export, so the owner assembles the bundle from WP-CLI or an admin
  export plugin's JSON output. The pass file and the adapter's
  operator instructions say this plainly; nothing here parses WXR.
- Media files are not transferred by the bundle (text + structure
  only); attachments move through the manual media task.
- bbPress topic tags, forum subscriptions/favorites, topic voices and
  engagement counts have no Renegade destination in this slice; they
  are reported as non-portable fields in the dry run, never fabricated.
- Manual tasks have no completion endpoint in this pass — they are
  listed as open to-dos (the 05B status column already supports a
  later completion slice without schema change).
