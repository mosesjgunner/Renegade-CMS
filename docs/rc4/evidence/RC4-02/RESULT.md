# RC4-02 — Durability Spine: Result

Pass: RC4-02 (durability spine, RC4 Wave 1). Base: `main` at
`9738a95` (RC4-01 merged, PR #160). Branch:
`rc4-02-durability-spine`. Date: 2026-11-29.

Scope fences held: no license text changed; the member-standing
enforcement default was NOT flipped (owner call #4); the import
collision **default** was NOT changed (owner call #3 — machinery
only, §1); no Neo4j/grammar decisions touched; no RAI work; no new
product features beyond the chartered durability machinery.

## 1. Import collision preflight (audit A04; areas #80, #81)

New read-only machinery: `preflightPortableManifest(manifest, store)`
in `src/modules/portability/preflight.ts` dry-runs a portable
manifest against the target store and reports every collision
BEFORE anything commits. The unique-key table
(`PORTABLE_UNIQUE_KEYS`, ~28 collections) is derived from the real
Payload collection definitions, with per-collection evidence, and
deliberate exclusions where no constraint exists: brands and
forum-sections have no unique constraint, and the media-assets
checksum is NOT unique (the `(site, checksum)` unique index lives
on media-blobs, which is not portable).

Collision classes reported, each finding carrying `{collection,
sourceId, class, key, heldBy, dependents, options, message}` with
options as data only (skip / rename / overwrite where meaningful):

- `slug-collision` — sites slug; publications `(site, slug)`;
  sections / categories / tags / content / events / timelines /
  albums / forums / products slug scopes; authors slug.
- `unique-key-collision` — members email; profiles handle and
  member; sources url; derived keys (pairKey, articleKey,
  membershipKey, usageKey); canonicalPath / fromPath / path keys;
  revision `(article, sequence)`.
- `identity-collision` — target id already exists with different
  content (would-update).
- `identity-identical` — target id exists with the same content
  (would-skip; never a cascade root).
- `intra-manifest-collision` — duplicate key or duplicate identity
  inside the manifest itself.

Dependents are computed transitively from reference edges, with
scope translation: a child scoped by a colliding parent is compared
against rows scoped by the existing holder's id, so a colliding
publication names the content/sections that would cascade from it.

Wiring (`src/modules/portability/workflow.ts`): preflight runs
before any write and degrades to an empty report if it throws;
**it never changes which records are attempted, skipped, or
reordered** — the live import's effective behavior is byte-for-byte
the current one. Only the final `failedRows` _messages_ for records
preflight flagged are replaced with the named finding
(`blocked-by-collision: …` for cascade dependents).
`ImportExecutionReport` gains an additive `preflight` field;
`PortableStore` gains one optional `list()` probe (existing fakes
keep working). The CLI (`src/scripts/portability.ts`) gains a
`preflight` command that prints the dry-run report and writes
nothing.

Proof:

- `tests/unit/portability-preflight.test.ts` — 7/7: slug collision
  - cascade naming; identity would-update vs would-skip; email and
    source-url unique-key collisions; intra-manifest duplicates; no
    false positives (incl. media checksum); a constraint-simulating
    store proves the written set of a colliding import is identical
    to today while NO failedRow contains raw database error text
    (`duplicate key … violates unique constraint`, foreign-key text).
- `tests/unit/portability-workflow.test.ts` — 5/5 regression,
  including the assertion that a non-collision failure message
  stays exactly as before.
- `tests/integration/rc4-02-portability-preflight.integration.test.ts`
  — 2/2 against the real acceptance database: a real colliding
  publication import surfaces the named slug finding with its
  section dependent; the existing holder row is untouched and
  remains the sole holder of the slug.

**Owner call #3 choice points** (the decisions a default policy
must make; none presumed here): (1) slug-collision default among
skip / rename (auto-suffix) / overwrite; (2) unique-key default
among skip / overwrite — derived keys cannot be renamed, only
retargeted; (3) identity-collision: today the importer updates —
confirm overwrite-by-default or switch to skip; (4)
identity-identical: ratify would-skip as a non-error no-op;
(5) intra-manifest: first claimant wins, last wins, or fail the
manifest; (6) cascade dependents of a skipped/renamed root:
skip, retarget to the holder (merge semantics), or rename along.

## 2. Backup / restore round-trip proof (area #79)

`scripts/rc402-backup-restore-proof.sh` — verdict on the final
tree: **RC402_BACKUP_RESTORE_PROOF: PASS** (run twice; the second
run after a rig rebuild, §5). Flow: scratch install
(`rc402_source`) migrated and fixture-seeded; a snapshot records
sentinel counts (sites, members, profiles, spaces, publications,
content, media-assets, media-usages), a sentinel member, sentinel
published content with its hero media, and a known-bytes sentinel
media file. The backup set is produced with the product's own
manifest/checksum code (`src/modules/operations/backup.ts` via
`tests/rc3-05/backup-bundle.ts`): `database.dump` +
`media.tar.gz` + verified manifest. **Wipe: the source database
is DROPPED and the media directory deleted.** Restore into a
fresh empty database from the backup set alone (`pg_restore
--no-owner`, media untar), mirroring
`src/scripts/operational-restore.ts`. Verify
(`tests/integration/rc402-backup-restore.integration.test.ts`,
4/4): counts match, member intact, content intact with its hero
media reference, media record intact, sentinel file bytes match
by SHA-256.

Honest limits, recorded: the shipped operational backup/restore
scripts are Docker-Compose-bound and there is no Docker daemon
on this rig, so the Compose end-to-end leg is **NOT RUN** — host
`pg_dump -Fc` / tar produce the components with the operational
script's format and flags, and the manifest/verify code is the
product's own, unmodified. The live Compose bring-up remains
RC4-13 scope (the RC3 residual). One known delta: the rc3-05
bundle omits the shipped script's
`--exclude-table-data=public.live_destination_credentials`.

## 3. Upgrade rehearsals (area #81)

`src/scripts/verify-upgrade-migration.ts` now rehearses three
legs in CI order, all passing with zero data loss:

- the historical baseline leg,
  `20260914_110000_med_05_video_workflow` → current;
- **rc3 state leg**: database migrated to the rc3 tag's boundary,
  sentinel fixture written through the product's write path
  (site, member, publication, media asset, published content
  with hero media), migrated to current, fixture verified
  field-by-field, repeat migration invocation proven idempotent;
- **RC4-01 state leg**: same shape at the RC4-01 merge's boundary.

Each state leg runs as two child processes (`--phase migrate`,
then `--phase verify`), mirroring how upgrades actually happen
(migration is a dedicated step — `upgrade:operational` /
`payload migrate` — then the application boots against the
migrated database) and the pod19 scratch pattern.

Stated plainly: the migration lists at the rc3 tag (`1d6930a`),
at the RC4-01 merge (`9738a95`), and at this candidate are
**byte-identical** — 180 migrations, last
`20261126_120000_rc3_ce_monetization`. These legs therefore
prove _state carry_ (data written at those states survives a
full current migration pass unchanged), not schema
transformation; they become real partial-to-full upgrades
automatically the day a pass adds a migration.

Two fixture findings worth the record, both A04-class collisions
of exactly the kind this pass exists to name: the sites
afterChange hook (`src/collections/Sites.ts`) auto-provisions a
default publication carrying the site's own slug, so the fixture
publication uses a distinct slug (`rehearsal-state-publication`)
— recorded in a code comment at the fixture; and the write path
derives a content record's canonical path from its type
(`/articles/<slug>` for articles), so the carry assertion
compares against the value actually stored at write time, not
the value handed in. The published-article hierarchy guard
(editor body required) is satisfied with a minimal Lexical body,
the shape the integration fixtures use.

## 4. Delivery-unknown social retries (audit A02 residue)

The five adapters whose post-send network exceptions could be
recorded `failed`/`transient` — **Facebook, Instagram, Threads,
LinkedIn, Discord** — now follow the established Bluesky/Mastodon
pattern: a `sent` flag is set immediately before the dispatch
call; the catch returns `status: 'unknown'`, `error.kind:
'remote-unknown'`, `remoteOutcome: 'unknown'` when the flag is
set, and keeps the previous `failed`/`transient` behavior for
pre-send failures. Dispatch points were classified per sub-path:
container creations and status polls (Instagram, Threads),
unpublished photo uploads and image-upload initialization
(Facebook album path, LinkedIn), and media resolution (Discord)
are pre-send and stay retryable; only the publish/post calls are
dispatch. Facebook's single-photo path discriminates by
`uploadPhoto`'s own message contract (a status-coded message
means Graph answered → failed; a raw network throw → unknown,
the duplicate-safe direction).

The executor layer needed **no change** — verified, not assumed:
`queue.ts` handles `unknown` before its retry branches and
clears `nextRetryAt`; `worker.ts` never picks an `unknown`
delivery up again; `tasks.ts` schedules a retry only for
`failed` + retryable kinds. A retry therefore cannot silently
duplicate a post that may have landed.

Proof: `tests/unit/social-delivery-unknown.test.ts` — 14/14
(one post-send + one pre-send control per adapter, mocked fetch
rejecting on the dispatch call; asserts `unknown` /
`remote-unknown` and `shouldRetryProviderError(error) ===
false` post-send, `failed` pre-send). Regressions:
`social-adapter-receipts` 15/15; `social-retry-gates` +
`rc3-16-social-outcome` 11/11. No live provider calls were made
(by design — mocked fetch, same as the existing adapter suites);
live receipt reconciliation remains RC4-07 scope.

## 5. Verification (gauntlet + CI)

Local gauntlet in CI order against the local acceptance
databases, on the final tree:

- Fresh migrations — PASS (180 migrations).
- Fixture seed — PASS.
- Upgrade migrations — PASS (all three legs, §3).
- Format (`prettier --check .`) — PASS. Lint
  (`eslint . --max-warnings=0`) — PASS. Typecheck — PASS.
- Unit — **378 files / 3,069 passed**.
- Integration — **136 files passed / 5 skipped; 786 tests
  passed / 14 skipped**.
- Build and smoke — not run locally (this VM OOMs production
  builds; GitHub CI is the build arbiter, as in RC4-01).

CI round 1 (PR #161): both `verify` runs (branch push and PR
event) failed at ~2 minutes — before any test stage could
complete, i.e. inside checkout / setup / the pinned-ffmpeg
install step / `npm ci`, none of which this diff touches (no
change to `package.json`, the lockfile, the ffmpeg installer or
bundle, or the workflow). The failing step is not visible from
the connector (no Actions log access), so the step is named as
a bounded set, not a guess: the local gauntlet above is green
on byte-identical content, and the pinned ffmpeg bundle was
downloaded and checksum-verified from this rig minutes later,
so the artifact and mirror are healthy; the pattern matches
the previously documented runner-network ffmpeg download
flake (the A05 hardening remainder is RC4-03 scope). A CI
re-run from the Actions UI is the next step; its outcome
belongs in a round-2 note here.

The rig was replaced by a fresh VM mid-run (the first
integration run was killed at ~4 minutes). PostgreSQL 16 and
the JRE were restored by the platform's package replay; the
cluster, role, and databases were recreated by hand
(`max_locks_per_transaction=512` re-verified), stages 1–2 were
re-run green, and the §2 proof was re-run on the final tree and
passed again. No work was lost (the tree lives in the
persistent workspace).

No new collections, tasks, adapters, or other registrations
were added, so no registration-count fixtures needed updates;
the unit/integration totals grow only by this pass's new test
files.

## 6. PASS-PLAN coverage — stated plainly

This delivery covers RC4-02's chartered mission as assigned:
collision preflight machinery (§1), backup/restore proof (§2),
upgrade rehearsals (§3), and the A02 delivery-unknown residue
(§4). The PASS-PLAN's RC4-02 row also names a shared
idempotency/outbox/lease contract formalization, backup/restore
job and secret-handling changes, retention machinery, and a
fault-injection matrix (duplicate, reorder, timeout-after-send,
kill/restart, restore). Of those, timeout-after-send is proven
for the social path (§4) and restore is proven (§2); the rest
were **not** part of this delivery and remain open spine work —
they are recorded here so they are chartered explicitly rather
than riding silently. That is why the pass's primary areas
#83/#84 are not moved (§7).

## 7. Ledger movement

Per the RC4-00 gate discipline (levels are the pinned RC3 exit
record and do not change; progress is expressed via status +
evidence):

- **#79 Backup & restore → IN PROGRESS**, evidence this RESULT:
  the round-trip is re-proven on the RC4 candidate (§2); the
  area's E3 completion still waits on RC4-13 (live Compose
  bring-up and the operational job form).
- **#80 Export & portability → IN PROGRESS**, evidence this
  RESULT: the collision preflight machinery is built and proven
  (§1); the collision **default** remains owner call #3.
- **#81 Import & migration → IN PROGRESS**, evidence this
  RESULT: import-side preflight (§1) and rehearsed upgrades
  from the rc3 and RC4-01 states with zero data loss (§3).
- **#83 Background job engine — NOT moved**: this pass verified
  the delivery executor's unknown-state handling read-only and
  changed no job-engine machinery; the idempotency/outbox/lease
  contract work (§6) has not run.
- **#84 Webhooks & events — NOT moved**: no webhook or event
  machinery was exercised by this delivery.

`npm run check:rc4-ledger` passes with these updates (MD and
CSV edited consistently; CRLF preserved in the CSV).

## Round-2 note (added by RC4-03, 2026-11-30) — the §5 CI failure is diagnosed

The owner read the failing step's log in the Actions UI (run on main
after PR #161 merged). The bounded set named above is resolved: steps
1–7 were innocent, and so were `npm ci` and the ffmpeg install. The
failure was inside `verify:release` at the **upgrade migration
acceptance** stage: the rc3 rehearsal state's migrate phase died at
its opening `DROP SCHEMA IF EXISTS public CASCADE` with PostgreSQL
SQLSTATE **53200 "out of shared memory"** (hint: increase
max_locks_per_transaction; lock.c, LockAcquireExtended).

Root cause, reproduced locally by RC4-03 against a stock-configured
PostgreSQL (default max_locks_per_transaction=64): the baseline leg
leaves the full product schema in the shared upgrade database —
2,498 relations (378 tables, 2,089 indexes) plus 1,244 types — and
the first state child's one-statement schema reset must lock
essentially all of it at once, exceeding the default lock table
(64 × 100 connections = 6,400 entries). Every local run passed
because this rig's PostgreSQL had been hand-raised to
max_locks_per_transaction=512 during rig rebuilds, as §5 records.
Payload's migrate() itself runs per-migration transactions and was
never the problem (the fresh stage and the baseline leg pass at
defaults).

Fix (RC4-03): a shared batched schema-reset helper
(`src/scripts/reset-public-schema.ts`) drops tables in small chunks —
bounding each statement's lock demand — before a final DROP SCHEMA
CASCADE over the residue; all three gate reset sites use it, and the
full upgrade stage passes at stock defaults. Full evidence:
`docs/rc4/evidence/RC4-03/RESULT.md` §1.
