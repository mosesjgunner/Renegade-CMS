# Production deployment

Renegade�s production appliance is deliberately small: PostgreSQL is the durable content and Payload Jobs store, `renegade-web` serves Next/Payload, and `renegade-worker` runs persisted Payload Jobs. No Redis, Kafka, RabbitMQ, or bundled reverse proxy is required.

## Install

```powershell
Copy-Item .env.production.example .env.production
# Replace POSTGRES_PASSWORD and PAYLOAD_SECRET with unique random values.
# Set APP_URL to the public HTTPS origin and choose PROXY_MODE.
docker compose --project-name renegade-cms --env-file .env.production -f compose.production.yaml up --build -d --wait
```

`migrate` is a one-shot service. Both application services depend on its successful completion, so a failed migration prevents the new web and worker processes from starting. Run the same command for upgrades; migrations are applied once, before normal operation. Do not run `docker compose run migrate` concurrently with an upgrade.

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

Back up the instance's PostgreSQL and media volumes together (for example, `renegadeparty_renegade_postgres_data` and `renegadeparty_renegade_media`). Durable worker state and jobs are PostgreSQL records, so they are backed up with that volume; the worker process and its heartbeat file are isolated with its Compose project. Restore into an isolated environment, run the migration service, then verify web readiness and the worker heartbeat before exposing it. The image runs all application roles as the unprivileged `nextjs` user and contains both standalone web output and the source/dependencies required by Payload CLI migration and worker commands.

Development remains unchanged: use `docker compose up -d --wait`, then `npm run db:migrate`, `npm run dev`, and `npm run jobs:worker`.

## PostgreSQL requirements and migration behavior

Renegade requires **no non-default PostgreSQL settings**. The Compose stack runs the stock `postgres:17.6-alpine` image exactly as shipped; the supported minimum is PostgreSQL 16 with stock configuration. Do not raise `max_locks_per_transaction` or other server settings for Renegade — the product is verified against the defaults, and a setting an operator had to raise would hide exactly the failures the defaults expose.

- **Connection budget.** Stock `max_connections` is 100, shared by web, worker and the one-shot migration service. That is the supported budget for the standard profiles.
- **Bounded lock waits.** `npm run db:migrate` (the command the migration service runs) bounds how long a migration waits for a table lock: 60 seconds by default, adjustable with `RENEGADE_MIGRATE_LOCK_TIMEOUT_MS` (1000–600000). A migration that cannot get its lock in time fails with `canceling statement due to lock timeout` and the migration service exits non-zero, so web and worker do not start against a half-upgraded schema. Statement execution itself is never time-boxed — large migrations legitimately run long statements. To recover: find and end the transaction holding the lock (see `pg_stat_activity` / `pg_locks`), then re-run the migration service. Re-running is safe: each migration is transactional, is recorded only when it commits, and a re-run applies only what is still pending.
- **Never drop a full Renegade schema in one statement.** The migrated schema carries roughly 2,600 relations and 1,300 types. A single `DROP SCHEMA public CASCADE` (or an equivalent one-shot reset in a restore or re-provisioning script) needs more locks than the stock lock table holds and fails with `out of shared memory` (SQLSTATE 53200). Reset a database the way the release gates do: drop tables in small chunks first, then drop the schema — the pattern in `src/scripts/reset-public-schema.ts`. This applies to operator-written restore/reset scripts, not just the product's own tooling.
- **Readiness.** Web readiness (`/health/ready`) fails closed while any registered migration is unapplied, so a web process never reports ready against an older schema.

## VPS bootstrap

On a Linux VPS with Docker Engine and Docker Compose v2, use the supported installer:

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
