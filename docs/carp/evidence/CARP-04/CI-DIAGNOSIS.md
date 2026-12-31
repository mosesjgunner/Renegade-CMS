# CARP-04 CI failure — diagnosis and validator repair

**Failure:** CI run 52866865201 on main `0c61968b` (merge of PR #453, CARP-04) failed with exactly one failing test: `tests/integration/app-pro-native-grants.integration.test.ts` → "uses revocable staff passkey session, never reader cookies or caller-supplied actor IDs", assertion at line 5654 — the staff jobs listing did not contain the multi-recipe variant job's id. The previous head `9f2dfffa` was green in full (run 52859077772). No CARP-04 suite and not med-03 failed.

## Mechanism (CARP-04-caused, proven)

CARP-04 changed the variants idempotency key in `src/modules/media/variants.ts` (`queueAssetVariantGeneration`): the recipe-fingerprint join in the key changed from `,` to `+`. That change is load-bearing — a comma makes the key an illegal drizzle JSON-query value (`/^[\w @.\-+:]$/` safe set), which is what silently defeated the dedupe pre-check and produced the med-03 500 repaired by PR #451. Reverting it would re-break med-03.

The staff jobs listing validator in `src/modules/app-builder/native-staff-job-actions.ts` reconstructs the expected key for every `media-variant-generate` row inside `valid()` — and it still used `.join(',')`. Every multi-recipe variants job queued by post-CARP-04 code therefore failed `valid()` and was silently excluded from the staff listing. A codebase sweep confirms that line was the only place outside `variants.ts` that reconstructs this key; both sides sort the recipe keys identically, so the separator was the only divergence.

The CI payload matched the mechanism point for point: the all-recipes job (separator present in its key) absent from the listing; the single-recipe job (one-element join — no separator, key identical either way) present; the waveform-peaks job unaffected.

## The fix (this delivery)

One line in `src/modules/app-builder/native-staff-job-actions.ts` (line 219): the validator's key reconstruction now joins with `+`, matching `variants.ts` exactly. No CARP-04 file changed; the failing test's assertions are untouched.

## Verification (local, branch `app-validator-key-fix`, base main `587210bf`)

Base note: main had advanced past `0c61968b` by the merge of PR #449 before this repair was built; the defect and both key sites were verified present and unchanged at the new head.

- **Control run (closes the diagnosis lane's open reproduction gap):** the test file run WITHOUT the fix failed at exactly line 5654 (`expect(JSON.stringify(listing.data)).toContain(variant.id)`) — 1 failed / 5 passed, ~49s. The dynamic reproduction now matches CI.
- **Proof run:** with the fix, the full file passes **6/6**. The target test itself takes ~63.5s on this box, which exceeds the integration runner's 60s per-test cap, so the passing run used a raised local test timeout (240s) with runner-identical environment and a fresh migrated + seeded acceptance database. The cap is a box-speed artifact: on CI's runner the same full test body passed within limits on `9f2dfffa`. Three standard-runner attempts on this box timed out at 60s with no assertion failure.
- **Regression:** med-03-variants, med-01-upload-sessions, and carp04-derivative-lifecycle integration — 3 files, **8/8 pass**. CARP-04 unit contracts — **11/11 pass**.
- **Full unit suite:** 667 files / **6,124 tests, all pass** (6,120 at CARP-04 + 4 from PR #449's GUI tests on the new base).
- **Format / lint / typecheck:** prettier and eslint clean on the touched file; full typecheck passes.

## Environment notes

- PostgreSQL was down after a VM replacement and its data directory was empty; the test role and both acceptance databases were recreated, then migrations (268/268) and the fixture seed were applied per the standard recipe before every proof attempt.
- The account storage quota (EDQUOT, errno −122) interrupted two runs mid-flight, surfacing as upload write/rename failures inside the tests — environmental, not code. Headroom was restored by clearing npm/cache stores, removing one clean merged worktree checkout (its branch ref persists), and clearing `node_modules` from one merged tree; runs after that point were quota-clean.
