# CSI-05A — Migration Foundation (generic CSV/JSON slice)

**Program:** CSI — Community Sovereignty & Universal Distribution; CSI-05 Migration & Portability Engine
**Deliverable:** CSI-05 charter §10 first slice (05A), acceptance core CSI-05 §11 M01/M02/M04/M05
**Scope of this document:** The complete execution prompt for the 05A pass, written to match
what was built. 05A is the generic foundation only: migration project + immutable plan +
durable run/checkpoint records on the existing import framework, the generic CSV/JSON
adapter, and the Migration Center operator surface for charter §3 steps 1–7. Platform
adapters (05B–05F), cutover (05G), and invitation sending are later slices and are NOT
in this pass.

## Baseline record

| Field           | Value                                                                                                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository      | https://github.com/mosesjgunner/Renegade-CMS                                                                                                                            |
| Base commit     | `d793c70a` — "Merge pull request #324" (refs/gh/main at lane start)                                                                                                     |
| Branch          | `csi-05a-migration-foundation` (local only; pushes/merges are the owner's)                                                                                              |
| Founding docs   | CSI-05 charter (adopted by the owner 2026-12-14, "Start building"); CSI-00 baseline audit                                                                               |
| Dependency gate | CSI-05 §1: build ON the existing generic import framework and CE-05 portability machinery. No parallel import engine, no second identity store, no new durable service. |

## What the pass builds

### 1. Ledger (PostgreSQL, raw-SQL migration — the `service_booking_holds` precedent)

Migration `20261214_120000_csi05a_migration_foundation` creates five internal tables
(never Payload collections): `migration_projects`, `migration_artifacts` (source text
stored server-side with a 30-day `expires_at`; never served over HTTP),
`migration_mapping_profiles` (mappings only — no member data),
`migration_plans` (immutable once approved; approval supersedes other drafts),
`migration_runs` (durable checkpoint + counts JSONB; publish approval recorded
separately from import approval), and `migration_record_links` — the §4 idempotency
ledger, UNIQUE(site_id, source_instance, record_type, external_id), storing the source
checksum and the written-state baseline fingerprint per record.
Migration `20261214_130000_csi05a_jobs_task_slug` registers the
`migration-import-run` Payload job task slug in the jobs enums.

### 2. Engine (`src/modules/portability/migration/`)

- `contracts.ts` — record kinds, destination field allowlists, normalized envelope,
  idempotency key (site + source instance + record type + stable external ID), and
  the §5 secret-field rejection (`isForbiddenSourceField`: password/session/secret/
  credential/token material in any spelling; a plan that maps one is refused before
  any dry run).
- `parse.ts` — §6 hostile-input parsing: CSV/JSON only; archive magic bytes (ZIP/
  gzip/RAR/7z) rejected before any other check; XML/HTML rejected on first content
  byte (no XML parser is ever invoked — no XXE surface); JSON depth/key caps and
  `__proto__`/`constructor`/`prototype` key rejection; core CSV parser ceilings
  (5 MB / 10k rows) reused; formula-leading CSV cells counted and carried as inert
  data with a warning.
- `normalize.ts` — per-kind normalization into the §4 envelope, consent
  classification (unknown = NOT subscribed), deterministic `row:{checksum}` IDs for
  sources without stable IDs, invalid-row quarantine.
- `service.ts` — plan building cross-checks every dataset through the existing
  framework (`discoverImport`/`previewMapping`/`validateImportPlan` in
  `src/modules/portability/contracts.ts`, with marketing enrollment and financial
  finalization disallowed), dry-run report with counts by type incl.
  invalid/duplicate/unsupported and consent tallies, `canonicalWrites: 0` always,
  and a plan fingerprint (the CE-05 `expectPreflight` pattern) revalidated at
  approval. Runs execute in bounded batches (default 50) inside one PostgreSQL
  transaction per batch under a `pg_advisory_xact_lock` per (site, source
  instance); checkpoint + counts persist after every batch; pause/resume/cancel
  are run-row states honored between batches; a zero-progress batch with failures
  fails the run. Publish is a separate recorded approval that flips only that
  run's links (content draft → published; discussions review → clear).
- `writers.ts` — the destination allowlist, one kind → one canonical destination,
  dependency order suppression → forum-section → forum → member → post → topic →
  reply: suppressions, contacts (members as invitation candidates only — status
  'lead', consent stored as evidence, never an account/role/subscription),
  content (always staged 'draft'), forum-sections, forums, discussions (staged
  `moderationState: 'review'`) + discussion-posts with `authors` historical
  attribution. Conflict policies: skip / update / copy / manual-review; 'update'
  is implemented for post + member and refuses when the target's current
  engine-owned fields no longer fingerprint to the link's written baseline —
  local edits are never overwritten silently. Foreign collisions (a contact or
  path the engine did not write) are conflicts: people are never merged on email
  alone.
- `tasks.ts` — Payload job `migration-import-run` (queue `operations`, retries 0 —
  the checkpoint is the recovery), registered in `src/modules/operations/tasks.ts`;
  one invocation runs one bounded batch and re-queues itself while running.
- `access.ts` — operator authorization wrapping the existing
  `canMigrateLegacySite` grant.

### 3. Migration Center (charter §3 steps 1–7, generic adapter)

API routes under `src/app/(frontend)/api/migration/center/` (project create/list/
detail, artifact upload, plan build, plan approve, run start, run control,
run publish) and the operator page `src/app/(frontend)/admin/migration/center/`
with `src/modules/admin/MigrationCenter.tsx`: project → upload/inspect → per-artifact
mapping editor (mapping profiles reusable) → dry-run report → pinned-plan approval →
run with progress + pause/resume/cancel + failed-row detail → publish approval.
The UI states plainly that invitations are NOT sent in this slice.

## Reuse (CSI-05 §1 gate — verified, not assumed)

- Framework: `src/modules/portability/contracts.ts` (`IMPORT_ADAPTERS`,
  `discoverImport`, `previewMapping`, `validateImportPlan`, `checksum`).
- CE-05: approval fingerprint revalidation pattern; exact-count reporting.
- `src/modules/core/csv.ts` (parser ceilings, formula-escaping exporter).
- `src/modules/portability/legacy-migration/body.ts` (`legacyBodyToLexical`) and
  the `PayloadLegacyMigrationStore` create shapes (incl. `pathOverride: true`).
- `src/modules/audience/csv-import.ts` shapes + advisory-lock pattern;
  `audienceDigest`/`normalizeEmailAddress` from `src/modules/audience/contracts.ts`.
- `executeDbQuery` (`src/modules/community/db-query.ts`), `transactionPayload`
  (`src/modules/core/transaction-payload.ts`), existing Payload Jobs/worker.

## Acceptance evidence (§11)

- **M02** — integration test snapshots canonical counts before plan build and
  asserts them unchanged after the dry run; the report carries
  `canonicalWrites: 0`.
- **M01** — the approved run imports the full fixture set (suppression, section,
  forum, 3 member rows → 2 contacts + 1 duplicate conflict, 2 posts, topic,
  reply) to canonical destinations; destinations verified natively (contacts are
  invitation candidates with `member` null and zero member accounts created;
  posts land as drafts; discussion staged in review; exactly 9 link rows).
- **M04** — identical rerun: 0 created, all skipped, counts unchanged; changed
  source under 'skip' conflicts without touching the record; under 'update' it
  applies; after a local edit, 'update' conflicts and the local edit survives.
  Concurrency: per-scope advisory lock + the link ledger's unique key.
- **M05** — batch size 3 against 10 records: pause after batch 1 leaves the
  checkpoint at exactly 3 completions; resume drives to completion; a cancelled
  run executes no further batches and writes no links.
- **§5/§6** — a plan mapping `password_hash` is refused; unit suite covers archive
  magic, XML/XXE, prototype-key, NUL, formula-cell, and forbidden-field cases.

Suites: `tests/unit/csi05a-migration-foundation.test.ts` (13 tests),
`tests/integration/csi05a-migration-foundation.integration.test.ts` (4 tests,
disposable per-lane acceptance DB; full migration chain proven from an empty
database). Existing portability unit suites re-run green. Production build is
CI's job and was not run locally.

## Lane guards honored

No platform-specific adapters (05B–05F), no CMS converter work (the dots' MIG
seam, CSI-00 collision C-4), no Renegade ID, no federation, no invitation
sending, no DNS/cutover, no pricing changes, no second scheduler/identity
store/durable service.
