# V1-15 staging cutover rehearsal

Status: **NOT RUN**. This is a worksheet, not a green gate. The V1-00 ledger assigns V1-15 only after V1-12/13/14 and destination prerequisites. Do not touch a production zone or redirect the old site to exercise this worksheet.

## Before the rehearsal

- Use an authorized representative source and isolated target. Record scope, owners and permission to replay. Save a source snapshot, the last applied delta ID, and a target backup. On the rehearsal domain, record current DNS targets and TTL and the exact reversal action. Production DNS and mail records are out of scope.
- Freeze expected route results, HTML and media checksums, native form behavior, and content, order and access counts. Every exception has a disposition and an owner; a required feature still calling the source is a blocker.
- Reuse the existing dry run and collision review. If the target changed since review, the operator must get a fresh plan. Validate source and target beacons are distinct before opening staging to the test.

## Deliberate rollback test

1. Import into staging and replay the last delta. Reconcile route status and destinations, media bytes, content and orders. In staging only, route the rehearsal hostname to the target and exercise key journeys.
2. Introduce a controlled missing required target page, expect a failed acceptance check, and reverse the rehearsal hostname to the known-good target. Independently check the old path and content are back, the new target remains isolated, and the original source and mail were untouched.
3. Record the actual resolver result and timestamps, route and media comparisons, and source-dependency checks with the source disabled in the rehearsal. Do not call the site fully escaped until required journeys run without the source and the owner has accepted any exceptions.
