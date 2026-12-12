# SITE-04 CE-06 — F1 fix deliverable: wire the bundle gate into release verification

**Defect:** CE06-F1 (S2, CE-08 defect ledger). CI's `verify:release`
completes a production build but never invokes
`verify:presentation-bundles`; `scripts/presentation-bundle-budgets.json`
has been all-null since PERF-07; the ratified ≤150 KB initial public JS
budget is UNMEASURED in every environment.

**The fix** is one step in `src/scripts/verify-release.ts`, immediately
after the `production build` step and before smoke:

```ts
runNpm('presentation bundle gate', 'verify:presentation-bundles')
```

delivered as the verified patch file beside this note:
`verify-release-presentation-bundles.patch`.

**Why this shape is safe to land before budgets exist:** the gate's
leakage rules (editor/admin-only code — Puck, Monaco, the Lexical
editor stack, Yjs — must not reach ordinary public routes; the builder
route MUST carry Puck) enforce immediately, and CE-06's prep run proved
the leakage row PASS by import-graph attribution at this base. Per-route
size budgets are report-only while their values are null, so the step
cannot fail a release on a number nobody has measured yet — it
_produces_ the table every release from the first landing onward.

**Verification performed by the sweep (2026-12-12, base `09ca9147`):**
the patch was applied in-tree; full typecheck passed with zero errors
(`NODE_OPTIONS=--max-old-space-size=4096`); the gate's own unit suite
(`tests/unit/perf07-bundle-gate.test.ts`) passed 13/13; the change was
then reverted so this packet travels as a deliverable, per the standing
rule that release-wiring changes go to main by the owner's own upload
path rather than riding a feature branch. The patch is byte-identical
to the verified state.

**Placement (exact):** apply the patch to `src/scripts/verify-release.ts`
on main (it applies against the file as of `09ca9147`; context is the
`production build` / `production boot...smoke` step pair). No workflow
file changes are needed: CI already runs `npm run verify:release`,
which runs this script inside the clean clone.

## Budget-population procedure (PERF-07's, made operational)

1. Land the wiring (above). The next CI `verify:release` run prints
   the gate's per-route table (route, class, raw bytes, gzip bytes,
   budget=null) into the verify log.
2. Record that table verbatim as the first entry in this evidence
   folder (`bundle-table-<candidate-sha>.md`), with the CI run URL.
3. Populate `scripts/presentation-bundle-budgets.json` from it:
   - `classes.public` := the ratified budget — **150,000** gzip bytes
     (the Dec-10 ratified ≤150 KB initial public JS per ordinary
     public route) — NOT the measured value. If a route's first
     measurement exceeds the ratified budget, that is a FAIL the gate
     must show, not a number to raise: per the budgets file's own
     header, budgets ratchet DOWN deliberately and are never raised to
     make a failing gate pass without recording why in PERF evidence.
   - `classes.app` / `builder` / `builder-preview` / `payload-admin` /
     `rooms` := set from the first table at measured × 1.1 (headroom
     for ordinary churn), rounded down to the nearest 1,000 — these
     classes carry no ratified number, so the first table is their
     baseline; record the derivation in the same commit.
   - `routes` := leave empty except any route whose first measurement
     is an outlier within its class (>1.5× the class median); give it
     an exact-route budget at its measured value so regressions show.
4. Every later change to the budgets file states, in its commit
   message, which direction each value moved and the evidence (a new
   table) that earned a reduction. An increase requires an owner-
   visible note in PERF evidence — never a silent edit.
5. The ≤150 KB verdict itself stays **UNMEASURED** until step 1's CI
   run completes on a candidate; this procedure does not manufacture
   the number locally (this rig class cannot complete the build).

## Table skeleton (for the first recorded table)

| Route                                                                 | Class                                                            | Raw JS (B) | Gzip JS (B) | Budget (B) | Verdict |
| --------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------- | ----------- | ---------- | ------- |
| _(one row per route the build emits a client-reference manifest for)_ | public / app / builder / builder-preview / payload-admin / rooms |            |             |            |         |

Plus, recorded with the table: candidate SHA, CI run URL, build
duration, and the leakage section of the gate output (expected: no
forbidden library on any public route; Puck present on the builder
route).
