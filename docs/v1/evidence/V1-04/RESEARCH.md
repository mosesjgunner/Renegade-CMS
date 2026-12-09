# V1-04 current-tree findings

## INV-01: historical pagination bug already fixed

The detail case uses `findByID` and passes the result to the existing credential scope and status checks. It does not search one paginated page. The real PostgreSQL regression seeded 26 published rows under a scoped publication; the final row resolves by ID while the page-one window is 25. The suite also exercised authorized draft read, refusal without draft scope, cross-site refusal and revoked credentials. No separate generic “private record” authorization guarantee is inferred beyond the tested scope/lifecycle rules. All 10 existing machine-API checks passed; keep the canonical lookup unchanged.

The list branch produces scoped totals by scanning rows; result-page size and backend scan cost are different. This is an observation to hand to PERF-04, not authorization to rewrite the query here.

## Lifecycle replay: real local failure, no claim of production incidence

In `src/modules/extensions/lifecycle.ts` the upgrade loop runs applicable migration callbacks but records applied versions only in the final successful save. Existing tests show incompatible versions are refused, success upgrades version, and a failure leaves the old version enabled. They do not prove a successfully completed earlier callback does not repeat. A tiny in-memory reliability probe ran two benign fixture steps, deliberately returned a transient error on the second step once, and retried. The old version survived the failed attempt, the retry upgraded, and the observed steps were `first, first, second` rather than `first, second`. The finding is a lifecycle contract gap; no external or production state touched.

Also inspect the dispatcher when repairing the seam: the current `extensions.upgrade` call passes the discovered manifest and no explicit new migration runners. The reference smoke lane does not prove a production upgrade with durable steps. Before enabling such packages, verify reviewed runner ownership, supported data-store transaction boundaries, error status and real cross-version portability.

## Supplementary graph/custom fields

`src/modules/core/contracts.ts`, `src/collections/canonical-shared.ts` and `src/modules/portability/contracts.ts` define graph projection metadata and portable constraints, not a Neo4j dependency. No driver or mandatory Neo4j service was found in the package/Compose configuration. This does not certify a graph adapter or a custom-fields designer. The original 90-ledger score excludes these supplemental commitments; the owner call remains open.
