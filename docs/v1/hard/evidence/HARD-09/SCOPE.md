# HARD-09 — Scope and dispositions

Program: V1-HARD-01, lane HARD-09 — "Backup, restore, portability and
disaster recovery" (adopted plan, 2026-12-05).
Tree: `v1-hard-09-backup-restore-dr` at base `bb9ccab` (GitHub main,
merge PR #250). Payload framework version in tree: **3.90.2**. Local
database: PostgreSQL **16** (Ubuntu package, freshly provisioned for
this lane after a VM replacement). No Docker daemon exists on this
rig, so every rehearsal uses the host-native transport the RC4-02 /
RC4-13 proofs established: host `pg_dump`/`pg_restore`/`tar` binaries
driving the product's own manifest, verification and backup-flow code
unmodified. The Compose transport is inspected, not executed, and is
named NOT RUN wherever it would have been the proof.

## Base and pre-flight state

- Base `bb9ccab` does **not** carry PR #247 (HARD-06 repair) or
  PR #252 (HARD-08): main has 193 registered migrations and no
  `src/scripts/run-migrations.ts`. HARD-09 scope does not depend on
  HARD-06 content (the portability collision policy HARD-06 changed
  governs content interchange, not appliance backup); nothing is
  stacked on an unmerged PR.
- HARD-04 enforcement spot-checked intact on the base:
  `src/modules/extensions/agent-runtime.ts:83` refuses keyless calls
  for `idempotency: 'required'` manifests;
  `src/modules/ai/gateway.ts` refuses an execution with no rate
  limiter (fail closed, no provider request).
- HARD-07 content present: migration
  `20261209_120000_hard07_jobs_retention_task`,
  `src/modules/operations/job-admission.ts`,
  `src/modules/podcast-studio/render-recovery.ts`.
- HARD-08 filed exactly one residual (F8-2, readiness vs
  schema-ahead-of-code) and addressed it to HARD-15, not HARD-09.
  No earlier lane assigns work to HARD-09; scope comes strictly from
  plan §HARD-09.

## Scope as adopted (plan §HARD-09)

- Inventory recovery material: DB, original media/variants as
  required, config, theme packages, migration/artifact identity,
  encryption keys, provider configuration and relevant job state.
  Define the consistency boundary between DB and file storage;
  verify checksums and completeness.
- Audit existing operational backup/restore/rehearsal scripts.
  Support encrypted, access-controlled, off-host copies through
  documented supported options; no mandatory SaaS. Define retention
  and verification, disk capacity, failure alerts and key recovery.
  Do not advertise successful backup merely from job exit.
- Establish RPO/RTO by deployment profile and data size. Proposed
  initial standard fixture targets: recoverable snapshot no older
  than 24h and fresh-host restore within 60 min; **owner ratifies
  before publication** — this lane records the targets as PROPOSED
  and publishes nothing as ratified. Optional PITR only if
  implemented and rehearsed; do not assume it exists.
- Restore onto a clean isolated host with empty volumes and correct
  software/key material. Verify media bytes/checksums, site
  identity, content, orders, members, permissions, themes, search
  rebuild, queued work and backup schedule. Keep providers disabled
  until reconciliation to avoid duplicate sends or payments.
- Exercise missing/corrupt archive, interrupted backup, missing
  key, wrong artifact, incompatible version, full disk and partial
  restore. Do not overwrite an existing installation without an
  explicit validated procedure.

## Dispositions taken before building

- **Backup schedule**: the in-product backup task is deliberately
  unscheduled ("No schedule: backups are owner-initiated, never
  silent" — `src/modules/operations/tasks.ts`). The plan's "verify
  … backup schedule" is therefore verified as: the schedule is the
  operator's external scheduler driving the documented CLI, or
  owner-initiated runs; nothing in-product silently promises a
  snapshot cadence. The proposed 24h snapshot-age target has no
  in-product enforcement or staleness alert (diagnostics expose
  `lastSuccessfulAt`); recording as a residual tied to the
  unratified target, not inventing a universal threshold in code
  (plan §6: enforced quotas use owner-configured limits).
- **PITR**: not implemented anywhere in the tree (no WAL archiving
  configuration in Compose, installer or docs). Recorded as absent;
  not assumed, not built in this lane (a PITR implementation is a
  product program, not a hardening fix).
- **Encryption at rest for archives**: supported today only as a
  documented external step (encrypt the completed directory with an
  operator tool; keys never enter an archive). The lane tests the
  access-control properties the product itself controls (file modes,
  secret exclusion, manifest secret guard) and records the
  external-encryption position honestly.
- **Owner decision register**: untouched. Nothing in this lane
  enacts a register item; the RPO/RTO targets stay PROPOSED.

## Lane deliverables

1. This scope + a baseline audit (BASELINE.md) of the recovery
   material inventory and every pre-existing backup/restore control,
   each marked VERIFIED / GAP / RESIDUAL / OUT-OF-SCOPE with
   evidence.
2. A full disaster-recovery re-proof on the current tree
   (193 migrations): seeded source install → shipped host-native
   backup flow → source wiped → restore into a _separate_ empty
   database + empty media directory → sentinel verification
   (identity, content, media bytes, orders, members, permissions,
   queued work, search projection).
3. A measured RPO/RTO rehearsal using the shipped
   `operational-restore-rehearsal.ts --host-native` mode and its
   receipt builder, with the restored application answering
   `/health/ready`.
4. A fault-exercise harness (guarded to `hard09` scratch state)
   covering every failure mode the plan names, each asserted to
   reject safely without touching the target.
5. Fixes for the gaps the audit confirms, with unit tests, kept to
   the backup/restore surface.
6. Operator-doc updates in `docs/OPERATIONAL_BACKUP.md` for any
   behavior the fixes change, plus the retention definition.
7. RESULT.md + control-matrix.csv (HC-56 onward; HARD-08 ended at
   HC-55).
