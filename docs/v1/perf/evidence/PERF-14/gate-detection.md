# PERF-14 — gate-detection proofs

Plan acceptance requires the automated gates to _demonstrably_ detect
regressions, not merely to pass on a clean tree. Each proof below was
run on this lane's tree: introduce a safe synthetic regression, run
the gate, observe the rejection, remove the mutation, observe green.
All mutations were temporary files/records and are absent from the
delivery.

## Proof 1 — synthetic import cycle

Mutation: `src/modules/core/perf14-cycle-a.ts` and
`src/modules/core/perf14-cycle-b.ts`, mutually importing.

```
$ node scripts/check-import-cycles.mjs
Import-cycle ratchet: FAIL (1 problem(s))
  - NEW import cycle not in the baseline:
    ["src/modules/core/perf14-cycle-a.ts","src/modules/core/perf14-cycle-b.ts"]
    — break the cycle, or accept it deliberately via --write-baseline
    plus a justification
exit=1
```

After removing both files: `exit=0`.

## Proof 2 — synthetic undocumented privileged call

Mutation: `src/modules/core/perf14-priv-fixture.ts` exporting
`{ overrideAccess: true }`.

```
$ node scripts/scan-privileged-calls.mjs
  - NEW privileged call: src/modules/core/perf14-priv-fixture.ts uses
    overrideAccess (1) with no baseline entry
exit=1
```

After removing the file: `exit=0`.

## Proof 3 — forbidden dependency fixture (client → server-only)

Mutation: `src/modules/core/perf14-client-fixture.tsx` whose first
statement is `'use client'`, importing `payload` (boundary rule B,
zero tolerance).

```
$ node scripts/check-boundaries.mjs
  - client file imports server-only module:
    src/modules/core/perf14-client-fixture.tsx imports server-only
    package "payload" via "payload" — move the shared code to a
    client-safe leaf module
exit=1
```

After removing the file: `exit=0`.

## Proof 4 — record claiming an unevidenced pass

Mutation: a copy of `scripts/performance/regression-record.json`
with the `public-warm-p95` budget flipped to `status: "pass"` and its
reason/evidence removed (the "budget met because we said so" case).

```
$ node scripts/performance/check-regression.mjs --record /tmp/perf14-record-mutant.json
FAIL  regression record self-consistency — budget public-warm-p95:
      status pass without evidence
exit=1
```

Against the shipped record: `exit=0` (record consistent; privileged
calls, import cycles, boundaries and RC4 ledger ratchets all PASS;
presentation bundles SKIP with reason — no build tree).

## Not run

- **Oversized-bundle mutation against the presentation-bundle
  gate**: the gate verifies a production build tree (`.next`), which
  this rig cannot produce (build OOM). Mutating a build that does
  not exist would prove nothing; the gate executes against CI builds
  in `verify:release`, and its budget values lock at the frozen
  candidate (record exception EX-P14-1). The consolidated gate's
  behavior in the no-build case is itself verified above: SKIP with
  an explicit reason, never a pass.
