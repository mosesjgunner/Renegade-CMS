# HARD-09 — Backup, restore, portability and disaster recovery: RESULT

**Verdict: PASS with two residuals filed forward (F9-3, F9-4).** The
shipped recovery machinery was audited end to end, proven by an actual
off-host-style restore with full-table fidelity and a measured
RPO/RTO rehearsal, exercised against ten failure modes, and hardened
in the two places the audit found real gaps (disk-capacity preflight,
archive permissions). Control matrix: `control-matrix.csv` (HC-56 →
HC-69). Base: `bb9ccab` (fresh GitHub main at lane start). Branch:
`v1-hard-09-backup-restore-dr`. One local commit, parked unpushed.

## 1. What was proven (all on this lane's tree)

- **Off-host restore round trip** (`scripts/hard09-dr-proof.sh`,
  `HARD09_DR_PROOF: PASS`, run twice — before and after the fixes):
  seeded source → backup via the **shipped** host-native flow →
  source wiped (database dropped, media deleted) → restore from the
  archive alone into a separate empty database + empty media
  directory → 9/9 verification tests. The strongest check is a
  **full-table fidelity map over 399 tables** (row counts plus
  order-independent row-content hashes, source-at-backup vs restored):
  every table equal, except `live_destination_credentials`, whose row
  data is excluded from every dump by design. Sentinel checks on top:
  site identity (id, slug, resolved canonical origin, theme id),
  member, published content with hero-media resolution, a sentinel
  **order** (paid, amountMinor 4200), one **queued job** surviving in
  the jobs store, a sentinel media file byte-identical, and the
  **search projection answering for restored content and rebuilding
  identically** after restore. Backup of the fixture install:
  ~0.7–1.7 s, 2,086,474 bytes, 193 migrations.
- **Measured rehearsal** (shipped `operational-restore-rehearsal.ts
--host-native`, restored app answering the real `/health/ready`
  route on a dev server): **measuredRpoMs 2100** (the T0 write
  boundary was the last recovered committed write; the post-backup
  write was correctly absent), **measuredRtoMs 11195** (restore start
  → verified-ready). One rehearsal's measurements, not targets; the
  proposed fixture targets (snapshot ≤ 24 h old, fresh-host restore
  ≤ 60 min) remain **PROPOSED, unratified** (HC-65).
- **Failure exercises** (`src/scripts/hard09-fault-exercises.ts`,
  10/10 PASS, run before and after the fixes): missing component;
  corrupt dump (checksum rejection); corrupt dump with an honestly
  regenerated manifest (checksums pass — the format readers reject
  it, proving verification is not checksums-alone); wrong artifact
  (portability-export shape and format version 999 refused);
  incompatible versions (major-ahead and newer-archive refused,
  older-archive accepted); interrupted backup (incomplete archive
  removed, `failed` status recorded); disk full (640 MB media vs a
  512 MB tmpfs — after the fix, the **capacity preflight refuses
  before any write**: ~679 MB required vs ~507 MB available);
  fixture-restore guards (same-dir and non-empty targets refused,
  empty target verified); restore-env refusals (missing env file,
  placeholder secrets, missing `--isolated --authorize-restore`,
  non-restore Compose file); partial restore (SIGKILLed `pg_restore`
  left 7–10 tables and 0/193 migrations — a non-empty target the
  shipped restore flows refuse; recovery is the documented reset,
  never an in-place retry).

## 2. Fixes shipped

- **F9-1 — disk-capacity preflight** (`backup-job.ts`):
  `assertBackupCapacity` estimates the archive as raw database size +
  raw media bytes (conservative — both components are stored
  compressed) and refuses before the first write when the destination
  filesystem has less free space. The refusal records a `failed`
  backup status like any other failed run. Wired into
  `runHostNativeOperationalBackup` with injectable seams; unit tests
  cover refusal-before-transport and the estimate shape.
- **F9-2 — pinned archive permissions** (`backup-job.ts`,
  `src/scripts/operational-backup.ts`): backup root created `0700`;
  `database.dump`, `media.tar.gz`, `manifest.json` chmod `0600` after
  writing, in both the in-product flow and the Compose CLI script.
  Verified on real archives (proof timing record and the rehearsal's
  backup both show 700/600/600/600) and asserted in the unit suite.
- **Docs** (`docs/OPERATIONAL_BACKUP.md`): the two guards documented,
  plus a **retention** section defining the operator policy framework
  (keep latest verified + one older generation in two locations;
  count only verified archives; delete the oldest only after its
  replacement verifies elsewhere; no product-imposed numeric period,
  no automatic pruning).
- **Privileged-call baseline**: the ratchet gained exactly 7 entries,
  all for the lane's guarded scratch-only proof scripts, with a
  file-specific justification (each script refuses any target whose
  name lacks the `hard09` marker). No existing entry changed.

## 3. Residuals filed forward

- **F9-3 → HARD-15** (HC-68, OPEN): diagnostics report backup status
  and coverage but judge no **staleness** — there is no ratified
  snapshot-age target to judge against (the 24 h figure is proposed
  only). Alerting on an unratified number would invent a product
  promise; this lands with the owner's ratification or HARD-15's
  operational-alerting pass.
- **F9-4 → HARD-15**: the Compose CLI backup script has no capacity
  preflight equivalent (its database size is only reachable inside
  the Compose project); it keeps the safe cleanup-on-failure
  contract. The in-product flow — the path the product itself runs —
  has the preflight.
- **PITR**: not implemented anywhere (no WAL archiving in Compose,
  installer, or docs). Recorded as absent (HC-69); never advertised.
- **Encryption at rest**: the documented supported option remains
  external encryption of the archive directory with separately held
  keys; the product controls (permissions, secret exclusion, manifest
  guard) are what this lane verified.
- **Backup cadence**: deliberately owner-initiated in-product (no
  silent schedule); scheduled backups are the operator's external
  scheduler driving the CLI — dispositioned in SCOPE.md.

## 4. Gauntlet (final tree)

| Leg                                                           | Result                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| format:check (repo-wide, pinned Prettier 3.6.2)               | PASS                                                                                                                                                                                                                                                                                                     |
| lint (`eslint . --max-warnings=0`)                            | PASS                                                                                                                                                                                                                                                                                                     |
| typecheck                                                     | PASS (first attempt OOM'd at the default 2 GB heap under cross-lane contention; re-run alone with a 4 GB heap cap: 0 errors)                                                                                                                                                                             |
| Unit suite (`npm run test`)                                   | 3771/3772 PASS — the one failure was the privileged-call ratchet on the lane's new scripts; baseline updated deliberately (§2) and the ratchet file re-run green (5/5). First full run was also cut by a VM replacement at 287 files with zero failures observed; the counted result is the clean re-run |
| Fresh migrations (`test:migrations:fresh`)                    | PASS (193/193)                                                                                                                                                                                                                                                                                           |
| Upgrade rehearsal (`test:migrations:upgrade`)                 | PASS (rc4-01 origin → current, zero data loss)                                                                                                                                                                                                                                                           |
| Seed                                                          | PASS (the DR proof seeds a freshly migrated install as its first step, twice)                                                                                                                                                                                                                            |
| Targeted integration                                          | PASS — operations-jobs (3), hard07-operations-fairness (1), hard09-restore-verify (9, via the DR proof); rc402 suite skip-guarded by design (needs an `rc402`-named database; its round trip is superseded here by the hard09 proof)                                                                     |
| Privileged-call scanner                                       | PASS (`check:privileged-calls` rc=0)                                                                                                                                                                                                                                                                     |
| Boundary ratchet                                              | PASS (`check:boundaries` rc=0)                                                                                                                                                                                                                                                                           |
| Production build                                              | **NOT RUN** — expected to OOM on this ~6 GB rig (standing lane constraint); CI arbitrates                                                                                                                                                                                                                |
| Compose/Docker legs (CLI backup/restore/rehearsal, lifecycle) | **NOT RUN** — no Docker daemon exists on this rig; the scripts were inspected, mode-pinned (§2), and their shared modules exercised host-natively                                                                                                                                                        |

Environment notes: PostgreSQL was rebuilt twice after VM replacements
(stock defaults, 16.16); the rehearsal's first two attempts failed
only on a dev-server artifact (a symlinked `node_modules` broke
Next's build-manifest generation) — with a real install the restored
app answered 503-not-ready against the empty target and 200-ready
after restore, which is the behavior the receipt records. No runtime
execution-risk guard stopped any part of this lane.

## 5. Decision register

Untouched, as instructed: the plan's owner decisions (including RPO/
RTO ratification) were not enacted. Nothing in this lane publishes
the proposed targets as product promises.
