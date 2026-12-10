# HARD-09 baseline — recovery material inventory and pre-lane state

Base: fresh GitHub `main` at lane start, **`bb9ccab`** (merges #239–#250).
Tree: `~/workspace/v1-hard-09-tree`, branch `v1-hard-09-backup-restore-dr`.
Rig: PostgreSQL 16.16 at stock defaults (rebuilt after a VM replacement);
production image is `postgres:17.6-alpine` with no settings overrides.
**No Docker daemon exists on this rig** — every Compose/`docker` path
below was inspected and unit-tested, never executed here; CI and the
operator's Docker host arbitrate those legs.

## Recovery material inventory (what a restore must reproduce)

| Material                                                                   | Where it lives                                                                                                                                                                                    | In the archive?                                                                             |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Content database (all collections, versions, jobs store, migration ledger) | PostgreSQL, `pg_dump -Fc` → `database.dump`                                                                                                                                                       | Yes — except `live_destination_credentials` row data, excluded by flag on every backup path |
| Original media + generated variants                                        | Media directory tree → `media.tar.gz`                                                                                                                                                             | Yes (upload sessions excluded)                                                              |
| Configuration & installation identity                                      | `manifest.json`: Renegade version + build SHA, PostgreSQL version, migration state (193 migrations at proof time), storage driver, media dir, image tag, consistency mode, destination            | Yes — and the manifest refuses secret-shaped keys                                           |
| Theme packages                                                             | Database + media (themes are installation data)                                                                                                                                                   | Yes, via DB/media; the proof asserts the restored site's resolved theme id                  |
| Encryption keys / application secrets                                      | **Never in the archive.** `PAYLOAD_SECRET`, DB password, provider credentials are rebound fresh on the restore target (`prepare-restore-environment` generates new ones and refuses to overwrite) | No — by construction; see the secret-rebind checklist in `docs/OPERATIONAL_BACKUP.md`       |
| Provider configuration                                                     | Non-secret provider config rides the DB; **live destination credentials never come back** (excluded table) and provider credentials must be re-entered                                            | Partially, deliberately                                                                     |
| Job state                                                                  | `payload_jobs` table (queued/processing/completed)                                                                                                                                                | Yes — the proof's sentinel queued job survives the round trip                               |

Consistency boundary: the Compose CLI backup is a **maintenance-window**
backup (writers stopped, dump and media captured inside the window).
The in-product host-native backup is an **online snapshot**
(`pg_dump`'s transactional snapshot; no writer stopped) and its
manifest says so — media captured after the dump can be newer than the
database. Neither path claims more than it does.

## Pre-lane state of the surface (audit findings)

Already shipped and proven before this lane (RC4-02/RC4-13 lineage):
the `renegade-operational-backup` v1 format with per-component SHA-256
checksums and totals; verification that goes beyond checksums
(`pg_restore -l` / `tar -tzf` format readers); restore safety gates
(`--isolated --authorize-restore`, restore-only Compose files,
non-empty-target refusals, version compatibility, placeholder-secret
refusals); a guided fixture-target restore; the owner-gated,
single-flight in-product backup job with honest `healthy`/`failed`
status records; the diagnostics surface that reports backup status and
coverage; and the measured host-native restore rehearsal that emits
RPO/RTO receipts and refuses to certify a broken boundary.

Gaps this lane confirmed and closed:

- **F9-1 — no disk-capacity preflight.** The host-native flow started
  writing with no estimate of archive size vs free space; a nearly
  full disk failed mid-`tar` (cleanup was safe, but the plan names
  disk capacity explicitly). Fixed: `assertBackupCapacity` preflight.
- **F9-2 — archive permissions inherited the umask.** Only
  `manifest.json` pinned its mode (`0600`). On the proof rig the
  inherited modes happened to be `770`/`660` (not world-readable),
  but nothing guaranteed that on an operator's host. Fixed: backup
  root `0700` at creation, components pinned `0600`, in both the
  host-native flow and the Compose CLI script.

Dispositioned without code (see SCOPE.md): retention is defined as an
operator policy framework in `docs/OPERATIONAL_BACKUP.md` — no
automatic pruning is built; PITR/WAL archiving does not exist and is
not built here; at-rest encryption remains the documented external
option; the proposed 24 h / 60 min fixture targets remain PROPOSED,
unratified.
