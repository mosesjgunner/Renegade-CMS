# SITE-02 PX-01 — Result

**Packet:** V1-SITE-02.PX-01 — Contract revision and architecture
(SITE-internal slices).
**Base:** `dc545d841d3b004a03f10983ecbfc1a23cc898cd` (GitHub main,
fetched and verified 2026-12-11).
**Branch:** `v1-site-02-px01-contract-revision` — parked local commit;
**no push, no PR** (owner's tap + main's green verify both gate any
push; see §4).

## 1. What was delivered

| Item (PX-00 §2 numbering)                                                | Status                                                                                                                                                         |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §2.1 Capability declaration (`requiresModules`)                          | **DONE** — `ComponentDefinition.requiresModules`, manifest validation against the module registry, annotations on 9 components with recorded non-annotations   |
| §2.2 Typed style/binding/interaction vocabulary                          | **DONE** — `style` / `binding` / `interactions` on `LayoutBlock`, validated for known blocks (top-level + slot children), preserved verbatim on unknown blocks |
| §2.3 Nesting ruling                                                      | **DONE** — frozen limits preserved deliberately (1 child level, 20/slot, 150 total, 100 top-level, 256 KB), rationale recorded, bounds pinned by fixtures      |
| §2.4 Named variants                                                      | **DONE** — `ComponentDefinition.variants` declaration layer; package `componentVariants` approvals bound to declarations; selection mechanism unchanged        |
| §2.5 Responsive policy v2                                                | **DONE** — `core-responsive-v2` registered alongside v1; v1 semantics untouched                                                                                |
| Contract version bump                                                    | **DONE** — `RENEGADE_PRESENTATION_VERSION` 1.0.0 → 1.1.0; layout/document IR versions stay 1                                                                   |
| Revision recorded via the freeze's own mechanism                         | **DONE** — "Revision R1" section appended to `CONTRACT-FREEZE.md` (§§1–13 untouched); `REVISION.md` + `ADR-001.md` in `docs/v1/site/evidence/SITE-02-PX-01/`   |
| MIG-dependent slices (converter targeting subset, query widening, G2/G3) | **HELD — pending counterparty**, recorded as such in freeze R1.6 and REVISION.md §7; nothing designed unilaterally                                             |

Files changed: `src/modules/public/page-builder.tsx`,
`src/modules/presentation/contracts.ts`,
`src/modules/presentation/registry.tsx`,
`src/modules/presentation/packages.ts`,
`src/modules/presentation/themes/components.tsx`,
`docs/v1/site/evidence/SITE-01-PHASE-0/CAT-01/CONTRACT-FREEZE.md`,
`docs/v1/site/evidence/SITE-02-PX-01/{REVISION,ADR-001,RESULT}.md`,
`tests/unit/site02-px01-contract-revision.test.ts` (new).

## 2. Fixture / round-trip proof (all solo runs on this tree)

- **New PX-01 fixtures:** `tests/unit/site02-px01-contract-revision.test.ts`
  — **18/18 PASS**. Covers: version + IR pins; shipped manifests/packages
  validate unchanged; the exact `requiresModules` annotation set incl.
  deliberate absences; manifest rejection of unknown/empty module
  declarations and malformed variant names; variant declarations +
  package approval binding (declared passes, undeclared refused);
  responsive v2 registration (v1/v2 pass, v3 refused); pre-revision
  starter layout round-trip (validate → JSON → `migrateLayout`,
  blocks deep-equal); frozen unknown-component semantics incl. an R1
  vocabulary key riding a preserved block verbatim; vocabulary
  acceptance + publish; published-snapshot round-trip
  (`snapshotLayout` → JSON → `readPublishedPresentation`, blocks
  deep-equal); child-block vocabulary validation; ten named rejection
  cases; the three nesting bounds.
- **Adjacent suites (regression):** **81/81 PASS** across
  `cat-01-contract-freeze` (10), `pre-00-presentation` (8),
  `pre-01-themes` (15), `pre-03-visual-editor` (4),
  `pre-04-reusable-composition` (17), `pre-06-presentation-pass-gate`
  (13), `s2-09-compatibility` (5), `rc404-wordpress-theme` (9).
- **Typecheck (repo-wide, `NODE_OPTIONS=--max-old-space-size=4096`):**
  exactly **one** error — `src/app/(frontend)/api/admin/interviews/route.ts(2,27)`
  TS2614 (`'payload'` has no exported member `'Interview'`). That file
  is untouched by this delivery and the error is **pre-existing on the
  pristine base** `dc545d8` (independently reproduced by the concurrent
  verify-fix lane on the clean base; it arrived with the dots' #272).
  **Zero type errors in PX-01's files.**
- **Format:** repo-wide `npm run format:check` (pinned Prettier 3.6.2,
  every shipped file incl. docs) — **PASS**.

## 3. NOT RUN (honest labels)

- **Production build / smoke / browser: NOT RUN** — rig OOM class on
  this VM, and the base carries the pre-existing #272 type error that
  blocks Next build type-checking; CI is the arbiter once the base is
  repaired.
- **Integration rollback suite**
  (`tests/integration/pre-04-reusable-composition.integration.test.ts`):
  **NOT RUN** — the VM was replaced mid-lane and PostgreSQL is not
  present on the rebuilt rig. PX-01 touches none of the modules that
  suite exercises (`composition.ts`, `snapshots.ts`, `PageLayouts.ts`
  are unchanged); the published-snapshot half is pinned at unit level
  by the fixtures above. CI arbitrates.
- **Full unit suite: NOT RUN** — targeted suites for the touched seams
  are the local bar for this packet; CI arbitrates the whole.

## 4. Known base status (recorded, not chased)

Main's `verify` is red at the base for the known HARD-12
upgrade-rehearsal defect (fix lane in flight, separately owned), and
the base carries the #272 type error noted in §2. Neither is in
PX-01's surface; neither was touched. Per PX-00 §3's standing note, no
SITE-02 PR should be pushed until main's verify is green again.
