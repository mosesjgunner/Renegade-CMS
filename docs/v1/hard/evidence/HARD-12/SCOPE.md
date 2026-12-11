# HARD-12 — Scope

Pass: V1-HARD-12, observability, audit and incident response.
Plan source: adopted master plan §HARD-12
(`docs/../goals` copy: `v1-hardening-master-plan-adopted-2026-12-05.md`),
plus the item filed forward by HARD-11 (queue-depth history/alerting,
HC-103 follow-up). Base: fresh GitHub main `98ce6e7`. Branch:
`v1-hard-12-observability-ir`. Control numbering continues at HC-110
(HARD-11's matrix ends at HC-109).

## Plan requirements → disposition

1. **Structured events** (timestamp, request/job correlation, site,
   actor class/ID, operation, outcome, safe error codes); security
   audit separated from debug output; restricted access + retention;
   redaction of secrets/payment data/private content/recipient lists.
   → HC-110 (envelope contract + redaction guarantee, applied at this
   pass's seams), HC-112 (audit retention). Full-repo adoption of the
   envelope is a program, not a pass — filed forward to HARD-14.
2. **Local diagnostics** (backup age, migrations, DB connectivity,
   worker leases/backlog, rate limits, provider mode, failed jobs,
   disk space, version, release identity); no public leakage via
   health endpoints. → HC-113 (host-side `status:operational`
   completion), HC-114 (health non-disclosure pinned). The in-app
   diagnostics (`src/modules/operations/diagnostics.ts`) already
   cover most of this list for the running app; the host-side script
   — the tool used precisely when the app is down — does not.
3. **Existing health/status mechanisms; optional local metrics
   export only; telemetry privacy-respecting/opt-in.** → HC-113's
   status JSON is documented as the local export (HC-115 docs); no
   hosted telemetry is added.
4. **Runbooks** for credential compromise, abusive sending, AI
   runaway costs, failed upgrade, DB lock/outage, disk pressure,
   backup failure, suspicious login, suspected data exposure.
   → HC-115.
5. **Tabletop + executable drills; independent operator uses only
   published documentation and sanitized diagnostics.** → HC-116.

## Filed forward into this pass

- Queue-depth history/alerting (HARD-11 RESULT.md "Filed forward";
  progress-hard11.md). HC-103 ships point-in-time depth only.
  → HC-111.
- HARD-10 evidence: no HARD-12 filings (checked).

## Controls

| ID     | Control                                                                                                                  |
| ------ | ------------------------------------------------------------------------------------------------------------------------ |
| HC-110 | Structured event envelope contract with redaction guarantee                                                              |
| HC-111 | Queue-depth history: durable samples, bounded retention, trend/alert assessment, operator surfacing                      |
| HC-112 | Security-audit retention bound with an executable sweep                                                                  |
| HC-113 | Host-side operational diagnostics completion (backup age, failed jobs, disk, provider mode, worker heartbeat)            |
| HC-114 | Public health endpoints disclose no operational detail (pinned)                                                          |
| HC-115 | Incident-response runbooks for the nine named scenarios + observability documentation                                    |
| HC-116 | Executable incident drills + tabletop record                                                                             |
| HC-117 | Registration integrity: registry golden, generated types and privileged-call baseline kept truthful in the same delivery |

## Out of scope

- Owner decision register (branch protection, Neo4j, standing
  enforcement, federation labeling) — untouched.
- Whole-appliance fault matrix / soak — PERF-12 / HARD-14.
- The F7-8 `jobs.queue` framework seam (unchanged; HC-103/HC-111 are
  visibility controls).
- Rate-limit _state_ as a durable diagnostic: rate limiting is
  enforced at request time (comms + auth limiters) and its failures
  land in the audit stores (e.g. `auth.rate_limited`); there is no
  durable limiter-state store to report. The runbook's abusive-sending
  scenario uses the audit + queue signals that do exist. Recorded
  here so the plan list is answered item by item.
