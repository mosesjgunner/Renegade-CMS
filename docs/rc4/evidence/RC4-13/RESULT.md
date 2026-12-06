# RC4-13 — Operations & Hosting: RESULT

**Baseline:** fresh GitHub `main` at `22b0ec7` (merge of PR #191, RC4-12), fetched
2026-12-06. Branch `rc4-13-operations-hosting`, worktree `rc4-13-tree`. Main did not
move during the build. Per RC4 discipline, exit levels do not change inside a pass:
this pass's rows move to IN PROGRESS with this evidence; E3 claims belong to RC4-16.

**Sources of authority, in order:** (1) the filed plan
`rc4-13-hosting-plan-reworked-2026-11-30.md` (owner-filed; governs where it and the
draft brief disagree), (2) Sol's RC4-13 draft brief (structure B1–B7, spine verified
against the ledger), with Harbor's Dec 5 verification corrections applied, (3) the
RC4-12 handoff (identity/owner-authorization seams and the provider-conformance kit),
consumed — no second identity or provider system was built.

## Reconciled scope

Exactly the nine `primary_pass = RC4-13` rows in #76–#86:

| Area | Name                         | RC3 exit | RC4 status before | After       |
| ---- | ---------------------------- | -------- | ----------------- | ----------- |
| 76   | Guided installation          | E2       | NOT RUN           | IN PROGRESS |
| 77   | One-click-style provisioning | E2       | NOT RUN           | IN PROGRESS |
| 78   | Managed hosting capabilities | E0       | NOT RUN           | IN PROGRESS |
| 79   | Backup & restore             | E3       | IN PROGRESS       | IN PROGRESS |
| 80   | Export & portability         | E2       | IN PROGRESS       | IN PROGRESS |
| 81   | Import & migration           | E2       | IN PROGRESS       | IN PROGRESS |
| 82   | Updates & version management | E3       | NOT RUN           | IN PROGRESS |
| 85   | System health & diagnostics  | E2       | NOT RUN           | IN PROGRESS |
| 86   | Unified admin Command Center | E2       | NOT RUN           | IN PROGRESS |

**#83/#84 disposition:** #83 Background job engine (E3, NOT RUN) and #84 Webhooks &
events (E2, NOT RUN) are primary **RC4-02** (dependencies RC4-00/01). This pass did
not re-scope them and does not move them; §"Dependency replay" below records what
operations relies on and what remains unproven for their owner.

## What was built and proven

### #76 Guided installation / #77 One-click-style provisioning

The audit found the install machinery largely sound (single-claim conditional UPDATE,
resume without secret regeneration or a second owner, expired/reused token rejection,
cancel-passkey resume — all pre-existing and test-covered). Two reproducible gaps
were fixed:

- **HTTPS diagnosis was dead code.** `diagnoseHttps` (all findings blocking and
  actionable) had zero production callers and task-readiness never emitted a
  `setup.https` check. Now `buildHttpsTaskCheck` runs the diagnosis with the
  installation's expected public addresses (`EXPECTED_PUBLIC_ADDRESSES`, documented
  in `.env.example` and `docs/PRODUCTION_DEPLOYMENT.md`) and the setup readiness
  route evaluates it live via `evaluateSetupTasksWithHttps`. Unconfigured →
  an honest `not-run` with the reason named, never a pass. (10 new unit tests.)
- **The installer's claim link could not exist.** The bootstrap claim token was
  minted only on the first `/setup` page visit, so `install.sh`'s completion output
  — the documented primary handoff — printed a link that was never real on a fresh
  install. `ensureBootstrap` now returns the claim URL only on the call whose INSERT
  actually minted the token (raw token remains unrecoverable afterwards; no
  rotation, no second owner, state machine unchanged), a new `installation:mint`
  Payload bin script exposes that seam, and `install.sh` runs it in the web
  container and prints the validated link, degrading to the previous log-grep and
  then to honest retrieval instructions. (4 new unit tests, incl. the lost-race and
  already-complete cases.)

**#77 live leg NOT VERIFIED** — blocker: this rig has a Docker client but **no
daemon and no Compose v2 plugin** (`docker compose` is not a recognized command),
and the owner's VPS purchase is HELD. The one-command live bring-up (TLS, health,
restart persistence, failure/rerun on a real host) remains the RC3 residual;
PROVIDER-ACCEPTANCE row 23 already records it as BLOCKED on a Docker-capable rig.

### #79 Backup & restore / #82 Updates & version management

- **The operational backup job now exists** (the gap RC4-02 left open). A new
  `operations-backup` background task (migration `20261206_100000_rc413_operations_backup`
  registers the slug in both `payload_jobs` enums, following RC4-12's pattern) runs
  the product's own backup flow host-natively (the CLI's exact dump excludes and
  manifest/verification code, reused — not forked) under a new non-blocking
  advisory-lock helper (`tryWithExecutionLock`): **single-flight per instance** — a
  second run while one holds the lock is refused, never queued behind it.
  Owner authorization: `POST/GET /api/operations/backup-run` is owner-gated
  (`isOperator`), coalesces onto an in-flight job honestly (`coalesced: true`), and
  reports the real job state from the jobs store. The Guided Operations panel gained
  a fully wired "Run backup now" action with live polling. Consistency is recorded
  honestly as a new manifest mode `online-snapshot`: no writers are stopped, so it
  never claims a maintenance window; the CLI remains the maintenance-window path.
  **Destructive restore stays an isolated operator action** — no in-product restore
  execution was added.
- **Upgrade verification parity (#82).** The upgrade path previously verified only
  the supplied backup's checksum; restore runs format readers. `operational-upgrade`
  now runs checksums **plus** format readers (`pg_restore -l`, `tar -tzf`, the same
  transport as restore) on an existing backup **before** writers are paused or
  stopped, in preflight and the real run; failure aborts before quiesce. A
  source-order characterization test pins the ordering. The restore-instead-of-
  image-rollback rule (migration-ledger boundary) was already implemented in
  `lifecycle.ts` and is unchanged.
- **RPO/RTO measured, not asserted.** A measured host-native restore rehearsal ran
  live on this candidate (receipt: `restore-rehearsal-receipt.json` in this folder):
  write boundary at T0, backup via the in-product flow, a post-backup write, restore
  into an empty database + empty media directory, and a real restored app answering
  `/health/ready`. **Measured RPO 644 ms** (boundary → first unrecovered write) and
  **measured RTO 3,760 ms** (restore start → verified-ready). These are measurements
  of one rehearsal on this rig, not adopted targets — RPO/RTO custody objectives
  remain an open owner choice (see Residual decisions).
- **#79 re-proof on the candidate:** the RC4-02 proof script
  (`scripts/rc402-backup-restore-proof.sh`, env pointed at this pass's acceptance
  databases) ran end to end — seeded source → backup set → source wiped → restored
  from the backup set alone → sentinel verification: **PASS**.
- **Docs:** `docs/OPERATIONAL_BACKUP.md` gains the secret-rebind checklist (which
  secrets are recreated fresh, which the operator must rebind, five post-rebind
  verification steps) and the explicit warning that `live_destination_credentials`
  data does **not** return from a backup and destinations must be re-entered.

### #80 Export & portability / #81 Import & migration

The encrypted v1 format, CLI round-trip, collision _preflight_, and the WordPress
WXR pipeline were already real (Sol's brief proposed a WXR adapter that predates it).
Fixed, with no collision-behavior change anywhere:

- **Dry-run checkpoint poisoning (correctness).** A dry run marked records completed
  and the CLI persisted that checkpoint; an `--apply` resume from it would have
  skipped records never written. Dry runs no longer mark completions and no longer
  persist a resumable checkpoint; the dry-run report is intact. Regression test:
  dry-run → apply-with-that-checkpoint writes everything.
- **Plaintext HTTP export.** `GET/POST /api/migration/export` returned the full
  plaintext manifest (base64 media bytes, member records incl. email); encryption
  existed only on the CLI path. The route is now **summary-only** (counts,
  checksums, format, transfer notes, CLI pointer) — producing the encrypted archive
  over HTTP would have meant transmitting the key per request for no benefit.
  Staff-role + per-site grant checks unchanged.
- **Secret-guard bypass.** The portable-material guard matched snake_case key names
  only; `apiKey`, `clientSecret`, `sessionToken`, `credentials`, `privateKey` walked
  through. Keys are now normalized (camelCase split) before matching, with
  false-positive checks against real content fields (`brandTokens`, `tokenHash`,
  `maxInputTokens` still export).
- **Media bytes verified on import.** The CLI stored decoded media without hashing;
  it now verifies SHA-256 against the entry's `originalChecksum` (or the record
  checksum) **before** storing, and fails the record loudly on mismatch or when no
  usable checksum exists.
- **Legacy checklist honesty.** `dryRunPreflight` hard-coded
  `mediaChecksumsVerified`/`idempotencyVerified`/`themeSafeNoArbitraryExec` to true.
  Theme safety and unsupported-quarantine are now _measured_ from the run's
  conversion/quarantine records; dry-run media/idempotency report `false`
  (not verified — nothing was acquired or written), and execute no longer claims
  idempotency it did not measure.
- **Docs + registry honesty.** `docs/IMPORT_EXPORT.md` rewritten: import assigns
  **new** document IDs with reference remapping (the old "stable document IDs"
  claim was false); the only executable content imports are the Renegade portable
  format, WordPress WXR, and podcast-RSS (podcast modules); the registry's eight
  parser-less adapters were relabeled `implemented-contract` → `contract-only` in
  code (no consumer reads the status; covered by a unit test); shipped collision
  behaviors are documented per path and the collision **default is stated as an
  open owner decision** (below).
- **Left for the lead/owner, named:** the RC1-era journey harnesses under
  `tests/rc1-03d/` and `tests/rc1-r03d/` still consume the export route's old
  `.manifest` shape; they are not part of the CI gauntlet and now need re-plumbing
  to the CLI/encrypted-archive flow. `verifyLegacyMigration`'s
  `themeSafeNoArbitraryExec` remains true-by-construction at the verify stage
  (which recomputes the checklist after real conversion) — flagged, not changed.

### #78 Managed hosting capabilities (HALFWAY, per the filed plan)

Greenfield at E0: no provisioning interface, adapter, policy configuration, or
runbook existed. Built, consuming the RC4-12 conformance kit (no second provider
system):

- **Capability keys:** `hosting.instance.provision` and `hosting.instance.lifecycle`
  added to the closed `CAPABILITY_KEYS` union, plus the `Hosting` connection group
  (the only exhaustive consumer, `ConnectionsCenter`, updated in the same change;
  no test/fixture enumerates the key list).
- **Three policies as configuration** (`src/modules/hosting/policies.ts`): Lite
  (free shared) / Unmanaged (quiet rung) / Managed on one plane — operator-manages
  vs customer-manages, root posture (`not-applicable` / `available` /
  `available-not-needed`), support-boundary reference. Pure typed configuration:
  no Payload collection, no migration, no per-tier code paths.
- **One standard instance + golden image** (`standard-instance.ts`): `standard-v1`
  (2 vCPU / 4 GB / 80 GB SSD) and `renegade-golden-v1` (includes/excludes/first-boot)
  as typed configuration.
- **Provider contract + local-sink adapter** (`provider-contract.ts`,
  `local-sink-adapter.ts`): a `ProviderContract` (contractVersion 1, minimum scopes
  `hosting:provision`/`hosting:lifecycle`, `revokeRemote: true`) whose config schema
  carries supplier selection as configuration — **NODED primary; UpCloud the
  automatic fallback** on the three settled triggers (reseller application
  declined, post-application prices fail, trial deploy fails). The local-sink
  adapter genuinely probes its connection, renders the standard instance
  (compose/env/policy/manifest) into a local directory, returns typed
  `ProviderReceipt`s, and its `revoke()` deletes exactly the instances that
  connection provisioned. It **passes `runProviderConformance` in full** — all
  seven checks including execute-receipt and revoke-invocation (unit-tested).
  Both live suppliers are recorded `adapterImplemented: false`;
  `hostingSupplierConnectionStatus()` reports `disabled`/`unverified` — never a
  faked pass.
- **Concierge runbook** (`docs/HOSTING_OPERATIONS.md`): own sites first → pilot
  cohort of ten → learn → automate (Lite after launch); supplier-branded
  signup/billing as the external owner-only step; fallback triggers; root posture;
  the support boundary published as a floor, not a wall, with crossings counted;
  per-customer isolation checklist; failed-provision cleanup rule (reconcile
  first, clean only known run-owned resources).
- **Live leg NOT VERIFIED** — blocker: the reseller application, purchase, and any
  live provisioning are owner-only and HELD (see Residual decisions). A
  PROVIDER-ACCEPTANCE row for the NODED leg was added as BLOCKED.
- `docs/legal/MANAGED_HOSTING_LICENSE.md` was **not** touched (licensing is closed).
  Recorded tension: the license note describes the operated machinery as not part
  of the public repository; this pass's in-tree deliverable is the provider
  _interface, policy configuration, and local proof adapter_ (the same seam every
  other provider uses), while the operated service machinery itself remains
  out-of-tree as the note describes.

### #85 System health & diagnostics

- `/health/ready` silently skipped its migration/schema checks when
  `payload.db.pool` was absent and could return 200 having verified only the site
  query. It now returns 503 `not_ready` with `migrations: 'unavailable'` /
  `schema: 'unavailable'` in that case.
- The migration check compared **counts** — a substituted migration set of equal
  count passed. It now compares the **set of applied migration names** against the
  expected list and logs the missing names. (Readiness-probe unit tests extended
  4 → 6, incl. the same-count/different-names case.)
- The restored-app leg of the measured rehearsal exercised this route for real:
  503 while the restore database was empty, 200 once the schema landed.

### #86 Unified admin Command Center

- `TaskReadinessPanel` rendered `nextAction.label` as plain text and dropped
  `nextAction.target` — there was no actual handoff from a blocked task to the
  surface that fixes it. It now renders as a link to the target (plain-text
  fallback when no target exists).
- The operations page was reachable by owner|administrator|staff while its APIs
  are owner-only, so non-owners saw raw 403 error text. The page now reads the
  current user server-side and gates on the APIs' own `isOperator` predicate:
  non-owners get a clear "Owner access required" state. The API role set was
  **not** widened.
- No synthetic states were introduced; both panels continue to read the shared
  live services.

### Dependency replay — #83 / #84 (record only; RC4-02's rows, not moved)

- **#83:** the operations-jobs integration suite passed in this run as part of the
  full integration gate (persistence, bounded retry, cross-process scheduling).
  Still unproven on the candidate, per the audit: leases under contention,
  duplicate execution under concurrency, mid-job kill recovery, dead-letter
  behavior. The new `operations-backup` task adds one more real consumer of the
  engine (with its own single-flight lock above the engine). Closure belongs to
  RC4-02's row.
- **#84:** the webhook failure-recovery integration suite passed in the full gate
  (idempotent enqueue, bounded retry/backoff, failure counting, dead-letter +
  auto-disable, operator redelivery over real loopback HTTP). Signing and the
  ±300 s replay window remain unit-proven only; subscription secret rotation does
  not exist. The outbox is persist-then-dispatch (`execution-events` +
  `execution-outbox-handle`), not a single-transaction enclosure — recorded as
  RC4-02's design, not re-litigated here.

## Where the filed plan overruled the draft brief in practice

- **B7's flat "no self-serve signup/billing"** was corrected per the plan: signup/
  billing is the **supplier's branded tooling**, configured/wired as an external
  step in the runbook — neither prohibited nor rebuilt as a homegrown portal.
- **Sequencing:** the brief gated the pilot behind full B1–B6 acceptance; the plan
  is launch-first. The runbook therefore stages concierge onboarding own-sites-first
  independent of the remaining NOT VERIFIED legs, and Lite comes after launch.
- **UpCloud fallback**, absent from the brief, is encoded in the provider
  contract's supplier-selection configuration with its three triggers.
- The brief's proposed private `providers/noded/` adapter path was **not** built:
  no supplier account exists, and the plan's buy-don't-build rule makes the
  conformance-kit seam (interface + local proof adapter) the in-tree deliverable.

## Gauntlet (CI order, serial, final tree — lead-verified)

| Stage                                       | Result                                                                                                                                                                                         |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh migrations                            | PASS (incl. `20261206_100000_rc413_operations_backup`)                                                                                                                                         |
| Fixture seed                                | PASS                                                                                                                                                                                           |
| Upgrade migration rehearsal                 | PASS — rc4-01 state → current, zero data loss                                                                                                                                                  |
| format:check (repo-wide, pinned Prettier)   | PASS                                                                                                                                                                                           |
| lint                                        | PASS                                                                                                                                                                                           |
| typecheck                                   | PASS (lead re-run on the final tree)                                                                                                                                                           |
| Unit                                        | **PASS — 408 files, 3,487 tests, 0 failures**                                                                                                                                                  |
| Integration                                 | **PASS — 161 files passed / 5 skipped; 943 tests passed / 15 skipped, 0 failures** (skips include the rc402 suite, which self-skips outside its scratch DB and was re-proven separately below) |
| Production build                            | **OOM-killed locally** at "Creating an optimized production build" on this ~6 GB VM — the known ceiling (RC4-07→12 identical). **CI arbitrates build, smoke, and the browser gate.**           |
| #79 re-proof (rc402 script, this candidate) | PASS — `RC402_BACKUP_RESTORE_PROOF: PASS`                                                                                                                                                      |
| Measured restore rehearsal                  | PASS — RPO 644 ms, RTO 3,760 ms (receipt in this folder)                                                                                                                                       |
| Ledger check                                | PASS (`npm run check:rc4-ledger`)                                                                                                                                                              |

One rig note: this run began after a VM replacement — PostgreSQL was down with the
`renegade` role and all databases wiped; the role was recreated from the env files
(both verified in agreement) before any suite ran.

## NOT VERIFIED / blocked (blockers named)

- **#77 live Compose bring-up** — no Docker daemon/Compose plugin on this rig; the
  owner's held VPS purchase is the other route. (PROVIDER-ACCEPTANCE row 23.)
- **#78 live supplier leg** — NODED reseller application unsubmitted, purchase
  HELD; no live provisioning, no real customer receipts. UpCloud fallback
  likewise unexercised (its triggers have not occurred).
- **#79 off-host restore from a real remote destination** — the destination kind
  remains an operator-attested label; the measured rehearsal and re-proof used
  local-disk destinations on this rig.
- **#82 real predecessor _artifact_ upgrade** — the upgrade rehearsal proves
  state-carry across migration states; a shipped predecessor release artifact
  upgraded on a live host is the same Docker/host blocker class as #77.
- **Build / smoke / browser gate** — CI arbitrates (local build OOM, above).

## Residual owner decisions (named, not made here)

1. **Three separate authorizations, not one:** (a) release of the held
   year-of-hosting purchase (which also unblocks the #77 live leg), (b) personal
   submission of the prepared NODED reseller application packet, (c) a specific
   pilot spend/target for the first live provision. None implies the others.
2. **Import-collision default (owner call #3)** — still UNDECIDED. Shipped
   behavior, presented for the ruling: portable identity (same ID, different
   content) = silent update; portable slug/unique-key collision = per-row failure
   named by preflight (dependents fail with it); legacy site slug = auto-suffix;
   legacy content = reuse (or reject with `rejectDuplicates`). The six choice
   points from RC4-02 §1 stand.
3. **RPO/RTO custody** — who holds restore keys and which off-host destination is
   authoritative; numeric targets to be adopted (or not) now that a measured
   rehearsal exists (644 ms / 3,760 ms on this rig). Sol's draft numeric budgets
   remain **not adopted gates**.
4. **Standard VPS specs + wholesale cost** — the in-tree `standard-v1`
   configuration (2 vCPU / 4 GB / 80 GB) is a product-side proposal; wholesale
   cost is unknowable until the reseller application returns pricing.
5. **Initial hosting price/margin** and the **signup/provisioning checklist** as
   an operational document — the runbook carries the procedure; the commercial
   numbers are the owner's.
6. **Mail** — untouched throughout, per standing orders: no MX/domain changes,
   live sending HELD (PROVIDER-ACCEPTANCE row 16); the owner's
   `renegadeparty.org` mail never risked by this pass.
