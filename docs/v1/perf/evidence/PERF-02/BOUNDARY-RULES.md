# PERF-02 — Boundary rules

Lane: V1-PERF-02 (architectural boundaries and circular dependencies).
Candidate measured: `76a47a3cddc552a3a77c746e7fc3cb036fea8954`.
Aligned with the adopted V1 performance master plan §4 (target
architecture): retain the modular monolith; domains own their business
rules, data operations and public interfaces; Next.js routes and UI
orchestrate domain operations through narrow contracts; imports are
directional, with no accidental server/client crossings; accepted legacy
exceptions are ratcheted, not concealed.

## 1. Domain map

49 domains (Worker A, ANALYSIS-GRAPH.md §2, re-derived by
`scripts/check-boundaries.mjs`):

- 41 module domains: each `src/modules/<dir>`.
- `modules/(root)`: files directly under `src/modules/`
  (`module-registry.ts`, `payload-domains.ts`).
- Top-level areas: `app`, `collections`, `globals`, `hooks`,
  `migrations`, `scripts` (i.e. `src/scripts/`).
- 3 singletons: `payload.config.ts`, `payload-types.ts`, `proxy.ts`
  (each file directly under `src/` is its own domain).

## 2. Public surface

A domain's public surface is the set of files directly at its root:
`src/modules/<domain>/<file>`, `src/collections/<file>`,
`src/<area>/<file>`, `src/<file>` — including an `index.*` barrel at that
root. Anything deeper (`src/modules/<domain>/<subdir>/...`) is an
**internal**. One exception: `src/migrations/` is a generated migration
registry, not a domain surface — every file under it counts as internal
(it is the #1 internal target in Worker A's table).

In practice the tree has almost no domain-root `index.ts` barrels (16
`index.*` files exist under `src/modules`, all in subdirectories, max 9
re-exports, max fan-in 8 — no broad-barrel problem), so the public
surface is the domain-root files themselves, which is how the codebase
actually exposes itself.

## 3. Permitted-direction rules

1. **Routes/UI delegate to owning domains.** Files under `src/app`
   (route handlers, pages, panels) orchestrate; core business rules live
   in the owning domain's service modules. A route importing a domain's
   public surface is permitted; a route reaching into a domain's
   internals is a boundary exception (ratcheted, rule 3 below).
2. **Domains expose their root/barrel surface.** Cross-domain imports
   should address the target domain's public surface (§2). Extract a
   narrow public contract at the domain root when a needed helper lives
   in an internal; do not add a cross-domain service locator or a global
   abstraction layer (plan §4 / PERF-02 spec).
3. **No NEW cross-domain internal edges.** An internal edge that exists
   at the baseline is an accepted exception (EXCEPTIONS.md); a new one
   fails the boundary ratchet. Removing an internal edge requires
   shrinking the baseline in the same change.
4. **No new import cycles.** Enforced by the pre-existing RC4-14 cycle
   ratchet (`npm run check:import-cycles`,
   `docs/rc4/import-cycle-baseline.json`) — referenced here, not
   duplicated. Type-only imports are erased at compile time and cannot
   form an executable cycle; the cycle ratchet runs on the value graph.
5. **Client files stay client-safe.** A file whose first statement is
   `'use client'` must not directly import a server-only module:
   a `node:` builtin (or bare builtin specifier), the `server-only`
   package, `payload`, `@payloadcms/db-postgres`, `@payloadcms/next`,
   `src/payload.config.ts`, or any file under `src/migrations/`.
   `@payloadcms/ui` is Payload's client admin UI package and is NOT a
   violation. Transitive reachability from client files is watch-listed
   (EXCEPTIONS.md), not gated, until a production build's bundle
   analysis can verify it (PERF-07).
6. **Collections layering (pre-existing, RC2-DEBT-12).** A collection
   definition may import leaf helpers from modules; it must never import
   a module's service layer, tasks or registrar. The only
   modules → collections path is each domain's registrar. Documented in
   `src/modules/module-registry.ts` and enforced by
   `tests/unit/import-cycles.test.ts` + the RC4-14 ratchet (no SCC
   crosses `src/collections`).

## 4. Enforcement map

| Rule                                                | Enforcement                                                                                                                | Baseline / gate                                                                                                               |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| No new cross-domain internal edges; shrink-only set | `scripts/check-boundaries.mjs` (`npm run check:boundaries`) + `tests/unit/perf02-boundary-ratchet.test.ts`                 | `docs/v1/perf/boundary-baseline.json` (130 edges at 76a47a3)                                                                  |
| No direct client → server-only imports              | Same script + test (zero tolerance, not baselined)                                                                         | —                                                                                                                             |
| No new import cycles; justified clusters only       | `scripts/check-import-cycles.mjs` (`npm run check:import-cycles`) + `tests/unit/rc414-import-cycle-ratchet.test.ts`        | `docs/rc4/import-cycle-baseline.json` (8 clusters / 32 files after this lane's R4 resolution; 9 / 36 at the 76a47a3 baseline) |
| Registration order / Lean↔all parity               | `tests/unit/module-registry.test.ts` parity gate (V1-PERF-02)                                                              | `tests/fixtures/perf02-registration-golden.json`                                                                              |
| Collections layering                                | `tests/unit/import-cycles.test.ts` + RC4-14 ratchet                                                                        | —                                                                                                                             |
| Transitive client leaks (3 candidates)              | **Watch-listed, not enforced** — static candidates only; verification = production-build bundle analysis, owned by PERF-07 | EXCEPTIONS.md                                                                                                                 |
| Broad barrels                                       | **Watch-listed, not enforced** — measured narrow (max 9 re-exports, max fan-in 8); no rule needed today                    | ANALYSIS-GRAPH.md §4                                                                                                          |

Baseline placement note: the boundary baseline lives at
`docs/v1/perf/boundary-baseline.json`, not beside the RC4 baselines in
`docs/rc4/`, because it is a V1-program artifact owned by the PERF
ledger; the script's doc home and the evidence live under
`docs/v1/perf/`, so the baseline sits with them. The mechanism (pure
functions in the script, CLI entrypoint, shrink-only JSON baseline,
unit-test gate) follows the RC4-14 precedent exactly.
