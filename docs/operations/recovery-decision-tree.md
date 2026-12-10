# Recovery decision tree

For the operator standing in front of a sick installation. Find the
symptom, run the first safe check, apply the fix, and stop at the
escalation line instead of improvising. The doctrine behind every
branch is the migration-ledger rule: **the ledger is the rollback
boundary** — an image may run only against a ledger its own migrations
produced. See `docs/OPERATIONAL_BACKUP.md` → "Lifecycle commands" for
the full doctrine.

All commands below use the production topology. Set the prefix once:

```bash
export RC="docker compose --project-name <instance> --env-file .env.production -f compose.production.yaml"
npm run status:operational -- --env-file .env.production   # services, PostgreSQL, ledger, version, readiness
```

`status:operational` degrades instead of failing: when PostgreSQL or
Docker is unreachable it still prints JSON, with the failed probes
named under `probeErrors` and their fields `null`. Start there.

## Symptom table

### The upgrade failed during migrations

1. First check: `status:operational` — compare `migrationState` with
   the pre-upgrade backup's manifest. Web and worker are stopped; that
   is the designed fail-closed state, not additional damage.
2. If the migrate log ends with `canceling statement due to lock
timeout`: a live transaction is holding a table lock. Identify it
   (see "Finding the transaction that blocks a migration" in
   `docs/PRODUCTION_DEPLOYMENT.md`), end only that transaction, then
   re-run the upgrade — migrations are transactional and recorded only
   on commit, so the rerun applies only what is still pending.
3. Any other migration failure: do **not** keep re-running and do not
   restart web/worker. Capture `$RC logs migrate`, then decide by the
   ledger: unchanged → image rollback is available; changed → restore
   the pre-upgrade archive into the isolated target. Escalate with the
   captured output.

### The upgrade failed during pull, or the installer could not pull

Nothing was stopped; the old image is still serving. Fix the tag,
registry access or network, re-run the upgrade with `--preflight`,
then re-run the upgrade. A failed `install.sh` pull is likewise safe
to rerun — configuration and volumes are preserved.

### The site comes up empty after a restart, move or host change

You are almost certainly using the wrong project name, so Compose
created fresh empty volumes. Volume names are
`<RENEGADE_INSTANCE>_renegade_postgres_data`,
`<RENEGADE_INSTANCE>_renegade_media` and
`<RENEGADE_INSTANCE>_renegade_backups`. Run
`docker volume ls | grep renegade`, read `RENEGADE_INSTANCE` from
`.env.production`, and re-issue every command with that project name.
The data is intact until a volume is _deleted_ — `down` never deletes
volumes; `down --volumes` does, and is the one destructive form. If a
volume really is gone, restore the latest verified operational backup
into the isolated target (see `docs/OPERATIONAL_BACKUP.md`).

### The site is down and readiness is red

1. `status:operational`: which probe failed?
2. PostgreSQL unreachable → check `$RC ps` and `$RC logs postgres`;
   the application cannot run without it, and no application-side
   restart fixes a database that will not start. Check disk space
   (below) before anything else — a full disk is the usual cause.
3. Migrations pending → a migration run was interrupted or never ran.
   Re-run the migration service (`$RC run --rm migrate`) — never
   concurrently with an upgrade — or re-run the upgrade.
4. Web/worker unhealthy but running → read the service logs. A worker
   whose heartbeat is stale is marked `unhealthy`; Compose health does
   not restart an unhealthy container, so restart the service
   deliberately (`$RC restart renegade-worker`) after reading its log.

### 502 / certificate / proxy symptoms

Work `docs/operations/reverse-proxy.md` → "Verifying the proxy and
HTTPS": 502 ⇒ the proxy cannot reach the loopback origin (app down —
see above — or wrong bind); certificate pending ⇒ DNS does not point
at the host yet, a stale AAAA record overrides a correct A, or port 80
is closed; redirect loop ⇒ the proxy is overwriting
`X-Forwarded-Proto` or the hop count is wrong; passkeys fail after a
domain change ⇒ the origin changed, so re-enroll — passkeys are bound
to the domain by design.

### Disk full, or containers being OOM-killed

1. Check: `df -h`, `docker system df`, `$RC ps` (a container that
   exited with 137 was OOM-killed), `free -h`.
2. Safe space recovery: old _images_ may be pruned
   (`docker image prune`) — keep the current and last-known-good tags.
   **Never prune volumes** to make space; they are the installation.
3. Backups refuse to start when the destination cannot hold the
   estimated archive (capacity preflight); free space or move the
   destination, then rerun.
4. If RAM is exhausted on a Lean (1 GB-class) installation under real
   load, move to Standard or a larger host. Do not raise PostgreSQL
   settings away from stock to compensate; the constraint is the box,
   not the database.

### The owner is locked out

Local owner recovery — passkey and recovery-code rotation — is
`docs/operations/owner-recovery.md`. A completed installation requires
the full form
(`npm run installation:recover -- --owner-email <email> --confirm-rotate-owner-codes`);
the bare command only rescues an _incomplete_ installation's bootstrap
token.

## Downtime expectations

Estimates from measured fixtures, not promises. The restore rehearsal
fixture is small (~2 MB archive); restore time grows with archive
size, and image pulls grow with registry distance.

| Recovery                                                      | Expected downtime                                                                                                 |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Image rollback (ledger unchanged, image on host)              | Minutes: pull (if needed) + start + health wait                                                                   |
| Re-run upgrade after clearing a lock blocker                  | The remaining migrations; a contended migration waits at most the 60 s lock bound before failing                  |
| Full restore of the rehearsal fixture into an isolated target | ~11 s of restore work measured in rehearsal, plus operator verification time; production archives scale with size |
| Restore after data loss on the live installation              | The isolated restore above, then the deliberate cut-over — plan a maintenance window                              |

## Stop and escalate when

- 30 minutes pass without progress on any branch above;
- the migration ledger and the pre-upgrade backup disagree in a way
  this tree does not cover;
- PostgreSQL will not start, or a volume is missing _and_ no verified
  backup exists;
- any step would require a command this tree does not name.

Capture before escalating: the `status:operational` JSON, `$RC logs
--tail=200 migrate renegade-web renegade-worker postgres`, the
pre-upgrade backup path, and the exact command that failed. Never
include `.env.production`, the output of `docker compose config` (it
interpolates and prints secrets), recovery codes or bootstrap tokens
in a ticket or chat.
