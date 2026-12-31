# CARP-04 — Derivative lifecycle, stream intake and no hidden double work (Agent A)

**Status: BUILT + VERIFIED locally. Local commit(s) on `carp-04`. No push, no PR, no merge.**

**Base:** `ede02318` (GitHub main after PR #448 CARP-03). Per the lane brief, `src/modules/operations/job-admission.ts` and the CARP-02 evidence record were **not touched** — PR #451 (branch `carp-02-ci-fix`) owns them until it merges. One interaction with that repair is documented in §4; it is complementary, in an A-owned media file, and does not conflict textually with #451.

## 1. Inventory — what already existed (verified in the tree, not assumed)

CARP-04's scope was audited before any code changed. Already true on the base, and left untouched:

- Variant generation is **worker-owned** (`queueAssetVariantGeneration` → `media-variant-generate` task); the public route **never runs Sharp** — a missing rendition answers `503 + Retry-After` (`src/app/(frontend)/media/[id]/route.ts`), and responsive rendering only emits URLs for ready renditions, falling back to the original.
- **PERF-10 dedupe**: `processAssetVariants` reuses a ready rendition when recipe version, effective crop and the fingerprinted storage key all match and the physical object exists; a vanished object regenerates; last-known-good is preserved across failures. Content-addressed blobs are deduplicated per site.
- **PERF-11 receipts**: stale-claim recovery for variant jobs (`recoverStalePayloadJobsForTask`), bounded subprocess metrics, job idempotency.
- **Resumable upload** (`upload-sessions.ts` + `upload-staging.ts`): owner-bound sessions (a site role never grants another publisher's bytes), per-chunk SHA-256 manifest, streaming assembly through one incremental hash with per-chunk re-verification, restart-safe idempotent finalize recovered by `sourceUploadSessionId`, cancel/expiry cleanup. No whole-file buffering anywhere in the session path.
- **S3 signed staging is already qualified**: `presignS3Put` binds object key + content type + ≤ 15 min expiry; its one production consumer (community message attachments) records claimed size/MIME at presign and verifies the actual object post-upload (size + sniffed MIME + expiry) before the attachment can become `clean`. S3 is never required — the local driver implements the same contract with atomic writes.
- **Bounded whole-file paths** (documented, not rewritten): the single-shot upload API and the browser uploader's pre-hash hold whole files, both capped by `MEDIA_MAX_UPLOAD_BYTES` (default 25 MiB, hard ceiling 100 MiB). The browser checksum is a pre-check only; finalize re-verifies server-side.
- Video poster/delivery derivatives are built before the atomic `ready` flip — that was CARP-03 and is unchanged.

The actual gaps CARP-04 closed are in §2.

## 2. What was built

**Demand classification (the core change).** Every recipe in `standardRecipes` now carries `demand: 'publication' | 'editorial' | 'optional'` (`variant-contracts.ts`, derivative contract **v1**):

| Class       | Recipes                | Queued when                                   |
| ----------- | ---------------------- | --------------------------------------------- |
| publication | hero, og               | Intake (upload / session finalize / recovery) |
| editorial   | thumbnail, inline      | An editor attaches the asset to content       |
| optional    | square, portrait, wide | Only an explicit request naming the recipe    |

Demand is scheduling metadata only — it is **not** an input to `recipeFingerprint` (unit-proven), so no existing rendition, URL or storage key is invalidated.

**Demand-driven scheduling, opt-in** (`CARP_MEDIA_DEMAND_DRIVEN=on`, default off — the CARP-01/03 rollout pattern; flag off is the rollback and restores byte-for-byte legacy behavior, proven by a dedicated integration test):

- `variants.ts`: `derivativeDemandDrivenEnabled` (CARP-03's env pattern), `intakeRecipeKeys()` (publication set, or `undefined` = legacy all-recipes), `contentRecipeKeysForDemand()` (publication + editorial, or `undefined`).
- `workflow.ts` `persistMediaUpload`: intake queues only the publication set; a raster image is created `processingState: 'processing'` and `processAssetVariants` writes the terminal state when the queued work completes — an asset is no longer advertised ready before its required derivatives exist. If admission refuses the queue, the asset is restored to `ready` (original serves; missing renditions report as deferred — §3) rather than stranded in `processing`. This restore is the one new `overrideAccess` occurrence in the file; the RC4-14 baseline was hand-edited minimally with a CARP-04 justification (85 → 86), following the CARP-02 precedent — no regeneration.
- `workflow.ts` `attachMediaToContent`: attach is the editorial demand signal — it queues the publication + editorial set through the guarded wrapper, best-effort after the attach itself succeeds.
- `upload-sessions.ts`: both recovery re-queue callsites (finalize recovery, expired-session cleanup) pass the intake set, consistent with the finalize path they recover.

**Stampede safety** is the composition of existing machinery, now actually engaged end-to-end (see §4): CARP-02's in-lock idempotency dedupe collapses concurrent identical queue requests (integration-proven: 4 concurrent requests → 1 job, 1 id), and PERF-10 reuse means the extra pass a different demand set creates never re-encodes a ready rendition (integration-proven: hero blob identities unchanged across the attach pass).

**User-visible deferred status.** `summarizeDerivativeStatus` (pure, in `variant-contracts.ts`) derives per-recipe `{ demand, state: ready|processing|failed|missing, readyFormats }` plus `publicationReady`, `missingPublication` and `deferred` from media-variants records, with last-known-good semantics. The variants API `GET` now returns it as `derivatives` (and each rendition row carries its `demand`). A derivative whose queueing was deferred is visible as outstanding instead of silently absent.

**Admission refusals surface as deferrals.** The variants API `POST` maps `JobsQueueAdmissionError` to `503` with the typed CARP-02 code (`queue_at_cap` / `queue_unavailable`) and `Retry-After`, instead of a generic 500 — the cross-lane contract ("a refusal is never a completed enqueue") applied to the one media route that can hit it.

**Published contracts for CARP-06** (see §5): derivative contract v1 in `variant-contracts.ts`; intake contract v1 as the frozen `mediaIntakeContract` descriptor + contract comment in `upload-staging.ts`; operator doc `docs/operations/media-intake-and-derivatives.md` (recipe/consumer inventory, scheduling rules, status surface, intake contract, non-changes).

## 3. Verdicts per spec item

| Spec item                                                                 | Verdict                                                                                                                                                                                     |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inventory derivative recipes and consumers; split by demand               | PASS — §1 + ops doc table (7 recipes, consumers, demand classes)                                                                                                                            |
| Required derivatives built before ready/publication                       | PASS — publication set queued at intake; asset held in `processing` until the queued work writes its terminal state (integration test 1)                                                    |
| Never heavy encode from a public request                                  | PASS — pre-existing route behavior, now integration-proven for the demand era: missing optional rendition → 503, nothing generated; 200 only after explicit generation (integration test 5) |
| Reuse versioned ready artifacts; generate missing only                    | PASS — PERF-10 reuse untouched and re-proven (attach pass reuses hero blobs byte-identically)                                                                                               |
| Scoped idempotency; no stampedes under concurrent publish/regenerate      | PASS — CARP-02 in-lock dedupe + §4 key fix; 4-way concurrent queue collapses to one job (integration test 3)                                                                                |
| Keep old URLs/objects, verified access semantics, original master         | PASS — no storage, URL, policy or rights code changed; med-03 delivery/ACL suite green                                                                                                      |
| Bounded incremental upload hashing/streaming where code reads whole files | PASS by audit — session path already streams with incremental hashing (med-01 green); the two whole-file paths are config-bounded and documented in the ops doc (§1)                        |
| S3 signed staging qualified if present; not required                      | PASS by audit — presign binds key/MIME/expiry; the production consumer verifies size + sniffed MIME + expiry post-upload before `clean` (§1)                                                |
| User-visible status if a requested derivative is deferred                 | PASS — `derivatives` summary on the variants GET (`missing` = deferred), admission refusal restores `ready` + reports deferred, variants POST answers typed 503                             |
| Gate: no hidden re-encode of equivalent browser export                    | PASS — reviewed-source intake path unchanged; duplicate upload stores one master and reuses rendition blobs across assets (integration test 4)                                              |
| Gate: required public derivatives ready; no heavy public route            | PASS — `publicationReady` semantics + integration tests 1 and 5                                                                                                                             |
| Gate: no regression in verified artifact semantics                        | PASS — med-01 + med-03 integration green; full unit green (below)                                                                                                                           |

Spec test-list mapping: duplicate/cold/missing-derivative/concurrent/public-playback are covered by the new integration suite; resume-at-chunk-boundary, tampered hash/type/size, cancel/failure cleanup, mixed tenant and callback expiration are covered by the unchanged session machinery's med-01 suite (green); crop/quality change and stale recipe are covered by med-03 + the PERF-10 reuse rules (unchanged); force keeps its exact pre-CARP-04 meaning in `queueAssetVariantGeneration`/`regenerateVariants` (med-03's forced POST flow green). Encode-count comparison: intake queueing drops from the full catalog (7 recipes, up to 20 encodes) to the publication set (2 recipes, 5 encodes) per image; attach adds at most 6 more encodes (editorial set), and only for renditions not already ready.

## 4. Cross-lane note — the variants idempotency key (for PR #451)

`queueAssetVariantGeneration` built its idempotency key with comma-joined recipe fingerprints. A comma is outside the drizzle adapter's safe JSON-query value set, so on this base the key was unqueryable: the domain pre-check silently swallowed the adapter error and CARP-02's in-lock dedupe **threw** — intake queueing failed invisibly (swallowed by design at intake) and the variants route answered 500. This is one of the two mechanisms PR #451 repairs inside `job-admission.ts`.

CARP-04 changes the separator in `variants.ts` from `,` to `+` (inside the safe set) so the variants key itself is always dedupe-able. This is complementary to #451, in an A-owned media file #451 does not touch: #451's bounded dedupe + safe-key guard remains the general defense for every other callsite and for the rc318 fresh-row mechanism, which this change does not address. Observable effect on this base: **med-03 passes locally with CARP-04 applied** (its route-POST 500 was this mechanism); nothing in CARP-04 depends on #451, and #451 does not depend on CARP-04.

## 5. Handoff to CARP-06 (Agent B)

- **Derivative contract v1** — `src/modules/media/variant-contracts.ts`: `MEDIA_DERIVATIVE_CONTRACT_VERSION = 1`, `DerivativeDemand`, per-recipe `demand`, `publicationRecipeKeys` / `editorialRecipeKeys` / `contentRecipeKeys`, `summarizeDerivativeStatus` + the status vocabulary (`ready | processing | failed | missing`, `publicationReady`, `deferred`). B reads status; A remains the single writer for intake/admission.
- **Intake contract v1** — `src/modules/media/upload-staging.ts`: `MEDIA_INTAKE_CONTRACT_VERSION = 1`, frozen `mediaIntakeContract` (chunk limit 8 MiB, session lifetime 24 h, chunk-size rule, checksum format, route table) and the contract comment (authorization = owner-bound session + `content.edit`, checked before body bytes; verified finalize semantics; admission deferral semantics). Routes: `POST /api/media/sessions`, `GET|PATCH|PUT|POST|DELETE /api/media/sessions/[id]`, `POST /api/media/attach`, `GET|POST /api/media/[id]/variants`.
- **Backend behavior B06 relies on**: a browser-produced export ingested through these paths is stored once per site by checksum and never re-encoded to produce an equivalent rendition; a conforming video source keeps CARP-03's streamcopy treatment; when B06's export attaches to content, the editorial demand queue fires server-side — B does not need to request renditions itself.
- **Rollout**: demand-driven scheduling is behind `CARP_MEDIA_DEMAND_DRIVEN` (default off). B06 integration should develop against the contract with the flag either way; the flag's rollout decision is the owner's.

## 6. Verification receipts

Environment: `18b-mig.env` + `ALLOW_FIXTURE_SEED=true`, `UPGRADE_MIGRATION_DATABASE_URL` = DATABASE_URL path swapped to `/renegade_upgrade_acceptance`, PostgreSQL 16. Suites run strictly one at a time. Base `ede02318`; this pass adds **zero schema change** (no collection fields, no migration), so the frozen-baseline sentinel rule does not trigger.

| Gate                                                                   | Result                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh migrations (`test:migrations:fresh`)                             | PASS                                                                                                                                                                                                                                                                      |
| Seed (`db:seed`)                                                       | PASS                                                                                                                                                                                                                                                                      |
| Upgrade migrations (`test:migrations:upgrade`)                         | PASS — zero data loss                                                                                                                                                                                                                                                     |
| Format (`prettier --check .`)                                          | PASS for every touched file; the only remaining warning is `docs/carp/evidence/CARP-03/delivery-receipt.json` — a pre-existing CARP-03 evidence file on main, deliberately not reformatted by this lane                                                                   |
| Lint                                                                   | Touched files PASS (`eslint --max-warnings=0`). Full `npm run lint` reports exactly the 2 known errors in the generated, gitignored `packages/extension-sdk/dist/*.d.ts` — the pre-existing artifact CARP-02's record documents; on a clean tree (CI order) lint is clean |
| Typecheck (`NODE_OPTIONS=--max-old-space-size=6144 npm run typecheck`) | PASS, 0 errors (raised heap per CARP-03's note; the stock script OOMs at the default heap on this box)                                                                                                                                                                    |
| Unit — new (`carp04-derivative-contracts`)                             | 11/11 PASS                                                                                                                                                                                                                                                                |
| Unit — full (`npm run test`)                                           | **PASS — 666 files / 6,120 tests, exit 0** (includes the RC4-14 ratchet at 5/5 with the hand-edited baseline entry)                                                                                                                                                       |
| Integration — new (`carp04-derivative-lifecycle`)                      | **6/6 PASS** — intake set + processing→ready lifecycle; attach demand without re-encode, optional unbuilt; stampede collapse; duplicate-bytes blob reuse; public-route 503→200; flag-off legacy rollback                                                                  |
| Integration — neighbors                                                | med-03 variants PASS (see §4), med-01 upload sessions PASS                                                                                                                                                                                                                |
| `check:boundaries` / `check:import-cycles` / `check:regression`        | PASS / PASS / PASS (presentation-bundles ratchet SKIP — no `.next` build tree locally; it runs against CI builds, a skip is not a pass)                                                                                                                                   |
| Release checks (`verify:release:checks`) / production build            | **NOT RUN** — the production build OOMs on this box and is CI's job per standing lane practice; every component gate above was run individually                                                                                                                           |

## 7. Honest gaps

- **Release checks not run to a verdict** (above). CI on the eventual PR is the arbiter, as with CARP-02/03.
- **No CARP-03-style CPU/temp measurement receipt for image variants.** The avoided-work claim is stated as exact catalog counts (recipes × formats queued per intake/attach), not as a benchmark; a PERF-style bench of the demand split is follow-up work, not claimed here.
- **Admission-refusal → 503 mapping** is verified by typecheck/lint and the CARP-02 suite's proof of the error type; it was not exercised live against a saturated media queue in this lane (the CARP-02 race suite owns that proof).
- **Attach concurrency** is proven at the queue layer (the stampede test drives `queueAssetVariantGeneration` directly with the attach set's mechanism — same key, same wrapper); two simultaneous HTTP attaches were not separately driven.
- The demand split changes **when** editorial renditions appear (first attach, not upload). Library grids opened before any attach fall back to the original bytes, exactly as responsive rendering does — visible and correct, but a product-visible behavior change behind the flag for the owner to ratify at rollout.
