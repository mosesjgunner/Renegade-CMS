# SOI-09 — Analytics test fix (repair pass R1)

Built 2026-12-25 on fresh GitHub main `83830842` (SOI-12
#388 merged), branch `soi09-analytics-test-fix`. Test-only
change: no product code touched, no baselines touched.

## The failure

PR #388's CI went red on
`tests/integration/soi09-analytics.integration.test.ts`
while the identical head passed the other verify run. The
failing assertions were whole-document substring checks:

```ts
expect(JSON.stringify(report.platform)).not.toContain('9999')
expect(JSON.stringify(report.platform)).not.toContain('777')
```

`9999` and `777` are the fake adapter's marker metrics
(views: 9999, saves: 777) that the Facebook support matrix
filters out, so they must never appear in the report. But
the serialized report also contains random account UUIDs,
and the red run's UUID `…9a60-77730547f16e` contains `777`
as a substring by chance. Every metric in the report
behaved correctly; the assertion itself was probabilistically
flaky, not the product.

## The fix

The substring assertions are replaced with structured
assertions on the metric values themselves: the test walks
every network section of `report.platform` — per-post
metric cells, per-network totals, and account metrics —
collects every `reported` cell's numeric value, and asserts
none of them equals 9999 or 777. The honesty intent is
preserved exactly: support-matrix marker metrics never
appear **as metric values** in the report. Marker digits
inside an identifier no longer trip it.

Leak-catching was demonstrated with a scratch test (run,
then deleted): a report whose only `777` is inside a UUID
passes the new assertion shape, and a report with 777 /
9999 leaked as actual metric values fails it.

## Verification (local, on the final tree)

- Environment: PostgreSQL 16 cluster was down after a VM
  replacement and the `renegade` role / acceptance databases
  were gone; both were recreated from `18b-mig.env`, and a
  fresh migrations run built the
  `soi09fix_release_acceptance` database (fresh migration
  acceptance: PASS).
- Fixed test file, repeated: **8 consecutive runs** of
  `tests/integration/soi09-analytics.integration.test.ts`
  on the migrations-built database — **8/8 runs PASS**
  (8 tests each). A single pass would prove nothing against
  a probabilistic flake, hence the repeat count.
- Neighbour integration suites, one run on the same
  database: SOI-07 listening 14/14, SOI-08 AI-assist 9/9,
  SOI-10 advocacy 13/13, SOI-12 release 9/9 — **45/45 PASS**.
- Typecheck: PASS (4096 MB heap, the prior SOI passes'
  setting; the default heap OOMs on this VM).
- Format (`prettier --check .`, repo-wide as CI runs it):
  PASS. Lint on the changed file
  (`eslint --max-warnings=0`): PASS.
- Regression ratchets (`check:regression`): PASS — no
  baseline flagged, none edited (presentation-bundles
  ratchet SKIP, as always without a local build tree).
- Production build: NOT RUN locally — CI is the arbiter.

## Cousin fix — the '503' false-pass (added later, same branch)

Cosmo's flake sweep of the test suite found one more
instance of the same family, this one a false-PASS rather
than a false-fail:
`tests/integration/rc03-restart-recovery.integration.test.ts`
asserted

```ts
expect(attempts.docs.some((attempt) => JSON.stringify(attempt.outcome).includes('503'))).toBe(true)
```

The test's intent: the fake inbox deliberately returns
HTTP 503 on every delivery attempt, and at least one
recorded attempt outcome must reflect that 503. But the
substring check runs over the whole serialized outcome,
so any '503' digit run anywhere in it satisfies the
assertion without the 503 behaviour being recorded — an
unrelated error string containing e.g. '15030' passes it.

The recorded outcome's actual shape
(`src/modules/network/tasks.ts`) is `{ status: number }`
on success and `{ error: string }` on failure, where the
503 path throws `Remote inbox returned 503.` and records
that message. The assertion now checks those fields
directly: some attempt's outcome has `status === 503`,
or its `error` field contains `Remote inbox returned
503`. Intent preserved; unrelated digit runs no longer
satisfy it. Negative control (predicate evaluated on
synthetic outcomes): genuine 503 error outcome — old
pass / new pass; genuine 503 status outcome — old pass /
new pass; unrelated error containing '15030' — old PASS
(the false-pass) / new fail; success outcome
`{ status: 200 }` — old fail / new fail.

### Cousin verification (local)

- Fixed file, repeated on the same migrations-built
  database: 16 runs of
  `tests/integration/rc03-restart-recovery.integration.test.ts`.
  Runs 1–3 and 6–16 fully green (2/2 tests each) — that
  is 11 consecutive green runs (6–16) with the fixed
  assertion exercised and passing in every captured run.
  Runs 4 and 5 (an early back-to-back loop whose logs
  captured only the summary line) each reported exactly
  1 of 2 tests failed; which test, and why, was not
  captured and could not be reconstructed. A control of
  6 runs against the ORIGINAL (pre-fix) file was 6/6
  green, so the two lost failures are not attributable
  to this change from the evidence available; they are
  recorded here as unexplained, not waved away. Other
  build lanes were running on this VM during the loop,
  and both tests in the file are timing-sensitive (job
  races, fixed sleeps).
- Neighbour integration suites (one run, same database):
  federation-inbox-retry 1/1, federation-inbox-site-binding
  green, rc03-core-orchestration 4/4 — all PASS.
  rc322-federation-demo FAILED at suite level (all 12
  tests skipped) with `Canonical origin host "localhost"
conflicts between site … and site …` — leftover site
  rows in the shared acceptance database from repeated
  runs. It failed identically against a schema-only fresh
  database copy, so it is pre-existing and unrelated to
  this test-only change; recorded, not fixed here (out of
  this pass's scope).
- Typecheck: PASS. Format on the changed files: PASS;
  lint on the changed test file: PASS. Regression
  ratchets: PASS — no baseline flagged, none edited.
- Production build: NOT RUN locally — CI is the arbiter.

## Honest gaps

- Production build is CI's verdict, not a local one.
- The repeat runs prove the flake's mechanism is gone for
  the UUID-substring failure mode; they cannot prove a
  negative about unrelated future flakes in the same file.
- The cousin fix's runs 4–5 each lost one test with the
  detail uncaptured (see above); 11 consecutive green
  runs followed, but the two failures stay unexplained
  rather than explained away.

## Recomposition — the SOI-09 half landed independently (2026-12-25)

After R1 was delivered as PR #393, the dots merged PRs
#391, #392, and #394. The SOI-09 fix arrived with **PR
#391** (merge `3c08561f`; branch-head commit `89838482`,
"Fix SOI-09 metrics assertion to ignore legitimate
identifier digits"), independently fixing the same flake.
#393 then conflicted with main on
`tests/integration/soi09-analytics.integration.test.ts`,
so this branch was recomposed onto fresh main `305e2018`:

- **The SOI-09 file takes main's version wholesale.** The
  dots' fix was verified from the code before deferring
  to it: the whole-document substring assertions are
  gone; the seeded post's `remoteId` is deliberately
  `soi09-fb-post-777-9999-${nonce}` and asserted
  verbatim, proving identifiers may legitimately contain
  the marker digits; and for views / saves / comments /
  shares, both the per-post cell and the per-network
  totals cell are asserted
  `{ status: 'unavailable', reason }` with **no `value`
  property at all**. That is the honesty property this
  pass exists to protect — the fake adapter's marker
  metrics never surface as metric values — asserted, for
  those cells, more strictly than R1's version (no value
  of any kind, not merely a value unequal to 9999 /
  777). R1's broader sweep (collecting every `reported`
  value across all networks and account metrics and
  excluding 9999 / 777) is not carried over: the markers
  can only enter this report through the cells the dots'
  assertions pin down, so nothing that matters is lost.
  Verdict: equivalent where it counts. R1's SOI-09 change
  is dropped, not blended or "improved"; the file on this
  branch is byte-identical to main's (blob `e1b379a9`).
  No credit is claimed here for the dots' fix — the
  sections above remain as the record of R1's own build
  and verification, and this section supersedes them for
  the SOI-09 half.
- **What remains of R1 / #393 is the RC-03 cousin fix.**
  Main had not touched
  `tests/integration/rc03-restart-recovery.integration.test.ts`
  (verified by `git log` over the range), so the fix
  from commit `59902697` carries over unchanged. The
  branch's delta against fresh main is exactly two
  files: that test and this note.

### Recomposition re-verification (local, on the recomposed tree)

- Environment: dedicated migrations-built database
  `r1recompose_release_acceptance`; fresh migration
  acceptance PASS (full chain on fresh main). Suites ran
  one at a time, after the CSI-05B lane's full-suite run
  finished — no other lane's suites were active.
- RC-03 fixed file, repeated: **5 consecutive runs**,
  2/2 tests PASS each — 5/5.
- SOI-09 file (main's version, unmodified): 3 runs,
  8/8 PASS each — the dots' fix is green here too.
- Neighbour integration suites (one run each):
  federation-inbox-retry 1/1, federation-inbox-site-binding
  12/12, rc03-core-orchestration 4/4 — all PASS.
- Typecheck: PASS (4096 MB heap). Format
  (`prettier --check .`, repo-wide): PASS. Lint on the
  changed test file (`eslint --max-warnings=0`): PASS.
- Production build: NOT RUN locally — CI is the arbiter.
