# ACQ-01A — Baseline and Acquisition Contract

**Program:** ACQ-01 — Audience Acquisition, Social Conversion & Member-Powered Distribution
**Pass:** ACQ-01A (charter §4)
**Date:** 2026-12-15
**Status:** Built and verified locally; ready for the owner's push tap.
**Branch:** `acq-01a-baseline-contract` · **Base:** `main` @ `5f1efb5d9519742b05f4c070b5eb79a77110ef75`
**Deliverable:** `docs/research/audience-acquisition/BASELINE.md` (the audit + gap matrix + §4 field mapping + slice plan) and the contract below.

## What was decided

1. **No new store.** The §4 specification assembles from existing records (campaign ← draft ← variant ← queue/delivery). The `campaigns` collection — a schema shell no service has ever read (RC4-07) — is **adopted** as the campaign home, per charter §2/§4, and extended with only the genuinely missing fields. Its dormant fundraising-flavoured JSON stays untouched (baseline Q5); the real fundraising store (`donation-campaigns`) is not ACQ's and was not touched.
2. **The genuinely missing data was small and precise:** on `campaigns` — a typed `goalKind` (the existing `goal` JSON is a fundraising amount, a different meaning), `destinationType`/`destinationRef`, `locale`, and the opaque `acquisitionKey` (unique per site); on `social-network-variants` — `placement` + `placementEvidenceAt`. Everything else in §4 already had a home (baseline §3, field by field).
3. **Honesty is encoded, not documented:** an unassessed placement is `unsupported` by construction (`effectivePlacement`); goal kinds whose trusted analytics emitter does not exist are mapped to an explicit `null` in `ACQUISITION_GOAL_EVENT_TYPES` — signup, newsletter confirmation and qualified participation are **unmeasured until ACQ-01E/F wires their emitters**, never estimated.
4. **Owner questions are recorded, not routed around** (baseline §6): Q1 attribution lookback (for F), Q2 member-referral shape (blocks only E's referral work; A recommends a distinct nonfinancial token), Q3 pre-existing consent vectors (`doubleOptIn: false` force-activation; automation `add-list` activation), Q4 `/social-studio` disposition (for G), Q5 dormant `campaigns` fields (cleanup).

## What was built

| File                                                                         | Change                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/social/acquisition.ts`                                          | **New.** The contract: charter-verbatim vocabularies, goal→evidence-event mapping, opaque key generation/validation (`acq_` + 20 unambiguous chars, node:crypto), `effectivePlacement`, `AcquisitionSpec`, `validateAcquisitionSpec`. Pure — no imports beyond `node:crypto`.                                                    |
| `src/collections/Social.ts`                                                  | Additions only (+66): the five campaign fields + unique `(site, acquisitionKey)` index; the two variant fields. Options are imported from the contract module — one source of truth.                                                                                                                                             |
| `src/migrations/20261215_150000_acq01a_acquisition_contract.ts`              | **New.** Hand-written additive migration in the CSI-03 shape: guarded creation of three enum types, `ADD COLUMN IF NOT EXISTS` ×7, `CREATE INDEX IF NOT EXISTS` ×2 (one unique). `down` drops exactly what `up` added. No existing enum values touched, no new job task (the CSI-04 enum-migration failure mode does not arise). |
| `src/migrations/index.ts`                                                    | Import + registration appended at the array tail (+6).                                                                                                                                                                                                                                                                           |
| `src/payload-types.ts`                                                       | Regenerated (`generate:types`), +56 lines, additions only.                                                                                                                                                                                                                                                                       |
| `tests/unit/acq01a-acquisition-contract.test.ts`                             | **New.** 12 tests: vocabularies verbatim, key form/entropy/rejection, placement honesty, spec validator.                                                                                                                                                                                                                         |
| `tests/integration/acq01a-acquisition-contract.integration.test.ts`          | **New.** 3 tests on a migrations-built DB: field persistence, per-site key uniqueness (same-site duplicate refused by the DB; cross-site allowed; keyless never collides), campaign ← draft ← variant assembly validating complete, unassessed variant reads as unsupported.                                                     |
| `docs/research/audience-acquisition/BASELINE.md`                             | **New.** The audit deliverable.                                                                                                                                                                                                                                                                                                  |
| `docs/research/audience-acquisition/passes/ACQ-01A-BASELINE-AND-CONTRACT.md` | This file.                                                                                                                                                                                                                                                                                                                       |

## Verification

- **Migration chain:** empty DB → `db:migrate` → **206/206 applied** (205 at base + this pass), ACQ-01A last; the seven columns, three enum types and both indexes confirmed in the migrated schema directly.
- **Unit:** ACQ-01A suite **12/12**. Full unit suite on the final tree: **550 files, 4,928/4,928 passed** (the 4,916 at this base + this pass's 12).
- **Integration:** ACQ-01A **3/3**; CSI-01 + CSI-02 + CSI-03 neighbours re-run on the same migrations-built DB: **16/16** — the collection delta disturbs nothing downstream.
- **Ratchets:** `check:regression` **PASS** — record consistency, privileged calls, import cycles, architecture boundaries, RC4 ledger. **Zero new baseline entries**: the contract module is pure and the collection delta adds no privileged call and no cross-domain edge, so there was nothing to justify. Presentation bundles SKIP (no local build tree; CI is the build arbiter, per standing rule).
- **Typecheck** exit 0 · **ESLint** clean on touched files · **Prettier** clean on touched files (diff is insertions-only in edited files).
- **No production build** run locally (standing rule).

## Sequencing notes

- PR #331 (CSI-04) was unmerged throughout this pass. A touched nothing of CSI-04's; the only interaction is the shared migrations-index tail (baseline §5) — whichever PR merges second re-appends its entry; the union is mechanical.
- Next per the baseline §7 slice plan: ACQ-01B (repurpose workbench) and ACQ-01C (destinations) may proceed in isolated worktrees; anything touching CSI-04's trigger/digest services waits for #331's merge. Q2 gates only E's referral work; Q1 gates only F's window configuration.
