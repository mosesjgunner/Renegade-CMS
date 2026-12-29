# EXTENSION-PRO A12 — Status: platform v1 release decision

**Ruling: PASS** — granted by the owner on 2026-12-29. Matthew's
words, recorded verbatim in `release.json`:
"Yes — I grant the performance exception, flip A12 to PASS".
The verifier re-run after the flip prints PASS (every check
green, exit 0). The record below preserves the reasoning as it
stood before the grant; the sections describing the HOLD
describe that earlier state. HOST-PRO's gate is open; this
record authorizes local package development only.

---

**Ruling at writing time: HOLD — on exactly one gate, which is
the owner's to open.** The release record (`release.json`) is complete and its
verifier passes every artifact, digest, version and evidence
check. The workbook's rule for a failed acceptance threshold is
that it "needs correction or an explicit documented owner
exception for performance only" — and the one failed threshold
(the <5% unrelated-traffic p95 regression target, NOT MET on
B08's run-1 VM evidence, met on run 2) has neither a correction
re-measurement on CI-class hardware nor the owner's exception
on record. The exception is Matthew's to give, not the
producer's to take. When he grants it, his words are recorded
in `release.json`'s `ownerException.performance`, the status
flips to PASS, and the verifier prints PASS. Nothing else is
outstanding.

- Candidate of record: **rc6** (0.5.6, `9e99db69`, archive
  `ca2141f0…a63`, 240 migrations); rollback target rc5
  (`d24f4067…`, 239). B09's verdict: **PASS**
  (`handoff/B/B09/report.json`, sha256 `bf50008e…`).
- This record authorizes **local package development only**.
  HOST-PRO starts only on PASS.
- Process note: A12 was executed by Cosmo in his main session,
  like rc6 and B09 before it, under Matthew's standing
  confirmations for this program.

## 1. B09 verified against the exact artifacts — PASS

`verify-release.mjs` (this handoff) mechanically re-checks:
all 9 release artifacts exist with matching SHA-256; the B09
report's digest matches and its 30-file index verifies; B09's
verdict is PASS against this exact commit; the rc6 candidate
record agrees with the release record on commit, product
version, archive digest and migration count; the A11-rc6
19-file index verifies; every required evidence ID is present
in the B09 report; the plugin pairs have descriptors on
record. All pass (see §3 for the verifier's own acceptance
test, including the remove-a-receipt → HOLD case).

## 2. Highest-risk restart and rollback cases — re-run

- **A-side, at the release commit** (2026-12-28, A tree at
  `9e99db69`): the A11 release suite, the A09-fix-2 re-drive
  suites, the A09-fix-3 park suites and the A04-fix diagnostics
  suite — **25/25 PASS**.
- **B-side, inside B09 (same day)**: the CMS-stop containment
  cell with its cross-process durability verifier (exit 0), the
  operator-route rollback with delivered data intact (re-drive
  driver), the RG upgrade/rollback-adjacent survival cells, and
  migration interruption at the 240 set with resume and
  identical schema. Receipts in `handoff/B/B09/evidence/`.

## 3. Verifier acceptance — PASS

From a fresh directory: the verifier reports HOLD with exactly
one reason (the owner exception). With a required receipt
removed (B09's `report.json`), it reports HOLD with the
missing receipt and the broken B09 index named. Restored, it
returns to the single-reason HOLD. The verifier's PASS path is
reachable only with the exception recorded — by design.

## 4. Deliverables

- `release.json` — the machine-readable record: status, CMS
  commit and both build digests, protocol major, SDK version +
  digest, schemas, simulator, host startup instructions, the
  9-key grant catalogue, artifact paths + checksums, both
  plugin version pairs, database revisions (240/239), the B09
  report digest, test commands, recovery instructions, open
  issues. No private keys anywhere in the handoff.
- `verify-release.mjs` — the local verifier (§1, §3).
- `getting-started.md` — the third-developer guide (pin,
  install, build, stage, verify; the five findings-era rules).
- `recovery-runbook.md` — the operator runbook (dead-letter
  re-drive, park semantics, discovery refusals, package
  rollback, CMS rollback, backup restore, migration resume).

## 5. Open issues the record carries (verbatim in release.json)

Production build NOT RUN (CI-class step; gates deployment, not
this record's authorization); browser journeys NOT RUN
(API-level equivalents, labelled); the performance regression
target (the §0 gate); the paired-build matrix carried from
B07-completion (rc3) with rc6 deltas re-proven; the
same-operator caveat; and the still-local `agent-a/extension-pro`
branch (the user-approved bundle push via Harbor awaits his
route choice — the record references the commit, not a remote).

## 6. The decision in front of the owner

Grant the documented owner exception for the performance
threshold — accepting B08's VM-labelled evidence (run 1 missed
the <5% target, run 2 complied, variance disclosed) as the
program's performance record pending any CI-class
re-measurement — and A12 flips to PASS on the spot, which also
opens HOST-PRO's gate. Or leave the HOLD standing until a
CI-class correction run re-measures the target. The record is
complete either way; nothing else blocks.
