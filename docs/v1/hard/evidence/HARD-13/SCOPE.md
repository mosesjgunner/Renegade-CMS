# HARD-13 — Scope

Pass: V1-HARD-13, supply chain, branch protection and release integrity.
Plan source: adopted master plan §HARD-13
(`v1-hardening-master-plan-adopted-2026-12-05.md`), plus the two items
filed forward by HARD-12 (audit-archive export before prune; backup
verification drill). Base: fresh GitHub main `98ce6e7`. Branch:
`v1-hard-13-supply-chain-release`. Control numbering continues at
HC-118 (HARD-12's matrix ends at HC-117).

**Base reality:** HARD-12 is parked locally and NOT on this base. Its
audit-retention task (`operations-audit-retention`, HC-112) does not
exist here; the two audit _stores_ it prunes do (`identity-audit-events`
collection; raw `admin_auth_audit_events` table). Where the filing and
the tree disagree, this pass follows the tree and says so: the archive
export seam is built against the stores with HC-112's window semantics,
and the export-before-prune operating procedure is documented for the
operator once both passes are on main.

## Plan requirements → disposition

1. **Reuse RC4-03 SBOM, clean-clone `verify:release`, dependency lock
   and artifact provenance. Inspect the actual CI workflow,
   permissions, secrets, third-party actions, build environment and
   artifact digest bindings.** → HC-121 (CI least-privilege
   permissions), HC-122 (third-party actions pinned to commit SHAs),
   HC-124 (SBOM ↔ lockfile ↔ provenance binding re-proof on this
   tree), HC-125 (migrations ↔ source consistency). The provenance
   machinery itself (RC4-03) is shipped and verified, not rebuilt.
2. **Verify dependencies/patches against current advisories; triage by
   exploitability and reachability. No indiscriminate automated
   upgrades. Exceptions with mitigation and expiry; AGPL obligations
   and notices preserved.** → HC-118 (full-lockfile advisory sweep +
   triage), HC-119 (within-range remediation of the reachable,
   in-range-fixable findings), HC-120 (exception register for the
   rest), HC-129 (SBOM gains license data from the lockfile, so the
   AGPL/notices surface travels with the artifact's bill of
   materials). `npm audit` is egress-blocked in this environment
   (registry audit endpoint returns 403 policy_denied); the sweep
   source is OSV.dev, and the shipped `report:audit` stage's NOT RUN
   behaviour in such an environment is recorded, not papered over.
3. **Propose a branch ruleset (PR, canonical required checks,
   current-base verification, restricted force push/delete, no routine
   bypass; honest solo-maintainer review model). Owner authorizes the
   production change; branch setting not claimed enacted until
   verified.** → HC-123: the ruleset ships as a documented proposal
   (`docs/operations/branch-protection-ruleset.md`). Enactment is
   owner decision A09 — NOT this pass's build scope. The current
   effective settings could not be read back (the GitHub connector's
   toolset has no branch-protection read), so the proposal records
   them as NOT VERIFIED rather than guessing. The disposable-branch
   enforcement test requires the ruleset to exist; it is filed
   forward to the owner's enactment step.
4. **Verify the release is built from the exact reviewed commit: SBOM
   matches the runtime artifact, migrations match source, image
   digest recorded, artifact smoke and clean-clone checks run. No
   secrets or test-only endpoints in the artifact.** → HC-124/HC-125
   cover the locally provable bindings (SBOM determinism +
   reconciliation, provenance binding by construction and inspection,
   migration index ↔ files). The production build, artifact smoke and
   browser gate are NOT RUN locally (rig OOM) — CI arbitrates, as in
   every prior HARD pass. Image digest binding for the Compose path
   was shipped by HARD-10 (persisted `RENEGADE_IMAGE_TAG` /
   `APP_VERSION` / `BUILD_SHA` verification); this pass re-checks
   that surface by inspection and changes nothing there.

## Filed forward into HARD-13 (from HARD-12 RESULT.md)

- **Audit-archive export before prune** → HC-127: an operator export
  seam (`src/modules/operations/audit-archive.ts` +
  `audit:archive` script) that writes the rows a retention sweep
  would delete — both stores, creation-time cutoff with HC-112's
  window semantics — to a local archive (JSONL + manifest with
  counts, time range and SHA-256 digests; directory 0700 / files
  0600, the HARD-09 archive-permission pattern). Counts are reported;
  row contents are never logged.
- **Backup verification drill (restore-into-scratch)** → HC-128:
  re-run the shipped HARD-09 DR proof (`scripts/hard09-dr-proof.sh`)
  on this tree — backup via the shipped host-native flow, wipe,
  restore into scratch databases only, full-table fidelity verify —
  and record the verdict as this pass's drill evidence.

## NOT in scope

- Enacting branch protection or any owner decision register item
  (A09 branch protection, Neo4j keep/cut, standing-enforcement flip,
  federation labeling). The ruleset is proposed, never claimed live.
- Major-version dependency upgrades (vitest 4, minimatch 11) — they
  are their own passes; this pass records triaged exceptions.
- Push / PR — one parked local commit only.
