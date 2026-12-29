# CSI-05G — Cutover (delta sync + per-run publish + the way back)

**Program:** CSI — Community Sovereignty & Universal Distribution; CSI-05 Migration & Portability Engine
**Pass:** CSI-05G — cutover (Harbor's ruling, Dec 25, 2026)
**Built:** Dec 28, 2026, on fresh GitHub main `efdc71aa` (PR #426 CSI-05F merge), branch `csi-05g-cutover`, one local commit. LOCAL ONLY — not pushed, no PR.
**Authorization:** Matthew, Dec 28, 2026, in his own words: "Proceed for both — finish the repair prep and build 05G."
**Governing brief:** `csi-05g-cutover-build-brief-2026-12-25.md` (610 lines, read in full before building).

---

## What was built

### Half A (in-engine, brief §2)

1. **Delta plan report.** `buildDryRunReport` (normalize.ts) now classifies every plan
   against the ledger probe into the four cases — **new / changed / unchanged /
   missing-from-source** — and the dry-run report carries them as `report.delta`
   (totals, per-type breakdown, and the missing records listed by record type with
   their external IDs). Missing-from-source is the set difference between
   `listLinks(site, sourceInstance)` records (the probe now carries
   `existingLinkRecords`) and the plan's envelope keys. **Report only:** no writer,
   no deletion, no staging change follows from it — proven in A1 below.
   The report also carries `report.charter` (see A6).
2. **Delta labeling in the Migration Center.** A plan on a project with a prior
   completed run (or existing ledger rows) is labeled a **delta sync**
   (`delta.isDelta`, settled in `buildMigrationPlan` from the project's run history);
   the plan view in `MigrationCenter.tsx` shows the "Delta sync" label and the
   four-case counts (with the missing-from-source list) before approval, and the
   publish button now names the run it publishes ("Approve publish for run
   `<id-prefix>` (this run only)"). UI copy + report plumbing only — **no new
   routes, no new job task slug, no new collections.** The single existing per-run
   publish route remains the only publish path.
3. **Cutover checklist surface.** New data module
   `src/modules/portability/migration/cutover.ts` holds the §3 cutover checklist
   (12 tasks, kind `cutover`) and the §4 reversal procedure (8 tasks, kind
   `cutover-reversal`) as `MigrationManualTask` data. `buildMigrationPlan` persists
   all 20 for a **delta** plan via the existing `migration_manual_tasks` mechanism
   (`ledger.createManualTasks`, 05B's rows-with-status, listed per plan); the
   Migration Center project view renders them in a dedicated "Cutover checklist &
   reversal procedure" section. First-import plans carry no cutover tasks. The
   checklist includes, in substance verbatim:
   - **The mail guardrail** — MX / SPF / DKIM / DMARC never touched, on any domain;
     renegadeparty.org named; only the web-host records (A / AAAA / www CNAME) may
     change; the step-0 zone snapshot is checked line by line and the edit set
     confirmed to contain zero mail records.
   - **The §6 cannot-be-undone list** — all five items (post-go-live activity does
     not flow back; sent invitations/emails cannot be unsent; links shared during
     the live window; search re-crawl timing; the final-export gap).
     Marking a task done is an operator attestation, as 05B already frames it.

**Explicitly not built (per brief):** bulk publish (asserted absent, A3), automatic
deletion of missing-from-source records, any change to conflict-policy semantics,
any new durable service/scheduler/identity store, any real DNS change, any real
cutover, any new migration, any baseline-collection field change, any new
`payload_jobs` task slug.

### Half B (procedure artifacts, brief §3/§4/§5/§6)

Delivered as the shipped checklist surface above plus this pass note. The §5
rehearsal itself requires Matthew's own hands (his DNS edits, his phone checks,
his sign-off) and was **not** performed, simulated, or recorded as performed by
this build. No real domain's DNS was touched.

---

## §9 precondition results (checked mechanically at fire time, Dec 28, 2026)

| #   | Check                                                    | Result                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 05B merged (`d2817a84` ancestor of fresh main)           | **PASS** — `git merge-base --is-ancestor d2817a84 refs/gh/main` true on `efdc71aa`.                                                                                                                                                                                                                                                                                                                |
| 2   | 05C Discourse: pass file on main + key in both registers | **PASS** — `CSI-05C-DISCOURSE-ADAPTER.md` on main; adapter key `discourse` in `MIGRATION_ADAPTERS`; framework key `discourse-export` is `implemented-contract` in `IMPORT_ADAPTERS`.                                                                                                                                                                                                               |
| 3   | 05D phpBB                                                | **PASS** — pass file on main; key `phpbb` / framework `phpbb-export` `implemented-contract`.                                                                                                                                                                                                                                                                                                       |
| 4   | 05E bbPress                                              | **PASS** — pass file on main; key `bbpress` / framework `bbpress-export` `implemented-contract`.                                                                                                                                                                                                                                                                                                   |
| 5   | 05F Ghost                                                | **PASS** — pass file on main (PR #426); key `ghost` / framework `ghost-export` `implemented-contract`.                                                                                                                                                                                                                                                                                             |
| 6   | 05H invitations real                                     | **PASS — shape: merged on main.** `CSI-05H-INVITATION-SENDING.md` is on main and migration `20261225_140000_csi05h_invitations` is in the chain (not the parked-branch shape).                                                                                                                                                                                                                     |
| 7   | Main green and current                                   | **PARTIAL** — fresh fetch done this sitting; base is the expected `efdc71aa`. Main is **not** green: it carries exactly one known stale unit expectation (05D adapter list missing `ghost`, repair in a separate lane — see gauntlet). No in-flight lane was mid-merge on the migrations index at branch time.                                                                                     |
| 8   | Migration chain tail                                     | **RECORDED** — tail is `20261226_180000_location_google_embed`. CSI entries in order: `20261214_120000_csi05a_migration_foundation`, `20261214_130000_csi05a_jobs_task_slug`, `20261225_130000_csi05b_adapter_registry`, `20261225_140000_csi05h_invitations` (05C–05F shipped no migrations — adapter code only). Fresh-chain + upgrade verification pass on this base (gauntlet stages 1 and 3). |
| 9   | Registry state                                           | **PASS** — `MIGRATION_ADAPTERS` contains exactly `json-csv`, `facebook-groups`, `bbpress`, `discourse`, `phpbb`, `ghost`; each adapter's framework key is `implemented-contract` in `IMPORT_ADAPTERS`.                                                                                                                                                                                             |
| 10  | A first-cutover candidate is named                       | **UNCHECKED** — no first real community + domain is named in the record. Per the coordinator's instruction this build delivers machinery + procedure only; item 10 remains the open gate for the go-live sitting. No candidate was invented, no real cutover performed, no real DNS touched.                                                                                                       |
| 11  | Server/staging ready                                     | **NOT READY as found** — the Dallas server exists (bought Dec 23, 2026) but Harbor's SSH walk-in was refused Dec 25 and no isolated staging install is designated in the record; backup + isolated-restore proof on a rehearsal stage has not been demonstrated. The rehearsal gate below stays pending; the build did not wait on it.                                                             |

---

## Acceptance evidence (brief §7)

New tests: `tests/unit/csi05g-cutover.test.ts` (9 tests) and
`tests/integration/csi05g-cutover.integration.test.ts` (5 tests), in the family's
existing fixture style (generic CSV fixtures, real Payload/PostgreSQL).

- **A1 (delta counts reconcile; missing untouched)** — unit: four cases classify
  exactly and reconcile both ways (new+changed+unchanged = source totals;
  unchanged+changed+missing = ledger totals). Integration: delta plan over a
  migrated project reports new 2 / changed 2 / unchanged 1 / missing 1
  (`post p2`), reconciling to 5 source envelopes and 4 ledger rows; the
  missing-from-source content record is **byte-identical** (full document JSON)
  before and after the delta run.
- **A2 (delta correctness)** — integration: the delta run creates exactly the 2
  reported new records (canonical contacts +1, content +1), applies the changed
  member per the `update` policy (updated 1), skips the unchanged (skipped 1),
  and the locally edited post **conflicts** (conflicts 1) — its local title is
  intact after the run; the local-edit guard is unweakened.
- **A3 (per-run publish, no bulk)** — integration: publishing the delta run flips
  its own new post to published; a later completed run's post stays draft; the
  first run's published post is untouched. Unit: route inventory asserts exactly
  one publish route (`runs/[runId]/publish/route.ts`) and exactly one
  `publishMigrationRun` service function, with no bulk-publish symbol anywhere in
  the service.
- **A4 (publish retry converges)** — integration: `payload.update` fault-injected
  to throw mid-publish; the run stays unpublished (`publishedAt` null); re-invoking
  publish completes it, the record is in its planned end state, and the canonical
  content count does not move (no duplicates).
- **A5 (failure mid-import)** — integration: a 6-record delta run driven at batch
  size 2 checkpoints at exactly 2 completed after one batch; resuming completes
  exactly the remaining 4 (created total 6, canonical count moves by exactly the
  remainder).
- **A6 (charter mapping)** — the final migration report (`dryRunReport.charter`)
  carries scope, format version (1), unresolved count (invalid + duplicates), the
  four delta cases (in `dryRunReport.delta`), privacy/consent decisions (the
  report's consent counts, referenced by the M23 text), evidence (fingerprint,
  conflicts, rights flags) and the M14/M15/M22/M23 mapping texts — M14 owned-domain
  cutover with no unsafe/cyclic redirects, M15 incremental-preserves-edits +
  missing detection + **deletion disabled and explained**, M22 no duplicate side
  effects on retry with sends named non-reversible, M23 the report contents.
  Asserted in the unit suite and spot-asserted in integration.
- **B2 (checklist content)** — asserted in the unit suite against the shipped
  data: the mail guardrail (MX/SPF/DKIM/DMARC, substance verbatim) and all five
  §6 cannot-be-undone items are present in `CUTOVER_MANUAL_TASKS`; integration
  asserts the same content on the persisted manual-task rows of a delta plan
  (20 tasks, kinds `cutover` + `cutover-reversal`).
- **B1 (rehearsal record)** — **NOT satisfied, by design of the gate:** no
  rehearsal has been performed (see rehearsal gate below). This build delivers
  machinery + checklist + procedure only, as the brief's B1 allows ("the build
  pass does not perform a real cutover").

**Expectation sweep:** the delta-plan cutover tasks change the manual-task counts
asserted by the sibling adapter suites; their second-plan (delta rerun)
expectations were updated in this same delivery —
`csi05b`/`csi05c`/`csi05d` integration: 4 → 24 tasks, 2 → 4 kinds;
`csi05e`/`csi05f`: 6 → 26 tasks, 3 → 5 kinds. All five suites pass with the new
expectations. No other list/count expectation in tests, fixtures, snapshots or
specs enumerates the report shape, the manual-task set, or the Migration Center
surfaces touched here (searched).

---

## Rehearsal gate (brief §5) — state: PENDING Matthew's sitting

**Gate, stated plainly: no real domain's DNS is touched under CSI-05G until the
rehearsal record exists and is signed off by Matthew.**

The six named §5 artifacts, all **PENDING**:

1. The completed step-by-step checklist for §3 and §4, each step initialed
   (Matthew/Harbor) with a timestamp — PENDING.
2. `dig` output captured before the DNS change, after it, and after reversal,
   for every host touched — PENDING.
3. Screenshots: new site live at the rehearsal domain over HTTPS; old
   (placeholder) home live again after reversal — PENDING.
4. Migration Center run IDs and counts for the initial run, the delta run
   (four-case counts shown), and both publishes — PENDING.
5. The reversal log (§4 step 8), including the post-cutover activity list and
   the disposition of the test post/test account, and the measured reversal
   duration — PENDING.
6. Matthew's sign-off line in the record — PENDING.

The checklist machinery shipped in this pass can carry the rehearsal: the §3/§4
tasks persist per delta plan in the Migration Center, and the rehearsal-gate task
itself is one of the persisted `cutover` tasks. The rehearsal needs a throwaway
subdomain Matthew controls and a stage (Dallas server or an isolated staging
install — precondition 11, not ready as found).

---

## Gauntlet (brief §7 B3, CI order, one stage at a time)

Environment: PostgreSQL 16.16 installed and started on this VM for this run
(it was not running at lane start); `renegade` superuser;
`renegade_release_acceptance` / `renegade_upgrade_acceptance` databases;
CI-identical env sourced per stage; bundled ffmpeg from a sibling tree's pinned
`vendor/ffmpeg` via `FFMPEG_PATH`/`FFPROBE_PATH`. `node_modules` is the
`csi-05f-v2-tree` install whose `package.json`/`package-lock.json` are
byte-identical to this base (this lane's own `npm ci` died on the home-directory
disk quota — EDQUOT — before completing; the symlink was verified against the
lockfile, not assumed). Logs under `~/workspace/csi-05g-logs/`.

| Stage                           | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh migrations from empty     | **PASS** (`01-fresh-migrations.log`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Seed                            | **PASS** (`02-seed.log`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Upgrade migrations              | **PASS** (`03-upgrade-migrations.log`) — no sentinel conversion needed; no schema change in this pass.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Format check (repo-wide, as CI) | **PASS** (`04-format-check.log`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Lint                            | **PASS** (`05-lint.log`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Typecheck                       | **PASS** (`06-typecheck2.log`) — first attempt OOM-killed at Node's default 2 GB heap on this 8 GB box (no TS errors emitted); passed with `NODE_OPTIONS=--max-old-space-size=6144`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Regression ratchets             | **PASS** (`07-regression.log`) — no new baseline entries; presentation-bundles ratchet SKIP (no local build tree; CI-gated, as designed).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Unit suite (full, `tests/unit`) | **5557 passed, 1 failed** of 5558 (`08-unit.log`) — the one failure is the **known pre-existing red**: `tests/unit/csi05d-phpbb-adapter.test.ts` adapter list missing `ghost`, present on unmodified main `efdc71aa`, owned by a separate repair lane, **not** fixed here per instructions. New 05G unit file solo: 9/9 PASS (`08b-unit-05g.log`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Integration suite (full)        | **1349 passed, 1 failed, 49 skipped** of 1399; 255/266 files passed, 8 skipped (`09-integration.log`). The 3 failing files were re-proven as environment artifacts, not code: on a fresh CI-shaped database (fresh migrations + seed, `UPGRADE_MIGRATION_DATABASE_URL` unset for integration exactly as `verify-release.ts` runs it) all 3 pass 18/18 (`09d-integration-fresh3.log`) — `rc322`/`rc415` failed on a leftover seeded site colliding on the `localhost` canonical origin in the long-lived shared DB, and `upgrade-migration` failed only because the upgrade URL was set during integration (CI deletes it; its child then exceeded its 60 s timeout under load — the standalone upgrade stage above passes). CSI-05 family on the fresh DB: 05A+05B+05G 13/13 PASS (`09e-integration-fresh-family.log`); in the full run the whole CSI-05 family (05A–05H + 05G) passed. |
| Production build                | **NOT RUN** — proven to OOM on this VM (Dec 27); CI-only per the brief.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Boot smoke / browser journeys   | **NOT RUN** — they sit downstream of the production build in `verify-release.ts`, which cannot run locally for the same reason; CI-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

**Migration: none.** No new migration, no baseline-collection field changes, no
new collections, no new job task slug — manual tasks reuse
`migration_manual_tasks`.

---

## Honest gaps that remain (brief §8, unchanged by this pass)

- **Deletions are reported, never performed.** Missing-from-source records list
  forever until a human decides — the charter's chosen posture, still a real
  operational gap.
- **Publish is not transactional and has no per-record checkpoint.** A4 proves
  retry converges; a crashed publish can still leave the site briefly
  half-published.
- **Nothing about a real domain's behavior is proven.** Registrar/DNS quirks,
  propagation, TLS issuance on the production host, old-platform redirect
  support — all await the rehearsal and the first real cutover (preconditions
  10 and 11 are the open gates).
- **Media** still arrives via the generic path/manifests (05B bundle limit);
  **Instagram archives** remain researched-not-built; the **gap window** between
  the final delta export and DNS propagation is shrunk, not eliminated.
- **Cosmo's 05G prep notes** were never found (brief §8); this build followed the
  brief as filed.
