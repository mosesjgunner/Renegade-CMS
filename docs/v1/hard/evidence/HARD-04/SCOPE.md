# V1-HARD-04 — AI execution governance (RAI-00 / RC4-08) — SCOPE

Lane: V1-HARD-04, from `v1-hardening-master-plan-adopted-2026-12-05.md`
§HARD-04. Analysis base candidate: GitHub main
`70f451f207359d9becb089e872152431efd1323e`. Implementation base:
the lane branch `v1-hard-04-ai-governance` was rebased onto GitHub
main `ac31fa0` (merges of PRs #227–#231) before any change; every
anchor from the analysis was re-verified identical on the rebased
tree (none of the five merged lanes touched a HARD-04 surface file).

## Claims under test

HARD-00's STATE-OF-RECORD re-verified RC4-08's enforcement record in
code (gateway limiter fail-closed at dispatch, atomic DB limiter,
probe metering, durable tool seam guarantees) and carried exactly two
conditionals forward as **HF-03 (P2)**. This lane re-verifies HF-03
against code at the base candidate, closes it, and maps every
declared AI control to its enforcement point and negative test per
the HARD-04 acceptance rule (every declared required rate limit and
timeout maps to an executed negative test; a direct alternate path
cannot bypass; blocked requests produce no external effect):

1. **HF-03 half 1 — keyless `required` idempotency in an in-memory
   runtime:** a tool seam that executes a keyless call for a manifest
   declaring `idempotency: 'required'` defeats the durable seam's
   refusal and the idempotency contract.
2. **HF-03 half 2 — gateway rate limiter conditional on the caller:**
   `AiExecution.rateLimit` is optional and the gateway enforces it
   only `if (input.rateLimit)`; a declared, required per-connection
   limit must be enforced at dispatch, not forwarded voluntarily by
   each caller.
3. **F-2 — unmetered probe egress (found by this lane's inventory):**
   the integrations reconcile action calls `testAiProvider` without
   its optional `meter`, performing discovery + two provider
   completions with no rate-limit consumption — HF-03's second-half
   pattern at a second seam, with a live caller.

## Inventory scope

Tool manifests, the model-completion gateway and its adapters, probe
/discovery paths, all agent tool dispatch seams (durable, in-memory
fallback, extension runtime), direct/internal calls, async jobs, and
HTTP routes — declarations versus actual runtime checks for:
authenticated actor/site/tool authorization, schema validation, tool
allowlists, destination constraints, per-actor/site/tool rate
limits, concurrency caps, payload/output limits, timeout/deadline
and cancellation, idempotency binding, approval gates, token/cost
budgets, and audit persistence.

## Exclusions and boundaries

- The only mounted production tool remains the read-only
  `content.draft.read` (route action `agent.draft-read`);
  `payments.refund` and `content.draft.propose_change` manifests
  exist but are unmounted. This lane mounts nothing new.
- No live provider calls: all proof runs against fixtures/sinks.
  Provider cost figures remain caller-declared where the code treats
  them so; the authoritative concurrency-safe budget control is the
  proposals route's DB lease (unchanged).
- Owner decisions: none enacted. Filed-not-fixed remainders
  (F-3…F-7) carry named owners in RESULT.md. F-3 was taken as the
  lane's stretch item and closed; F-4/F-5 belong to HARD-06/HARD-05;
  F-6/F-7 are recorded in RESULT.md.
