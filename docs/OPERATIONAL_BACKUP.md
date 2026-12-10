# Operational backup and restore

This procedure is an appliance recovery backup, not the portable content export described in `IMPORT_EXPORT.md`. It captures the PostgreSQL custom-format dump and the complete local `MEDIA_DIR` tree (uploads plus generated derivatives). Extension, capability, job, release, installation, and migration state are canonical PostgreSQL data. No `.env` file, database password, Payload secret, provider credential, or encryption key is archived.

## Backup

Schedule a short maintenance window. Stop new writes (the command stops web and worker), then run:

```powershell
npm run backup:operational -- --output D:\renegade-backups --maintenance-window-confirmed --env-file .env.production
```

The command uses `pg_dump -Fc` inside the PostgreSQL 17 container and archives `/app/media`. It writes `database.dump`, `media.tar.gz`, and `manifest.json`. The manifest records format, application/build and PostgreSQL versions, timestamp, included components, checksums, sizes, counts, and the migration ledger. Success requires checksums plus `pg_restore -l` and `tar -tzf` verification. A failure removes the incomplete archive and records only a non-sensitive failure timestamp in media diagnostics.

Keep the resulting directory off the VPS according to your retention policy. If encryption at rest is needed, encrypt the completed directory externally; retain keys separately from the archive.

## In-product backup runs (owner-authorized, single-flight)

An owner can also start a backup from the guided operations panel (**Run backup now**) or `POST /api/operations/backup-run` (owner-gated; `GET` on the same route reports the latest run's real state from the jobs store). The run executes as the `operations-backup` background job under the instance advisory lock: a second concurrent request is coalesced onto the in-flight run at enqueue time, and a run that reaches the worker while another backup holds the lock completes as `refused` — never two concurrent backups. The job writes to the backup destination configured in guided operations; with no destination configured it fails honestly with that message.

For the shipped production Compose stack, set the in-product destination to `/app/backups`. The worker mounts a dedicated per-instance `renegade_backups` volume there, separate from the media being archived. It survives normal container replacement but is still local disk, not an off-host backup; copy the archives outside Docker before a destructive operation such as `docker compose down -v`. If you configure a different destination in Docker, mount it into the worker and make it writable by UID 1001.

The in-product run is an **online snapshot**, and its manifest says so (`consistency.mode: online-snapshot`): `pg_dump` is transactionally consistent, but no writer is stopped — the job runs inside the worker a maintenance-window backup would have to stop — so media captured after the dump can be newer than the database. Use the CLI command above when you need the maintenance-window guarantee. The in-product run uses the same components, flags, exclusions, manifest, and verification bar (checksums plus `pg_restore -l` and `tar -tzf`) as the CLI; only the transport is host-native instead of `docker compose exec`. There is deliberately **no in-product restore execution**: restoring stays with the isolated CLI flow below.

Two guards run before and during every in-product backup (HARD-09):

- **Capacity preflight.** Before any component is written, the run estimates the archive size (raw database size plus raw media bytes — both components are stored compressed, so the raw sum is a conservative estimate) and refuses to start when the destination filesystem has less free space than the estimate. The refusal is recorded as a failed run in the backup status, exactly like a transport failure: a backup that cannot fit is reported, never silently half-written.
- **Pinned archive permissions.** The backup directory is created mode `0700` and `database.dump`, `media.tar.gz`, and `manifest.json` are pinned to `0600` after writing, in both the in-product flow and the CLI script. An archive contains the full content database, so who can read it must not depend on the shell's umask. If a backup group needs read access on your host, relax the modes deliberately after the run.

## Retention (operator policy)

Renegade does not delete backups automatically — an automatic pruner that misjudges can destroy the only good archive, so retention is an operator policy, not a product default. The recommended framework: keep at least the most recent **verified** archive plus one older generation, in **two locations** (one off the host), and only count an archive toward retention after its verification has passed (a `healthy` backup status or a successful `verifyOperationalBackup` run — never a job's exit code alone). Delete the oldest generation only after its replacement has been verified in the new location. No numeric retention period is prescribed here: how long recovery material must be kept is an installation decision (legal, editorial, and storage constraints differ), and the disaster-recovery evidence in `docs/v1/hard/evidence/HARD-09/` records the proposed — not yet ratified — snapshot-age target separately.

## Measured restore rehearsal (RPO/RTO)

The rehearsal command has a measured, host-native mode (no Docker required) that produces recovery evidence instead of a pass/fail alone. It writes a timestamped marker row at T0, takes a backup with the in-product flow, writes a second marker after the backup, restores into an empty target database and media directory, and polls the restored app's `/health/ready` until it answers verified-ready:

```powershell
npm run restore:rehearsal -- --host-native --source-database-url <url> --restore-database-url <url> --media-dir <dir> --restore-media-dir <dir> --restored-url https://restore.example.test --target-version 0.1.0 --receipt-out receipt.json
```

The emitted JSON receipt (`renegade-restore-rehearsal-receipt`) records the write boundary (T0), the last recovered committed write after restore, `measuredRpoMs` (time between the last recovered committed write and the first unrecovered write — the demonstrated data-loss window for this rehearsal), and `measuredRtoMs` (restore start → verified-ready). These are measurements from one rehearsal, not promised RPO/RTO targets. The rehearsal refuses to produce a receipt if the boundary marker was lost or the post-backup marker survived the restore.

## After a restore: secret-rebind checklist

Backups never contain secrets (see the exclusions above), so a restored installation is **not** ready just because its data verified. Work through this checklist before pointing traffic at it:

**Recreated fresh (never restored from the backup):**

- PostgreSQL password (`POSTGRES_PASSWORD`) — generated fresh for the restore environment (`restore:prepare-env`); the production password is never copied.
- Payload secret (`PAYLOAD_SECRET`) — generated fresh for the restore environment.
- Archive encryption keys — never in any backup; a new key is generated if encrypted archives are needed again.
- Member/staff sessions and identity tokens — sessions do not survive; everyone signs in again (magic link / passkey).

**Must be rebound by the operator (values live only in the operator's secret manager / `.env.production`):**

- Provider credentials: email sending provider keys, OAuth/social app secrets, payment provider keys (e.g. Stripe), storage/provider API keys, and AI provider keys — reconnect each in Admin Studio / the environment file; encrypted credentials stored in the database cannot be decrypted without the original keys and must be re-entered.
- Webhook signing secrets for connected integrations.
- **Live destination credentials — see the warning below.**

**Post-rebind verification:**

1. `npm run status:operational` against the restored environment: database, migration ledger, and readiness all healthy.
2. Sign in as owner (passkey on the restored origin, or identity recovery) and confirm Site Settings' canonical origin matches the restored public origin.
3. Send a test email and confirm delivery (sign-in links depend on it).
4. Reconnect one provider and run its health check; repeat per provider.
5. Make a test checkout / test live destination (below) before announcing the restore.

> **Warning — live destination credentials do NOT come back.** The backup's `pg_dump` runs with `--exclude-table-data=public.live_destination_credentials`, so streaming/live destination credentials are excluded from every archive by construction. After a restore, every live destination shows as disconnected: the operator must re-enter each destination's stream key/credential in the live-media settings and verify a test stream before going live. There is no way to recover the old values from a backup — that is deliberate, so a stolen backup cannot take over a live channel.

## Isolated restore rehearsal

A PostgreSQL dump alone is insufficient restore acceptance. After restoring,
boot the application against the restored database and check readiness and
critical public/admin routes, then exercise a representative authorized read
and write. Include the media archive and verify its bytes when the source has
media. A rehearsal using only a database dump and anonymous route reads must
be reported as partial.

Build or obtain the same image tag, then create isolated restore credentials (the command refuses to overwrite an existing file). `compose.restore.yaml` has distinct volumes and binds web to port 3300 by default.

```powershell
npm run restore:prepare-env -- --env-file .env.restore --app-url https://restore.example.test --image-tag local --app-version 0.1.0
```

This generates fresh restore-only PostgreSQL and Payload secrets; it never copies production secrets. Both backup and restore now preflight their environment file and name missing or placeholder variables before Compose is invoked.

Route the isolated HTTPS hostname to the restore web binding through a separate proxy configuration. Keep the PostgreSQL and application HTTP ports private.

```powershell
npm run restore:operational -- --archive D:\renegade-backups\renegade-backup-... --target-version 0.1.0 --isolated --authorize-restore --env-file .env.restore
```

Restore refuses any Compose filename not containing `restore`, requires both explicit acknowledgements, verifies every manifest checksum before touching the target, and refuses a database or media target that is not empty. It runs native `pg_restore`, restores media, runs forward Payload migrations, boots web and worker, waits for Compose health, then checks `/health/ready`.

When restoring under a different public origin, the archive retains its saved site origins. Changing `APP_URL` does not rewrite them. An authorized owner must update the restored site's `canonicalOrigin` through the normal locked Site Settings save, and its entry in `canonicalOriginsBySite` through the authenticated Site Settings global API, preserving other sites' entries. Reload the settings and verify anonymous public routes and checkout on the intended origin. Use the enrolled passkey relying-party hostname or supported identity recovery to obtain that owner session; changing a port does not demonstrate passkey portability to another hostname.

For a rehearsal, seed fixture data and one uploaded/generated file, run backup, remove the isolated volumes, restore, then confirm the fixture through the application and inspect the media file. Test corruption by altering either component or removing an entry from `manifest.json`: restore must fail before mutation.

The repeatable rehearsal command performs that fresh-volume reset, restore, readiness check, and anonymous byte comparison. Supply one published path that exercises content, navigation, redirect, and metadata, plus one public media byte path:

```powershell
npm run restore:rehearsal -- --archive D:\renegade-backups\renegade-backup-... --target-version 0.1.0 --env-file .env.restore --source-url https://cms.example.test --restored-url https://restore.example.test --public-path /a-published-post --media-path /api/media/<asset-id>
```

It destroys only the named `renegade-cms-restore` Compose volumes before the run, then requires identical anonymous HTML and media SHA-256 values. The public fixture should include the navigation and a redirect target so the one request proves rendered content, metadata, navigation, and redirect behavior together. Restore now also runs `pg_restore -l` and `tar -tzf` against the archive before Compose creates a target volume; checksums alone are not treated as archive-format proof.

## Lifecycle commands

All commands use the production Compose topology; they do not introduce another deployment system. They emit machine-readable JSON where status or preflight information is useful.

```powershell
# Current Compose services, PostgreSQL, migration ledger, application version, and readiness.
npm run status:operational -- --env-file .env.production

# Inspect an upgrade without changing the running installation.
npm run upgrade:operational -- --target-image-tag 0.1.1 --target-version 0.1.1 --backup D:\renegade-backups\renegade-backup-... --preflight --env-file .env.production

# Pull the selected image, take the supplied pre-upgrade backup or create one, stop writers,
# run migrations once, start web/worker, and verify their health.
npm run upgrade:operational -- --target-image-tag 0.1.1 --target-version 0.1.1 --backup-output D:\renegade-backups --maintenance-window-confirmed --env-file .env.production
```

Use an immutable release tag (or a tag controlled by your release process) and pass the matching SemVer release as `--target-version`. Renegade does not claim zero-downtime upgrades: the command intentionally stops web and worker while it protects data and applies migrations. A preflight validates Compose, captures the current ledger/service state, validates an existing backup when supplied, and prints the single migration-phase plan; it never pulls, stops, or migrates.

Keep the environment file describing the current installation while taking its pre-upgrade backup. Upgrade and image rollback read the selected image's matching root and standalone provenance before stopping writers, then apply that image's full source SHA to the new runtime. Upgrade reports it as `targetSourceSha`. After a successful transition, persist the selected `RENEGADE_IMAGE_TAG`, `APP_VERSION` and matching `BUILD_SHA` in the operator environment file before subsequent Compose or backup commands; command overrides do not rewrite that file. For rollback, use the source SHA recorded for the selected immutable artifact. An image with missing or contradictory provenance is rejected before stopping the current application.

The migration ledger is the rollback boundary. Image rollback is permitted only if the ledger still exactly matches the pre-upgrade backup; it never runs down migrations. If the upgrade added a migration, restore the pre-upgrade archive into the isolated recovery target instead of attempting an image rollback.

```powershell
# Only safe when the migration ledger is unchanged.
npm run rollback:operational -- --pre-upgrade-backup D:\renegade-backups\renegade-backup-... --target-image-tag 0.1.0 --target-version 0.1.0 --allow-image-rollback --maintenance-window-confirmed --env-file .env.production

# Intentional maintenance mode stops web and worker while PostgreSQL remains available.
npm run maintenance:operational -- --enable --maintenance-window-confirmed --env-file .env.production
npm run maintenance:operational -- --disable --env-file .env.production
```

Operational archives deliberately exclude `.env` files, `PAYLOAD_SECRET`, PostgreSQL passwords, provider/OAuth credentials, and archive keys. Keep those in the operator's secret manager and provide fresh appropriate values to an isolated restore environment. Portable user exports are a separate AES-GCM interchange format and reject secret-shaped fields, including provider secrets; they are never a substitute for an appliance backup.

## Validation evidence

Recorded 2026-08-29 in this checkout:

- `npm test` passed: 38 test files, 147 tests. This includes manifest construction, corrupted database/media checksum rejection, unsupported/secret-shaped manifests, isolated-target guards, version compatibility, destructive-operation confirmation, and the one-migration upgrade plan.
- `npm run typecheck` passed.
- Docker Engine `29.3.1` and Docker Compose `v5.1.0` were available. A disposable rehearsal was not run because the fixed `renegade-cms` Compose project already contained a running PostgreSQL service; the operational scripts intentionally address that project and running them would have risked the existing installation. No existing service, volume, or archive was changed. The two temporary test environment files were removed.
