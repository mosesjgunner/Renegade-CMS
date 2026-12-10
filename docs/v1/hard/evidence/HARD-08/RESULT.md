# HARD-08 — Result

Lane: stock PostgreSQL, migration and lock resilience. Base: fresh GitHub main `45c499e` (193 registered migrations). All database evidence was produced on local PostgreSQL 16.16 running verified stock defaults (`max_locks_per_transaction=64`, `max_connections=100`, `shared_buffers=128MB`, `lock_timeout=0`, `statement_timeout=0`, `deadlock_timeout=1s`).

## 1. Verdict

HARD-08's scope is satisfied. The migration system is proven at stock defaults end to end: fresh install, upgrade from every supported origin, the production migration path, readiness gating, and a five-scenario fault suite — all green without raising any server setting. One defect was found and fixed (F8-1: migration lock waits were unbounded), one documentation gap was closed (F8-3), and one residual was recorded for HARD-15 (F8-2). No new migration was added; no historical migration was edited; the owner decision register is untouched (notably: `max_locks_per_transaction` stays stock — raising it was rejected in RC4-03 and is not re-proposed).

Base note: PR #247 (HARD-06 repair) was not merged into this base, so main carries 193 migrations rather than 194. HARD-08's scope does not depend on HARD-06 content; when #247 lands, census counts shift by exactly that one migration and no conclusion changes.

## 2. Canonical gates at stock defaults — all PASS

| Gate                                  | Result                                                                                                         | Log                   |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------- |
| Fresh (`test:migrations:fresh`)       | "Fresh migration acceptance passed" — 193/193 applied to an empty database                                     | `hard08-fresh.log`    |
| Upgrade (`test:migrations:upgrade`)   | Both supported origins rehearsed (rc3 and rc4-01 states) → current, zero data loss; baseline `20260914_110000` | `hard08-upgrade.log`  |
| Commerce (`test:migrations:commerce`) | "Commerce migration acceptance passed" with the full commerce surface map                                      | `hard08-commerce.log` |

## 3. Production migration path — verified

- `compose.production.yaml` runs a one-shot `migrate` service executing `npm run db:migrate`; web and worker both depend on its successful completion, so a failed migration blocks startup rather than serving against a half-upgraded schema. The web image's command is server-only (no migration at web boot), and `install.sh` drives the same compose file.
- The Payload adapter is configured with `push: false` (`src/payload.config.ts`) — there is no automatic schema sync in production; schema changes happen only through registered migrations run by the migrate service.
- Payload runs each migration in its own transaction and records it in `payload_migrations` only on commit (proven behaviorally by the interrupt/restart exercises in §5).
- The shipped database image is `postgres:17.6-alpine` with no settings overrides — production runs stock defaults. Supported minimum: PostgreSQL 16 (all gates pass on 16.16); **no non-default settings are required**. This is now recorded for operators in `docs/PRODUCTION_DEPLOYMENT.md` (F8-3).

## 4. Findings and fixes

### F8-1 — FIXED: migration lock waits were unbounded

No `lock_timeout` or `statement_timeout` existed anywhere in `src/` (grep-verified). Under stock settings a migration that meets a held table lock waits forever (measured in §5: still waiting after 10 s, `wait_event_type=Lock`), and the compose migrate service would hang silently instead of failing with a diagnostic.

Fix: `npm run db:migrate` now runs `src/scripts/run-migrations.ts`, which appends a bounded `lock_timeout` to the connection string for the migration process only (server settings unchanged), then runs the registered migrations through the normal Payload path and verifies the applied count. The bound is 60 s by default, adjustable via `RENEGADE_MIGRATE_LOCK_TIMEOUT_MS` (integer, 1000–600000 ms; a malformed value refuses the run with a clear error). An operator-supplied `options` parameter in `DATABASE_URL` is respected untouched. There is deliberately **no** `statement_timeout`: legitimate migrations run long statements; only lock waits are bounded.

Verification, all on the shipped entrypoint:

- Uncontended: completes 193/193, exit 0; idempotent on re-run.
- Malformed bound (`RENEGADE_MIGRATE_LOCK_TIMEOUT_MS=abc`): refuses before touching the database, exit 1.
- Contended (an `ACCESS EXCLUSIVE` lock held on `events` for 180 s, bound set to 5 s): the migrator was observed queued in `pg_stat_activity` (`wait_event_type=Lock`), then failed with `canceling statement due to lock timeout` (SQLSTATE 55P03) and exit 1 **while the blocker still held the lock**; after the blocker was cleared, a re-run completed 193/193.
- Mechanism proven at the driver level: a `pg` client using the augmented connection string reports `SHOW lock_timeout = 5s`.
- Unit tests: `tests/unit/run-migrations.test.ts` (URL augmentation, operator-options passthrough, timeout parsing bounds and refusals) — 6 tests, passing.

### F8-2 — RESIDUAL (recorded, not changed): readiness does not flag schema ahead of code

`/health/ready` fails closed (503) when a registered migration is unapplied, the pool is unavailable, or a critical column is missing — verified by reading the route. It does not flag migration names applied in the database but not registered in the running code (schema ahead of code). That state is not safely actionable from the route: during every compose upgrade the database is migrated before the new web process starts, and historical rehearsal states legitimately carry their own era's names. Filed for HARD-15's candidate review rather than changed here.

### F8-3 — FIXED (documentation): the full-schema-drop lock hazard was undocumented for operators

RC4-13 filed that no operator document states the hazard. Product code contains no one-shot `DROP SCHEMA` outside the chunked reset helper (grep-verified across `src/` and `scripts/`). `docs/PRODUCTION_DEPLOYMENT.md` now carries a "PostgreSQL requirements and migration behavior" section: supported versions and the no-non-default-settings rule, the stock 100-connection budget, the bounded lock wait and the clear-and-rerun recovery, the never-one-shot-drop rule with the chunked pattern pointer, and the readiness contract.

## 5. Fault exercises — all PASS

Shipped harness: `src/scripts/hard08-lock-exercises.ts` (guarded to a dedicated `*_acceptance` database; one Payload lifecycle per process — the drizzle adapter does not survive two lifecycles in one process, the same pattern the canonical gates use). Final clean run: `hard08-exercises3.log`, failures=0.

| Exercise              | Result                                                                                                                                                                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Census                | 399 tables, 2,181 indexes, 30 sequences, **2,611 relations, 1,304 types** (RC4-03 measured 2,498 / 1,244 — the schema has grown ~4–5% since)                                                                                                               |
| 53200 reproduction    | One-shot `DROP SCHEMA public CASCADE` **fails with SQLSTATE 53200** at stock defaults at today's schema size — RC4-03's failure, reproduced                                                                                                                |
| Corrected rehearsal   | The chunked reset (`src/scripts/reset-public-schema.ts`) completes cleanly at stock defaults                                                                                                                                                               |
| Lock contention       | The real migration runner queues on the held `events` lock and, at stock `lock_timeout=0`, is **still waiting after 10 s** (the F8-1 measurement); after release it completes 193/193, the entitlement column lands, and a sentinel row survives untouched |
| Deadlock              | A manufactured two-transaction deadlock is detected and reported as SQLSTATE 40P01 in 1,003 ms (≈ the stock 1 s `deadlock_timeout`)                                                                                                                        |
| Connection exhaustion | 100 probe connections fill the stock server; the next connection is refused with SQLSTATE 53300 ("sorry, too many clients already") — a clear diagnostic                                                                                                   |
| Interrupted migration | SIGKILL mid-run after ~51 migrations committed: the database holds exactly the committed set, no partial migration; a re-run completes 193/193                                                                                                             |
| Database restart      | PostgreSQL restarted mid-run after 56 committed (runner exits 1); a re-run completes 193/193                                                                                                                                                               |

## 6. Migration hygiene audit (all 193 migrations, static)

- Registration integrity: 193 files = 193 registrations, each exactly once. One ordering inversion (`20261122_160000_rc319_automation_resume_task` sits after the `cre03`–`cre08` files); its `up()` is a lone `ALTER TYPE … ADD VALUE` — harmless, recorded, historical file untouched.
- Destructive statements in `up()` are rare and early: 2 `DROP TABLE`, 2 `DROP COLUMN`, 1 unbounded `DELETE` — all in the Aug/Sep 2026 reconciliation passes — plus one bounded `DELETE` in `20261203_120000_rc405`. All 11 `UPDATE` backfills are `WHERE`-bounded.
- 47 `ADD COLUMN … NOT NULL` are all paired with constant defaults (no table rewrite). Two historical exceptions use volatile defaults on pre-existing tables (`quality_issues.last_seen_at`, 2026-08-29; outbox `scheduled_for`, 2026-09-22) — already applied everywhere on era-small tables; the output is an authoring rule for future migrations (BASELINE §4), not a code change.
- `SET NOT NULL` appears in 5 migrations; each backfills nulls first in the same migration.
- 12 duplicate index/constraint names across history, **all guarded** (`IF NOT EXISTS` or `DO $$ … EXCEPTION WHEN duplicate_object`) — no defect.
- 1,742 `CREATE INDEX`, zero `CONCURRENTLY` — correct: `CREATE INDEX CONCURRENTLY` is illegal inside the per-migration transactions Payload uses; the largest existing-table build ran when its tables were new.

## 7. Gauntlet on the final tree

| Leg                                      | Result                                                                                                                                                                                                                                          |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh migration gate                     | PASS (§2)                                                                                                                                                                                                                                       |
| Upgrade rehearsal (rc3 + rc4-01)         | PASS (§2)                                                                                                                                                                                                                                       |
| Commerce migration gate                  | PASS (§2)                                                                                                                                                                                                                                       |
| Fault exercise suite                     | PASS — 6/6 scenarios (§5)                                                                                                                                                                                                                       |
| Wrapper verification (F8-1)              | PASS — happy path, refusal path, contended 55P03 path (§4)                                                                                                                                                                                      |
| Unit suite                               | PASS — 453 files / 3,757 tests (includes the new `run-migrations.test.ts`, 6 tests)                                                                                                                                                             |
| Lint                                     | PASS (`eslint . --max-warnings=0`, exit 0)                                                                                                                                                                                                      |
| Typecheck                                | PASS — zero errors. First attempt aborted on the VM's V8 heap ceiling (environment, zero errors emitted); passed with `NODE_OPTIONS=--max-old-space-size=4096`, the same accommodation HARD-07 recorded. CI arbitrates.                         |
| Format check (repo-wide, Prettier 3.6.2) | PASS — see the note below                                                                                                                                                                                                                       |
| Privileged-call scanner                  | PASS — baseline extended surgically with 4 justified entries for the two new operator scripts                                                                                                                                                   |
| Boundary ratchet                         | PASS — 132 accepted edges; baseline extended with the two script → migrations-index edges, same as the existing verify-\* scripts                                                                                                               |
| Import-cycle check                       | PASS — no new cycles                                                                                                                                                                                                                            |
| Full integration suite                   | NOT RUN — the lane touches no application runtime code (one npm script target, two operator scripts, docs, baselines); the targeted integration for the touched area is the three migration gates plus the exercise suite above. CI arbitrates. |
| Production build                         | NOT RUN — the local rig's ~6 GB ceiling has repeatedly OOM-killed production builds in prior lanes; CI is the build arbiter.                                                                                                                    |
| Smoke / browser journeys                 | NOT RUN — no user-facing surface changed; CI arbitrates.                                                                                                                                                                                        |

Format note: this lane's base (`45c499e`) already contains the dots' #246 fix for main's two pre-existing format failures, so the repo-wide check is meaningful as-is; every file this lane ships was additionally verified individually before the repo-wide run.
