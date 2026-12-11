# HARD-12 — Observability, audit & incident response: RESULT

Base: `98ce6e7419d1e1c1d33d3986d4b95044d81293d6` (fresh GitHub main at lane
start: merges of #266/#267/#268). Branch: `v1-hard-12-observability-ir`.
One local commit, parked — no push, no PR.

## Control verdicts (HC-110..HC-117 — all VERIFIED)

- **HC-110 Structured event envelope.** `src/modules/core/observability.ts`:
  `{timestamp, correlationId, siteId, actor{class,id}, operation, outcome,
errorCode, detail}`; operation/error-code patterns validated; errorCode
  only on failed outcomes; sensitive detail keys dropped and values run
  through the shared `redact()` before logging. 6 unit tests incl. the
  secret-bearing-detail case. The two new operations tasks are the first
  adopters; full-repo adoption is filed forward (below).
- **HC-111 Queue-depth history** (the HARD-11 filing — HC-103 was
  point-in-time only). New `operations-queue-samples` collection
  (system-written via overrideAccess only; API create/update/delete
  refused; operator read), sampled every 5 minutes by
  `operations-queue-depth-sample` reusing the HC-103 pending definition
  against the real admission caps; `assessQueueHistory` →
  none/near-cap/sustained-near-cap (3 consecutive)/at-cap with hour/day
  maxima; retention `QUEUE_SAMPLE_RETENTION_DAYS` (default 7). 8 unit
  tests; integration proves durable writes + prune; drill 1 proves the
  sustained-near-cap verdict from stored samples.
- **HC-112 Audit retention.** `AUDIT_RETENTION_DAYS` (default 365;
  `0` disables explicitly; junk/negative fall back) and the daily
  `operations-audit-retention` task prune both stores — identity audit
  events through Payload, staff `admin_auth_audit_events` through the
  pool — in batches of 500, counts logged through the envelope.
  4 unit tests; integration + drill 2 prove expired-only deletion in
  both stores and the off switch.
- **HC-113 Host-side diagnostics completion.** `operational-status.ts`
  gains queueHistory (24 h), backup recency, failedJobs, worker
  heartbeat age, disk headroom (statfs), and provider **modes only**
  (MESSAGING_HALT / EMAIL_MODE / TELECOM_MODE / TELECOM_ALLOW_OUTBOUND,
  token-sanitized) — all inside the HARD-10 per-probe degradation
  wrapper. In-app diagnostics expose the same queueHistory assessment.
  Local smoke: all six sections emit; disk/providers answer live from
  the env file; DB-backed sections degrade with `probeErrors` on this
  docker-less rig (their SQL paths are proven by integration/drills).
- **HC-114 Health-endpoint non-disclosure, pinned.** Live route
  exercised in-process returns exactly `{status:'live'}`; the ready
  route's bodies are pinned by source contract to status/checks keys
  (2 unit tests). The ready route's DB-backed path cannot run on this
  rig — CI arbitrates.
- **HC-115 Incident runbooks.** `docs/operations/incident-response.md`:
  9 scenarios × Detect/Contain/Preserve/Recover/Verify/Communicate,
  wielding only shipped controls (MESSAGING_HALT, EMAIL_MODE /
  TELECOM_MODE sinks, Security Center, status JSON, recovery decision
  tree). PRODUCTION_DEPLOYMENT gains the observability/audit/retention
  operator section (status JSON is the local metrics export; no hosted
  telemetry exists or is implied).
- **HC-116 Drills + tabletop.** `src/scripts/hard12-drills.ts`
  (scratch-DB marker guard, HARD-11 pattern): **5/5 PASS** —
  queue-history assessment, live sampler pass, retention sweep, off
  switch, reconstruction redaction. Tabletop below.
- **HC-117 Registration integrity.** Types regenerated with
  `RENEGADE_MODULES=all` (+62 lines, additive only — a plain Lean regen
  was caught producing a bogus −15,622-line diff and reverted);
  registration golden surgically amended (Lean 78/1/28, all 247/2/50;
  live composition equals golden exactly; only the three HARD-12
  additions, zero removals); counting tests updated in the same
  delivery; privileged-call baseline **608 → 613** (+5 deliberate
  entries with justifications, set-compare proves zero drops, ratchet
  PASS). Migration `20261210_180000_hard12_observability_ir`
  hand-authored in the HARD-06/07 pattern — `migrate:create`'s
  interactive enum-matching prompts cannot run non-interactively on
  this rig (it blocks on stdin with a pipe; with EOF it aborts) — and
  proven by fresh-migration acceptance over all 195 migrations plus
  in-place application to the acceptance DB.

## Tabletop (HC-116): runbook scenario → signal → drill

| Scenario                   | First signal                                       | Exercised by                                   |
| -------------------------- | -------------------------------------------------- | ---------------------------------------------- |
| Messaging incident         | provider receipts + MESSAGING_HALT in status JSON  | status smoke (providers section); RC4-07 gate  |
| Queue saturation           | queueHistory `sustained-near-cap` / `at-cap`       | drill 1 + HC-111 unit/integration              |
| Database down              | status `migrationState`/`services` probeErrors     | HARD-11 fault exercises 2–4 (standing)         |
| Disk full                  | status `disk.freeFraction`                         | status smoke (disk section live)               |
| Failed upgrade / migration | upgrade failure + migrationState missing list      | fresh-migration acceptance (this pass)         |
| Worker stalled             | status `worker.lastHeartbeatAgeSeconds`            | HARD-11 fault exercise 1 (standing)            |
| Backup failure             | status `backup.lastFailureAt` / age                | status smoke (backup section shape + fallback) |
| Suspected credential leak  | Security Center reconstruction, details owner-only | drill 3 + integration test 3                   |
| Provider outage            | provider modes in status JSON; sink-mode runbook   | status smoke (providers section)               |

## Gauntlet (this rig, suites strictly solo)

- format:check (repo-wide, pinned Prettier 3.6.2): **PASS**
- lint (repo-wide, --max-warnings=0): **PASS**
- typecheck (NODE_OPTIONS=--max-old-space-size=4096): **PASS** (0 errors)
- unit (`npm test` = vitest run tests/unit): **PASS** — 479 files,
  3,906 tests, 0 failed. (An earlier unscoped `npx vitest run` swept in
  integration + Playwright specs and reported their expected
  out-of-runner failures; the scoped suite is the unit gate.)
- new unit tests: 20/20 PASS (observability 6, queue-history 8,
  audit-retention 4, health non-disclosure 2)
- integration (acceptance DB, run-integration.mjs, ALLOW_FIXTURE_SEED):
  hard12-observability 3/3, operations-jobs 3/3,
  hard07-operations-fairness + uxi11-guided-operations 2/2 — **PASS**
- fresh-migration acceptance (195 migrations from scratch): **PASS**
- privileged-call ratchet: **PASS** (608 → 613, zero drops)
- drills: **5/5 PASS** (output above)
- **NOT RUN locally:** production build and browser journeys (rig
  OOM — CI arbitrates); the status script against a live compose
  deployment (no docker on this rig — sections proven by shape,
  fallback, and their DB seams via integration).

## Plan-vs-tree notes

- The master plan says structured logging exists with gaps; the tree
  confirmed it (pino base logger + `redact()`), so HC-110 builds the
  envelope on top rather than replacing the logger.
- The plan's "metrics export" resolves to the status JSON + support
  bundle; no Prometheus-style endpoint was added — consistent with the
  sovereign-first invariant (no hosted telemetry).
- HARD-10's evidence contains no HARD-12 filings (grep-checked);
  HARD-11's only filing is queue-depth history (HC-111).

## Filed forward

- **HARD-13 (data protection):** audit-archive export before prune
  (retention currently deletes; an operator who must keep expired audit
  rows exports them first — the runbook says so; a shipped export seam
  belongs with the backup/encryption pass). Backup verification drill
  (restore-into-scratch) also lands naturally there.
- **HARD-14 (final sweep):** HC-110 envelope adoption across subsystems
  (this pass adopts it in the operations tasks; the remaining emitters
  migrate family by family with the redaction tests as the gate);
  alert delivery for queueHistory assessments (today the assessment is
  surfaced in status/diagnostics — an operator watching it; proactive
  delivery rides the messaging gate, not a new channel).
- **HARD-15 (final gate):** run the full drill set (HARD-11 fault
  exercises + HARD-12 drills) against the frozen 1.0 candidate's
  acceptance database as part of the gate evidence.
- Unchanged and still open (not this program's build scope): the
  HARD-01 owner decision register — branch protection, Neo4j keep/cut,
  standing-enforcement flip, federation labeling.
- Known seam left as-is: `jobs.queue` (F7-8) remains `string | null`;
  queue history keys off the admission queue names, which are the
  operational truth today.
