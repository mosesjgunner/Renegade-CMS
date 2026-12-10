# HARD-10 — Scope and dispositions

Program: V1-HARD-01, lane HARD-10 — "Installation, upgrades, rollback
and recovery" (adopted plan §HARD-10, 2026-12-05).
Tree: `v1-hard-10-tree`, branch `v1-hard-10-install-upgrade-rollback`,
base `97b328e` (GitHub main, merge PR #255 / HARD-09). Payload
framework version in tree: **3.90.2**. Local database: PostgreSQL
**16** (Ubuntu package). Registered migrations on the base: **194**.

**Rig honesty.** No Docker daemon exists on this rig, so the Compose
transport of every operational script is _inspected and
simulation-tested_ (mocked-Compose unit tests in the UX-13 pattern),
never executed against real containers. What is executed for real:
the migration drills against disposable PostgreSQL databases (fresh
install, baseline→current upgrade, kill-mid-migration interruption),
the installer's stubbed-Docker harness, the new pure helpers' unit
tests, and `status:operational` against this Docker-less host (its
degraded-report path). A real end-to-end Compose install/upgrade on a
Docker host is **NOT RUN** and is named as such in RESULT.md.

## Plan scope (§HARD-10) and where it lands

| Plan item                                                                                           | Disposition                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Validate fresh install                                                                              | Installer harness (13 case groups) + fresh-migration drill (migrate ×2, exact ledger). Real Compose install NOT RUN (no daemon).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Supported old-version upgrade                                                                       | Upgrade-migration drill: rehearsal baseline `20260914_110000_med_05_video_workflow` → current, sentinel data preserved. Supported-source statement documented (OPERATIONAL_BACKUP).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Same-version rerun                                                                                  | Verified in code (transactional migrations, no-op rerun) + documented.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Stopped/failed migrate                                                                              | Bounded `lock_timeout` (HARD-08) + UXI-13 kill-mid-migration drill: partial journal resumes to an exact fingerprint match.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Failed image pull/build                                                                             | Pull + provenance + version checks all precede the first stop (code-verified, simulation-tested); failure branches documented.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Missing storage                                                                                     | Wrong-project/empty-volume diagnosis documented (PRODUCTION_DEPLOYMENT, decision tree).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| DNS/TLS/proxy misconfiguration                                                                      | Pre-existing in-product diagnosis (https-diagnosis) + reverse-proxy doc; outside-diagnosis symptom table added.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Resource shortage                                                                                   | Installer thresholds (pre-existing); upgrade preflight now reports free disk; runtime shortage handling documented.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Preflight: artifact SHA, free space, DB/version, keys, backups, volumes, env, schema compatibility  | SHA: `--expected-source-sha` binding added (F-02). Free space: reported in preflight. DB/version: PG major vs Compose pin enforced, target version SemVer-validated and matched against the image's baked `APP_VERSION` (F-02). Keys/env: `assertOperationalEnv` now runs in upgrade/rollback and is reported by status (F-04). Backups: freshness/identity gate added (F-03). Volumes: existence is proven by the mandatory backup + ledger read succeeding; no separate volume-identity check exists — recorded as a residual, not claimed. Schema compatibility: cannot be proven before the migration runs; the honest `notChecked` list in preflight says so, and the verified pre-upgrade backup is the recovery point (F-10). |
| Idempotent install/upgrade                                                                          | Drills + installer rerun cases.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| No secrets in shell output                                                                          | Audited (upgrade audit §5): no operational script prints env values; this lane's additions print none (SHAs are public identity; the lock file holds pid/operation/time only).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Rollback doctrine                                                                                   | Ledger rule pre-existing; general binary/schema rule, forward-fix criteria, restore data-loss warning, record-before-upgrade now documented (docs F6). Image rollback is bound to the backup's recorded tag/SHA (F-02) and persists its result (F-01).                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Interrupt at each durable boundary; resume/recover with documented commands; no stale locks/orphans | Phase-tracked failure paths in upgrade and (new) rollback; the operational lock is pid-stale-checked and taken over, never stranded (F-06); interruption drill proves migration resume. Recovery commands live in the new decision tree.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Copyable safe diagnostics + recovery decision tree with measured downtime                           | New `docs/operations/recovery-decision-tree.md`; diagnostics set + `docker compose config` secret warning in PRODUCTION_DEPLOYMENT. Downtime figures are the HARD-09 rehearsal measurements, labelled fixture estimates.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Filings received into this lane

- **HARD-07 SCOPE** (worker process supervision/restarts → HARD-10/11):
  Compose half addressed here — `media-heavy` gained the heartbeat
  healthcheck it was missing (F-08), and the restart-on-unhealthy
  limitation is documented as an operator fact rather than implied
  supervision. A shipped watcher/autoheal is **filed forward to
  HARD-11** (infrastructure resilience), which owns degraded-mode and
  restart-storm behaviour.
- **HARD-08 SCOPE** (install/upgrade _procedure ergonomics_ are
  HARD-10's): addressed — this lane.
- **HARD-00 ledger HC-20** (Install and upgrade, VERIFIED-BASELINE at
  RC4-16): re-verified and extended by HC-70..HC-94.

## Audit inputs and their disposition

Two read-only audits were produced during this lane's stopped second
fire and verified claim-by-claim against the code on the third fire
(every load-bearing claim reproduced exactly):

- `hard10-audit-upgrade.md` — 11 defect candidates F-01..F-11.
  **All 11 remediated in-lane** (see RESULT.md per-finding proof);
  F-09's remediation is the preflight `migrationLockBounded` report —
  the `options=` behaviour of `run-migrations.ts` itself is HARD-08's
  documented design and is unchanged.
- `hard10-audit-docs.md` — 17 findings. **All 17 remediated**;
  finding 1 (supported source version) is answered with the
  rehearsal-baseline statement the code actually proves, and finding
  15 (same-version rerun) with the behaviour verified in code.
  Finding 17(iii) corrects HOSTING_OPERATIONS' stale NODED line to
  the owner's recorded state (application submitted and approved,
  December 2026; live legs still unverified).

## Filed forward

- **HARD-11**: restart-on-unhealthy watcher / supervision beyond
  Compose health (see above); whole-appliance resource-exhaustion
  exercises remain HARD-11/PERF-12 scope per the plan.
- **HARD-15**: volume-identity preflight (no check that the mounted
  volumes are the installation's own beyond backup/ledger success);
  backup staleness judging already sits with HARD-15 via HARD-09's
  F9-3.
- **Owner decision**: a stepped upgrade path (or an explicit
  unsupported ruling) for installations older than the rehearsal
  baseline. The docs now state the verified boundary honestly; what to
  _offer_ pre-baseline installations is a support-policy call, not an
  engineering one. Image signing/digest pinning beyond provenance-SHA
  comparison remains unimplemented and unclaimed.
