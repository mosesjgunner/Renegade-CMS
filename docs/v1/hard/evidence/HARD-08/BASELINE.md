# HARD-08 — Baseline evidence

Tree: `v1-hard-08-stock-postgres-lock-resilience` at base `45c499e`
(GitHub main, merge PR #246). Payload **3.90.2**. Local database:
PostgreSQL **16.16** (Ubuntu), freshly provisioned for this lane.
Dispositions: **VERIFIED** (control exists + evidence), **GAP**
(severity + failure scenario), **RESIDUAL** (control exists,
hardening missing), **OUT-OF-SCOPE** (reason).

---

## 1. Effective settings — stock everywhere (VERIFIED)

Local server, `SHOW` on the lane's PostgreSQL 16.16:

| Setting                   | Value | Stock default |
| ------------------------- | ----- | ------------- |
| max_locks_per_transaction | 64    | 64            |
| max_connections           | 100   | 100           |
| shared_buffers            | 128MB | 128MB         |
| lock_timeout              | 0     | 0 (unbounded) |
| statement_timeout         | 0     | 0 (unbounded) |
| deadlock_timeout          | 1s    | 1s            |

Production: `compose.production.yaml` pins
`postgres:17.6-alpine` with **no** `command:` overrides, no custom
`postgresql.conf`, and no settings environment — the shipped
appliance runs the image's stock defaults. `install.sh` drives the
same compose file, so the installer path is identical. Historical
RC1 harnesses that raised `max_locks_per_transaction` (256/512) via
compose overrides were evidence rigs, never the production shape
(`docs/rc/evidence/rc1/**`, RC4-03 RESULT §1).

**Recorded requirement (explicit, per plan):** Renegade requires
**no non-default PostgreSQL settings**. Supported versions: the
shipped image is PostgreSQL **17.6**; the canonical migration gates
also pass on **16.16** at stock defaults (this lane), so the
supported minimum is **PostgreSQL 16** with stock configuration.
Connection budget at stock defaults: 100 server connections shared
by web, worker and the one-shot migrate service.

## 2. Production migration path (VERIFIED)

- `compose.production.yaml`: a dedicated one-shot `migrate` service
  runs `npm run db:migrate` (`payload migrate`) and exits; web and
  worker `depends_on` its successful completion
  (`docs/PRODUCTION_DEPLOYMENT.md` states the same contract:
  "a failed migration prevents the new web and worker processes
  from starting").
- `src/payload.config.ts:99`: the postgres adapter is configured
  `push: false` — Payload's dev schema sync (which can drop and
  recreate) never runs against a production database.
- The web image's CMD is the standalone server only (Dockerfile);
  nothing in the web or worker boot path applies migrations.
- Payload's migrator runs **each migration in its own
  transaction** and records it in `payload_migrations` only on
  commit (framework behavior, RC4-03 RESULT §1; re-proven by this
  lane's interrupt/restart exercises, RESULT §3).

## 3. Readiness excludes unapplied schema (VERIFIED, one RESIDUAL)

`src/app/(frontend)/health/ready/route.ts`:

- Fails closed with 503 when any registered migration name is
  missing from `payload_migrations` — a **name-set** comparison, so
  a renamed/replaced/partially applied set cannot pass on count
  alone (route.ts:36-53).
- Fails closed when the raw pool is unavailable (checks
  "unverifiable, not verified", route.ts:19-33) and when either of
  two drift-prone runtime columns is missing (route.ts:56-73).
- `/health/live` is a constant 200 with no side effects — liveness
  triggers no recovery action (route.ts, 6 lines).

**RESIDUAL (F8-2, P3):** readiness does not flag applied names that
are _not_ registered (schema ahead of code, e.g. mid-rolling-upgrade
or a database restored from a newer release). Flagging them is not
a safe in-lane change: during every compose upgrade the database is
migrated before the new web starts, and historical rehearsal states
must not be declared unready for carrying their own era's names.
Recorded for HARD-15's candidate review; behavior unchanged.

## 4. Static migration audit — 193 migrations (VERIFIED with notes)

Method: per-direction statement classification of every file in
`src/migrations/` (up() separated from down()), cross-checked
against `src/migrations/index.ts`. Full per-migration table is in
`control-matrix.csv` companion data (RESULT §2 summary).

- **Registration:** 193 files, 193 registrations, sets identical —
  every migration is registered exactly once.
- **Ordering:** execution order is registration order. One
  historical inversion: `20261122_160000_rc319_automation_resume_task`
  is registered after the `cre01…cre08` sequence (150000–190000 of
  the same day). Its up() is a single `ALTER TYPE … ADD VALUE`,
  which depends on none of them — harmless, recorded.
- **Destructive up() statements are rare and early:** 2 migrations
  with DROP TABLE, 2 with DROP COLUMN, 1 with DELETE — all in
  August/September 2026 reconciliation passes (e.g.
  `20260812_080000_m02_first_run_installation`,
  `20261203_120000_rc405_community_overhaul`'s bounded DELETE);
  none in the RC4/HARD era. down() drops are the normal generated
  inverse and are not counted against this.
- **Backfills:** 11 migrations run UPDATE in up(); **every one is
  WHERE-bounded**. No unbounded full-table rewrite backfill exists
  in the set.
- **NOT NULL:** 47 migrations ADD COLUMN … NOT NULL — the Payload
  generated pattern pairs them with a constant DEFAULT in the same
  statement (no table rewrite on PG ≥ 11, no null window).
- **Volatile defaults (the audit's one real lock-footprint note):**
  exactly 2 migrations ADD COLUMN … DEFAULT now() on a
  _pre-existing_ table — `20260829_120000_quality_runtime`
  (`quality_issues.last_seen_at`) and
  `20260922_120000_comm_06c_notification_preferences_and_outbox`
  (line 67, an outbox table's `scheduled_for`). A volatile default
  forces a full table rewrite under ACCESS EXCLUSIVE in every
  PostgreSQL version (the PG 11 fast-default path covers only
  non-volatile defaults). Both shipped in Aug/Sep 2026 when the
  affected tables were new and small, and every current install has
  already applied them; only an upgrade from a pre-August-2026
  state would traverse the rewrite today, bounded by that one
  table's size. Historical migrations are never edited — the
  durable output is the authoring rule in RESULT §5 (no volatile
  defaults in ADD COLUMN on existing tables).
- **Indexes:** 1,742 CREATE INDEX statements, 0 CONCURRENTLY —
  expected and correct here: Payload runs each migration inside a
  transaction, where CREATE INDEX CONCURRENTLY is illegal. Index
  builds on pre-existing tables occur in 76 migrations; the largest
  single one (`20260826_053416_second_pass_schema`, 83 indexes) ran
  when the product's tables were new/empty at its point in history.
  The residual risk class — a _future_ migration adding many indexes
  to _populated_ tables — is a convention matter, addressed by the
  authoring guidance in RESULT §5, not by editing history.
- **SET NOT NULL:** 5 migrations in up(); in each checked case the
  same migration first backfills the nulls (bounded UPDATE …
  WHERE col IS NULL), so the constraint scan succeeds — the cost
  is one scan under ACCESS EXCLUSIVE on era-small tables.
- **Duplicate object names:** 12 index/constraint names appear in
  more than one migration. **Every occurrence is guarded** —
  `CREATE INDEX IF NOT EXISTS` or a
  `DO $$ … EXCEPTION WHEN duplicate_object` block (verified by
  inspection, e.g. `20260913_080000_med_02_dam_governance` lines
  64-69, `20260826_053416_second_pass_schema` line 1978). No
  duplicate-object defect exists; the guards are the established
  house pattern for reconciliation migrations.
- **Lock footprint of the set as a whole:** each migration is one
  transaction; no migration wraps the schema in a single
  multi-hundred-relation statement. The one historical offender —
  the gate scripts' one-shot `DROP SCHEMA public CASCADE` — was
  RC4-03's failure and is fixed (§5).

## 5. The RC4-03 lock-table failure — status at this tree

RC4-03 (RESULT §1) diagnosed CI's SQLSTATE 53200 "out of shared
memory": a one-shot `DROP SCHEMA public CASCADE` over the full
schema (≈2,498 relations + 1,244 types at that tree) needs more
locks than the stock table holds (64 × 100 = 6,400). The fix was
script-side: `src/scripts/reset-public-schema.ts` drops tables in
chunks of 50, then drops the small residue. All three gate reset
sites use it (`verify-fresh-migration.ts`,
`verify-upgrade-migration.ts` ×2). No server setting was raised.

This lane re-proves both halves at today's larger schema (193
migrations): the one-shot drop still fails with 53200 and the
chunked reset still succeeds — see RESULT §3 (census-repro
exercise) for the measured counts.

**Remaining exposure (F8-3, P3):** the _operator-side_ version of
the same hazard, filed by RC4-03 to RC4-13 and still open at this
tree: no operator document states that a full-schema drop/reset of
a Renegade database must not be done in one statement on a
stock-configured server. `docs/PRODUCTION_DEPLOYMENT.md` documents
backup/restore and the migration service but never mentions the
lock table or the batched pattern. This lane closes the
documentation half (RESULT §5); product code contains no one-shot
`DROP SCHEMA` outside the reset helper (grep-verified across
`src/` and `scripts/`).

## 6. Timeouts — the one open gap (GAP, F8-1)

There is **no `lock_timeout` or `statement_timeout` anywhere in
`src/`** (grep-verified), and neither the compose migrate service
nor the Payload pool configuration sets one. Under stock settings
a migration that needs a lock held by a live transaction waits
**forever** — the upgrade hangs silently instead of failing with a
readable diagnostic. The contention exercise (RESULT §3) measures
this against the real runner. Disposition and fix: RESULT §4.
