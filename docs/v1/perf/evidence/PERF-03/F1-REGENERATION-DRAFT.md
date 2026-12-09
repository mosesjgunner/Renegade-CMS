# PERF-03 — F-1 Regeneration + Diff Classification (Worker B draft for RESULT.md)

Base: ac31fa0, branch v1-perf-03-type-refinement. Uncommitted; coordinator folds this into RESULT.md.

## Generation

- Before snapshot: `/tmp/perf03-payload-types-before.ts` — **19,521 lines**.
- After (regenerated, left in place in the worktree): **19,999 lines** (net +478).
- Git diff vs before: **999 insertions, 521 deletions = 1,520 changed lines**, 49 hunks.
- Interfaces: 544 → 560 `export interface` declarations (543 unique parsed names → 559);
  **no interface removed**; exactly **16 new interfaces**, all belonging to the 9 registrations
  (see (a)).

### Command outcome

First run of the specified command
`npx cross-env RENEGADE_MODULES=all RENEGADE_ALLOW_UNSAFE_COLLECTION_COUNT=true npm run payload -- generate:types`
failed (exit 1) with `ConfigurationError: Invalid configuration: APP_URL, DATABASE_URL, PAYLOAD_SECRET`
from `src/modules/core/config.ts:363` — the config loader requires those three env vars.
CI (`.github/workflows/ci.yml`) supplies exactly those three at job level. Following CI, the
successful run added dummy local values inline (no `.env` file written, no DB connection needed
by `generate:types`):

```
APP_URL=http://127.0.0.1:3100 \
DATABASE_URL=postgresql://renegade:renegade-ci-password@127.0.0.1:5432/renegade_release_acceptance \
PAYLOAD_SECRET=perf03-generate-types-local-secret-0123456789abcdef \
npx cross-env RENEGADE_MODULES=all RENEGADE_ALLOW_UNSAFE_COLLECTION_COUNT=true npm run payload -- generate:types
```

Exit 0; Payload logged `Types written to …/src/payload-types.ts`. Full log:
`/tmp/perf03-generate-types.log`. (Note: `package.json` also has a `generate:types` script with
the same cross-env flags; the specified explicit command was used.)
Heavy slot in `~/workspace/rc3-wave3-logs/progress-perf03-impl.md` was claimed before the runs
and released after.

## Classification of all 1,520 diff lines

Method: (1) per-interface block comparison before vs after (every existing interface's block
extracted and diffed individually); (2) line-multiset comparison of the two whole files;
(3) git hunk attribution reconciled against (1)+(2). The three agree; bucket totals sum
exactly to the git total (999 + 521 = 1,520).

| Bucket                                                        | Insertions | Deletions | Total     |
| ------------------------------------------------------------- | ---------- | --------- | --------- |
| (a) Expected additive — 9 registrations                       | 445        | 0         | **445**   |
| (b1) Formatting / ordering churn                              | 494        | 516       | **1,010** |
| (b2) Substantive change to an existing type (all named below) | 60         | 5         | **65**    |
| (c) Unexplained                                               | 0          | 0         | **0**     |
| **Total**                                                     | **999**    | **521**   | **1,520** |

### (a) Expected additive content for the 9 registrations — 445 lines

16 new interface blocks (425 lines, incl. their doc comments):

- Collections (main + Select each): `ExtensionRecord` (79) + `ExtensionRecordsSelect` (21);
  `RenegadeIdTrustedIssuer` (21) + `RenegadeIdTrustedIssuersSelect` (12);
  `RenegadeDelivery` (33) + `RenegadeDeliveriesSelect` (16);
  `MarketSeller` (44) + `MarketSellersSelect` (25); `MarketListing` (32) + `MarketListingsSelect` (22);
  `MarketFee` (30) + `MarketFeesSelect` (23);
  `MarketCatalogSubmission` (26) + `MarketCatalogSubmissionsSelect` (19).
- Tasks: `TaskRenegadeDelivery` (10); `TaskAnalyticsRollupAggregation` (12).

Plus map/union entries (20 lines): `Config.collections` +7, `Config.collectionsSelect` +7,
`Config.jobs.tasks` +2, `PayloadJob` task-slug unions +4 (2 per task).

### (b1) Formatting / ordering churn — 1,010 lines

Two components, both verified content-preserving:

1. **Relocation of 15 existing `*Select` interfaces (the bulk).** In the before file,
   `MonetizationProfilesSelect`, `ProviderConnectionsSelect`, `ExternalRevenueEvidenceSelect`,
   `SponsorAdvertisersSelect`, `SponsorInventorySelect`, `SponsorBookingsSelect`,
   `RepresentationAgreementsSelect`, `AdPlacementsSelect`, `AdDeliveriesSelect`,
   `RightsRecordsSelect`, `LicenseOffersSelect`, `LicenseGrantsSelect`, `ServiceSlotsSelect`,
   `ServiceBookingsSelect`, `DistributionSubmissionsSelect` sat interleaved among the main
   interfaces (~lines 11929–12917 before). The generator now emits all Select interfaces in the
   Select section, so they move to after `ManualFulfillmentPackagesSelect` (~lines 18421–18758
   after). **All 15 blocks are byte-identical before vs after** (338 block lines; git counts
   their deletion in hunks 24–38, their re-insertion inside the large hunk 44, plus surrounding
   blank-line/comment spill and git's alignment churn in that hunk — git re-deletes/re-adds
   identical lines of `SubscriptionsSelect`…`ManualFulfillmentPackagesSelect` while aligning
   the insertion; those interfaces' blocks are individually verified identical).
   Line-multiset proof: the only non-blank lines present in before but not after are the 8
   lines listed under (b1)-direct/(b2) below; everything else deleted reappears verbatim.
2. **Direct formatting/comment churn in 3 existing interfaces (15 lines):**
   - `Product.kind`: the same 9-member union re-wrapped from one line to one-member-per-line
     (+10/−1). No member added/removed.
   - `PodcastEpisode.liveRoom`: doc-comment text only (+1/−1) — source comment changed
     ("POD-16 audience room binding…" → "Canonical Community Rooms reference…"). No field change.
   - `PaymentIntent.fxQuote`: doc-comment text only (+1/−1) — updated RC3-20 comment. No field change.

### (b2) Substantive changes to EXISTING types — 65 lines, every one named

No field is removed and no type is narrowed anywhere. Every item below was checked against
current source and is a field that **exists in the current collection/task config but was
missing/stale in the old generated file** — the same staleness disease as F-1 itself, in
miniature. Coordinator: these are the only judgment calls in the file.

| Type                                                                      | Change                                                                                                                                      | Lines          | Source check                                                                                                                                     |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `MediaUploadSession.chunkManifest`                                        | retyped `Record<string, unknown> \| null` → Payload JSON union (`{[k:string]:unknown} \| unknown[] \| string \| number \| boolean \| null`) | part of +18/−2 | `src/collections/Publishing.ts:743` — field is `type: 'json'`; old file's `Record<…>` was the stale hand-era rendering                           |
| `MediaUploadSession.creatorDetails`                                       | same retype as above                                                                                                                        | part of +18/−2 | same JSON-field rendering                                                                                                                        |
| `RenegadePeerLink.peerPublicKeys`                                         | field ADDED: optional array of `{keyId, publicKeyPem, status: 'active'\|'retiring'\|'retired', id?} \| null`                                | +8             | `src/collections/Network.ts:245`                                                                                                                 |
| `RenegadePeerLinksSelect`                                                 | matching `peerPublicKeys` select entry added                                                                                                | +8             | follows the above                                                                                                                                |
| `SyndicatedItem.lastSequence`                                             | field ADDED `number \| null`                                                                                                                | part of +11    | `src/collections/Network.ts:314`                                                                                                                 |
| `SyndicatedItem.deliveryIds`                                              | field ADDED, JSON union type                                                                                                                | part of +11    | Network.ts syndicated-items fields                                                                                                               |
| `SyndicatedItem.provenanceOrigin`                                         | field ADDED `string \| null`                                                                                                                | part of +11    | `src/collections/Network.ts:316`                                                                                                                 |
| `SyndicatedItemsSelect`                                                   | matching `lastSequence` / `deliveryIds` / `provenanceOrigin` entries added                                                                  | +3             | follows the above                                                                                                                                |
| `PodJob.trackingCarrier`, `.trackingNumber`, `.trackingUrl`, `.shippedAt` | 4 fields ADDED, all `string \| null`                                                                                                        | +4             | `src/collections/Commerce.ts:1602` (`trackingCarrier`) et al.                                                                                    |
| `PodJobsSelect`                                                           | matching 4 select entries added                                                                                                             | +4             | follows the above                                                                                                                                |
| `AiConnectionsSelect.requestsPerMinute`                                   | select entry ADDED                                                                                                                          | +1             | `src/collections/Ai.ts:28` — required number field, default 60 (the main `AiConnection` interface already carried it; only its Select was stale) |
| `TaskOperationsBackup.output.backupRoot` / `.message` / `.totalBytes`     | widened `string`/`string`/`number` → `string \| null` / `string \| null` / `number \| null`                                                 | +3/−3          | task output schema now permits nulls; widening only                                                                                              |

### (c) Unexplained — 0 lines

Block comparison found exactly 14 existing interfaces with any textual difference
(`Config`, `PayloadJob` — both pure (a) — plus the 12 named in (b1)-direct/(b2)); all other
existing interfaces are byte-identical or relocated byte-identical. Nothing is left over.

## Verdict: SHIP THE REGENERATED FILE WHOLE

Recommendation: **ship whole** — the regenerated file is left in place in the worktree.

Rationale:

- (c) = 0: 100% of the 1,520 diff lines are classified above.
- The scary-looking ~1,010-line (b1) bulk is provably relocation of byte-identical Select
  blocks plus git alignment churn, not content loss (multiset + per-block proof).
- Every (b2) item is an additive field or a widening that matches current source config —
  i.e. shipping whole fixes _more_ of the same staleness F-1 reported, at no identified risk
  of a removal/narrowing breaking existing typed call sites.
- Hand-applying only the 9 registrations' blocks would leave the file still not matching
  generator output (the relocated Selects and the (b2) fields would reappear as drift on the
  next regeneration) and would leave `RenegadePeerLink`, `SyndicatedItem`, `PodJob`,
  `AiConnectionsSelect`, `MediaUploadSession`, and `TaskOperationsBackup` knowingly stale.
  It buys nothing except a smaller diff, at the cost of a hand-spliced file no generator
  produced.

## 9-slug presence (final file)

`grep -c "'<slug>'" src/payload-types.ts`: each of the 7 collection slugs
(`market-sellers`, `market-listings`, `market-fees`, `market-catalog-submissions`,
`renegade-deliveries`, `extension-records`, `renegade-id-trusted-issuers`) = **2**
(Config collections + collectionsSelect maps); each task slug
(`analytics-rollup-aggregation`, `renegade-delivery`) = **3**
(Config jobs map + 2 `PayloadJob` slug unions). All 9 present. ✅

## Type-behavior note (grep only, no files edited)

- Nothing imports a generated type for any of the 9 items (per Worker A §(c)), so no existing
  call site changes behavior by gaining these types. Runtime call sites keep using string
  slugs with `as never`-style escapes, e.g. `src/modules/network/renegade-link.ts` (many
  `as never` payload calls incl. `renegade-deliveries`/`syndicated-items`),
  `src/modules/marketplace/service.ts`, `src/modules/extensions/payload-store.ts`,
  `src/modules/identity/renegade-id.ts:583` — they are now _eligible_ for typed cleanup, but
  that is follow-up work, not part of F-1.
- The (b2) widenings are the only changes that could alter type behavior for existing
  importers: `MediaUploadSession` JSON-union fields (a `Record<string, unknown>` value remains
  assignable to the union's object branch) and `TaskOperationsBackup` output nullability
  (consumers must now tolerate `null` — a correctness fix, but the one place a strict
  consumer could newly fail typecheck; coordinator's gauntlet will surface it if so).

## Not run

No full typecheck / test suite run (coordinator's gauntlet). The optional spot
`npx tsc --noEmit` was **not** run: the classification is structural (block + multiset proof)
and the gauntlet covers compilation on the final combined tree.
