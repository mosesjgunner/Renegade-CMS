# Incident response runbooks

HARD-12 / HC-115. One entry per incident scenario the hardening
program names. Every entry follows the same shape: **Detect** (the
exact signal, and where it lives), **Contain** (the exact switch or
command), **Preserve evidence**, **Recover**, **Verify**,
**Communicate**.

Ground rules for every scenario:

- Signals come from `npm run status:operational` (host-side; works
  when the app is down), the owner-only Security Center and
  Operations diagnostics (in-app; `/admin/operations`), and the
  watcher (`npm run watch:operational`). Public health endpoints
  (`/health/live`, `/health/ready`) deliberately carry no detail —
  never debug from them.
- Diagnostics and audit output are already redacted, but treat any
  export as sensitive anyway: it names actors and failure patterns.
  Share the support bundle, never a raw database dump.
- Do not "fix" an incident by deleting audit rows. Retention is
  bounded by `AUDIT_RETENTION_DAYS` (default 365; the
  `operations-audit-retention` task enforces it) and that is the
  only sanctioned deletion path.

## 1. Credential compromise (staff passkey or recovery codes)

- **Detect:** Security Center — unfamiliar `passkey.authentication`
  successes, `recovery_code.used` outside a known recovery, or a
  `recovery_codes.rotated` the owner does not recognize.
  `failedAuthLast24h` spiking is the noisy precursor.
- **Contain:** sign in as owner and rotate recovery codes
  (`docs/operations/owner-recovery.md`); remove the suspect passkey
  credential in the Security Center. If the owner credential itself
  is in doubt, follow `owner-recovery.md` end to end — it is the
  break-glass path and it invalidates existing sessions.
- **Preserve evidence:** export the Security Center event window
  (actor ids, credential ids, timestamps) before rotating anything
  else; rotation writes new audit rows, it does not erase old ones.
- **Recover:** re-enroll staff passkeys; confirm every staff member
  can sign in; review operator grants issued during the window.
- **Verify:** Security Center shows only expected credentials;
  `identity-audit-events` / `admin_auth_audit_events` reconstruct
  the window without gaps.
- **Communicate:** tell affected staff which credentials were
  revoked and what to re-enroll. No member-facing notice unless
  member credentials were touched.

## 2. Abusive sending (spam run, list abuse, account takeover for mail)

- **Detect:** `status:operational` → `queueDepths`/`queueHistory`
  alert on the sending queues; in-app diagnostics `jobs.failed`
  climbing; provider complaints. Audit events show which actor
  queued the volume.
- **Contain:** set `MESSAGING_HALT=true` and restart the app — this
  stops email, telecom and social at their adapter choke points at
  once (RC4-07). Narrower stops: `EMAIL_MODE=disabled`,
  `TELECOM_MODE=disabled`, or pausing the specific automation /
  distribution plan. Halting stops new handoffs; messages already
  handed to a provider cannot be recalled — say so in the incident
  record.
- **Preserve evidence:** the queued job rows and audit events for
  the sending actor; the support bundle from Operations
  diagnostics.
- **Recover:** remove or suspend the abusive actor/list, delete the
  still-queued abusive jobs from the dead-letter/job views, then
  lift the halt per channel (`MESSAGING_HALT=false`, restart).
- **Verify:** send one message per channel to a test recipient;
  queue depths return to normal; no further provider complaints.
- **Communicate:** notify the provider's abuse desk if they flagged
  first; notify list members only if a send actually reached them.

## 3. AI runaway costs

- **Detect:** in-app diagnostics / AI budget rows —
  `spent_month_usd` approaching the configured monthly cap;
  `execution-events` stuck in `retrying` for one event type;
  provider invoice anomalies.
- **Contain:** AI spend is budget-reserved before dispatch — a run
  that exhausts its budget gets `no-budget` and stops. To halt
  immediately, disable the AI connection (admin) or remove its
  credential; in-flight runs finish or fail bounded by their
  execution deadline, they do not loop forever.
- **Preserve evidence:** `execution-events` rows for the runaway
  event type (correlation ids reconstruct the chain).
- **Recover:** fix the triggering input/automation, lower the
  monthly cap if the configuration was the fault, re-enable.
- **Verify:** dispatch one bounded AI task; reservation and
  completion record correctly; spend rate is sane for an hour.
- **Communicate:** owner-level only, unless member-facing AI
  features were disabled — then a short status note in-product.

## 4. Failed upgrade

- **Detect:** upgrade command failure; `status:operational` →
  `status: not-ready`, `migrationState` behind, `ready: false`.
- **Contain:** stop — do not re-run the upgrade blindly and never
  roll binaries back onto a newer schema. Follow
  `docs/operations/recovery-decision-tree.md`: it decides between
  resume, forward-fix, and restore from the pre-upgrade backup.
- **Preserve evidence:** the upgrade log, the pre-upgrade backup
  manifest, and `status:operational` output before any recovery
  step.
- **Recover:** per the decision tree. The pre-upgrade backup and
  the operational lock state are the recovery anchors.
- **Verify:** `status:operational` reports `ready`, migrations
  current, and the smoke journeys pass.
- **Communicate:** post the downtime window and the outcome
  (resumed / forward-fixed / restored) wherever your users read
  status.

## 5. Database lock or outage

- **Detect:** `status:operational` → `probeErrors.postgresqlVersion`
  or migration probe errors; app readiness 503s; bounded pool
  acquisition errors in logs (HARD-11: pools time out in seconds,
  they never hang forever — a hang claim means something else).
- **Contain:** if a runaway process holds locks, identify it in
  PostgreSQL (`pg_stat_activity`) before killing anything; stop the
  watcher from restarting dependents for a database-caused
  unreadiness (it is dependency-aware and suppresses those restarts
  itself — confirm via its alarm log rather than fighting it).
- **Preserve evidence:** `pg_stat_activity` snapshot and the
  blocking/blocked query pair, redacted of literals.
- **Recover:** terminate the blocking backend if it is a zombie;
  for a full outage, restart the `postgres` service via Compose and
  let readiness re-verify migrations before traffic.
- **Verify:** `status:operational` clean; pool acquisition succeeds;
  one write journey (publish a draft) completes.
- **Communicate:** standard downtime note; name the cause class
  (lock contention vs outage) once known.

## 6. Disk pressure

- **Detect:** `status:operational` → `disk.freeFraction` falling;
  backup preflight refusals ("insufficient disk capacity" is a
  designed refusal, not a crash); media writes failing pre-checks.
- **Contain:** pause optional writers (the upgrade/backup machinery
  already refuses rather than corrupting); stop large media jobs by
  pausing their queue consumers if the disk is critical.
- **Preserve evidence:** `df`/`du` summary of the media and backup
  volumes before deleting anything.
- **Recover:** free space (old local backups beyond the retention
  you actually keep, orphaned temp dirs), or move the backup
  destination; remember a same-disk snapshot is labeled exactly
  that — it is not an off-host backup.
- **Verify:** `disk.freeFraction` healthy; one backup completes;
  one media upload completes.
- **Communicate:** internal unless user uploads were refused —
  then say so plainly with the window.

## 7. Backup failure

- **Detect:** `status:operational` → `backup.lastSuccessAgeHours`
  growing past your backup cadence, `backup.lastFailureAt` recent;
  in-app diagnostics `backup.status: failed`.
- **Contain:** none needed for safety — a failed backup never
  touches live data. Do stop upgrades until a fresh backup exists:
  the upgrade path's backup-freshness gate will refuse anyway.
- **Preserve evidence:** the failed run's job log and the manifest
  directory listing (a partial archive is evidence, not a backup).
- **Recover:** fix the named cause (disk, destination, writers not
  paused), then run `npm run backup:operational` manually.
- **Verify:** the manual run completes; rehearse a restore from it
  (`restore:operational` rehearsal) before trusting it.
- **Communicate:** owner/operator channel only — but record the gap
  window: between the last good backup and the new one, data loss
  would have been permanent.

## 8. Suspicious login

- **Detect:** Security Center — `failedAuthLast24h` spike,
  `member.passkey.login.failed` clusters against one account,
  `auth.rate_limited` events (the limiter firing is the system
  working, and it is also the signal).
- **Contain:** for a targeted account, rotate that member's
  recovery path and revoke sessions via the identity tooling; for a
  credential-stuffing pattern, the rate limiters are the
  containment — confirm they are firing rather than adding ad-hoc
  blocks that lock out real users.
- **Preserve evidence:** the audit window (actor ids, hashed IPs,
  credential ids) from the Security Center.
- **Recover:** nothing to restore if no login succeeded; if one
  did, treat it as scenario 1 for that account class.
- **Verify:** failure rate returns to baseline; the targeted
  account's next legitimate login succeeds.
- **Communicate:** notify the targeted account holder out-of-band
  if attempts were focused and sustained.

## 9. Suspected data exposure

- **Detect:** audit reconstruction shows reads or exports outside
  the actor's scope; a privileged-call or access-denied pattern in
  logs; an external report.
- **Contain:** revoke the implicated credential/session first
  (scenario 1 path), halt exports, and if a channel is leaking,
  `MESSAGING_HALT=true`. Do not delete anything — deletion under
  suspicion destroys the evidence and is itself an incident.
- **Preserve evidence:** freeze the audit window: export Security
  Center events, `execution-events`, and access logs for the
  window; note the export time and who exported. Retention sweeps
  are time-based and will not touch a recent window.
- **Recover:** close the access path (grant, token, or code path),
  rotate affected secrets (`docs/operations/encryption-key-rotation.md`
  if keys are implicated), and verify the path is closed with a
  negative test.
- **Verify:** the same request that exposed data now returns a
  denial, and the denial is itself audit-logged.
- **Communicate:** owner decides scope and wording; if member data
  was exposed, affected members hear it from you first, with what
  was exposed, the window, and what changed — in that order.
