# CSI-05C — Discourse Adapter (through the CSI-05B registry, unchanged)

**Program:** CSI — Community Sovereignty & Universal Distribution; CSI-05 Migration & Portability Engine
**Deliverable:** A Discourse adapter registered into the CSI-05B adapter plug-in
interface, proving a real fixture migration through the existing intake gate.
Acceptance core claimed: M03, plus M02, M04, M08, M09, M10/M11 as they apply.
**Scope of this document:** What was built, what it proves, and what it honestly
does not. This pass is ONE adapter (Discourse) plus its registration entries,
tests and fixture. Invitation sending is CSI-05H and is NOT in this pass;
cutover/redirects/export are CSI-05G and are NOT in this pass.

**Naming honesty (recorded, not silently rewritten):** the CSI-05 charter §10
table assigns Discourse to CSI-05D ("Forum adapters") and CMS/publication
imports to CSI-05C. The owner's conveyor sequence (Harbor's Dec 25, 2026
ruling, recorded in the conveyor ledger) sequences this pass as CSI-05C =
Discourse. This file follows the owner's sequence and records the discrepancy
plainly; the charter itself is untouched.

## Baseline record

| Field           | Value                                                                                                                                                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository      | https://github.com/mosesjgunner/Renegade-CMS                                                                                                                                                                                |
| Base commit     | `d2817a84` — "Merge pull request #399" (CSI-05B merged; refs/gh/main, re-fetched and confirmed at lane start)                                                                                                               |
| Branch          | `csi-05c-discourse` (local only; pushes/merges are the owner's)                                                                                                                                                             |
| Founding docs   | CSI-05 charter §§2 (Discourse row, P1), 4–7, 11, 12; CSI-05A pass file (foundation); CSI-05B pass file (the registry this plugs into)                                                                                       |
| Dependency gate | CSI-05 §1: build ON the 05A migration engine and the 05B adapter registry. No parallel import engine, no second identity store, no new durable service, no new Payload collections, no new migration, no new job task slug. |

## What the pass builds

### The Discourse adapter (`src/modules/portability/migration/discourse.ts`, key `discourse`)

Registered in the migration registry (`MIGRATION_ADAPTERS`) and in the
framework register (`IMPORT_ADAPTERS` in `portability/contracts.ts`): the
pre-existing `discourse-export` entry moves from `contract-only` to
`implemented-contract`, with its limitations stated on the entry (no backup
dumps, private messages excluded, no consent in a Discourse export, credential
material refuses the file, attachments manual-only, announcements manual).

**Input format call (made plainly, as 05B made its):** Discourse's native
route is an admin backup — a tar.gz around a PostgreSQL dump. That route is
closed twice over: charter §6 forbids running imported SQL dumps, and the
engine's hostile-input gate refuses archives outright. So the input is a
documented, versioned, owner-supplied structured export,
`renegade-discourse-supplied-export` v1, that the site admin assembles from
Discourse's own admin tooling — per-table JSON exports of categories, topics,
posts and users via the Data Explorer plugin (or an equivalent admin export),
columns aliased to the documented names. Unknown format/version fails safely.
The operator instructions in the adapter state exactly this, including: never
upload the admin backup, and strip credential material before supplying the
file.

**Structure call:** the Discourse instance itself becomes one forum-section
(the community root, mirroring 05B's group → section); categories become
forums inside it, with `parent_category_id` expressed as the forum parent
link so subcategories keep their hierarchy (parents are emitted before
children; an unsupplied parent is dropped with a warning, never invented).
Topics land in their category's forum. The generic `post` kind is
deliberately unused: Discourse has no standalone posts — a topic's opening
post (post_number 1) rides with the topic as its body per the envelope
conventions, and later posts become reply datasets, with
`reply_to_post_number` expressed as the reply parent link where the parent
is itself an imported reply.

**Hard boundaries, enforced in code, not just copy:**

- **§5 credential refusal:** the §5 forbidden-field scan runs over the WHOLE
  export before any record is read. Discourse user data can carry credential
  material — a fixture file carrying a `password_hash` field is refused and
  named, before any dry run, exactly as 05B's whole-bundle secret scan did.
  No password/session/token import exists anywhere in the path.
- **Private communications excluded (charter §6):** topics of the
  `private_message` archetype are rejected with the reason named in the
  reconciliation — never imported as content. Whisper (post_type 4),
  small-action (3) and moderator-action (2) posts are not content: excluded
  and named. Deleted topics and posts: rejected and named.
- **Visibility only narrows (M08):** a category carrying group restrictions
  (`read_restricted` or a supplied group list) caps everything inside it at
  `members` via the conversion's per-record access-class refinement; an
  unlisted topic (`visible: false`) and hidden posts cap at `private`; where
  restriction data is absent the record keeps its own class and anything
  ambiguous stays unknown — staged private/review by the writers. Nothing
  lands more public than its source, and publish approval lands each thread
  at exactly its narrowed class.
- **Users are invitation candidates only (M10/M11):** user records become
  `member` datasets — contacts with `member` null, zero accounts created, no
  roles (exported admin/moderator flags are reported as a warning, never
  imported as privileges). A Discourse export carries no marketing consent,
  so no consent value is ever synthesized: everyone is stored
  `consentState: 'unknown'` with `consentEvidence: 'none'` — NOT subscribed.
  A user with no email is rejected and named (a username is not an
  invitation channel); a second account sharing an email is a named
  duplicate — people are never merged on email alone.
- **Historical metadata is never fabricated:** like counts, view counts,
  trust levels and badges surface as dry-run warnings, never as local
  actions. Attachments/uploads are references only — each is named
  unresolved in the reconciliation with the manual media path; NO remote
  fetching happens anywhere (no SSRF surface). Source URLs are carried in
  envelope provenance (the site base URL rides the section description);
  no redirect/cutover machinery is built (that is 05G).
- **Orphans stay unresolved:** a reply whose topic was excluded, deleted,
  unresolved or absent is unresolved — never threaded into an invented
  topic. A topic naming an unsupplied category is unresolved, never placed
  in an invented home.
- **Manual handoff tasks (charter §7), persisted via 05B's
  `migration_manual_tasks`, listed before approval, never recorded as
  deliveries:** post the transition announcement in the source Discourse
  (with ready copy), and move uploaded files into the Renegade media
  library by hand.

**Conversion outcomes** (per export): site → one `forum-section`;
categories → `forum` datasets; topics → `topic` datasets (opening post
merged as the body); later posts → `reply` datasets; users → `member`
datasets; owner-supplied suppressions → `suppression` datasets.

### Operator surface (Migration Center)

The Discourse adapter joins the project-creation adapter list, with its own
help text (structured export, never the backup dump; private messages
excluded; everyone arrives NOT subscribed). The bundle-artifact handling in
the component is generalized over the registered bundle kinds
(`facebook-group-bundle`, `discourse-bundle`): upload kind list, the
no-column-mapping artifact card, and the plan-build filter all follow from
the artifact's kind rather than a Facebook-specific branch. The artifacts
route and plan service needed no changes — they were already generic over
`adapterForBundleKind` / the registry.

## SEAM VERDICT

05B's registry interface held **UNCHANGED**. The `MigrationAdapter` type,
`service.ts`, `writers.ts`, `normalize.ts`, `parse.ts`, the plan/run
machinery and the framework functions in `portability/contracts.ts` are all
untouched. Every file this pass touched outside the new adapter module,
classified:

| File                                                     | Class                  | What changed                                                                                                                                                                   |
| -------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/modules/portability/migration/adapters.ts`          | registration           | Import + `DISCOURSE_ADAPTER` entry + one list entry in `MIGRATION_ADAPTERS`. The `MigrationAdapter` type is untouched.                                                         |
| `src/modules/portability/migration/contracts.ts`         | registration           | `MigrationArtifactKind` union gains `'discourse-bundle'` — the exact precedent 05B set when it added `'facebook-group-bundle'`. No contract type, field, or function changed.  |
| `src/modules/portability/migration/index.ts`             | registration           | One barrel export line for the new module.                                                                                                                                     |
| `src/modules/portability/contracts.ts`                   | registration           | The pre-existing `discourse-export` entry in `IMPORT_ADAPTERS` moves `contract-only` → `implemented-contract` with limitations stated on it. No framework function changed.    |
| `src/modules/admin/MigrationCenter.tsx`                  | operator surface       | Adapter choice + help text; bundle-kind handling generalized over the registered bundle kinds (was Facebook-specific). Presentation only — the server re-validates everything. |
| `tests/unit/portability-contracts.test.ts`               | test (registry status) | `discourse-export` moves from the contract-only list to the implemented list — the same one-line status move 05B made for `facebook-groups`.                                   |
| `src/modules/portability/migration/discourse.ts`         | NEW                    | The adapter module itself.                                                                                                                                                     |
| `tests/unit/csi05c-discourse-adapter.test.ts`            | NEW                    | 15 unit tests.                                                                                                                                                                 |
| `tests/integration/csi05c-discourse.integration.test.ts` | NEW                    | 4 integration tests.                                                                                                                                                           |
| `tests/fixtures/csi05c/discourse-export.json`            | NEW                    | Synthetic fixture, no real PII.                                                                                                                                                |
| this pass file                                           | NEW                    | —                                                                                                                                                                              |

No migration was needed (05B's manual-tasks table and the generic kinds
cover everything), so the migration chain tail is unchanged:
`20261225_130000_csi05b_adapter_registry` (229 migrations). No new Payload
collections, no baseline-collection columns — the upgrade-migration
sentinel rule was not triggered (the upgrade gate still ran, PASS).

## Reuse (CSI-05 §1 gate — verified, not assumed)

- The entire 05A engine and 05B registry: ledger tables (incl.
  `migration_manual_tasks`), plan/approval fingerprint, checkpointed runs,
  allowlisted writers, publish approval, Migration Center routes/UI.
- The §5 forbidden-field discipline (`isForbiddenSourceField`, reused for
  the whole-export scan), the audience email normalizer, normalization +
  consent classification (`normalize.ts`), and the framework cross-check —
  which now binds Discourse under its own registered key (`discourse-export`)
  with no code change, because 05B made the key a parameter.

## Acceptance evidence (§11)

Fixture: `tests/fixtures/csi05c/discourse-export.json` — synthetic, no real
PII, 29 source records designed so every outcome class occurs.

- **M03** — unit + integration: source counts reconcile exactly.
  29 source records = 14 imported (1 suppression, 1 forum-section, 3 forums,
  3 members, 3 topics, 3 replies) + 3 opening posts merged into their topics
  (counted as merged, named in the dry-run report) + 6 rejected (a
  private-message topic, a deleted topic, a whisper, a small action, a
  deleted post, a user with no email) + 1 duplicate (a second account
  sharing an email) + 5 unresolved (a topic naming an unsupplied category,
  a reply inside the excluded private message, an orphan reply whose topic
  is absent, 2 uploads on the manual media path). Every non-imported record
  is named in the dry-run report with its reason.
- **M02** — integration: canonical counts (contacts/discussions/forums/
  forum-sections) are byte-identical before and after the dry run; the
  report carries `canonicalWrites: 0`.
- **M04** — integration: identical rerun completes with 0 created / 14
  skipped; canonical counts and the 14 link rows are unchanged. Rebuilding
  the plan re-raises its manual tasks under the new plan version (4 rows,
  still exactly 2 kinds).
- **M08** — integration: the public thread stages in review at public and
  publishes public; the restricted category's thread stages non-public and
  publishes at `members`, never public; the unlisted topic stays `private`
  even after publish approval; the hidden reply is capped private in the
  plan. Unit: the conversion's access classes per record.
- **M09** — integration: the thread's posts land in order with the opening
  post as the topic body, the nested reply's parent pointing at its actual
  parent post, and historical attribution resolved to the exported display
  name (Alice Able) through an author record — never an account. Orphan
  replies stay unresolved (unit + report).
- **M10/M11** — integration: candidates are contacts with
  `invitationCandidate: true`, `member` null, zero member accounts created;
  every candidate is stored `consentState: 'unknown'` with
  `consentEvidence: 'none'` (a Discourse export carries no consent); the
  suppression lands as a suppression.
- **§5/§6** — unit + integration: an export carrying a `password_hash`
  field is refused before any dry run, with the field named; unknown
  format/version and a missing `site.title` are refused; the adapter
  accepts the bundle kind only.

Suites: `tests/unit/csi05c-discourse-adapter.test.ts` (15 tests),
`tests/integration/csi05c-discourse.integration.test.ts` (4 tests,
migrations-built acceptance DB). The unmodified CSI-05A suites (13 unit +
4 integration) and CSI-05B suites (16 unit + 4 integration) pass against
this tree — the registry's no-behavior-change proof for a third adapter.
Production build is CI's job and was not run locally (this VM OOMs on it).

## Gauntlet (final tree, CI order, run locally)

- Fresh migrations: PASS (229 migrations applied from empty; chain tail
  `20261225_130000_csi05b_adapter_registry` — this pass adds none).
- Fixture seed: PASS.
- Upgrade migrations: PASS (no baseline-collection fields were added, so
  no `verify-upgrade-migration.ts` sentinel conversion was required;
  rehearsal reports zero data loss).
- Format (`prettier --check .`, repo-wide): PASS.
- Lint (`eslint . --max-warnings=0`): PASS.
- Typecheck: PASS (locally required `NODE_OPTIONS=--max-old-space-size=6144`;
  the script's default heap OOMs on this VM — an environment limit, not a
  code finding; CI's runner is the arbiter).
- Regression ratchets: PASS with NO new baseline entries — the pass adds no
  privileged calls and no new architecture-boundary edges (the adapter is
  internal to the migration module; the operator surface stays presentation
  over the same routes). The presentation-bundles ratchet SKIPped locally
  inside the regression gate (no `.next` tree; it runs against CI builds).
- Unit (canonical scope, `vitest run tests/unit`): PASS — 600 files,
  5421/5421 tests on the final tree. (The first full run, before the
  registry-status test below was updated, read 5420/5421 with the sole
  failure being `portability-contracts` asserting `discourse-export` was
  still `contract-only` — the stale status this pass exists to change;
  the test was updated to the implemented list, exactly as 05B's did for
  `facebook-groups`, and the final-tree re-run is fully green.)
- Integration (migrations-built DB, full suite): 249 files — 238 passed,
  7 skipped, 1306/1355 tests passed, 47 skipped, with 4 file-level
  failures, each chased to ground:
  - `rc322-federation-demo` and `rc415-identity-chain` (suite-level hook
    failures, all their tests skipped): the documented SiteSettings
    canonical-origin conflict — both suites (and one other in the batch)
    create a "localhost"-origin site on the shared DB and collide. Run
    together on a fresh DB they reproduce it against each other's site;
    run ALONE, each on its own fresh migrations-built + seeded DB, both
    PASS (12/12 and 5/5 — the same 17/17 solo result CSI-05B recorded).
    No site/settings/seed code is touched by this pass.
  - `rc409-commerce-integrity` (1 test, a checkout-worker kill/reclaim
    timing test): PASSES in the solo batch on a fresh migrations-built +
    seeded DB; its full-run failure landed while three other conveyor
    lanes were running heavy suites on the same VM. No commerce code is
    touched by this pass.
  - `video-project-store` (1 test): the distro ffprobe reports frame
    rate `144/5` where CI's pinned bundled ffmpeg reports `30/1` — the
    exact local-environment signature CSI-05B documented. With the
    pinned engine installed (`scripts/install-bundled-ffmpeg.mjs`) and
    `FFMPEG_PATH`/`FFPROBE_PATH` set exactly as CI sets them, the file
    PASSES on this tree (1/1). No video code is touched by this pass.
  - Everything else green, including the CSI-05A, CSI-05B and CSI-05C
    suites inside the full run (4/4 each).
- A VM replacement mid-gauntlet wiped `/tmp` and the PostgreSQL install
  and killed the first full integration run; the cluster, role and
  acceptance databases were rebuilt from `18b-pg-install.sh` +
  `18b-mig.env` and the fresh/seed/upgrade stages re-run green on the
  rebuilt environment before the integration run above. The parallel
  CSI-05D/05F lanes started their own suites after this lane's
  integration run had begun; no lane's processes were ever killed.

## Lane guards honored

No invitation sending (05H), no cutover/DNS/redirect/portable-export work
(05G), no phpBB/XenForo/vBulletin adapters (later forum slices), no CMS/
publication imports, no Renegade ID, no federation, no pricing changes, no
second scheduler/identity store/durable service, no new Payload
collections, no new migration, no new job task slug. The parallel CSI-05H
lane's tree (`csi-05h-tree`) was never touched; suites ran strictly one
lane at a time (this lane waited for 05H's running suites before every
suite run and never killed another lane's processes). Environment
incident at lane start: the first worktree checkout hit EDQUOT; space was
freed via caches plus removing four CLEAN, already-merged lanes'
worktrees (`soi-10-tree`, `soi-10-v2-tree`, `soi-10-v3-tree`,
`soi-12-tree` — `git worktree remove`, never `--force`; their branches and
objects remain in the shared gitdir and the checkouts are recreatable).

## Statuses (§12)

- Discourse supplied structured export (`renegade-discourse-supplied-export`
  v1): **locally verified** (fixture proof only — no live Discourse
  anything exists or is claimed).
- Discourse native admin backup (tar.gz database dump): **unsupported**,
  permanently in this path — charter §6 forbids imported SQL dumps and the
  intake gate refuses archives.
- Discourse private messages: **unsupported**, permanently — private
  communications are excluded by charter §6.
- phpBB / XenForo / vBulletin and other forum schemas: **researched**
  (charter §2 P1) — not implemented in this pass; the registry is where
  they plug in.

## Honest gaps

- Production build, boot smoke and browser journeys were not run locally
  (VM memory); CI arbitrates them.
- The supplied-export format is Renegade's documented owner format, not a
  Discourse-native download: Discourse's only native full export is the
  backup dump this path refuses, so the admin assembles the file from
  Data Explorer (or equivalent) exports. The pass file and the adapter's
  operator instructions say this plainly.
- Media files are not transferred by the export (references only); each
  upload is named unresolved with a manual media task.
- Historical timestamps ride the envelopes (`sourceCreatedAt`) and are
  honored where the canonical writers support them (e.g. content
  `publishedAt`); discussion writers do not take a historical created-at
  in the current engine, so thread timestamps are provenance, not display
  dates — an engine-wide property this pass does not change.
- Category restriction data depends on what the admin's export carries:
  with `read_restricted`/`groups` supplied, restricted categories cap at
  members; an export that omits restriction data entirely cannot narrow
  what it does not state — the operator instructions call this out, and
  anything ambiguous still stages in review, never auto-published.
