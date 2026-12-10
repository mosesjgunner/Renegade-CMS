# HARD-10 — Baseline (state of the base tree, before this lane's changes)

Base `97b328e`. Everything below was verified by reading the code on
the base tree during this lane (the two read-only audits produced in
the lane's second fire were re-checked claim by claim; all
load-bearing claims reproduced exactly).

## The machinery as found

- **Install**: `install.sh` (335 lines) — preflight covers
  Docker/Compose v2, CPU arch, RAM (≥1 GB floor; Standard ≥2 GB),
  ≥10 GB free disk, APP_URL HTTPS non-loopback, proxy mode/hops,
  loopback-only web bind with foreign-listener refusal, write probe,
  existing-config identity (instance/image immutability,
  weak/placeholder secret refusal, test-routes refusal), bundled
  ffmpeg checksum fail-closed, `compose config` validation, post-start
  readiness + worker heartbeat, claim-link minting that never prints
  secret values. Installer rerun against its own deployment is a safe,
  supported operation (13 stubbed-Docker case groups in
  `tests/installer/install-sh.test.sh`).
- **Migrations**: `db:migrate` → HARD-08's `run-migrations.ts` —
  bounded `lock_timeout` (60 s default, validated range) appended as a
  connection `options` parameter, _unless_ `DATABASE_URL` already
  carries `options=`, in which case the bound is silently not applied
  (documented design; F-09). Each migration is transactional and
  recorded only on commit; reruns apply only what is pending.
- **Upgrade** (`operational-upgrade.ts`, 175 lines): mandatory backup
  first — an existing archive verified to restore's bar (checksums +
  `pg_restore -l` / `tar -tzf` format readers) or a fresh one created
  and verified — then optional-writer gate, pull (core three services
  only), provenance SHA derivation, stop, one-shot migrate, start,
  single-shot readiness. Phase-tracked failure handling; no automatic
  rollback (deliberate fail-closed posture).
- **Rollback** (`operational-rollback.ts`, 69 lines): image-only swap
  gated by exact migration-ledger equality against the pre-upgrade
  backup plus a SemVer version guard. No phase tracking; its catch
  printed one line and rethrew.
- **Backup/restore** (HARD-09): restore-grade verification, isolated
  restore only, capacity preflight, pinned archive modes.
- **Maintenance**: stops/starts web+worker under the same
  authorization flag; no other guard.
- **Status** (`operational-status.ts`, 57 lines): services,
  PostgreSQL version, ledger, app version, readiness — with the
  PostgreSQL and ledger probes awaited _unguarded_, so a dead database
  made the whole command throw and print nothing.
- **Supervision** (`compose.production.yaml`): postgres, web and all
  workers `restart: unless-stopped` with heartbeat healthchecks —
  except `media-heavy`, which set `WORKER_HEARTBEAT_FILE` but declared
  no healthcheck. Nothing restarts an _unhealthy_ (hung) worker.
  `migrate` is `restart: 'no'`, gated by `service_completed_successfully`
  dependents. Dockerfile has no `HEALTHCHECK`; no systemd units exist.

## Preflight coverage as found (upgrade path)

| Item                                       | State on base                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------- |
| Compose file parses                        | ✔ `config --quiet`                                                       |
| Backup mandatory + restore-grade verified  | ✔                                                                        |
| Backup freshness/identity vs live install  | ✘ manifest discarded (F-03)                                               |
| Target image exists/pullable in preflight  | ✘ pull only in the run                                                    |
| Provenance present + internally consistent | Run only; never compared to any expectation (F-02)                        |
| Target version valid / matches image       | ✘ `--target-version` defaults to the tag string, unvalidated (F-02)       |
| Free disk space                            | ✘ no check anywhere                                                       |
| PostgreSQL version support                 | ✘ never read or compared                                                  |
| Env/keys validation                        | ✘ `assertOperationalEnv` called by backup/restore only (F-04)             |
| Volumes present/identity                   | ✘                                                                         |
| Schema compatibility of target             | ✘ only ever checked after the fact, by rollback                           |
| Installed result persisted                 | ✘ tag/version/SHA injected as child env only; nothing written back (F-01) |
| Optional/profile services                  | Must be paused; never pulled, never restarted, never reported (F-05)      |
| Concurrency exclusion                      | ✘ no lock on any verb (F-06)                                              |

## Documentation as found

Independent-operator test (docs audit): **not yet passable from the
docs alone.** Happy paths (install, backup, isolated restore, the
ledger rollback rule, migration lock behaviour, the proxy contract)
are operator-grade, but: no supported upgrade source version was
named; two competing upgrade procedures existed (PRODUCTION_DEPLOYMENT's
"run the same command for upgrades" vs `upgrade:operational`); no
recovery decision tree, downtime estimates or escalation path existed;
failed pull/build, missing-volume and runtime resource-shortage
branches were undocumented; the runbook's owner-recovery command
contradicted the code for completed installations; the beginner and
recovery docs were orphaned from the README index. 17 numbered
findings, all doc-sized except two needing one-line factual
confirmations (both supplied from code in this lane).
