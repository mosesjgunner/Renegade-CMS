# Production deployment

Renegade�s production appliance is deliberately small: PostgreSQL is the durable content and Payload Jobs store, `renegade-web` serves Next/Payload, and `renegade-worker` runs persisted Payload Jobs. No Redis, Kafka, RabbitMQ, or bundled reverse proxy is required.

## Install

```powershell
Copy-Item .env.production.example .env.production
# Replace POSTGRES_PASSWORD and PAYLOAD_SECRET with unique random values.
# Set APP_URL to the public HTTPS origin and choose PROXY_MODE.
docker compose --project-name renegade-cms --env-file .env.production -f compose.production.yaml up --build -d --wait
```

`migrate` is a one-shot service. Both application services depend on its successful completion, so a failed migration prevents the new web and worker processes from starting. Migrations are applied once, before normal operation. Do not run `docker compose run migrate` concurrently with an upgrade.

**For upgrades of a production installation, use `upgrade:operational`** (see `docs/OPERATIONAL_BACKUP.md` → "Lifecycle commands") — it takes the mandatory pre-upgrade backup, verifies the target image's provenance and version before stopping anything, and enforces the migration-ledger rollback boundary. Re-running the Compose command above is supported only for same-version restarts, never as an upgrade path: it has no backup precondition and no rollback guard.

After the first `up --wait` succeeds, finish the installation in the browser: open `${APP_URL}/setup` and complete owner enrollment. If no claim token was printed (the manual Compose path prints none), mint one with `npm run installation:mint` and use its claim link; do not paste the token or the claim link into tickets or chat.

The default listener is `127.0.0.1:3000`. PostgreSQL is intentionally not published to the host; application services reach it as `postgres:5432` on their private Compose network. Put an external TLS proxy in front of the web listener, set `PROXY_MODE=trusted`, and configure `TRUSTED_PROXY_HOPS` to the exact number of controlled proxies. The proxy must overwrite forwarded headers. For a direct internal deployment, choose `PROXY_MODE=direct`; production still requires an HTTPS public `APP_URL`.

## Operations

```powershell
# Inspect startup, migration, and worker-heartbeat evidence.
docker compose --project-name renegade-cms --env-file .env.production -f compose.production.yaml ps
docker compose --project-name renegade-cms --env-file .env.production -f compose.production.yaml logs migrate renegade-worker

# Graceful shutdown; named PostgreSQL and media volumes remain intact.
docker compose --project-name renegade-cms --env-file .env.production -f compose.production.yaml down
```

`postgres` is healthy only after `pg_isready`. Web readiness calls `/health/ready`, which verifies a PostgreSQL read. The worker health check accepts only a recent heartbeat written after it has successfully checked schedules and run the `operations` queue. Payload Jobs remain in PostgreSQL, so restarting the worker does not discard scheduled work.

**Worker supervision, stated plainly:** every worker service (including `media-heavy`) has a heartbeat healthcheck, and `restart: unless-stopped` restarts a worker whose process _exits_. Docker Compose does **not** restart a container merely because its healthcheck reports `unhealthy` — a hung worker with a stale heartbeat stays unhealthy until an operator restarts it (`docker compose … restart <service>`) or the shipped watcher does. Renegade ships that watcher: `npm run watch:operational -- --env-file .env.production` polls Compose health and restarts a service that stays unhealthy past a grace period (default 2 minutes). It is deliberately hard for the watcher to become the outage: while PostgreSQL itself is unhealthy it never restarts the services that depend on it (their unreadiness is the database's, and restarting them cannot help); each service gets at most 3 watcher restarts per hour by default, after which the watcher stops, latches an alarm in its state file (`.renegade-watch-state.json` beside the env file) and prints `operations.watch.alarm` lines until the service recovers or an operator intervenes. Run the watcher under whatever supervisor you already trust (a systemd unit, or cron with `--once`); `--dry-run` reports what it would do without restarting anything or writing state. Tune it with `WATCH_GRACE_MS`, `WATCH_MAX_RESTARTS`, `WATCH_WINDOW_MS` and `WATCH_INTERVAL_MS`. Watch `ps` health; do not assume supervision you have not started.

**Safe diagnostics.** When something is wrong, capture this set — it is sufficient for almost every incident and safe to share:

```powershell
npm run status:operational -- --env-file .env.production
docker compose --project-name renegade-cms --env-file .env.production -f compose.production.yaml ps
docker compose --project-name renegade-cms --env-file .env.production -f compose.production.yaml logs --tail=200 migrate renegade-web renegade-worker postgres
curl -fsS http://127.0.0.1:3000/health/ready
df -h; free -h; docker system df; docker volume ls
```

**Never share the output of `docker compose config` or the contents of `.env.production`** — `config` interpolates and prints the installation's secrets. Work failures from the [recovery decision tree](operations/recovery-decision-tree.md).

**Empty site after a restart or move** almost always means the wrong project name: volume names are `<RENEGADE_INSTANCE>_renegade_postgres_data` and `<RENEGADE_INSTANCE>_renegade_media`, so a different `--project-name` makes Compose create fresh empty volumes and the installation _looks_ wiped. Check `docker volume ls | grep renegade`, use the instance name recorded in `.env.production`, and the data reappears. Nothing is lost until a volume is deleted.

**Resource shortage.** Recognise it with the diagnostics set above: `df -h` and `docker system df` for disk, an exit code of 137 in `ps` for an OOM-killed container, `free -h` for memory. To free disk safely, prune old _images_ (`docker image prune`, keeping the current and last-known-good tags) — never prune volumes. Backups refuse to start when the destination cannot hold the estimated archive; free space or move the destination. If a Lean (1 GB-class) host is OOM-killing services under real load, move to Standard or a larger host rather than tuning PostgreSQL away from its stock settings.

Back up the instance with `npm run backup:operational` (see `docs/OPERATIONAL_BACKUP.md`) — raw volume copies are not the supported backup. If you must identify the volumes directly, their names are `<project>_renegade_postgres_data` and `<project>_renegade_media` for the Compose project in use (with this document's `--project-name renegade-cms`: `renegade-cms_renegade_postgres_data` and `renegade-cms_renegade_media`). Durable worker state and jobs are PostgreSQL records, so they are backed up with that volume; the worker process and its heartbeat file are isolated with its Compose project. Restore into an isolated environment, run the migration service, then verify web readiness and the worker heartbeat before exposing it. The image runs all application roles as the unprivileged `nextjs` user and contains both standalone web output and the source/dependencies required by Payload CLI migration and worker commands.

**Audit retention and archive.** The two audit stores (member `identity-audit-events` and the staff `admin_auth_audit_events` table) are retained for `AUDIT_RETENTION_DAYS` (default 365; `0` disables the sweep explicitly) and pruned past the window by the daily retention task. **Export before you prune:** `npm run audit:archive -- --out /path/to/archives` writes exactly the rows the sweep would delete — both stores — into a timestamped archive directory (JSONL per store plus a `manifest.json` with counts, time range and SHA-256 digests; directory `0700`, files `0600`). Identity audit details can carry private profile history, so treat the archive directory as sensitive operator material: keep it off shared storage, and verify the manifest's row counts before letting retention delete anything. The export is read-only and never logs row contents.

Development remains unchanged: use `docker compose up -d --wait`, then `npm run db:migrate`, `npm run dev`, and `npm run jobs:worker`.

## Capacity limits (explicit, not implied)

The appliance's resource bounds are configuration, with defaults sized for the Standard (2 GB) profile; the Lean (1 GB-class) profile is a stress floor, not the sizing target. PostgreSQL itself always runs stock settings (see below).

**Database connections.** Every application process builds one connection pool: web, the one-shot migrate run, and each worker service (worker, account-mail, media, media-heavy) — at most 7 pools in the full stack. A pool holds at most `DATABASE_POOL_MAX` connections (default 10, range 1–100), so the default worst case is 7 × 10 = 70 connections against PostgreSQL's stock `max_connections` of 100, leaving headroom for operator `psql` sessions. If you raise `DATABASE_POOL_MAX`, keep pools × max plus operator headroom at or under 100, or raise `max_connections` deliberately as a documented server change. A process that cannot get a connection waits at most `DATABASE_POOL_CONNECTION_TIMEOUT_MS` (default 10 s) and then fails with a clear error — it never waits forever. Idle connections close after `DATABASE_POOL_IDLE_TIMEOUT_MS` (default 30 s). `DATABASE_STATEMENT_TIMEOUT_MS` defaults to 0 (off): statement execution is not time-boxed unless an operator opts in, because large migrations and rebuilds legitimately run long statements.

**Job queues.** Enqueueing is capped per queue (pending = queued and not errored): operations 20,000; media 5,000; media-heavy 1,000; commerce 5,000; analytics 1,000; anything else 100. At the cap, queueing fails loudly to the caller — work is never silently dropped. Override per queue with `JOBS_QUEUE_CAP_<QUEUE>` (for example `JOBS_QUEUE_CAP_MEDIA`). `npm run status:operational` reports each queue's pending depth against its cap and flags `nearCap` at 80%, so a building backlog is visible before rejections start.

**Uploads and workers.** A single upload is bounded by `MEDIA_MAX_UPLOAD_BYTES` (default 25 MB, hard maximum 100 MB), enforced before the body is fully read. Worker poll interval (`WORKER_POLL_INTERVAL_MS`, default 10 s), stale-claim recovery (15 min), heartbeat freshness (45 s) and video job concurrency (1, at most 4) are all range-validated at worker boot — an out-of-range value refuses to start rather than running unbounded.

**Resource envelope (per-service memory limits).** Every long-running service in `compose.production.yaml` carries an explicit memory limit (`deploy.resources.limits.memory`), each overridable through its own variable. A limit is a _guardrail_, not a reservation: it exists so one runaway service is OOM-killed and restarted by Compose instead of taking the whole box down silently, and it is sized above the service's measured demand — a cap below measured demand would be an OOM schedule, not an envelope. The shipped defaults are sized for the Standard profile; the installer writes the Lean column into `.env.production` when the Lean profile is selected.

| Service              | Variable                            | Standard default | Lean (installer-written) |
| -------------------- | ----------------------------------- | ---------------- | ------------------------ |
| postgres             | `POSTGRES_MEMORY_LIMIT`             | 384M             | 256M                     |
| migrate (one-shot)   | `MIGRATE_MEMORY_LIMIT`              | 512M             | 384M                     |
| renegade-web         | `WEB_MEMORY_LIMIT`                  | 1280M            | 960M                     |
| renegade-worker      | `WORKER_MEMORY_LIMIT`               | 384M             | 192M                     |
| email-account-worker | `EMAIL_ACCOUNT_WORKER_MEMORY_LIMIT` | 256M             | 128M                     |
| media-worker         | `MEDIA_WORKER_MEMORY_LIMIT`         | 768M             | 768M                     |
| media-heavy          | `VIDEO_MEMORY_LIMIT`                | 2G               | 2G                       |

What the numbers rest on: the only whole-app production measurements on record are the H-06 legs (RC2 tree) — the all-modules app peaked at 1,164 MB under a 2 GB cap and the Lean app at 912 MB under a 1 GB cap, with PostgreSQL at ~123 MB — so the web limit clears the highest measured peak rather than guessing below it. The Standard core set (postgres + web + worker) sums to 2,048M of _caps_; the optional account-mail worker adds 256M. Caps are not additive demand — services do not peak simultaneously — but an operator who enables every optional profile on a 2 GB box should expect memory pressure and should size up. The Lean column sums above 1 GB for the same reason: on a 1 GB-class host the profile's reduced module set is what keeps _demand_ inside the box, the caps only bound individual services, and Lean remains a stress floor — expect it to be tight, and expect media work to be the first thing that does not fit.

Two profiles are explicitly **not** 2 GB claims: `media-heavy` carries a 2 GB limit by itself (a single video job's transcode stack), and the Media/Scale profiles assume a larger host. No large-scale media or commerce workload is claimed to fit the 2 GB profile. Media subprocess demand is no longer folklore, though: every video transcode job records its measured subprocess peak RSS and CPU time in the job result (PERF-12), and `npm run status:operational` reports pipeline temp-intermediate bytes alongside free disk space.

**Swap and page cache.** The envelope figures assume swap is off or negligible for the application services: swap does not raise the cgroup memory limit, it only changes how a box dies (slowly, by thrashing, instead of by a clean OOM kill and restart), so sizing that "works" only with swap is not inside the envelope. When reading memory figures, distinguish cgroup _current_ (which includes reclaimable page cache — files the kernel can drop under pressure) from anonymous/process memory: a service sitting near its limit on cache alone is not about to be OOM-killed, while the same figure in anonymous memory is. The subprocess instrumentation reports process RSS (anonymous + mapped), not cgroup current, for the same reason.

## Observability, audit and retention

**What an operator can see.** `npm run status:operational` is the host-side diagnostic: service state, PostgreSQL version, migration state, per-queue pending depth against its cap, 24 hours of queue-depth history with trend alerts (`near-cap`, `sustained-near-cap`, `at-cap`), backup age and last failure, errored-job counts, worker heartbeat age, disk space, pipeline temp-intermediate usage (bytes and oldest-entry age, PERF-12), and provider _mode_ (kill-switch and channel modes only — never credential values). Every probe degrades independently, so the report stays useful when the thing that is broken is the database itself. Inside a running app, the owner-gated Operations diagnostics and Security Center show the same families plus per-job failure detail and the merged staff/member audit trail. Public health endpoints (`/health/live`, `/health/ready`) deliberately expose nothing beyond status and check names.

**Queue-depth history.** The `operations-queue-depth-sample` task records one sample per queue every five minutes into `operations-queue-samples`, using the same pending definition the admission caps judge. Samples are kept for `QUEUE_SAMPLE_RETENTION_DAYS` (default 7) and pruned by the sampler itself.

**Queue alerts.** When a queue's assessed state escalates (`near-cap`, `sustained-near-cap`, or `at-cap` entered from a lower state), the sampler also delivers an alert email to `OPERATIONS_ALERT_EMAIL` through the standard messaging gate — the same consent, suppression, and `MESSAGING_HALT` machinery as every other send, recorded as an `admin-alert` email intent. Alerts are edge-triggered: a queue that stays at cap does not re-alert until it recovers and escalates again. `OPERATIONS_ALERT_EMAIL` is unset by default and has no fallback address: leave it unset and escalations are recorded in the operations log only.

**Audit retention.** Staff auth events (`admin_auth_audit_events`) and member identity audit events (`identity-audit-events`) are kept for `AUDIT_RETENTION_DAYS` (default 365), enforced daily by the `operations-audit-retention` task in bounded batches. Set `AUDIT_RETENTION_DAYS=0` to disable the sweep explicitly. Job rows have their own windows (`JOBS_RETENTION_COMPLETED_DAYS` 90 / `JOBS_RETENTION_ERRORED_DAYS` 180).

**Metrics export.** The `status:operational` JSON _is_ the metrics export: local, on-demand, and complete enough to feed any external system the operator chooses to pipe it into. Renegade ships no hosted telemetry and phones nothing home; forwarding the JSON (or the watcher's JSONL decisions) to an external monitor is the operator's own plumbing, opt-in by construction. Incident response for the named scenarios lives in `docs/operations/incident-response.md`.

## PostgreSQL requirements and migration behavior

Renegade requires **no non-default PostgreSQL settings**. The Compose stack runs the stock `postgres:17.6-alpine` image exactly as shipped; the supported minimum is PostgreSQL 16 with stock configuration. Do not raise `max_locks_per_transaction` or other server settings for Renegade — the product is verified against the defaults, and a setting an operator had to raise would hide exactly the failures the defaults expose.

- **Connection budget.** Stock `max_connections` is 100, shared by web, worker and the one-shot migration service. That is the supported budget for the standard profiles.
- **Bounded lock waits.** `npm run db:migrate` (the command the migration service runs) bounds how long a migration waits for a table lock: 60 seconds by default, adjustable with `RENEGADE_MIGRATE_LOCK_TIMEOUT_MS` (1000–600000). A migration that cannot get its lock in time fails with `canceling statement due to lock timeout` and the migration service exits non-zero, so web and worker do not start against a half-upgraded schema. Statement execution itself is never time-boxed — large migrations legitimately run long statements. To recover: find and end the transaction holding the lock (see `pg_stat_activity` / `pg_locks`), then re-run the migration service. Re-running is safe: each migration is transactional, is recorded only when it commits, and a re-run applies only what is still pending. **Finding the transaction that blocks a migration:** run `SELECT pid, usename, state, wait_event_type, wait_event, now() - xact_start AS transaction_age, left(query, 120) AS query FROM pg_stat_activity WHERE state <> 'idle' ORDER BY xact_start;` against the installation database (for example via `docker compose … exec postgres psql -U renegade -d renegade`). The blocker is the old, non-idle transaction whose lock the migration waits on; end exactly that backend with `SELECT pg_terminate_backend(<pid>);` — terminating a backend rolls its transaction back, so treat it as a deliberate act against the identified transaction only, never a sweep. For a migration failure that is _not_ a lock timeout (constraint violation, bad data, a killed migrate container), do not restart web/worker and do not re-run repeatedly: the ledger shows exactly which migrations committed, web/worker stay stopped by design, and the recovery decision tree (`docs/operations/recovery-decision-tree.md`) gives the rollback-versus-restore branch.
- **Never drop a full Renegade schema in one statement.** The migrated schema carries roughly 2,600 relations and 1,300 types. A single `DROP SCHEMA public CASCADE` (or an equivalent one-shot reset in a restore or re-provisioning script) needs more locks than the stock lock table holds and fails with `out of shared memory` (SQLSTATE 53200). Reset a database the way the release gates do: drop tables in small chunks first, then drop the schema — the pattern in `src/scripts/reset-public-schema.ts`. This applies to operator-written restore/reset scripts, not just the product's own tooling.
- **Readiness.** Web readiness (`/health/ready`) fails closed while any registered migration is unapplied, so a web process never reports ready against an older schema.

## VPS bootstrap

On a Linux VPS with Docker Engine and Docker Compose v2, use the supported installer. First time? The [Beginner Quick Start](rc/install-ux/BEGINNER_QUICK_START.md) walks the same install end to end, and the [Operator Recovery Runbook](rc/install-ux/OPERATOR_RECOVERY_RUNBOOK.md) covers lockouts and interrupted installs.

```sh
./install.sh --instance renegadeparty
# or automation:
./install.sh --non-interactive --instance renegadeparty --app-url https://cms.example.com --profile Lean
```

The installer checks the CPU architecture, Docker/Compose availability, memory, disk, loopback listener, write permissions, unsafe configuration, and existing-install state. `--instance` is a lowercase Docker Compose project slug and is persisted as `RENEGADE_INSTANCE` in that installation's `.env.production`. It generates cryptographic secrets once, starts that migration-gated Compose stack, and verifies both `/health/ready` and the worker heartbeat. It never overwrites a non-installer `.env.production`; rerunning after a failed start preserves the persisted instance identity, generated configuration, and named volumes. Older installer-managed environments without `RENEGADE_INSTANCE` retain their legacy `renegade-cms` project and existing volumes.

Fresh installer-managed projects persist a project-specific `RENEGADE_IMAGE` in their private `.env.production`. This keeps a new project's build from replacing another project's image tag. Existing installer-managed configurations keep their prior image setting or legacy default.

If Docker reports that its automatic address pools are exhausted, select an unused private CIDR after checking `docker network inspect` and rerun with `--network-subnet 10.204.1.0/24` (replace the example with the selected range). The installer validates and persists this choice. For later manual Compose commands, add `-f compose.network.yaml` alongside `-f compose.production.yaml`; keep the same project name and env file.

Use `Lean` for 1 GB-class VPS instances and `Standard` for 2 GB+ instances. The resource profile (`DEPLOYMENT_PROFILE`) sets RAM preflight thresholds (1 GB for Lean, 2 GB for Standard) and runtime defaults such as realtime presence. It does not alter the database schema, services, or registered Payload collections. Feature registration is controlled by `RENEGADE_MODULES`: both profiles register the same source-defined CMS floor by default, and optional modules can be registered on either profile. Check the deployed image for exact collection, global, and task counts; Payload adds internal collections and globals after module gating. Enabling network delivery is a separate runtime decision: `NETWORKING_ENABLED=true` is rejected on Lean.

The web service remains bound to `127.0.0.1:3000` by default. Connect Caddy, Nginx, Traefik, or another external TLS proxy to that address. With `PROXY_MODE=trusted`, the proxy must overwrite `X-Forwarded-For`, `X-Forwarded-Host`, and `X-Forwarded-Proto`; set `TRUSTED_PROXY_HOPS` to its controlled hop count. Caddy/Nginx/Traefik configuration remains operator-owned rather than bundled into the stack.

## Multiple installations on one Docker host

Keep each production checkout in its own directory, then give each one a distinct instance and loopback port. Compose scopes containers, its default network, PostgreSQL/media volumes, durable worker/job state in PostgreSQL, and one-shot migration containers by that instance. PostgreSQL remains internal in both installs.

```sh
# /srv/renegadeparty
./install.sh --non-interactive --instance renegadeparty --app-url https://party.example.com --web-bind 127.0.0.1:3000 --profile Lean

# /srv/fartwater
./install.sh --non-interactive --instance fartwater --app-url https://water.example.com --web-bind 127.0.0.1:3010 --profile Lean

# Stop or update one without selecting the other project.
docker compose --project-name fartwater --env-file .env.production -f compose.production.yaml down
```

Run commands from the relevant checkout and always include its persisted project name for manual operations. `docker compose ... down` retains that instance's volumes; use `down --volumes` only when intentionally destroying that one installation's database, media, and durable worker/job state.

After successful startup the installer prints a one-time claim link, `${APP_URL}/setup#claim=<token>` (UXI-04): the token rides in the URL fragment, which browsers never send to the server, and the setup page clears it from the address bar immediately and exchanges it over a POST body. The installer mints the token itself at the end of the install — it runs `npm run installation:mint` inside the `renegade-web` container, which calls the same `ensureBootstrap` path as the first `/setup` page visit, and the minting call prints the ready-made claim link for the installer to relay. If a token was already minted (an earlier `/setup` visit or installer run), no new link can be printed — the raw token is never stored, only its hash — so the installer falls back to reading the token line from the local `renegade-web` log, and when that is unavailable it prints the local log-retrieval path instead of a link. Do not paste the token or the claim link into tickets or chat. The existing `/setup` passkey enrollment and local recovery flow remain the sole owner-bootstrap path.

To enable the live public-HTTPS check on the setup/operations readiness surfaces, set `EXPECTED_PUBLIC_ADDRESSES` in `.env.production` to this host's public address(es) (comma/space separated, e.g. `EXPECTED_PUBLIC_ADDRESSES=203.0.113.10`). The `setup.https` readiness check verifies DNS for `APP_URL` against those addresses plus the TLS certificate and listener bind; without them the check honestly reports not-run instead of passing.
