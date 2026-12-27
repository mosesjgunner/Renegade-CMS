# CSI-05F — Ghost Adapter (through the CSI-05B registry)

**Program:** CSI — Community Sovereignty & Universal Distribution; CSI-05 Migration & Portability Engine
**Deliverable:** A Ghost adapter registered into the CSI-05B adapter plug-in
interface, proving a real fixture migration through the existing intake gate.
Acceptance core claimed: M03, plus M02, M04, M10/M11 as they apply, and the
filed CSI-05F tag-preservation and register-expansion rulings.
**Scope of this document:** What was built, what it proves, and what it honestly
does not. This pass is ONE adapter (Ghost) plus its registration entries, one
bounded engine extension for tag preservation (below), tests and fixture.
Invitation sending is CSI-05H and is NOT in this pass; cutover/redirects/export
are CSI-05G and are NOT in this pass.

**Naming honesty (recorded, not silently rewritten):** the conveyor ledger's
older labels assigned Ghost to the CMS/publication-imports slice and chat/social
archives to 05F. The owner's filed CSI-05F rulings (Harbor, Dec 25, 2026) scope
THIS pass as the Ghost adapter; this file follows the filed rulings and records
the discrepancy plainly. The charter itself is untouched.

## Baseline record

| Field           | Value                                                                                                                                                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository      | https://github.com/mosesjgunner/Renegade-CMS                                                                                                                                                                                |
| Base commit     | `fb0c8702` — "Merge pull request #400" (refs/gh/main, re-fetched and confirmed at lane start; CSI-05B merged via PR #399 at `d2817a84` is in this base)                                                                     |
| Branch          | `csi-05f-ghost` (local only; pushes/merges are the owner's)                                                                                                                                                                 |
| Founding docs   | CSI-05 charter §§2 (Ghost row), 4–7, 11, 12; CSI-05A pass file (foundation); CSI-05B pass file (the registry this plugs into); the filed CSI-05F rulings (Dec 25, 2026)                                                     |
| Dependency gate | CSI-05 §1: build ON the 05A migration engine and the 05B adapter registry. No parallel import engine, no second identity store, no new durable service, no new Payload collections, no new migration, no new job task slug. |

## Filed rulings implemented (verbatim scope)

- **Ghost is a publishing platform, not a forum:** posts/pages map to Renegade
  publications/articles; authors are ATTRIBUTION ONLY; tags are declared
  preserved — no silent drop of tags.
- **The register expansion is the delicate part:** 05F must DELIBERATELY expand
  its framework-register declaration to include members BEFORE importing any
  member. Only explicit opt-in counts as consent evidence. Members become
  invitation candidates ONLY (contacts, zero accounts created; invitation
  sending is 05H's machinery, NOT this pass). If the register does not declare
  members, the adapter must not touch them. The expansion is an explicit,
  recorded act in the pass — in this pass file and wherever the register
  declaration lives — not a default and not a silent side effect.

## The register expansion — the explicit recorded act

Before this pass, the framework register entry for `ghost-export`
(`IMPORT_ADAPTERS` in `src/modules/portability/contracts.ts`) declared
`preserves: ['posts', 'tags', 'authors']` and `status: 'contract-only'`.
Members were NOT declared, so no adapter could lawfully touch them.

This pass deliberately expands that declaration, in the same delivery and
BEFORE any member conversion ships, in three recorded places:

1. **The register entry itself** (`src/modules/portability/contracts.ts`):
   the `ghost-export` entry now reads `status: 'implemented-contract'` and
   `preserves` additionally declares
   `'members (invitation candidates only, under the CSI-05F register expansion)'`,
   with the expansion recorded in a comment on the entry and the consent
   discipline stated in its `limitations` (candidates only, zero accounts,
   only explicit opt-in counts as consent evidence). Tags move from a bare
   list word to an explicit declaration:
   `'tags (declared preserved — carried onto their posts, never silently dropped)'`.
2. **The adapter module** (`src/modules/portability/migration/ghost.ts`):
   a REGISTER EXPANSION RECORD block in the module header states the act,
   its date and its source ruling.
3. **This pass file** (this section).

The expansion is enforced, not just documented: the adapter checks the live
register at conversion time (`ghostRegisterDeclaresMembers`, evaluated against
the actual `IMPORT_ADAPTERS` entry). If the declaration is ever absent,
members are counted and named unresolved — never imported, never touched.
Unit tests prove the gate both ways (declared → true; undeclared synthetic
entry → false) and that the shipped register declares members.

## What the pass builds

### The Ghost adapter (`src/modules/portability/migration/ghost.ts`, key `ghost`)

Registered in the migration registry (`MIGRATION_ADAPTERS`) and in the
framework register (`IMPORT_ADAPTERS`): the pre-existing `ghost-export` entry
moves from `contract-only` to `implemented-contract`, expanded as recorded
above, with its limitations stated on the entry.

**Input format call (made plainly):** Ghost, unlike Facebook Groups, has a
real native export the owner legitimately holds — Ghost Admin → Settings →
Labs → Export (or the Admin API) produces a JSON file shaped
`{ db: [ { meta, data: { posts, tags, users, posts_authors, posts_tags, members, … } } ] }`.
This adapter consumes THAT file. Unknown shapes fail safely; nothing is
guessed. No Ghost credentials, Admin API keys or session material are ever
asked for or used.

**Hard boundaries, enforced in code, not just copy:**

- **§5 credential refusal:** the §5 forbidden-field scan runs over the WHOLE
  export before any record is read. A real Ghost export can carry credential
  material (an `api_keys` table, integration secrets) — anywhere in the file
  it refuses the file outright, before any dry run, exactly as 05B's
  whole-bundle secret scan does.
- **Authors are attribution only:** Ghost `users` never become accounts or
  contacts. Their names resolve onto the posts they wrote (primary author
  from `posts_authors`, lowest sort order) through the engine's author
  records. Additional authors on a post are named in a dry-run warning (the
  engine carries one primary author per article); an author with no imported
  post is named unresolved; an author reference missing from the users table
  is named in a warning and never invented.
- **Tags are declared preserved — no silent drop:** every tag attached to an
  imported post is carried onto that post and written to the canonical tags
  taxonomy (see the engine extension below). A tag attached to no imported
  post is named unresolved with its reason — preserved in the report, never
  silently dropped.
- **Members (under the expansion):** invitation candidates ONLY — contacts
  with `member` null, zero accounts created, no roles. Consent is evidence
  only, and only explicit opt-in counts: `subscribed: true` in the export is
  the member's own opt-in and stores subscribed-with-evidence;
  `subscribed: false` stores unsubscribed; anything else is unknown = NOT
  subscribed. A member with no email is rejected and named (a name is not an
  invitation channel); a second member sharing an email is a named
  duplicate — people are never merged on email alone.
- **Visibility only narrows (M08):** Ghost visibility maps public → public,
  members → members, tiers → members, paid → private (no paywall destination
  exists in this slice; paid stages at the most restrictive class). Content
  lands as a draft; only the separate publish approval takes it live.
- **Ghost drafts do not cross:** a post/page with status `draft` is rejected
  and named — imported content is staged for the engine's publish approval,
  which would take a source draft live. Publish it in Ghost and re-export,
  or move it by hand.
- **Nothing is fetched:** feature images and other media are URL references
  in the export; the import never fetches remote media (no SSRF surface).
  Each imported post's feature image is counted into the manual media task.
- **Unclaimed sections are named:** export sections this adapter does not
  claim (settings, Stripe customer linkages, …) are named in dry-run
  warnings with their record counts — left behind in the open, never read
  into a destination, never silently dropped. Stripe linkage in particular
  is financial data an import never finalizes.
- **Manual handoff tasks (charter §7), persisted via 05B's
  `migration_manual_tasks`, listed before approval, never recorded as
  deliveries:** announce the move on the source Ghost site (with ready
  copy), move images/files into the Renegade media library by hand, and
  recreate theme/settings/paid-tier configuration by hand.

**Conversion outcomes** (per export): published posts and pages → `post`
datasets (articles, staged drafts, source slug + source path preserved
as the canonical path, modulo Renegade's no-trailing-slash form);
tags → preserved on their posts (canonical tags taxonomy at write time);
users → attribution (no datasets); members → `member` datasets (contacts,
invitation candidates only, under the register expansion).

### The one engine extension: tags on the post kind

The 05A/05B post destination allowlist had no tags field, so "declared
preserved" could not be honored inside the adapter alone. This pass makes
the smallest engine change that makes preservation real, all of it
post-kind-only and inert for adapters that supply no tags:

- `MIGRATION_DESTINATION_FIELDS.post` gains `'tags'`; a new `'list'`
  mapping transform carries list-valued source fields through
  normalization (the framework cross-check coerces it to `copy`, one line
  in `service.ts`).
- The post writer resolves tag names to the site's canonical `tags`
  taxonomy (find by slug, create on first use as site-scoped tags — the
  taxonomy's default publication scope would demand a publication the
  import does not own — the authors pattern) and
  writes them on create and on the approved-update path; the written
  fingerprint now includes the sorted tag IDs so a locally added/removed
  tag trips the same local-edit protection as a body edit. Posts with no
  tags write an empty list, exactly as before.
- Privileged-call ratchet: the writer's find-or-create adds 2
  `overrideAccess` calls in `writers.ts` (25 → 27), hand-justified in
  `docs/rc4/privileged-call-baseline.json` in this same delivery.
- One transaction-visibility fix in shared code, found by this pass's
  integration proof: `enforceSiteTenantBoundary`
  (`src/collections/canonical-shared.ts`) looked up each relation with
  `req.payload.findByID` WITHOUT passing `req`, so the check ran
  outside the caller's transaction — a tag created moments earlier in
  the same migration-run transaction was invisible and the content
  create failed with a spurious "Not Found" (and the aborted
  transaction cascaded misleading hierarchy errors onto the batch's
  remaining posts). The lookup now passes `req`, so the tenant check
  evaluates inside the caller's transaction; for non-transactional
  callers the req is their own and behavior is unchanged. Isolated
  reproduction before/after: content create with a same-transaction
  tag threw `NotFound` before, succeeds after; the unmodified 05A/05B
  integration suites pass against this tree.

### Operator surface (Migration Center)

The Ghost adapter joins the project-creation adapter list, with its own
help text (native export, never credentials; drafts do not cross; members
are candidates only, explicit opt-in only). Bundle-artifact handling in
the component is generalized over the registered bundle kinds
(`facebook-group-bundle`, `ghost-export-bundle`): upload kind list, the
no-column-mapping artifact card, and the plan-build filter all follow from
the artifact's kind rather than a Facebook-specific branch. The artifacts
route and plan service needed no changes — they were already generic over
`adapterForBundleKind` / the registry. The mapping editor's destination
list for posts gains `tags` and its transform list gains `list`,
mirroring the engine allowlist (server re-validates everything).

## SEAM VERDICT

05B's registry interface held **UNCHANGED**: the `MigrationAdapter` type,
the plan/run machinery, the intake gate and the framework functions are
untouched, and the generic + Facebook adapters behave exactly as before
(their unmodified suites pass). The deliberate, bounded exception is the
tag-preservation extension above — a destination-field addition for the
post kind, not an interface change: no adapter was required to change,
and adapters that supply no tags are byte-for-byte unaffected in
behavior. Every file this pass touched outside the new adapter module,
classified:

| File                                                 | Class                        | What changed                                                                                                                                                                                                                                                              |
| ---------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/portability/migration/adapters.ts`      | registration                 | Import + `GHOST_ADAPTER` entry + one list entry in `MIGRATION_ADAPTERS`. The `MigrationAdapter` type is untouched.                                                                                                                                                        |
| `src/modules/portability/migration/contracts.ts`     | registration + allowlist     | `MigrationArtifactKind` union gains `'ghost-export-bundle'` (the exact precedent 05B set); `MigrationFieldTransform` gains `'list'`; post destination allowlist gains `'tags'`.                                                                                           |
| `src/modules/portability/migration/index.ts`         | registration                 | One barrel export line for the new module.                                                                                                                                                                                                                                |
| `src/modules/portability/contracts.ts`               | registration (THE EXPANSION) | The `ghost-export` entry: `contract-only` → `implemented-contract`; `preserves` deliberately expanded to declare tags preserved and members as invitation candidates only (see the expansion record above); limitations restated honestly. No framework function changed. |
| `src/modules/portability/migration/normalize.ts`     | engine extension             | One new transform case (`list`). Existing transforms untouched.                                                                                                                                                                                                           |
| `src/modules/portability/migration/service.ts`       | engine extension             | One line: the framework cross-check coerces the `list` transform to `copy`, alongside the existing `consent`/`email` coercions.                                                                                                                                           |
| `src/modules/portability/migration/writers.ts`       | engine extension             | Post writer resolves declared tags to the canonical taxonomy on create + approved update; fingerprint includes sorted tag IDs. No other writer changed.                                                                                                                   |
| `src/modules/admin/MigrationCenter.tsx`              | operator surface             | Adapter choice + Ghost help text; bundle-kind handling generalized over the registered bundle kinds (was Facebook-specific); post destination list gains `tags`, transforms gain `list`. Presentation only — the server re-validates everything.                          |
| `docs/rc4/privileged-call-baseline.json`             | ratchet (hand-justified)     | `writers.ts` overrideAccess 25 → 27 with the CSI-05F justification appended (tag find-or-create, same transaction/ledger authority).                                                                                                                                      |
| `tests/unit/portability-contracts.test.ts`           | test (registry status)       | `ghost-export` moves from the contract-only list to the implemented list — the same one-line status move 05B made for `facebook-groups`.                                                                                                                                  |
| `src/modules/portability/migration/ghost.ts`         | NEW                          | The adapter module itself (incl. the register-expansion record and the register gate).                                                                                                                                                                                    |
| `tests/unit/csi05f-ghost-adapter.test.ts`            | NEW                          | 16 unit tests.                                                                                                                                                                                                                                                            |
| `tests/integration/csi05f-ghost.integration.test.ts` | NEW                          | 4 integration tests.                                                                                                                                                                                                                                                      |
| `tests/fixtures/csi05f/ghost-export.json`            | NEW                          | Synthetic fixture, no real PII.                                                                                                                                                                                                                                           |
| this pass file                                       | NEW                          | —                                                                                                                                                                                                                                                                         |

No migration was needed (05B's manual-tasks table and the generic kinds
cover everything; tags write to the existing `tags` collection), so the
migration chain tail is unchanged: `20261225_130000_csi05b_adapter_registry`
(229 migrations on fresh main `fb0c8702`). No new Payload collections, no
baseline-collection columns — the upgrade-migration sentinel rule was not
triggered (the upgrade gate still ran, PASS). No new collections means no
`module-registry.ts` claim was required.

## Reuse (CSI-05 §1 gate — verified, not assumed)

- The entire 05A engine and 05B registry: ledger tables (incl.
  `migration_manual_tasks`), plan/approval fingerprint, checkpointed runs,
  allowlisted writers, publish approval, Migration Center routes/UI.
- The §5 forbidden-field discipline (`isForbiddenSourceField`, reused for
  the whole-export scan), the audience email normalizer, normalization +
  consent classification (`normalize.ts`), and the framework cross-check —
  which now binds Ghost under its own registered key (`ghost-export`)
  with no code change, because 05B made the key a parameter.

## Acceptance evidence (§11)

Fixture: `tests/fixtures/csi05f/ghost-export.json` — synthetic, no real
PII, 17 source records designed so every outcome class occurs
(5 posts/pages + 4 tags + 3 authors + 5 members).

- **M03** — unit + integration: source counts reconcile exactly.
  17 source records = 7 imported (4 posts/pages, 3 members) + 2 rejected
  (a Ghost draft, a member with no email) + 1 duplicate (a second member
  sharing an email) + 3 unresolved (a tag attached to nothing, a tag
  attached only to the rejected draft, an author with no imported post)
  - 2 attribution authors (carried on their posts, never accounts)
  - 2 preserved tags (landed on their posts in the canonical taxonomy).
    Every non-imported record is named in the dry-run report with its reason.
- **M02** — integration: canonical counts (contacts/content/tags) are
  byte-identical before and after the dry run; the report carries
  `canonicalWrites: 0`.
- **M04** — integration: identical rerun completes with 0 created /
  7 skipped; canonical counts and the 7 link rows are unchanged.
  Rebuilding the plan re-raises its manual tasks under the new plan
  version (6 rows, still exactly 3 kinds).
- **Tags preserved (filed ruling)** — integration: the imported
  "Sourdough for beginners" article carries both its tags; the site's
  tags taxonomy holds exactly the 2 preservable tags, created once and
  shared across posts; the page carries its 1 tag.
- **M10/M11** — integration: members are contacts with
  `invitationCandidate: true`, `member` null, zero member accounts
  created; the explicit opt-in member is stored `consentState:
'subscribed'` with `consentEvidence: 'source-export'`; the opted-out
  member is `unsubscribed`; the member with no flag is `unknown` with
  `consentEvidence: 'none'` — NOT subscribed.
- **Register expansion** — unit: the live register declares members as
  invitation candidates only; `GHOST_MEMBERS_DECLARED` follows the live
  entry; the gate function returns false for an undeclared entry.
- **§5/§6** — unit + integration: an export carrying an `api_keys`
  section (or a `session_token` field) is refused before any dry run,
  with the material named; non-Ghost shapes and a missing posts table
  are refused; the adapter accepts the bundle kind only.

Suites: `tests/unit/csi05f-ghost-adapter.test.ts` (16 tests),
`tests/integration/csi05f-ghost.integration.test.ts` (4 tests,
migrations-built acceptance DB). The unmodified CSI-05A suites (13 unit +
4 integration) and CSI-05B suites (16 unit + 4 integration) pass against
this tree — the registry's no-behavior-change proof for a third adapter.
Production build is CI's job and was not run locally (this VM OOMs on it).

## Gauntlet (final tree, CI order, run locally)

All stages run on the final tree, in CI order, against the local
migrations-built acceptance DB (`csi05f_release_acceptance`; upgrade
rehearsal on `csi05f_upgrade_acceptance`). Production build NOT run
locally (VM memory rule) — CI is its arbiter; everything below is
"locally verified" only.

1. **Fresh migrations — PASS.** 229 migrations applied from empty;
   chain tail unchanged: `20261225_130000_csi05b_adapter_registry`
   (this pass adds no migration).
2. **Fixture seed — PASS** (`db:seed`, exit 0).
3. **Upgrade migrations — PASS.** "Upgrade rehearsal state passed:
   rc4-01 (20261126_120000_rc3_ce_monetization) -> current, zero data
   loss." No `verify-upgrade-migration.ts` sentinel conversion was
   required: this pass adds no columns to any baseline-`20260914_110000`
   collection (no migration at all).
4. **Format — PASS** (repo-wide `prettier --check .`, exit 0).
5. **Lint — PASS** (`eslint . --max-warnings=0`, exit 0).
6. **Typecheck — PASS** (`tsc`, exit 0).
7. **Ratchets — PASS** (`check:regression`): privileged calls green
   with the hand-justified writers.ts 25 → 27 entry, import cycles,
   architecture boundaries, RC4 ledger all PASS; presentation-bundles
   SKIP (no local `.next` build tree — CI covers it; a skip is not a
   pass and is not claimed as one).
8. **Unit — PASS.** 600 files, **5422/5422 tests** (includes this
   pass's 16 Ghost adapter tests and the updated
   `portability-contracts` register test).
9. **Integration — targeted PASS, full suite PASS with the known
   pre-existing failure set only.** Targeted (fresh DB): CSI-05F 4/4 +
   CSI-05A 4/4 + CSI-05B 4/4 = 12/12. Full suite on the
   migrations-built DB: 249 files — 239 passed, 3 failed, 7 skipped;
   1357 tests — 1308 passed, 1 failed, 48 skipped. The 3 failing files
   are the pre-existing set documented by the 05B/05C lanes, none in
   portability/migration code, each with its cause visible in the log:
   `rc322-federation-demo` and `rc415-identity-chain` fail in
   `SiteSettings.hooks.beforeValidate` with a canonical origin host
   "localhost" conflict between sites created by parallel suites
   sharing one DB, and `video-project-store` fails one test on an
   ffprobe frame-rate expectation (`144/5` received vs `30/1`
   expected — local ffmpeg build difference). The CSI-05F, CSI-05A and
   CSI-05B integration files all pass inside the full run.
10. **Production build — NOT RUN locally** (standing rule; CI is the
    arbiter).

## Lane guards honored

No invitation sending (05H), no cutover/DNS/redirect machinery (05G — source
URLs are preserved as canonical paths only, no redirects are created), no
other platform adapters (parallel 05C/05D/05E lanes untouched; their trees
were never modified and suites ran strictly one lane at a time), no Ghost
API client or credential use of any kind, no Renegade ID, no federation,
no pricing changes, no second scheduler/identity store/durable service,
no new Payload collections, no new migration, no new job task slug.
Environment incidents during the build, handled: EDQUOT at first worktree
checkout (freed via caches plus removing eleven CLEAN, already-merged
lanes' worktrees — `git worktree remove`, never `--force`; branches and
objects remain in the shared gitdir) and two mid-build VM replacements
(PostgreSQL install wiped each time; rebuilt from `18b-pg-install.sh` +
`18b-mig.env`, all DB-backed stages run afterward on the rebuilt
environment; suites of the parallel lanes were waited out, never
killed, per the one-lane-at-a-time rule).

## Statuses (§12)

- Ghost native JSON export (posts, pages, tags, authors, members under
  the CSI-05F register expansion): **locally verified** (fixture proof
  only — no live Ghost anything exists or is claimed).
- Ghost Admin API / any live provider path: **unsupported** by design in
  this slice — the owner's export file is the only input.
- Ghost theme code, settings and paid-tier configuration: **manual**
  recreation tasks, named on every plan — never imported silently.
- Member extraction beyond the owner's own export: **unsupported**,
  permanently — the export the owner holds is the whole input.

## Honest gaps

- Production build, boot smoke and browser journeys were not run locally
  (VM memory); CI arbitrates them.
- The engine carries one primary author per article: additional Ghost
  authors are named in the dry-run warnings (with their names), not
  silently dropped, but they are not written as co-authors — crediting
  them is a by-hand edit until the envelope carries multiple authors.
- Ghost's Lexical/Mobiledoc bodies are not reconstructed: the export's
  HTML body is imported (plaintext fallback when HTML is absent, named
  in a warning). Member labels, comment counts and other Ghost-only
  metadata surface as named unclaimed sections/fields, not destinations.
- Manual tasks have no completion endpoint (unchanged from 05B) — they
  are listed as open to-dos.
- Cosmo's CSI prep documents were not present in the repo at build time
  (no 05F/Ghost prep file exists under `docs/research/community-sovereignty/`
  on fresh main); this pass was built from the charter, the 05A/05B pass
  files and the filed CSI-05F rulings, which were complete and consistent.
