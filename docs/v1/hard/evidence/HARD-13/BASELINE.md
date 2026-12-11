# HARD-13 — Baseline

Base: fresh GitHub main `98ce6e7419d1e1c1d33d3986d4b95044d81293d6`
(merges of #266/#267/#268). Branch: `v1-hard-13-supply-chain-release`.
HARD-12 is parked locally and is NOT in this base; the privileged-call
baseline on this base is 608 entries (HARD-12's 613 exists only on its
parked branch — the two will need the usual union check when both are
merged: 608 + HARD-12's 5 + this pass's 2, assuming disjoint files,
which they are).

## What already existed (verified, not rebuilt)

- **SBOM (RC4-03):** `scripts/generate-sbom.mjs` — deterministic
  CycloneDX 1.5 from `package-lock.json`, byte-identical across runs,
  with an invariant unit test (`tests/unit/rc403-sbom.test.ts`).
  Gap found: components carried no license data (→ HC-129).
- **Artifact provenance (RC4-03):** `scripts/build.mjs` refuses to
  build without a source SHA (or explicit `BUILD_SHA` matching HEAD),
  writes `build-provenance.json` {sourceSha, clean, lockfileSha256,
  sbomSha256} and `artifact-manifest.json` (per-file SHA-256 + tree
  hash) into the standalone, and prunes `docs/`, `tests/`,
  `fixtures/` from the shipped tree. Runtime reads provenance via
  `src/modules/core/build-provenance.ts`; the upgrade path verifies
  root vs standalone source SHA (`operational-compose.ts`, HARD-10).
- **Release verification:** `npm run verify:release` (clean-clone)
  runs fresh migrations → seed → upgrade migrations → format → lint
  → typecheck → unit → integration → build → smoke → browser gate,
  plus the informational, never-gating `report:audit`.
- **Image identity (HARD-10):** Compose upgrades persist and verify
  `RENEGADE_IMAGE_TAG` / `APP_VERSION` / `BUILD_SHA` against the
  target image's baked provenance.
- **Audit stores:** `identity-audit-events` collection
  (`src/collections/Identity.ts`; its `details` field can carry
  private profile history, field-guarded to the global owner on API
  reads) and the raw `admin_auth_audit_events` table (migration
  `20260830_130000`). The HC-112 retention sweep that prunes them is
  HARD-12's and is not on this base.
- **Backup/restore:** HARD-09's shipped machinery plus the standing
  restore-into-scratch proof, `scripts/hard09-dr-proof.sh`.

## Gaps this pass closes

| Gap                                                                                                                    | Control                                          |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Advisory state of the locked dependency set unreviewed this cycle; `npm audit` egress-blocked in the build environment | HC-118 (OSV sweep + triage), HC-120 (exceptions) |
| Two reachable advisories fixable within declared ranges                                                                | HC-119                                           |
| `ci.yml` ran with default (unrestricted) token permissions                                                             | HC-121                                           |
| All GitHub Actions referenced by movable major tags                                                                    | HC-122                                           |
| Branch protection existed only as convention + an unproposed register item (A09)                                       | HC-123 (proposal; enactment stays owner's)       |
| Migration registry (files ↔ index) unpinned — a lost or orphan migration would ship silently                          | HC-125                                           |
| No shipped way to keep audit rows a retention sweep is about to delete (HARD-12 filing)                                | HC-127                                           |
| Restore-into-scratch proof not re-run since HARD-09 (HARD-12 filing)                                                   | HC-128                                           |
| SBOM components carried no license data (AGPL/notices surface)                                                         | HC-129                                           |
| SBOM ↔ lockfile ↔ provenance binding not re-proven on a current tree                                                 | HC-124                                           |
