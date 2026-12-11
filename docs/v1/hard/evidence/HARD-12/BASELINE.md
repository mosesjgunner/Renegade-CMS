# HARD-12 — Baseline inventory (at base `98ce6e7`)

## What already exists (verified in tree)

- **Structured logger + redaction:** `src/modules/core/logging.ts` —
  JSON lines (`timestamp`, `level`, `event`, caller fields) with a
  strong `redact()` (sensitive-key patterns, inline-secret patterns,
  configured secret values). Used by ~12 modules. **Gap:** no shared
  envelope contract — correlation/site/actor/operation/outcome/
  error-code fields are ad hoc per caller.
- **Security audit stores:** staff `admin_auth_audit_events` raw
  table (passkey/recovery/auth events); member
  `identity-audit-events` collection (field-level `details` gated to
  the global owner). **Security Center** read model
  (`src/modules/operations/security-events.ts`) merges both,
  owner-only. **Gap:** no retention bound on either store (jobs have
  one; audit does not).
- **Execution events:** `execution-events` collection — durable
  outbox with `correlationId`, `site`, `actor`, `privacyClass`; the
  strongest existing structured-event seam, but scoped to execution
  handoff, not a general audit/ops envelope.
- **In-app diagnostics:** `src/modules/operations/diagnostics.ts`
  (`buildOperationsDiagnostics`, owner-gated API + support bundle,
  redacted, size-capped): version/build SHA, DB, migrations, worker
  heartbeat age, jobs queued/running/failed, providers, email
  health, media storage, backup status/coverage. Rich — for a
  _running_ app.
- **Host-side status:** `src/scripts/operational-status.ts`
  (`status:operational`): services, PostgreSQL version, migration
  state, queue depths point-in-time (HC-103), app version, readiness,
  env readiness (key names only); every probe independently degraded
  (HARD-10 F-11). **Gaps vs the plan's diagnostics list:** no backup
  age, no failed-job counts, no disk space, no provider mode, no
  worker heartbeat age, no queue history.
- **Health endpoints:** `/health/live` returns `{status:'live'}`;
  `/health/ready` returns status + check names only, detail confined
  to server logs (verified in route source). Non-disclosure is
  by-convention today — no test pins it.
- **Queue depth:** `assessQueueDepths` (job-admission.ts) judges
  point-in-time depth against `JOBS_QUEUE_CAPS`. **Gap (filed by
  HARD-11):** no history, no trend, no sustained-pressure alert.
- **Jobs retention:** `operations-jobs-retention` daily task
  (completed 90 d / errored 180 d, env-tunable, batched) — the
  pattern HC-112 mirrors for audit stores.
- **Kill switch:** `MESSAGING_HALT` + per-channel mode envs
  (`EMAIL_MODE`, `TELECOM_MODE`, `TELECOM_ALLOW_OUTBOUND`) —
  `src/modules/core/messaging-halt.ts` (RC4-07). Containment exists;
  the incident runbooks that wield it do not.
- **Docs:** `docs/operations/recovery-decision-tree.md` (HARD-10),
  `owner-recovery.md`, `encryption-key-rotation.md`,
  `docs/OPERATIONAL_BACKUP.md`, `docs/PRODUCTION_DEPLOYMENT.md`.
  **Gap:** no incident-response runbook set for the nine scenarios
  the plan names.

## Registration facts (for HC-117)

- Module registry golden (`tests/unit/module-registry.test.ts` +
  `tests/fixtures/perf02-registration-golden.json`): Lean 77
  collections / 1 global / 26 tasks; all-modules 246 / 2 / 48.
- New task slugs require enum values in
  `enum_payload_jobs_task_slug` + `enum_payload_jobs_log_task_slug`
  (pattern: `20261209_120000_hard07_jobs_retention_task`).
- Privileged-call baseline at base: 608 entries
  (`docs/rc4/privileged-call-baseline.json`).
