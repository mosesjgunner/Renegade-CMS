# RC4-08 — Analytics & AI: Result

Baseline: GitHub `main` at `6cc7af5` (PR #180 merge). Branch
`rc4-08-analytics-ai`. Per RC4 discipline, exit levels do not change in
this pass; the eight areas below move to **IN PROGRESS**. E3 claims
belong to RC4-16.

## The centerpiece: RAI-00 enforcement is now real

The November RAI audit found that the AI `ToolManifest` **declared**
rate limits, timeouts and idempotency requirements but **enforced
none** of them, and the standing rule was: no agent loop before
enforcement. This pass builds enforcement at the actual dispatch
seams and proves every declared limit with an executed negative test
(a refused request produces no provider/tool effect). The map below
is written to be reused verbatim as HARD-04's closure input.

### RAI-00 enforcement map

| Declared limit                                                                                      | Enforcement seam                                                                                                                                                                                                                                                                                                                                                                  | Negative test (executed)                                                                                                                                            |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per-connection request rate (new declaration: `ai_connections.requests_per_minute`, default 60/min) | `AiGateway.execute` (`src/modules/ai/gateway.ts`) — atomic fixed-window consume via `consumeRateLimit` (`src/modules/ai/rate-limit.ts`) after budget checks, before adapter dispatch; scope `ai:<connection>:<site>:<actor>:<task>`; limiter errors fail closed                                                                                                                   | Unit: (limit+1)th call returns `rate-limited`, adapter never invoked. Integration: connection at 1/min — second proposal persisted `rate-limited`, no provider call |
| Provider probe rate (10/min per actor+site)                                                         | `testAiProvider` meter parameter + connections route (discover / probe / retest all metered, 429 on refusal) (`src/modules/ai/connections.ts`, `src/app/(frontend)/api/admin/ai/connections/route.ts`)                                                                                                                                                                            | Unit (ai-gateway/connections suites) + code-path audit: every probe entry point passes a meter                                                                      |
| Tool rate limit (`ToolManifest.rateLimit`, e.g. `60/min`)                                           | Agent dispatch: in-memory runtime `FixedWindowRateLimiter` (`src/modules/extensions/agent-runtime.ts`); durable runtime DB window via `consumeRateLimit` (`src/modules/integrations/agent-service.ts`). Unparseable declarations fail closed                                                                                                                                      | Unit: (limit+1)th call `rate-limited`, executor not re-run; unparseable limit denied. Integration: DB-enforced 1/min — second call persisted `rate-limited`         |
| Tool timeout (`ToolManifest.timeoutMs`)                                                             | `executeWithTimeout` race (`src/modules/extensions/tool-enforcement.ts`) in both runtimes; a timeout is recorded `timed-out` with `outcome_unknown = true` — the tool may have acted, so the outcome is never rewritten as a plain failure, and a timed-out idempotency key is never re-executed                                                                                  | Unit: hanging executor → `timed-out` + `outcomeUnknown`. Integration: timed-out row persisted with `outcome_unknown`; retry with same key refused without executing |
| Idempotency (`ToolManifest.idempotency: required/supported`)                                        | Durable store: unique partial index on `(tool, idempotency_key)` in `agent_tool_calls`; replay returns the recorded output. Keyless `required` calls are refused by the durable seam. (Deliberate contract preservation: the legacy in-memory runtime still executes keyless `required` calls — its pre-existing characterization; the durable seam is the enforcement boundary.) | Integration: duplicate key across separate invocations executes once; keyless `required` call denied on the durable path                                            |
| Approval gate (`ToolManifest.approval`)                                                             | Both runtimes: approval-required calls persist/return `awaiting-approval` and execute only when the invocation carries `approved: true`                                                                                                                                                                                                                                           | Integration: awaiting-approval row persisted; resume without approval refused, with approval completes                                                              |
| Tool allowlist / permission (`ToolManifest.permission` + grants)                                    | Pre-existing scoped runtime checks, unchanged, now also gate the durable path (preflight runs before persistence)                                                                                                                                                                                                                                                                 | Pre-existing characterization suites (extension-kernel, rc321-agent-mount) stay green                                                                               |
| Cancellation                                                                                        | `AbortSignal` checked before dispatch in both runtimes; cancelled calls recorded `cancelled`                                                                                                                                                                                                                                                                                      | Unit: pre-aborted signal → `cancelled`, executor never runs                                                                                                         |
| Budget / token bounds (gateway, pre-existing)                                                       | Unchanged gateway budget checks now run before the new rate-limit consume, so a refused-by-budget call never burns rate budget                                                                                                                                                                                                                                                    | Pre-existing ai-gateway unit suite stays green                                                                                                                      |
| Payload/output bounds (gateway, pre-existing)                                                       | Unchanged: `maxInputTokens`/`maxOutputTokens` connection bounds + `validateProposalOutput` per-task validation, now also applied to operator-edited outputs (edit-before-apply) and to the two new intelligence tasks                                                                                                                                                             | Integration: invalid edited output → 400, proposal stays `ready`                                                                                                    |

Durable storage (migration `20261205_120000_rc408_ai_enforcement`):
`ai_rate_windows` (atomic upsert counters), `agent_runs`,
`agent_tool_calls`. The migration also registers the
`analytics-rollup-aggregation` job slug in both persisted
payload-jobs enums.

## Per-area results

### #34 Unified analytics — E2 → IN PROGRESS

Truthfulness defects found in audit and fixed (no fabricated or
placeholder metrics remain on the audited surfaces):

- **T1** Command-center health presented hard-coded 0s as measured
  values. Health inputs are now nullable end-to-end; unmeasured
  signals render **"Not measured"** with `unknown` severity. Queue age
  is computed from the real account queue; the remaining signals have
  no producer yet and say so.
- **T2** Finance reconciliation was tautological (reconciled = gross,
  100%). It now reports `reconciledMinor: null`,
  `providerReportedMinor: null`, `reconciliationRatePct: null` — no
  provider report is compared, and the UI says exactly that.
- **T3** The funnel duplicated landings as "impressions". The field is
  removed; the funnel is landings → engagements → conversions.
- **T4** Experiment variant labels hard-coded "(50%)"; they now render
  the real allocation.
- **T5** CRM observed clicks/conversions were hard-coded 0; they are
  now `null` / "Not measured" (no click-tracking producer exists).
- **T8** Consent rate counted per record; it now counts per subject
  (latest record per subject hash).
- **T9** A "Statistical Significance" heading claimed a test that was
  never run; retitled "Effect Sizes & Uncertainty Intervals (no
  significance test is run)" with per-variant rates and ±95%
  uncertainty rendered.

Event coverage: only 5 of 30 contracted event types were ever
emitted. The collect route already accepted them; `ConsentManager`
now also emits `click_internal`, `click_outbound` and `read_depth`
(25% milestones) inside the same consent gate as `page_view`.

Rollups: `analytics-rollups` was never written despite the registry
claiming rollup aggregation. New scheduled task
`analytics-rollup-aggregation` (daily, previous UTC day, per site)
writes real rollup rows from consent-reportable events.

### #35 Privacy-conscious personalization — E2/E1 → IN PROGRESS

Gap found: turning personalization off (while analytics stayed on)
did not reset the subject's experiment data. The consent route now
purges the subject's `experiment_exposure`/`experiment_conversion`
analytics events and experiment-events rows on personalization
opt-out; the analytics-off full purge is unchanged. No dark-pattern
mechanics were added; opt-out is immediate and total for the
personalization surface. Residual: the generic personalization
runtime's only production consumer remains the homepage surface
(pre-existing scope, unchanged by this pass).

### #36 Experimentation / A-B testing — E2 → IN PROGRESS

- The winner gate displayed guardrail warnings but did not enforce
  them. The winner route now recomputes `analyzeExperiment`
  server-side from recorded events at decision time; approval with
  warnings returns **409** unless the operator passes
  `overrideGuardrail: true`, and the override is recorded.
- Every decision (winner-selected, pause, stop) now writes an
  `experiment-analyses` audit row in the same transaction — the
  collection was previously never written.
- Pause/stop are first-class audited decisions (previously the only
  halt was an unaudited Payload edit; `stoppedAt` was never set).
- Only the canonical-named experiment could run publicly.
  `getActivePublicExperiment` is generalized: canonical name wins,
  else the latest non-draft configured experiment; the conversion
  goalKey resolves from the linked conversion-goal record instead of
  the hard-coded `'lead-contact-volunteer'` (kept only as the
  canonical fallback). A caller-supplied mismatched goalKey → 400; an
  experiment with no resolvable goal → 409.
- Integration journey proves: tiny-sample approval blocked (409),
  override recorded with `guardrailOverride: true`, rollback →
  pause decision, stop → state `stopped` + `stoppedAt` set, decision
  ledger `[pause, stop, winner-selected]`.

### #57 AI provider gateway — E2 (harness-bounded) → IN PROGRESS

- Rate limiting did not exist (not declared, not enforced). Now:
  per-connection `requestsPerMinute` (default 60, editable 1–600),
  enforced in the gateway (see enforcement map); probes metered at
  10/min. Gateway proposals carry a new `rate-limited` status,
  persisted like other refusals.
- Provider data-trade disclosure (from the filed free-tiers research,
  Dec 3): `providerDisclosureForEndpoint` states, next to the connect
  form and on each connection, what the provider does with prompts —
  Google AI Studio trains on free-tier prompts; Groq does not retain
  inference data by default; OpenRouter routes to upstreams; Mistral
  trains by default with a console opt-out; Cloudflare does not
  train; loopback endpoints are local. No hard-coded limit numbers
  (free-tier limits change without notice).
- **NOT VERIFIED:** live hosted-provider journey — blocked on the
  owner's BYO keys. Gateway streaming: the gateway remains
  non-streaming single-shot (declared honestly; no streaming claim is
  made anywhere). "Sign in with ChatGPT" plan-connect: NOT BUILT —
  blocked on the owner's OpenAI open-source client registration;
  Claude stays BYO-key per the settled research (no subscription
  OAuth exists for third-party tools). Renegade takes no cut of raw
  AI access and never resells/white-labels it — unchanged.

### #58 AI writing tools — E2 (harness-bounded subset) → IN PROGRESS

- Edit-before-apply was missing (a named E3 subclaim). The proposal
  decision route now accepts `edit-apply` with an edited output: the
  edit is re-validated against the task contract
  (`validateProposalOutput`), applied, and the application record
  carries `editedBeforeApply: true` plus the edited output. AiStudio
  exposes the editor and an "Apply edited proposal" action.
- Integration journey: invalid edit → 400 and the proposal stays
  `ready`; valid edit applies the edited values.
- **NOT VERIFIED:** live hosted-provider proof — blocked on owner
  BYO keys (loopback fixture evidence only, as before).

### #59 AI content intelligence — E2/E1 → IN PROGRESS

- Taxonomy and related-links were catalog-only (E1). Both are now
  real workflow tasks: taxonomy loads the site's own vocabulary
  (categories/topics/tags) as prefixed context sources; related-links
  loads same-site published public content (excluding self) as
  candidates. Apply re-validates membership against freshly
  recomputed sets — a proposal can never write a term or link from
  another site. Integration journeys prove both applies end-to-end
  against the loopback provider.
- Cross-site authorization gap fixed: the heuristic SEO suggester's
  accept route checked staff role only; it now requires a site grant
  for the content's site (404/403 otherwise).
- **NOT VERIFIED:** live hosted-provider proof — owner BYO keys.

### #60 AI agent system — E1 → IN PROGRESS

- There was no durable run/step store, approval was ephemeral, and
  idempotency lived in a per-request in-memory Map (≈ no dedupe).
  Now: durable `agent_runs`/`agent_tool_calls` persistence when a
  Payload instance with a database pool is supplied, durable
  idempotency replay, persisted approval resume, DB rate limiting,
  timeout with `outcome_unknown`, cancellation — see the enforcement
  map. The integrations route's mounted tool now passes `payload`,
  `actorId` and the request's abort signal into the durable path.
- Integration proves: replay without re-execution, approval
  persist/resume, DB rate-limit refusal, timed-out call never
  re-executed.
- Residual (product decision, not a defect): no production
  _mutating_ agent tool is mounted yet — the mounted tool remains
  the read-only draft tool. The enforcement boundary is built and
  proven so a mutating tool can be mounted under it.

### #61 Translation & localization — E2 → IN PROGRESS

No product change in this pass (the pass plan assigns #61's build
weight to RC4-12; this pass audited the AI-adjacent surface). The
grammar BYO leg was assessed as this area's AI acceptance test (see
below). Standing state, stated honestly:

- **NOT VERIFIED:** live translation provider — the only adapter
  remains the simulated fixture (blocked: owner provider account).
- Residual: the localization workflow engine keeps run state in
  memory (not durable); the reader-fallback behavior is
  interpretation-dependent. Both are named here for RC4-12/16.

## Grammar BYO acceptance test

The grammar engine's BYO-model deep layer is unmeasured by design.
Both corpora are now hash-pinned in `tests/unit/grammar-deep.test.ts`
(tuning corpus pinned this pass:
`b62d9de5b8510d278a3df3a0735542c4dce863fd3fbe3e14a57a2d70781d3f62`;
the blind corpus pin from PR #168/#170 verified unchanged). **The
BYO run itself is NOT RUN by design**: no local model runtime exists
on this machine, and scoring a stub would be a fabricated number.
The gateway work makes the run executable the moment a local
provider (e.g. the owner's Ollama) is configured; the score must be
recorded then, untuned.

## Gauntlet (CI order, local)

- Fresh migrations: **PASS** (incl. the new RC4-08 migration).
- Seed: **PASS**. Upgrade migrations: **PASS** (zero data loss).
- format:check (repo-wide, pinned Prettier): **PASS**.
- Lint: **PASS**. Typecheck: **PASS**.
- Unit: **392 files / 3347 tests, all passed** (17 new RC4-08 unit
  tests in `tests/unit/rc408-ai-enforcement.test.ts`).
- Integration (full suite): **152 files passed, 1 failed on first
  run — the failure was this pass's own registration miss (the new
  rollup task slug missing from the persisted jobs enums), fixed in
  the migration; re-run of the affected files: PASS. Final full-suite
  tally before the fix: 875 passed / 1 failed / 15 skipped (891).**
  New RC4-08 integration file: 11/11 passed.
- Production build: **OOM-killed locally** at "Creating an optimized
  production build" on this ~6 GB VM (expected; the standing local
  limitation). CI arbitrates the build.
- Browser gate: CI arbitrates (not run locally).

Environment note: the VM was replaced mid-run; PostgreSQL 16 was
reinstalled and the acceptance databases recreated (stock
`max_locks_per_transaction=64`, untouched), after which the
migration/seed/integration steps above were re-verified end-to-end.

## Owner decisions / blockers (unchanged, named plainly)

- Live AI provider legs (#57/#58/#59): owner's BYO keys.
- ChatGPT plan-connect: owner's OpenAI open-source client
  registration.
- Grammar BYO corpus score: a configured local model runtime.
- #61 live translation provider: owner's provider account.
