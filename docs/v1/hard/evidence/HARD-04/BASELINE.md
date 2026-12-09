# V1-HARD-04 — AI execution governance — BASELINE

Pre-fix state, re-verified **against code** at base candidate
`70f451f207359d9becb089e872152431efd1323e` (static inventory; full
worker report: `~/workspace/rc3-wave3-logs/hard04-worker-a-report.md`),
and re-verified unchanged on the implementation base `ac31fa0`
after the lane's rebase. Where HARD-00's record and the code
disagreed, the code won.

## Name drift (HARD-03 lesson, again)

- At the analysis base there was **no `consumeDbRateLimit`** in the
  tree. The shared limiter seam in `src/modules/ai/rate-limit.ts` is
  `consumeRateLimit(payload, scopeKey, limitPerMinute, now?)` plus
  the factory `dbRateLimitConsumer(payload)`. (HARD-02's merge,
  PR #229, later added a `consumeDbRateLimit` to the same module;
  this lane uses the analysis-verified names throughout.)
- The mounted tool's manifest name is `content.draft.read`
  (`src/modules/extensions/agent-runtime.ts`, `RENEGADE_TOOL_MANIFESTS`),
  not `agent.draft-read` — that is the route action name
  (`src/app/(frontend)/api/admin/integrations/route.ts`).

## Execution surface (condensed)

- **Gateway:** `AiGateway.execute` (`src/modules/ai/gateway.ts`) is
  the only model-completion dispatch seam; exactly **one** production
  caller (proposals route). No async job, cron handler or queue
  worker calls the gateway or any adapter.
- **Probes bypass the gateway:** `testAiProvider`
  (`src/modules/ai/connections.ts`) calls adapters directly; its
  metering was an optional parameter checked as `if (meter && …)`.
- **Three tool seams:** durable `invokeDurableAgentTool`
  (`src/modules/integrations/agent-service.ts`), in-memory fallback
  `invokeInMemoryAgentTool` (same file), extension runtime
  `AgentToolRuntime.invoke` (`src/modules/extensions/agent-runtime.ts`,
  no production instantiation at this commit).

## HF-03 — re-verified CONFIRMED on both halves

**Half 1.** `AgentToolRuntime.invoke` had no branch on
`manifest.idempotency === 'required' && !options.idempotencyKey`:
after the permission check a keyless `required` call fell through
the dedupe-if-keyed block to execution. The in-code comment conceded
keyless calls "still execute here," and the rc408 unit test
_"dedupes idempotent calls within the run"_ asserted the keyless
execution as expected behaviour. A second test,
`tests/unit/extension-kernel.test.ts` _"proposes draft changes,
pauses dangerous tools, and audits denials"_, also exercised a
keyless `required` invocation incidentally (found during this lane's
gauntlet, not by the analysis). Correction of scope: the other two
seams both refused — `invokeInMemoryAgentTool` and the durable seam.
Blast radius at baseline was latent (no production instantiation),
so P2 stood as a seam defect ahead of any extension-tool mounting.

**Half 2.** `AiExecution.rateLimit` was optional
(`src/modules/ai/contracts.ts`) and enforcement was conditional:
`if (input.rateLimit)` (`gateway.ts`). Absent the field, dispatch
proceeded to the adapter race with no rate limiting and no refusal.
The sole production caller compensated (proposals route supplied it
exactly when an adapter exists, and the gateway returned
`no-provider` before the limiter block otherwise), so **no live
bypass existed at this commit** — but the declared, required
per-connection limit (`Ai.ts` `requestsPerMinute`, required,
default 60) was enforced by caller courtesy, not at dispatch. No
test executed the gateway without `rateLimit`.

## F-2 — unmetered reconcile probe (P2, live)

The integrations reconcile action called `testAiProvider({...})`
(`integrations/route.ts`) **without the `meter` argument**. Discovery

- two provider completions ran with zero rate-limit consumption,
  repeatable without bound by any authorized operator session — the
  declared 10/min probe ceiling (`AI_PROBE_REQUESTS_PER_MINUTE`)
  defeated at a live caller. The other two `testAiProvider` callers
  (connection create, retest) supplied meters; the `discover` action
  metered unconditionally at its route.

## Remaining baseline gaps (dispositions in RESULT.md)

- **F-3 (P3):** both in-memory tool seams scoped rate limits by
  `run.id`; a fresh run reset the window. Durable seam scopes
  site+actor correctly. **Closed by this lane (stretch).**
- **F-4 (P3):** durable idempotency lookup is `(tool, key)` only and
  the stored input is the literal `{}` — a key reused across
  targets/inputs replays the first output. Filed to HARD-06.
- **F-5 (P3):** no tool-_input_ schema validation at any seam
  (AI _output_ validation is real: `validateProposalOutput`).
  Filed to HARD-05.
- **F-6 (P3):** no concurrency cap at gateway/tool seams; the
  proposals route's 60 s budget lease incidentally serialises
  1-per-connection on that path only.
- **F-7 (informational):** `invokeIntegrationAgentTool` silently
  downgrades to the in-memory seam when `payload.db.pool` is
  missing — correct for test doubles, a silent loss of durable
  idempotency/audit if ever hit in production.

## What was already sound (checked, no change)

Gateway timeout cannot be extended by callers (`Math.min`);
limiter errors fail closed in the gateway, durable seam and discover
route; unparseable tool rate-limit declarations fail closed in all
three tool seams; timed-out durable calls are recorded
`outcome_unknown` and never re-executed; the mounted
`agent.draft-read` route derives manifest, grants, and target
server-side; adapters re-validate endpoints on every call; timeout
semantics are honest (timeout ≠ cancellation, recorded as unknown
outcome).
