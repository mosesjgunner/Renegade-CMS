# Operator guide

The core deployment uses the web application, PostgreSQL, a migration step and a durable worker. It does not require Redis, Kafka or a mandatory external provider. See the actual [production compose file](../../compose.production.yaml) and [environment example](../../.env.production.example).

## First installation

On a new deployment, copy the production environment example, configure a unique PostgreSQL password and strong Payload secret, and set the correct HTTPS application origin and proxy mode. Do not copy or expose a real instance's credentials.

```bash
cp .env.production.example .env.production
docker compose --project-name renegade-cms --env-file .env.production -f compose.production.yaml up --build -d --wait
```

The command is for a fresh installation or a same-version restart, not a production version upgrade. The migration service must finish before the web and worker can run. Use the supported setup workflow at `/setup`; see [deployment details](../PRODUCTION_DEPLOYMENT.md) for bootstrap-token handling, external TLS proxy configuration and health checks.

Keep PostgreSQL private. The default web listener binds to loopback for the external HTTPS proxy. Do not change a live domain, mail routing or storage layout without an independently tested plan.

## Normal operation

- Monitor web readiness, PostgreSQL, migrations and worker heartbeat separately. A green public page is not a complete health check.
- Keep real secrets outside tracked files. Do not share setup links or credentials in support tickets.
- Configure optional provider connections only when needed, with the minimum site and operation scope. A fixture receipt is not a live provider verification.
- Back up the database and media together, retain an encrypted off-box copy, and rehearse recovery on a separate installation.
- Use the operational upgrade and rollback workflow, not a direct Compose rebuild, for version changes. It verifies prerequisites and records recoverable state.

See [operational backup and restore](../OPERATIONAL_BACKUP.md) for exact lifecycle commands, [deployment](../PRODUCTION_DEPLOYMENT.md) for networking and diagnostics, and the [release checklist](../RELEASE_CHECKLIST.md) for acceptance gates.

## Self-hosted vs managed

Self-hosting remains an independent path. Managed hosting is a separate operated-service layer; the existing [hosting operations plan](../HOSTING_OPERATIONS.md) documents its concierge scope and explicitly distinguishes local-sink provisioning from real supplier acceptance. Do not treat a local example as authority to create accounts or spend money.

## Recovery and incident reporting

Record the exact installed version, image/commit, observed health status and the redacted error. Never run fixture seeds against live customer data. Use a disposable recovery environment, verify the restored records and media, and only then consider switching traffic.
