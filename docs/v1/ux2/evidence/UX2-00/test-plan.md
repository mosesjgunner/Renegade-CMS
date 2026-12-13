# UX2-00 — Test plan for the UX2 program (baseline b28b5b59)

This plan is the acceptance checklist the UX2 lanes execute against the
integrated candidate. UX2-00 itself executed only the source-level and
inventory checks marked DONE; everything else is assigned, not claimed.

## Executed in UX2-00

| ID     | Check                                                                             | Result                                                                                                                                                               |
| ------ | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TP-00a | Route/collection/module delta RC4 2c8783f → b28b5b59 via git tree diff            | DONE — 17 added app files, 0 removed; pages 93→95, API routes 349→357; collections 27→28 (+Operations); modules 41→43 (+guided, +site-health); 433 src files changed |
| TP-00b | A02–A06 source-level reproduction with line evidence                              | DONE — see RESULT §4 (A05 = verified P0, scoped to unsaved work)                                                                                                     |
| TP-00c | Receipt reconciliation across Volume I, V1, SITE, HARD/PERF evidence              | DONE — see RESULT §5                                                                                                                                                 |
| TP-00d | Surface/journey/area mapping (176 surfaces, 37 journeys, 90 areas + V1 additions) | DONE — surface-inventory.csv, journeys.csv, delta-ledger.csv                                                                                                         |

## Assigned browser/runtime checks (NOT RUN in UX2-00)

| ID       | Check                                                                                                                                                                                                                                               | Lane                         | Notes                                                                                        |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------- |
| TP-A05   | **A05 browser reproduction:** seeded creator site; type unsaved text in CreatorWorkspace; click New draft and open-another-draft; assert loss today, assert guard/recovery after UX2-03/05 repair. Fail-before/pass-after regression spec.          | UX2-03 + UX2-05              | The repair's acceptance test; must use the real component, not a fixture clone               |
| TP-A02   | OperatorNav role/module matrix in browser: owner/admin/staff × interviews on/off × lean/full modules; unmatched-route current marker; 320/375px nav reachability                                                                                    | UX2-01                       | Extends tests/browser/v1-ux01-navigation.spec.ts (which covers presence, not count/fallback) |
| TP-A04   | Studio discoverability walk: from /studio reach catalog import, submissions, external video, media-edit, portability without direct URL typing; current-marker correctness per route                                                                | UX2-05                       |                                                                                              |
| TP-A06   | CreatorWorkspace failure drills: 401 initial read, 403, save failure with session revoked mid-edit; assert actionable recovery control and input preservation                                                                                       | UX2-02 + UX2-05              | Member-side analogue of UXF-054's proven pattern                                             |
| TP-SEED  | Seeded-site matrix for all UX2 journey proofs: (1) minimal blog (lean modules), (2) creator/community (catalog, rooms, members), (3) merchant (catalog, checkout sandbox, bookings). Each seeded site gets an isolated DB per standing rig practice | UX2-00 follow-up / each lane | Fixtures exist in part (demo-publication, CRE/V1 suites); consolidate, do not fork           |
| TP-STATE | State matrix per critical surface: normal, populated, empty, loading, disabled/unconfigured, denied, invalid, offline/interrupted, stale/conflict, error — record which states cannot occur and why                                                 | UX2-02, verified UX2-16      | Per pack §2 contract                                                                         |
| TP-VS    | Video Studio phase inventory walk: project model → timeline ops → export on the landed P1 slices; playable-output check with real bytes (owner's own Dec 12 local test is anecdotal, not a receipt)                                                 | UX2-06                       | Re-pin when dots declare the phase set landed                                                |

## Standing rules for every UX2 test run

- Serialize heavy suites; never two builds/suites at once on this rig.
  Production build is CI-arbitrated locally (OOM history); label any
  NOT RUN stage with its reason.
- Simulated/sandbox evidence is never live proof; provider legs stay with
  their existing owners (dependencies.md).
- Human evidence (UX2-15) is never substituted by automation; automated
  and human receipts are recorded separately, always.
- Do not invent test counts: report the runner's own numbers or none.
