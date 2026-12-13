# UX2-04 — Premium site builder, themes, onboarding and launch: RESULT

**Lane:** V1-UX-02 / UX2-04 (proof work, not rebuild). **No product code
changed; no defect was found on this candidate, so no in-lane fix exists.**
**Base (integrated candidate):** `195c715300c355e3acf16aae0c544cc0e84cdb25`
— GitHub main fetched fresh 2026-12-12 (~21:15 CT), merge of PR #314.
Branch `v1-ux2-04-site-proofs`, one local commit; no push, no PR.
**Audit baseline this lane re-diffs against:** UX2-00's
`b28b5b59ae0424ebfd4bb838a77af9080a4c0ef8` (merge of PR #308).

**Overall verdict for UX2-04: PASS on every leg the rig honestly ran.**
The site journey, its recovery legs, public-output verification and the
CE-05 portability round-trip all pass on this candidate through the
repo's existing suites. The legs that did not run are named in §5 with
reasons (production-build vehicle, explicit canceled-publish) — none is
dressed up as a pass. The four CE-04 battery defects (CE04-01..04),
filed open in the SITE-04 CE-04 RESULT, are verified **fixed** on this
candidate: their tripwire legs now run as genuine passes (§3).

---

## 1. Re-diff: what PR #312 changed in the UX2-04 inputs

UX2-00 audited at `b28b5b59` with PR #312 (SITE-04 sweep + CE-05
portability fixes, branch head `dbd8d072`) OPEN and excluded. Between
that pin and this lane's base there are 6 merges (#309–#314); diffing
the SITE/portability paths between `b28b5b59` and the base yields
exactly the #312 change set and nothing else (18 files, +1,822 / −24):

| #312 change                                                                                                                                                                                                                                                                                    | Effect on UX2-04 inputs                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/portability/contracts.ts`: new `PortablePersonalDataReport`; `PortableManifest.personalData?`                                                                                                                                                                                     | The archive manifest now states exact personal-data counts (exported / excluded-by-choice).                                                                                                                                                         |
| `src/modules/portability/workflow.ts`: `contacts`, `form-definitions`, `form-schemas`, `form-submissions` join `PORTABLE_COLLECTIONS` (CE05-01, owner ruling Dec 12 2026: personal data travels by default, uncheck to exclude)                                                                | A restored site now carries its lead form, schema, submissions and contacts — the audit-era gap (restored site loses its primary CTA form, silently) is closed in the format.                                                                       |
| `src/modules/portability/site-export.ts`: `exportPortableSite(payload, siteId, { includePersonalData })` (default `true`); excluded-by-choice counting; CE05-02 exporter recomputes the media checksum from the actual bytes when the record carries none                                      | Both directions are provable from the manifest; pre-fix starter assets are exportable.                                                                                                                                                              |
| `src/modules/portability/preflight.ts`: unique-key table gains `form-definitions` (`publicPath`) and `form-schemas` (`form`, `version`); contacts/form-submissions documented as deliberately unchecked (no DB unique constraint)                                                              | Import collision checks cover the newly portable collections.                                                                                                                                                                                       |
| `src/modules/starters/service.ts`: the starter installer records `checksum: sha256:<digest>` on installed media assets (CE05-02)                                                                                                                                                               | New installs carry verifiable checksums at the source.                                                                                                                                                                                              |
| `src/scripts/portability.ts`: CLI gains the `--exclude-personal-data` uncheck and reports the personal-data statement                                                                                                                                                                          | The operator CLI — the surface an owner actually runs — exposes the ruling.                                                                                                                                                                         |
| New suites: `site04-ce05-portability-roundtrip` (516 lines, pins flipped to assert the FIXED behavior), `site04-ce01-fixtures`, `site04-ce07-selfhost-funnel`; new evidence dirs SITE-04-CE-01/05/06/07/08 (CE-06 is a bundle-gate wiring patch for the owner to upload, not code in the tree) | UX2-04's proof set is exactly these suites plus the pre-existing PX/CX/CE-04 suites; no new harness was built in this lane. CE-06's ≤150 KB bundle verdict remains an owner-upload + frozen-candidate event, unchanged from the audit's dependency. |

**Consequence for the audit:** UX2-00 §4's "No CE-05 or CE-06 evidence
exists in this tree" is discharged for CE-05 by #312's own RESULT plus
this lane's re-run on the new base (§4). CE-06 remains wiring-only
(owner uploads the workflow patch via the GitHub web UI), as recorded
in UX2-00's dependencies.

## 2. Site journey legs (pack §UX2-04 acceptance)

All integration suites ran via `node scripts/run-integration.mjs`
against dedicated `*_release_acceptance` databases (196/196 migrations
on this base), serially, solo on the rig. Browser suites ran via the
repo's Playwright harness on the **dev-server vehicle**
(`E2E_WEB_SERVER_COMMAND='npx next dev -p 3110 -H localhost'`, dedicated
browser database) — the CE-04 harness pattern; see §5 for the
production vehicle.

| Leg                                                                           | Verdict | Suite + counts behind it                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guided setup                                                                  | PASS    | `site02-px14-guided-ux` 3/3 (checklist derived from real records; revision-history summary; empty-site isolation); `site03-cx03-launch-center` 3/3 (Site Health / launch preflight surface)                                                                                                                         |
| Starter / template choice                                                     | PASS    | `site02-px11-template-install` 5/5; `site04-ce01-fixtures` 5/5 (each starter fixture builds through the gate and matches its brief); `site02-px13-catalog` 14/14                                                                                                                                                    |
| Visual editor — pages, navigation, global styles, forms/CTA, dynamic bindings | PASS    | `site02-px03-layout-patterns` 4/4 (nested patterns, containers); `site02-px07-navigation` 1/1; browser journey (below) drives the PX-era editor end to end: hero edit on tabs / dynamic query list / popup / motion blocks, draft save                                                                              |
| Preview — mobile + desktop                                                    | PASS    | Browser D10 spec: desktop composition + 375px mobile popup leg + reduced-motion and JavaScript-off fallbacks all pass; browser journey: reduced-motion context and JS-off context serve the full published page                                                                                                     |
| Publish                                                                       | PASS    | Browser journey: 'Publish Live' → 'Review publication' → 'Confirm publish' completes; CE-04 battery D05 (interrupted/refused publishes leave the prior published state whole; a later publish completes) 7/7 battery                                                                                                |
| Real public URL                                                               | PASS    | Browser journey: anonymous public render of the published page verified (edited title present, tabs switch, popup opens with body visible, query list shows real stories, no `data-query-state="sample"` anywhere); `site04-ce07-selfhost-funnel` 1/1 (discovery → inquiry → reconciled goal on the public surface) |
| Rollback                                                                      | PASS    | `site02-px03` test 2: rollback restores a nested layout deep-equal; `rc404-template-conversion` 1/1 (converts, stages, edits, parity-checks, and rolls back)                                                                                                                                                        |

Browser totals: **5 passed (6.1m)** — PX-era journey 1/1,
D10 composition spec 4/4. Integration totals for this section:
**44 passed across 11 files** (per-file counts in §6) plus
`rc404-template-conversion` 1/1.

## 3. Recovery legs

| Leg                  | Verdict      | Evidence                                                                                                                                                                                                                                                                                                                         |
| -------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bad block            | PASS         | CE-04 battery D08: deleting a pattern source under a live page degrades with an explicit unavailable state, page content survives, public document still renders; D06: oversized/hostile payloads refused pre-parse, cyclic interaction targets render safe; D10 hostile content shapes pass in the browser                      |
| Unsupported import   | PASS         | `rc404-template-conversion` 1/1 — the conversion path stages, parity-checks and reports rather than silently absorbing an unsupported template; CE-05 preflight leg (below) reports `dryRun: true` and writes nothing against an empty target                                                                                    |
| Failed save          | PASS         | CE-04 battery D03: validation-failed save changes nothing and releases the write lock; browser journey: route-aborted (severed) PATCH leaves the stored revision unmoved and the un-severed retry lands                                                                                                                          |
| Reload mid-edit      | PASS         | Browser journey D04 leg: edits survive a mid-edit refresh; battery D02/D04: stale-tab save refused with the current revision named, 'Keep my edits for an explicit save' preserves local work, forged/missing/revoked sessions refused 401                                                                                       |
| Canceled publish     | NOT RUN      | No existing suite exercises an explicit user cancel of the publish review dialog. D05 proves interrupted/refused publishes are consistency-safe, which is a different leg; per this lane's orders the gap is recorded, not filled with a new harness                                                                             |
| CE04-01..04 re-proof | PASS (fixed) | The CE-04 fix lane's conversions are in this base: D10's sticky (CE04-02), nested-query (CE04-03) and long-string (CE04-04) legs run as genuine passes (their `test.fail()` markers are gone in-tree) and battery D08 asserts the corrected deleted-media contract (CE04-01: no dead `/media/<id>`, explicit unavailable reason) |

## 4. Public output + CE-05 portability round-trip

| Leg                                      | Verdict           | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Links resolve on the public output       | PASS              | Browser journey anonymous render (above); CE-07 funnel walks the public surface to a reconciled goal 1/1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Real form submits against the test sink  | PASS              | `site02-px09-lead-journey` 1/1 (canonical form → owner-visible lead); CE-01 F01 mandatory leg (quote submission lands as an owner-visible lead); CE-07's genuine inquiry; CE-05's genuine inquiry on the source site before export                                                                                                                                                                                                                                                                                                                                                                             |
| Compatible theme switch loses no content | PASS (unit scope) | The unit suite's theme-boundary suites (`host-theme-cycle`, `pre-01-themes`, `rc1-04b-theme-boundaries`, PX-02 design-inspector) pass inside the 4,676-test unit run. No browser-level theme-switch journey exists in the repo; that scope limit is stated, not hidden                                                                                                                                                                                                                                                                                                                                         |
| CE-05 round-trip (arrives with #312)     | PASS              | `site04-ce05-portability-roundtrip` **5/5** on this base (source DB `ux204_ce05_release_acceptance`, fresh-instance DB `site04ce05fresh_release_acceptance`): CLI export census equals the in-process manifest exactly; `--exclude-personal-data` archive carries form + schema, no submission/contact, with excluded counts stated; preflight writes nothing; `import --apply` restores content + layouts at exact census with zero failed rows (CE05-02 media included); restored site carries the lead form, its inquiry submission (still linked to the restored form) and its contact (CE05-01 fixed leg) |

## 5. NOT RUN (with reasons)

- **Production build and the production standalone browser vehicle —
  NOT RUN (rig).** Standing rig practice: production builds OOM on
  this shared VM and the tasking for this lane forbids running one;
  the browser proofs therefore ran on the dev-server vehicle exactly
  as CE-04 did. Nothing the specs assert is a production-bundle
  property. The production-target re-run is CI-arbitrated on the
  merged PRs and, for the frozen candidate, belongs to CE-06 /
  UX2-16.
- **Canceled publish (explicit user cancel) — NOT RUN.** No existing
  suite covers the leg (§3); building a new harness was out of scope
  for this proof lane.
- **Human / independent legs (UX-16, V1-05 human proof, UX-17) —
  NOT RUN.** Unchanged from UX2-00 §4: they need consenting
  participants and an independent reviewer; automation here is not
  counted as human evidence. Owned by UX2-15 / UX2-16.

## 6. Commands and runner counts (all on the final tree, serial)

- `npm ci` — 877 packages, exit 0.
- Integration (each suite's own counts, runner-reported):
  - `site04-ce05-portability-roundtrip` — **5/5 PASS** (solo rerun; see
    the rig note below).
  - `site04-ce04-destructive-battery` — **7/7 PASS** (D01–D06, D08).
  - Site set, one invocation, 11 files — **44/44 PASS**: px03 4/4,
    px07 1/1, px09 1/1, px10 3/3, px11 5/5, px13 14/14, px14 3/3,
    px15 4/4, cx03 3/3, ce01 5/5, ce07 1/1.
  - `rc404-template-conversion` — **1/1 PASS**.
- Browser (dev-server vehicle): journey + D10 specs — **5 passed,
  0 failed (6.1m)**.
- Unit: `npx vitest run tests/unit` — **524 files / 4,676 tests PASS**.
- Typecheck: `NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck`
  — exit 0, zero errors.
- Format: `npm run format:check` — PASS (repo-wide, exactly as CI;
  re-run after this file was added).
- Production build: **NOT RUN** (§5).

**Rig notes (honest record, not product findings).** (1) The first
CE-05 attempt reported 3 passed / 2 failed: the suite's own fresh-DB
reset shells out to `psql … CREATE DATABASE` as the `renegade` role,
which at that moment lacked `CREATEDB` on this rig — a rig permission
state, not a product failure; the two affected tests are the
preflight and restore legs. (2) A VM replacement then wiped
PostgreSQL entirely (fresh data directory, role and databases gone);
the role was recreated with `CREATEDB`, the five dedicated databases
were recreated and re-migrated (196 migrations), and the CE-05 solo
rerun above is the valid result: 5/5. No overlapped-run result is
claimed anywhere in this document.

## 7. Defects

None found. No `UX2F-*` finding is filed by this lane: every proof
that ran passed, and the two legs that did not run are coverage gaps
in existing suites (canceled publish) and rig limits (production
vehicle), recorded in §5 — neither is a reproduced product defect.
The previously filed CE04-01..04 defects are verified fixed on this
candidate (§3), closing the audit's C4 tension for the SITE surfaces
on this base.
