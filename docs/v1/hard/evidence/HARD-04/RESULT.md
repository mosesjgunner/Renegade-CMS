# V1-HARD-04 — AI execution governance (RAI-00 / RC4-08) — RESULT

## Verdict

**P0: 0. P1: 0.** No live critical/high issue was found; the
stop-and-report rule was not triggered. **HF-03 is CLOSED on both
halves** and **F-2 (the live unmetered-probe bypass, P2) is CLOSED**.
The stretch item **F-3 is also CLOSED**. The remaining findings are
filed forward with named owners rather than relabeled: F-4 → HARD-06,
F-5 → HARD-05, F-6 and F-7 recorded below. The inventory re-verified
every claim in code at the base before any change (see BASELINE.md).

Candidate: branch `v1-hard-04-ai-governance` rebased onto GitHub
main `ac31fa0` (merges of PRs #227–#231). No live provider calls:
all proof runs against fixtures/sinks. No owner decision was enacted
by this lane.

## Closure per fix

- **Fix 1 — HF-03 half 1 CLOSED.** `AgentToolRuntime.invoke`
  (`src/modules/extensions/agent-runtime.ts`) now refuses a keyless
  invocation of a manifest declaring `idempotency: 'required'`,
  immediately after the permission check and before the dedupe
  block, returning the same denial shape as the integration agent
  service's seams (`denied` run + `denied` tool call, executor never
  called). The comment that conceded the bypass is replaced with one
  describing the refusal. Keyed calls still dedupe; manifests that do
  not require a key still execute keyless. Proof
  (`tests/unit/rc408-ai-enforcement.test.ts`, 21/21):
  - _"dedupes idempotent calls within the run: same key executes
    once"_ — the keyless tail that previously asserted the bypass is
    flipped: keyless `required` now returns `denied` and the
    execution counter stays at 1; the keyed dedupe part is unchanged.
  - _"refuses a keyless required-idempotency call without executing"_
    (new) — dedicated case: `denied`, 0 executions.
  - _"refuses a keyless required-idempotency call for a
    payments.refund-shaped manifest before approval"_ (new) — pins
    the gate order (idempotency refusal ahead of the approval gate).
  - _"still executes keyless calls when idempotency is not required"_
    (new) — `supported` and `none` manifests still execute keyless.
  - One further test exercised the bypass incidentally and was
    updated to the new contract, intent preserved:
    `tests/unit/extension-kernel.test.ts` _"proposes draft changes,
    pauses dangerous tools, and audits denials"_ now passes
    idempotency keys for both `required` manifests (the
    propose-change completion and the refund approval-pause
    assertions are unchanged in meaning). This dependency was found
    by the full unit run, not by the analysis; a baseline control
    (base code + base test, 11/11 pass) confirmed the failure delta
    was exactly the intended behaviour change.

- **Fix 2 — HF-03 half 2 CLOSED.** The gateway limiter is now
  structural. `AiExecution.rateLimit` is a **required** field
  (`src/modules/ai/contracts.ts`, doc comment updated). In
  `AiGateway.execute` (`src/modules/ai/gateway.ts`) the limiter
  block is unconditional, and a runtime-absent limiter (a JS caller
  bypassing the type) is refused with the existing `rate-limited`
  result shape **before any adapter invocation** — zero egress.
  Supplied-limiter behaviour is byte-for-byte the prior behaviour:
  same scope key (`ai:<connectionId>:<siteId>:<actorId>:<task>`),
  fail-closed on consumer throw. The sole production caller, the
  proposals route, now supplies the limiter unconditionally
  (`requestsPerMinute: Number(connection?.requestsPerMinute ?? 60)`,
  `consume: dbRateLimitConsumer(payload)`); unconfigured-connection
  behaviour is unchanged because the gateway returns `no-provider`
  before the limiter block. Proof
  (`tests/unit/ai-gateway.test.ts`, 18/18): the shared `input()`
  factory now carries a `FixedWindowRateLimiter`-backed limiter, and
  the new negative test _"refuses dispatch without a rate limit
  consumer and never invokes the adapter"_ asserts the refusal with
  adapter call count 0. No existing test was deleted or converted.

- **Fix 3 — F-2 CLOSED (the live P2).** `testAiProvider`'s `meter`
  parameter is now **required** (`src/modules/ai/connections.ts`)
  and the consumption check is unconditional (the `meter &&` guard
  is gone); the refusal error is unchanged. The integrations
  reconcile caller (`src/app/(frontend)/api/admin/integrations/route.ts`)
  now passes
  `{ scopeKey: 'ai-probe:reconcile:<connectionId>:<userId>', limitPerMinute: AI_PROBE_REQUESTS_PER_MINUTE, consume: dbRateLimitConsumer(payload) }`
  built from the real call-site values (`body.connectionId`,
  `grant.user.id`). The other two production callers (connection
  create, connection retest) were re-verified on this tree to
  already supply meters; no other caller exists. Proof
  (`tests/unit/ai-adapters.test.ts`, 10/10): the four existing
  unmetered calls now pass a `FixedWindowRateLimiter`-backed
  `probeMeter()` helper, and the new negative test _"over-limit
  probe negative test: refuses before any provider egress when the
  meter is exhausted"_ asserts rejection with the probe-limit error
  and zero provider requests (the file's egress surface is the
  mocked `safeFetch`, asserted never called).

- **F-3 — CLOSED (stretch).** Neither in-memory tool seam scopes
  its rate-limit window by run any more. `AgentToolRuntime` scopes
  by `run.agentId` (the only stable identity an `AgentRun` carries;
  the window is per agent within the runtime instance), and the
  in-memory fallback in `agent-service.ts` scopes
  `${siteId}:${actorId ?? 'unattributed'}`, mirroring the durable
  seam verbatim. Proof: `tests/unit/rc408-ai-enforcement.test.ts`
  _"does not reset the rate-limit window for a fresh run of the same
  agent"_ (fresh run ids, same agent → third call rate-limited; a
  different agent executes), and
  `tests/unit/integrations-service.test.ts` _"scopes the in-memory
  rate-limit window to site and actor, not the run"_ (fresh run id,
  same site+actor → denied with no second execution; a different
  actor completes).

## Filed forward (not fixed here)

- **F-4 (P3) → HARD-06:** the durable idempotency lookup is
  `(tool, key)` only and the stored input is the literal `{}`; a key
  reused across targets/inputs replays the first call's output.
  Binding the key to the operation/input belongs with HARD-06's
  data-integrity scope.
- **F-5 (P3) → HARD-05:** no tool-_input_ schema validation at any
  seam (AI _output_ validation is real). Input trust boundaries are
  HARD-05's scope.
- **F-6 (P3):** no concurrency cap at the gateway or tool seams;
  only the proposals route's 60 s budget lease incidentally
  serialises 1-per-connection on that path. Recorded; no lane in the
  adopted plan owns seam-level concurrency caps yet.
- **F-7 (informational):** `invokeIntegrationAgentTool` silently
  downgrades to the in-memory seam when `payload.db.pool` is
  missing. Correct for test doubles; a fail-closed log/refusal for
  production-shaped payloads is a future hardening call, not made
  here.

## Gauntlet (coordinator-run on the final tree)

- `check:privileged-calls`: **PASS**, baseline unchanged — the scan
  matches `docs/rc4/privileged-call-baseline.json` exactly
  (overrideAccess 356 files / 2,544 occurrences; payloadDb 51/141;
  processEnv 101/266; adminRoute 81/81). No baseline regeneration
  was needed.
- `check:boundaries`: **PASS** (130 accepted cross-domain edges,
  shrink-only; 0 direct client → server-only imports).
- `check:import-cycles`: **PASS** (8 accepted clusters, no new
  cycles).
- `format:check` (repo-wide, pinned Prettier): **PASS**.
- `lint`: **PASS** (eslint, `--max-warnings=0`).
- `typecheck`: **PASS**.
- Unit suite (`vitest run tests/unit`): lane-surface files all pass —
  rc408-ai-enforcement 21/21, ai-gateway 18/18, ai-adapters 10/10,
  integrations-service 4/4, extension-kernel 11/11. Full-suite runs:
  run 1 (433/434 files, 3,652/3,653 tests) had exactly one failure —
  the extension-kernel test above, a Fix 1 contract dependency,
  fixed and re-verified. Run 2 on the final tree (432/434 files,
  3,651/3,653) failed only
  `tests/unit/comm-03-folded-comments.test.ts` and
  `tests/unit/comm-06c-digests-and-outbox.test.ts`, both on the 15 s
  test timeout; a **baseline control on the unmodified base
  `ac31fa0` in the same environment reproduced both failures
  identically** (2 failed / 38 passed for the pair), so they are
  pre-existing environment timeouts on the post-replacement VM,
  unrelated to this lane. Both had passed in run 1 on the
  pre-replacement box.
- Targeted integration
  (`tests/integration/rc408-ai-enforcement.integration.test.ts`):
  **NOT RUN** — environment, not code. Two VM replacements during
  the gauntlet wiped PostgreSQL; the single attempt reached an
  unmigrated shell database and failed at setup (PG `42P01`,
  all tests skipped), and the runtime's package-intent replay then
  held `apt-get update` against a dead mirror for 11+ minutes,
  blocking the rebuild. CI arbitrates this leg.
- Production build: **NOT RUN** — attempted once, solo; the build
  was OOM-killed during "Creating an optimized production build"
  (kernel OOM, 1 kill recorded), the standing local phenomenon on
  this VM class. Not retried, per lane discipline. CI arbitrates.
- Browser legs: **NOT RUN** (depend on the production build).

## Files changed

Production (7): `src/modules/extensions/agent-runtime.ts`,
`src/modules/integrations/agent-service.ts`,
`src/modules/ai/contracts.ts`, `src/modules/ai/gateway.ts`,
`src/modules/ai/connections.ts`,
`src/app/(frontend)/api/admin/ai/proposals/route.ts`,
`src/app/(frontend)/api/admin/integrations/route.ts`.
Tests (5): `tests/unit/rc408-ai-enforcement.test.ts`,
`tests/unit/ai-gateway.test.ts`, `tests/unit/ai-adapters.test.ts`,
`tests/unit/integrations-service.test.ts`,
`tests/unit/extension-kernel.test.ts`.
Evidence (4): this file, `SCOPE.md`, `BASELINE.md`,
`control-matrix.csv` under `docs/v1/hard/evidence/HARD-04/`.
