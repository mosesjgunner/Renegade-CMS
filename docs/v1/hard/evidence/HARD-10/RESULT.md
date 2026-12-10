# HARD-10 — Result

Lane: V1-HARD-01 §HARD-10 — Installation, upgrades, rollback and
recovery. Branch `v1-hard-10-install-upgrade-rollback`, base
`97b328e`. One local commit, parked unpushed (pushes are the owner's).

## Verdict

The install/upgrade/rollback machinery was substantially sound at the
base — mandatory restore-grade-verified backup before any upgrade,
an exact-ledger rollback gate, transactional migrations with a
bounded lock wait. What was missing was _binding_: nothing tied the
image that ended up running to the image the operator named, nothing
checked that a supplied backup described the installation as it
stands, nothing recorded the result where the next command would read
it, and no two operational commands were kept from interleaving. All
eleven defects from the lane's verified audit (F-01..F-11) are fixed
in-lane, and all seventeen documentation findings are remediated,
including the missing recovery decision tree. Controls HC-70..HC-94:
**VERIFIED** per control-matrix.csv, with the rig limits named —
the Compose transport is simulation-tested, not executed (no Docker
daemon); the migration substance is proven for real in disposable
databases.

## Fixes, with proof

- **F-01 (High) — upgrade/rollback results are now persisted.**
  `persistInstalledImage` (`src/scripts/operational-env-file.ts`)
  atomically rewrites `RENEGADE_IMAGE_TAG` / `APP_VERSION` /
  `BUILD_SHA` in the env file (mode preserved, duplicates of those
  keys dropped, everything else verbatim) after readiness passes in
  both verbs. A failure of the write is its own phase (`persisting`)
  whose message prints the exact values to set by hand and warns that
  any other Compose command would otherwise start the previous image
  against the new schema. Proof: `operational-env-file.test.ts` (5
  tests: in-place replace, duplicate drop, append, atomic persist +
  mode).
- **F-02 (High) — target identity is bound, not self-attested.**
  Upgrade validates `--target-version` as SemVer up front, requires
  the pulled image's baked `APP_VERSION` to equal it, and accepts
  `--expected-source-sha` to bind provenance. Rollback defaults its
  target tag/version from the pre-upgrade backup's manifest and
  requires the pulled image's provenance SHA to equal the recorded
  `renegade.buildSha` (`--allow-unrecorded-target` is the explicit
  override, and the only path when the archive records no SHA).
  Proof: `hard10-operational-rollback.test.ts` — a mismatched SHA
  refuses after the pull with nothing stopped; the recorded-SHA path
  completes.
- **F-03 (High) — backup freshness is gated.**
  `assertPreUpgradeBackupFreshness` (lifecycle) compares the verified
  manifest's migration ledger and application version against the
  live installation; upgrade refuses a stale archive unless
  `--allow-stale-backup` is passed. Proof: lifecycle unit tests
  (accept / stale-ledger refuse / wrong-version refuse).
- **F-04 (Medium) — env validation everywhere.**
  `assertOperationalEnv` now runs in upgrade and rollback before any
  other step; status reports it as an `environment` field instead of
  skipping it. The parser moved to a shared `parseEnvFileText`
  (`operational-env-file.ts`) so all verbs parse identically.
- **F-05 (Medium) — profile services accounted for.**
  `email-account-worker` and `media-worker` (shared app image) join
  the upgrade pull set; the success JSON lists
  `optionalServicesNotRestarted` with the exact bring-up command
  (which lands on the new tag thanks to F-01) and `notPulled` for
  `media-heavy` (own image name, may be locally built — never pulled
  blindly).
- **F-06 (Medium) — operational lock.** `operational-lock.ts`: a pid
  lock file beside the env file, taken by backup, restore, upgrade,
  rollback and maintenance for the whole run; a live holder refuses
  the second command by name; a dead holder's lock is taken over; a
  child spawned by the holder (upgrade's backup) inherits via
  `RENEGADE_OPERATIONS_LOCK_PID` and never releases the parent's.
  Proof: `operational-lock.test.ts` (contention, stale takeover,
  inheritance, parse).
- **F-07 (Medium) — rollback failure parity.** Rollback now tracks
  `before-stop` / `stopping` / `starting` / `persisting` phases like
  upgrade; a start failure attempts to stop both services and reports
  stopped/not-stopped plus the ledger instruction. Proof: simulated
  test — readiness failure yields pull/stop/up/stop and the
  phase-named message.
- **F-08 (Medium) — supervision.** `media-heavy` gained the same
  heartbeat healthcheck as every other worker (it set a heartbeat
  file nobody read). The docs now state plainly that Compose does not
  restart unhealthy containers; a shipped watcher is filed to
  HARD-11.
- **F-09 (Low) — lock bound visible.** Upgrade preflight reports
  `migrationLockBounded` (shape-check of an operator `DATABASE_URL`;
  the URL is never printed). `run-migrations.ts` itself is unchanged
  (HARD-08's documented design).
- **F-10 (Low) — honest preflight.** Status is
  `preflight-current-state-ok`, with `notChecked` naming target pull /
  provenance / version and target schema compatibility. Preflight
  also now reports the running app version, PostgreSQL version vs the
  supported pinned major (a mismatch refuses the run, not just the
  report), free disk bytes, and backup freshness.
- **F-11 (Low) — status degrades.** Every status probe is captured
  independently into `probeErrors`; the report prints with null/empty
  fields when Docker or PostgreSQL is down. Proof: live drill on
  this rig (no working Compose plugin) — exit 0, complete JSON,
  `environment.ready: true` from a real scratch env file, three
  probes named in `probeErrors`. The old code threw on the first
  probe and printed nothing.

Behaviour note: upgrade preflight (and the run's freshness gate) now
reads the _running_ web container's `APP_VERSION`. A preflight
against a stopped installation fails with the Docker error instead
of passing a stale backup silently — deliberate: freshness cannot be
verified against a stopped install, and `maintenance:operational
--disable` is the documented remedy.

## Drills (disposable databases, this rig)

- Fresh install: `verify-fresh-migration.ts` against
  `hard10_release_acceptance` — **PASS** ("Fresh migration
  acceptance passed": full ledger applied twice, exact-ledger and
  schema spot-checks).
- Supported upgrade: `verify-upgrade-migration.ts` against
  `hard10_upgrade_acceptance` — **PASS** (exit 0; rehearsal baseline
  and both captured production states — RC3 and RC4-01 — upgraded to
  current with sentinel rows intact, zero data loss; down/up replay
  and no-op rerun legs included).
- Interruption: `tests/installer/uxi13-migration-interruption.mjs` —
  **PASS** (victim SIGKILLed at 2/194 migrations; resume without a
  schema drop produced a fingerprint identical to the uninterrupted
  control: 400 tables, 5,761 columns, journal 194/194).
- Installer: `tests/installer/install-sh.test.sh` — **ALL PASS**
  (13 case groups; stubbed Docker — script-behaviour proof, not a
  deployment proof).
- Status degraded mode: live drill above — **PASS**.

## Documentation (audit findings 1–17)

All remediated. Headlines: supported upgrade sources stated from the
rehearsal baseline (F1); new `docs/operations/recovery-decision-tree.md`
with escalation and fixture-based downtime estimates (F2/F3);
pull/build failure branch (F4); the dual upgrade path resolved —
PRODUCTION_DEPLOYMENT now routes production upgrades to
`upgrade:operational` (F5); rollback doctrine completed (F6);
lock-blocker query + terminate-backend caution + non-lock failure
branch (F7); empty-volume diagnosis and the corrected volume example
(F8); runtime resource-shortage handling (F9); copyable safe
diagnostics set + `docker compose config` secret warning (F10);
runbook and beginner-guide recovery commands corrected to the
production forms (F11); beginner/recovery docs linked from README
and PRODUCTION_DEPLOYMENT (F12); manual-Compose owner-claim finish
(F13); env persistence moved into the upgrade synopsis as an
automatic final step (F14); same-version rerun behaviour stated from
code (F15); proxy symptom table (F16); historical-evidence label,
content-vs-application rollback disambiguation, and the stale NODED
line corrected to the owner's recorded state (F17).

## Gauntlet

| Leg                                                            | Result                                                                                                                                                                              |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| format:check (repo-wide, Prettier 3.6.2)                       | PASS                                                                                                                                                                                |
| lint (`eslint . --max-warnings=0`)                             | PASS                                                                                                                                                                                |
| typecheck (`tsc --noEmit`, 4 GB heap)                          | PASS                                                                                                                                                                                |
| unit (`npm run test`)                                          | PASS with one deliberate ratchet acceptance (below): 466 files / 3,844 tests; the sole failure in two full runs was the RC4-14 privileged-call ratchet flagging the new lock helper |
| ratchets (import-cycles, boundaries, privileged-calls scripts) | PASS — no new cycles, 0 boundary violations                                                                                                                                         |
| targeted integration                                           | NOT RUN — the lane changes no server/API contracts; migration substance is covered by the three drills above (sibling-lane disposition)                                             |
| production build                                               | NOT RUN (rig OOM; CI arbitrates)                                                                                                                                                    |
| browser journeys                                               | NOT RUN (no lane surface)                                                                                                                                                           |

Ratchet acceptance: `operational-lock.ts` reads/writes one
environment marker, which the RC4-14 ratchet inventories as a
privileged call. The baseline gained exactly one entry (+6 lines)
with a file-specific justification — the deliberate-acceptance path
the ratchet itself prescribes, applied surgically so the baseline's
committed encoding is untouched elsewhere. Ratchet re-run: 5/5 PASS.

## NOT RUN

- Production build (OOM ceiling on this ~6 GB rig; CI arbitrates).
- Any real Docker/Compose execution: install, upgrade, rollback,
  backup, restore (no daemon). The operational scripts' Compose
  behaviour is proven by the simulated-Compose unit tests (UX-13
  pattern, extended) and code inspection, and named as such wherever
  a control leans on it.
- Browser journeys (no lane surface).

## Filed forward

- HARD-11: restart-on-unhealthy watcher/supervision beyond Compose
  health (SCOPE.md).
- HARD-15: volume-identity preflight residual (SCOPE.md).
- Owner decision: stepped path or explicit unsupported ruling for
  pre-baseline installations; image signing beyond provenance-SHA
  comparison remains unimplemented and unclaimed.
