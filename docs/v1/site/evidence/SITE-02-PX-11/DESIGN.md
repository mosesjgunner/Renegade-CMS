# SITE-02 PX-11 — Design: template capability preflight and install

**Packet:** PX-11 (deps PX-01, PX-03, PX-08, PX-09 — all merged).
**Base:** fresh GitHub main `75f67e1b` (merge of PR #296).
**Governing texts:** draft §8 PX-11 row ("Extend existing starter/theme
preflight and lifecycle after contract agreement. Prove install plan,
module-off recovery, optional provider config, protected updates,
rollback"), draft §6 capability preflight, §9 gates; adoption
reconciliation (NOT 1.0 scope; PERF budgets govern; D1 catalog 50–100;
D5 light spot-check listing); CX-00 gap ledger (substrate traced:
`api/layouts/templates/`, theme package preflight in `lifecycle.ts`;
scope EXTEND not NEW).

## 1. What exists, and the one dishonest seam

The install lifecycle is already strong: `installStarter` runs under an
execution lock inside a database transaction (any failure rolls back
and removes staged media), journals the run through the recipe
execution ledger, refuses non-empty sites with an additive collision
plan, and `upgradeStarter` already implements protected updates
(pristine records refresh as drafts; customized records are preserved
and reported as conflicts). Theme packages have a real preflight
(`lifecycle.preflight` + `packages.validatePackage`).

The dishonest seam is in `provisionStarter` steps 8/9: when the
commerce collections are not registered (module off), products and the
donation campaign are **silently skipped** while the install reports
success — the starter's store and donate pages ship as shells. Draft
§6 forbids exactly this ("never … silently produce a nonfunctional
demo"). PX-01 built the declaration layer for this packet
(`ComponentDefinition.requiresModules`, documented in page-builder.tsx
as "Declarative metadata for the starter capability preflight
(PX-11)"), and components already declare it (form→forms,
newsletter-cta→newsletter, product-showcase→commerce,
video/audio→media-studio). Nothing consumed those declarations.

## 2. Design

### 2.1 Requirements declaration (starters/contracts.ts)

`StarterDefinition` gains a required `requirements` field:

- `presentation`: semver range the starter's layouts need, checked
  against `RENEGADE_PRESENTATION_VERSION` (the same `satisfies`
  discipline theme packages use).
- `requiredModules`: modules the starter cannot function without —
  absence is a **blocker**.
- `optionalModules`: modules that enrich the starter — absence is a
  **warning**.
- `requiredCollections`: collections that must be registered —
  absence is a **blocker** naming the owning module when one exists.
- `optionalProviders`: `{ id, label, nextAction }[]` — provider
  configuration the starter can use but does not need to install
  (e.g. a payment provider for live donations). Unconfigured is a
  **warning** carrying the declaration's exact next action. This is
  the mechanism PX-04 filed its appointment-CTA item forward to: a
  template that offers appointment booking declares the provider
  requirement and preflight surfaces it, instead of installing a dead
  button. (No appointment component ships in this packet; the
  declaration + evaluation mechanism is the deliverable, fixture-proven
  with a synthetic starter.)

Declarations for the two shipped starters are derived from what
install actually writes and what their blocks render against:

- `publication-community`: floor only. Its blocks declare no module
  requirements and install writes only floor collections, so
  `requiredModules`/`requiredCollections` name nothing beyond the
  floor set install itself uses (sites, members, profiles,
  publications, media-assets, content, page-layouts).
- `campaign-commerce`: `requiredModules: ['commerce']` (install
  writes `products` and `donation-campaigns`, both commerce-owned),
  `requiredCollections` = floor set + `products`,
  `donation-campaigns`; `optionalModules: ['newsletter']` (its
  newsletter-cta block); one optional provider, `payment-provider`.

`publisher.donation` deliberately keeps no `requiresModules`: the
block renders a floor-safe CTA link; the commerce dependency is the
campaign/product **data**, captured at starter level. Preflight checks
both layers and says which one failed.

### 2.2 Preflight evaluator (starters/preflight.ts, new)

Pure function over `(starter, InstallProfile)` — no Payload, no I/O —
so every rule is unit-fixtureable against synthetic profiles:

```
InstallProfile = {
  presentationVersion: string
  registeredCollections: readonly string[]
  providerStates: Record<string, boolean>  // probed by the service
}
```

Module enablement is derived, not read from env: a module is enabled
iff every collection it owns (module-registry boundary records) is
registered. That is the ground truth `gatePayloadRegistrations`
produces, and it cannot drift from the running config the way an env
re-parse could.

Checks, in order, each producing findings
`{ severity, code, message, nextAction? }` in plain language:

1. Presentation range unsatisfied → blocker.
2. Starter theme not in the registered theme set → blocker.
3. Per block (recursive walk of every layout definition — templates,
   patterns, globals, pages — including container children and
   resolved pattern bodies):
   - component not in the registry → blocker;
   - `componentVersion` ≠ registry version → blocker;
   - the component's own `validate(props)` reports errors → blocker
     (the block would render its unavailable state — a nonfunctional
     demo by another route);
   - a selected named variant (`props.variant`) the component does
     not declare → blocker. This is the install-side half of the
     PX-03/PX-04 filed-forward named-variant item: templates may now
     rely on named variants and preflight proves the target install's
     components declare them (the same rule `validatePackage` applies
     to theme-package approvals);
   - each `requiresModules` entry not enabled → blocker when the
     starter also requires that module, otherwise a warning naming
     the block, the module, and the next action (enable it, or accept
     the block's honest unavailable state).
4. Starter `requiredModules` not enabled → blocker whose next action
   names `RENEGADE_MODULES` and the restart.
5. Starter `optionalModules` not enabled → warning.
6. `requiredCollections` not registered → blocker naming the owning
   module (or the floor, for unowned slugs).
7. Declared providers unconfigured → warning with the declared next
   action.

Verdict: any blocker → `refused`; warnings only →
`ready-with-warnings`; clean → `ready`. The report also carries
**dependency provenance** (draft §6): every module/collection/component
requirement with where it came from (starter declaration, or the exact
layout + block that declared it).

### 2.3 Service wiring (starters/service.ts)

- `deriveInstallProfile(payload, siteId?)`: registered collections
  from `payload.collections`; provider probes — `payment-provider` ⇔
  a `merchant-connections` record exists for the site (collection
  registered first; an unregistered collection probes as
  unconfigured).
- `preflightStarterInstall(payload, { siteId, starterId, profile? })`:
  derives the profile (an injected profile is the test seam, mirroring
  `changeTheme`'s injected `installed`) and evaluates.
- `planStarterInstallWithPreflight`: the existing collision plan plus
  the preflight report — the install plan an operator reviews **before
  mutation** (draft §6).
- `installStarter` gate: after the starter and target site are
  resolved and **before** the recipe run begins or anything is
  written, preflight runs; a `refused` verdict throws an error listing
  every blocker in plain language. A refused install therefore leaves
  the site byte-identical by construction — nothing was staged,
  journaled, or written. (The pre-existing mid-provision refusal —
  non-empty site — still aborts inside the transaction with the
  collision plan attached.) One ordering rule the full unit suite
  enforced: the S2-10 idempotent return for an already-completed run
  is checked (read-only, via `getRecipeRun`) **before** the gate — a
  completed run is not a new install attempt and is never refused;
  capability drift after install is verification's report, not
  preflight's refusal.
- Journal: the install run records `preflight` and `verify` steps
  (with `detail` summaries) alongside the existing phase steps —
  dependency provenance and the verification outcome are part of the
  installation journal the draft requires.

### 2.4 Post-install verification (starters/verification.ts, new)

`verifyStarterInstall(payload, { siteId, starterId, profile? })`
re-checks the installed starter and reports what it verified, per
item, never as a bare boolean:

1. **Status check** — `getStarterStatus` says installed, and the
   recorded counts cover everything the definition installs (pages,
   articles, templates, patterns, globals; products and donation
   campaign when the starter declares them).
2. **Module-off recovery check** — if the profile no longer registers
   a collection the starter's content lives in (module turned off
   after install), the check fails with the recovery next action
   (re-enable the module; the content itself is untouched in the
   database). This is the draft's "module-off recovery" acceptance:
   the failure is named and recoverable, never silent.
3. **Render check** — every installed page-surface layout record is
   rendered through `PublicLayout` (the component the public
   [...path] route renders) and serialized with
   `renderToStaticMarkup`; a throw, or any
   `data-unavailable-component` marker in the output, fails that
   layout by path. Template, pattern and global records are not
   rendered standalone: they are fragments and regions that render in
   the context of a page (a template's page-context blocks have
   nothing to read when rendered bare — the first integration run
   proved exactly that), so they are verified by the count checks
   above and by preflight's per-block validation. Rendering **every
   installed page** is still stronger than the D5 listing spot-check,
   which applies at catalog listing time (PX-13), not install time.

`installStarter` runs verification after the transaction commits. A
failed verification fails the recipe run and throws with the failing
checks named — an install that cannot prove itself does not report
success. The result returns the verification report to the caller.

### 2.5 Route surface (api/admin/starters/route.ts, additive only)

- GET starter list items gain `requirements` (so PX-13's catalog and
  any UI can show what a starter needs before anyone installs it).
- POST gains a `preflight` action returning the preflight report for
  (siteId, starterId); the existing `plan` response gains a
  `preflight` field beside the collision plan; `install` responses
  gain `verification` through the service result. No existing field
  changes shape.

## 3. The PX-13 seam

PX-13 builds the catalog on this packet's machinery, unchanged:

- Starters declare `requirements`; PX-13 kits add definitions, not
  machinery.
- `preflightStarterInstall` / `planStarterInstallWithPreflight` are
  the plan-before-install calls the catalog's install journey uses;
  the GET list already carries `requirements` for catalog display.
- D5 listing spot-checks (375/768/1440 + WCAG 2.2 AA) belong to the
  catalog listing in PX-13; install-time verification here renders
  every layout.

## 4. Explicitly not in scope

- No new install engine, no schema change on any request path, no
  executable theme/starter code (declarations are data only).
- No plan/tier entitlement system: the product does not model hosting
  tiers per site in the tree, so preflight does not invent one; the
  declaration has no tier field. (Recorded as an honest non-goal, per
  the task's "where the product honestly models them".)
- Protected updates and rollback are already shipped
  (`upgradeStarter`, `rollbackStarterLayout`); this packet proves
  them in its fixtures rather than rebuilding them.
- Pattern instance variant _authoring_ in the editor remains
  composition-layer work; PX-11 covers the install-side validation of
  named-variant selections (§2.2 check 3).
