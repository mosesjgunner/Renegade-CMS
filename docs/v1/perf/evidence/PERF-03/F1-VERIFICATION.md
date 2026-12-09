# PERF-03 — F-1 Verification (PERF-02 finding F-1, re-verified at base 70f451f)

Claim (from PERF-02): 7 collections and 2 tasks are registered at runtime but absent from
`src/payload-types.ts`. Method per item: (a) locate the registration in source — the collection/task
config plus the domain definition that wires it into `src/payload.config.ts` (payload.config.ts:128
spreads `domainRegistrations` tasks; collections flow through the same domain definitions);
(b) `grep -c '<slug>' src/payload-types.ts` (0 = absent — this also covers the generated type names,
since Payload embeds the slug string in the generated `Config.collections` / jobs maps);
(c) check whether any first-party code imports a type for the item from `payload-types`.

Result: **all 9 items CONFIRMED.** Control typecheck at this base is 0 errors (see STRICTER-CHECKS.md),
which is itself consistent with (c): nothing imports these types, so nothing fails.

## Collections (7/7 CONFIRMED)

| Slug                        | (a) Registration in source                                                                                                     | Domain wiring                                                      | (b) In payload-types.ts          | (c) payload-types import for it |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | -------------------------------- | ------------------------------- |
| market-sellers              | `src/collections/Marketplace.ts:41` — `export const MarketSellers = { ...base('market-sellers', 'displayName'), … }`           | `src/modules/commerce/payload-domain.ts:75` (collections list)     | 0 occurrences — CONFIRMED absent | None                            |
| market-listings             | `src/collections/Marketplace.ts:89` — `...base('market-listings', 'title')` (export `MarketListings`)                          | `src/modules/commerce/payload-domain.ts:76`                        | 0 — CONFIRMED absent             | None                            |
| market-fees                 | `src/collections/Marketplace.ts:113` — `...base('market-fees', 'id')` (export `MarketFees`)                                    | `src/modules/commerce/payload-domain.ts:77`                        | 0 — CONFIRMED absent             | None                            |
| market-catalog-submissions  | `src/collections/Marketplace.ts:140` — `...base('market-catalog-submissions', 'checksum')` (export `MarketCatalogSubmissions`) | `src/modules/commerce/payload-domain.ts:78`                        | 0 — CONFIRMED absent             | None                            |
| renegade-deliveries         | `src/collections/Network.ts:327` — `...base('renegade-deliveries', 'sourceItemId')` (export `RenegadeDeliveries`)              | `src/modules/network/payload-domain.ts:35` (collections list)      | 0 — CONFIRMED absent             | None                            |
| extension-records           | `src/collections/Integrations.ts:110` — `...base('extension-records', 'key')` (export `ExtensionRecords`)                      | `src/modules/integrations/payload-domain.ts:18` (collections list) | 0 — CONFIRMED absent             | None                            |
| renegade-id-trusted-issuers | `src/collections/RenegadeIdTrust.ts:16` — explicit `slug: 'renegade-id-trusted-issuers'` (export `RenegadeIdTrustedIssuers`)   | `src/modules/identity/payload-domain.ts:48` (collections list)     | 0 — CONFIRMED absent             | None                            |

Runtime use is real, not just registration: e.g. `src/modules/marketplace/service.ts` creates/finds against
`market-listings` / `market-fees` / `market-catalog-submissions`, `src/modules/extensions/payload-store.ts`
creates against `extension-records`, `src/modules/network/renegade-link.ts` against `renegade-deliveries`,
and `src/modules/identity/renegade-id.ts:583` against `renegade-id-trusted-issuers`. These call sites use
string slugs (with the usual `as never`-style escapes where needed), never generated types — which is exactly
why the stale generated file does not break typecheck.

## Tasks (2/2 CONFIRMED)

| Slug                         | (a) Registration in source                                                                                                                                                                        | Domain wiring                                                                                                   | (b) In payload-types.ts | (c) payload-types import for it |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------- |
| analytics-rollup-aggregation | `src/modules/analytics/tasks.ts:67` — `export const analyticsRollupTask: TaskConfig = { slug: 'analytics-rollup-aggregation', … }` (exported via `analyticsTasks`)                                | `src/modules/analytics/payload-domain.ts:22` (`tasks: analyticsTasks`) → payload.config.ts domain registrations | 0 — CONFIRMED absent    | None                            |
| renegade-delivery            | `src/modules/network/tasks.ts:189` — `export const renegadeDeliveryTask = { slug: 'renegade-delivery', … }` (exported via `networkTasks`); queued from `src/modules/network/renegade-link.ts:777` | `src/modules/network/payload-domain.ts:38` (`tasks: networkTasks`)                                              | 0 — CONFIRMED absent    | None                            |

## Notes / traps avoided

- `src/payload-types.ts` **does** contain `analytics-rollups` (the collection, lines 243/490/9524/17078,
  type `AnalyticsRollup`) — that is a different slug from the **task** `analytics-rollup-aggregation`.
  The task's absence is not contradicted by the collection's presence.
- The grep for generated type names (`MarketSeller`, `MarketListing`, `MarketFee`, `MarketCatalogSubmission`,
  `RenegadeDeliver…`, `ExtensionRecord`, `RenegadeIdTrustedIssuer`) restricted to files importing from
  `payload-types` returned no first-party usage for any of the 9 items.
- Verdict summary: **9/9 CONFIRMED** — F-1 stands exactly as PERF-02 reported it. Regeneration of
  `src/payload-types.ts` (Worker B's job) remains the correct fix; no code changes are implied by this verification.
