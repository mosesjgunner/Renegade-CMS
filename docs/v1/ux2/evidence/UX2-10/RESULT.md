# UX2-10 — Connections verify-first (UXF-023, UXF-024; audit contradiction C3)

- **Lane:** V1-UX-02 (UX Volume II) closure, UX2-10 scoped by the UX2-00 audit to the two
  verify-first findings only (RESULT.md §5 C3, §8 UX2-10 line; delta-ledger rows UXF-023,
  UXF-024). The full pack §UX2-10 inventory (AI Studio, modules, Web3/federation settings)
  was explicitly out of scope for this lane and was not expanded into.
- **Branch:** `v1-ux2-10-connections-verify`
- **Base SHA:** `195c715300c355e3acf16aae0c544cc0e84cdb25` (fresh `refs/gh/main`,
  Merge PR #314)
- **Resulting commit SHA:** recorded in the lane report (this file is committed in it).
- **Scope rule applied:** verify against current integrated code first; build only a
  verified gap, minimally, on the owning surface. `CreatorWorkspace.tsx` untouched.
  No secrets appear in this evidence.

## UXF-023 (P3) — OAuth "Revoke" reuses the "Safe Disconnect Confirmation" modal/title

**Verdict: CLOSED-WITH-EVIDENCE** — the conflation UX-12's RESULT claims to have removed
is genuinely gone in the integrated code, with one residual trigger-label gap found,
reproduced, and fixed in this lane (below).

Code evidence (all at base SHA unless noted):

- `src/modules/extensions/ConnectionsCenter.tsx` — the confirmation state is a two-kind
  union: `credentialReview: { kind: 'revoke-client' | 'disconnect-provider', connection }`
  (line ~111). No string `Safe Disconnect Confirmation` exists anywhere in `src/`.
- The shared shell is `src/modules/admin/OperatorActionReview.tsx` (a generic dialog:
  title + confirm label + children; it focuses Cancel by default and returns focus to the
  opener). The two kinds supply different content through it:
  - `revoke-client` → title `Revoke client credential?`, confirm label `Revoke credential`,
    copy: "This stops the client credential from authorizing new requests to Renegade. It
    does not remove content the client already created or change its remote account.",
    lists current scopes, and "To restore client access, issue a new credential."
  - `disconnect-provider` → title `Disconnect provider?`, confirm label
    `Disconnect provider`, copy: "Renegade will disable this connection locally and keep
    its existing records. This may interrupt future jobs. It does not necessarily revoke
    the credential at the provider; manage that separately if needed."
- Entry points set the kind correctly: the Clients tab "Revoke" button sets
  `kind: 'revoke-client'`; the overview card sets the kind from
  `conn.collection === 'api-clients' ? 'revoke-client' : 'disconnect-provider'`.
- Confirm dispatches distinct server actions in
  `src/app/(frontend)/api/admin/integrations/route.ts`: `revoke-client` sets
  `api-clients.revokedAt` and audits `client.revoked`; `disconnect-provider` runs
  `safeDisconnectProviderState` (`src/modules/integrations/service.ts`, audit action
  `connection.disconnected`), purges the usable credential per collection family, and
  preserves canonical records. Neither claims remote revocation.
- Existing proof: `tests/integration/integrations-admin-api.integration.test.ts`
  ("revokes machine client safely"; "safely disconnects provider, clearing secret
  reference and preserving canonical data") — run in this lane, see Commands.

### Residual gap found and fixed (verified, minimal)

Reproduction: in the Connections overview tab, an `api-clients` row's trigger button was
hard-coded `Disconnect` even though it opens the revoke flow — the trigger label still
conflated the two actions the modal now separates (the Clients tab trigger correctly says
"Revoke"). The new regression test failed on exactly this assertion before the fix
(8 passed / 1 failed) and passes after.

Fix (one line, owning surface only): the overview trigger now renders
`{conn.collection === 'api-clients' ? 'Revoke' : 'Disconnect'}` in
`ConnectionsCenter.tsx`. No modal, action, or server behavior changed.

Regression: `tests/unit/ux210-connections-verify.test.ts` (9 tests) asserts the state
union, both titles/confirm labels, both consequence copies, the absence of the old shared
title, the kind-correct trigger label, the distinct dispatched actions and audit
outcomes, and the UXF-024 labeling/config assertions below.

## UXF-024 (P3) — GraphQL playground route ships unlabeled in-product

**Verdict: CLOSED-WITH-EVIDENCE** — the treatment UX-12's RESULT describes (labeled
developer tool; no GraphQL access-policy change) is what the integrated code does. This
is the config decision UX-12 made at the labeling seam; no owner decision is outstanding
and nothing was built for this finding in this lane.

Exact current state:

- The route is stock Payload plumbing:
  `src/app/(payload)/api/graphql-playground/route.ts` is a two-line re-export of
  Payload's `GRAPHQL_PLAYGROUND_GET(config)`.
- `src/payload.config.ts` contains no `graphQL` override — in particular no
  `disablePlaygroundInProduction: false`. Payload's own default
  (`node_modules/payload/dist/config/defaults.js`) is
  `disablePlaygroundInProduction: true`, and Payload's playground handler returns 404
  when that flag is set in production. So the playground serves only outside production,
  by Payload default, unchanged by Renegade.
- The only in-product reference in `src/` is
  `src/modules/admin/CapabilityCenter.tsx` (line ~220): the link text is
  "GraphQL playground (developer tool)", followed by "explore the API when the playground
  is enabled. It does not change API permissions." — labeled, conditional, and truthful
  about permissions, matching UX-12's RESULT wording ("the labeled developer-only-use
  GraphQL playground… does not change GraphQL access policy").

## Passed-surface notes (one line each, no work done)

- Rotate-secret modal in `ConnectionsCenter.tsx` already branches its copy and dispatched
  action on `api-clients` vs other collections, consistent with its filed state.
- `CapabilityCenter.tsx` is the sole in-product GraphQL reference found in `src/`; no
  unlabeled playground link exists on any other surface traced.

## Commands and results (final tree, run serially)

- `npm ci` — exit 0, 877 packages added.
- Regression fail-before: `npx vitest run tests/unit/ux210-connections-verify.test.ts` —
  1 failed / 8 passed (only the overview trigger-label assertion failed).
- Regression pass-after + targeted unit: `npx vitest run
tests/unit/ux210-connections-verify.test.ts tests/unit/ux12-capability-review.test.ts
tests/unit/integrations-operational-ux.test.ts tests/unit/capabilities.test.ts` —
  4 files, 46 tests, all passed.
- Integration: dedicated DB `ux210_integrations_release_acceptance` created fresh;
  `npm run db:migrate` — 196/196 migrations applied; then
  `node scripts/run-integration.mjs tests/integration/integrations-admin-api.integration.test.ts`
  — 1 file, 15 tests, all passed.
- `npm run format:check` — PASS ("All matched files use Prettier code style!"), rerun on
  the final tree including this file.
- `NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck` — PASS, exit 0.
- `npx vitest run tests/unit` (canonical scope) — 525 test files, 4685 tests, all passed.
- Production build — **NOT RUN** (rig constraint: production builds OOM on this VM; CI
  arbitrates), per lane instructions.
- Browser/standalone journeys — **NOT RUN** (require a production build; rig), per lane
  instructions. Verdicts rest on source trace plus the unit/integration proofs above.

## Verdict summary

- UXF-023: **CLOSED-WITH-EVIDENCE** (modal distinction already integrated; one residual
  trigger-label gap reproduced, fixed, regression-guarded).
- UXF-024: **CLOSED-WITH-EVIDENCE** (labeled developer tool; Payload production gating by
  default; labeling-seam config decision already made by UX-12 — no owner-decision item).
