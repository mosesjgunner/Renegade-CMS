# SITE-02 PX-13 — Design: flagship catalog and pattern packs

## What shipped

The first tranche of the SITE-02 flagship catalog (D1 ruling: 50–100
starters/templates ambition; this tranche is the 12 industry kits of
draft §6/§8 PX-13): twelve complete starter kits under
`src/modules/starters/kits/`, registered in
`src/modules/starters/definitions.ts` alongside the two original
starters. The catalog now stands at **14 starters**.

Each kit is a full site, not a skin: distinct theme-token art
direction (palette + typography pairing + spacing/radius/width/
motion, all inside `validateTokens`' closed sets and WCAG contrast
floors), page layouts for its journey family, content pages
(about/disclosure/privacy/terms), three articles in the industry's
voice, two templates, three named patterns the kit actually uses,
four global regions built from real navigation blocks, four original
SVG assets (license `owned`, credited to the starter kit), and a
branded `/404` layout (see Error pages). Sample content follows the
draft discipline: honest operational copy in each business's voice,
no invented reviews or testimonials, no stock/placeholder imagery,
no false claims (capacities, prices, and policies are the sample
business's own stated terms, with starter-copy disclaimers where a
real owner must substitute executed details).

## The twelve kits

| #   | Kit id                | Sample business      | Journey (draft §6)                                  |
| --- | --------------------- | -------------------- | --------------------------------------------------- |
| 1   | local-services        | Hartwell Home Repair | services → quote request → recorded lead            |
| 2   | restaurant-cafe       | Marigold Table       | menu/hours → reservation inquiry                    |
| 3   | agency-consulting     | Northlight Studio    | portfolio → case study → consultation               |
| 4   | creator-portfolio     | June Calloway Studio | gallery → prints/commissions → inquiry              |
| 5   | podcast-media         | Signal & Story       | episode player → show notes → subscribe             |
| 6   | magazine              | The Slow Review      | cover story → sections → newsletter                 |
| 7   | retail-storefront     | Fern & Field Supply  | catalog → product → cart/checkout                   |
| 8   | professional-practice | Alder & Vance        | practice areas → consultation (no sensitive intake) |
| 9   | nonprofit             | Open Table Alliance  | mission → campaign → donation                       |
| 10  | membership-community  | The Makers Guild     | landing → join → member access                      |
| 11  | events-venue          | The Linden Hall      | calendar → event → booking inquiry                  |
| 12  | saas-launch           | Ledgerline           | features/pricing → waitlist signup                  |

## Machinery built for the tranche

- **Working forms in starters** (`StarterFormDef`, contracts.ts;
  install step 9.5 in service.ts; check family 3 in
  verification.ts). Seven kits' journeys end in a recorded lead, so
  their forms install through the same pipeline as their pages: a
  `form-definitions` record (with the published schema snapshot and
  `activeSchema` set) whose intake actions (`create-contact`,
  `create-task`) run on submission. Blocks bind to the form via a
  `starter-form:<ref>` reference rewritten at install, exactly like
  link/media references. `publicPath` carries a global unique index;
  when another site already owns the declared path, the installed
  path gains a site suffix (identity is the `ref`, never the path).
  Verification proves each declared form resolves via
  `loadPublicForm` for its own site and for no other.
- **Layout paths are bindable link targets.** A kit's journeys move
  between its own pages (services, menu, pricing, booking), which
  are page layouts. `linkReferences` now includes the starter's own
  page-surface layout paths, and `bindBlocks` additionally rebinds
  any link-shaped top-level prop (navigation items, footer columns,
  pricing CTAs, breadcrumbs) to the canonical link-chooser
  reference — the layout write path rejects raw `{href, label}`
  pairs in link-typed fields.
- **Registry field-filtered block authoring** (kits/shared.ts
  `blk`): the layout write path validates props strictly (every key
  must be a declared field of the component). Kit blocks keep only
  the props their component declares, so every kit block is
  installable by construction.
- **`getStarterStatus` catalog fix.** Installed-starter detection
  hardcoded the two original starter ids; it now resolves against
  the registered catalog (`starterDefinitions`). Any future kit is
  detected without a code change.
- **Form hook transaction passthrough** (audience/form-access.ts).
  Starter installs provision inside one DB transaction;
  `guardFormWrite`'s cross-reference lookups (schema→form,
  definition→activeSchema) ran outside the caller's transaction and
  failed `NotFound` on the uncommitted form. Both lookups now pass
  the caller's `req` through. This fixes transactional form+schema
  provisioning generally, not just for starters.

## Error pages (SITE-01 scope, Dec 10 ruling) — disposition

- **404: BUILT.** `src/app/(frontend)/not-found.tsx` now resolves
  the site by host (the same `catalogSiteForHost` + published-layout
  resolution the canonical page route uses) and renders the site's
  published page layout at the reserved path `/404` inside
  `PresentationSurface surface="404"`. Every kit ships a branded
  `/404` layout in its own voice; the site owner edits it like any
  other page. Any failure — no site for the host, no layout, an
  unpublished layout, a payload error — falls back to the previous
  fixed copy, so a broken 404 page can never take the 404 down.
- **global-error: BUILT.** `src/app/global-error.tsx` did not exist
  (named in the Dec 10 decision file). It is the last-resort page
  for root-layout failure: product-branded, its own document (the
  framework replaces the root layout), inline styles only, and the
  PERF-07 stale-chunk guard preserved (one guarded full reload).
  Per-site branding is deliberately absent: at that failure depth
  no per-site data can be trusted.
- **error.tsx per-site copy: NOT BUILT, filed with reason.** The
  runtime error boundary is a client component; per-site copy would
  require a public per-site config endpoint that does not exist.
  Forcing it would mean either a new public endpoint scoped just
  for error copy or trusting client-fetched data in the exact
  failure state the boundary exists for. The segment boundary keeps
  its honest generic copy and the PERF-07 chunk-reload behavior.
  Filed forward as an owner/SITE decision if a public site-config
  endpoint is ever built for other reasons.

## D5 listing spot-check (per kit)

Per the D5 light ruling, listing is a spot-check, not a gauntlet:
every kit's page layouts render through `renderLayout` at mobile /
tablet / desktop (375/768/1440) with no unavailable-component
markers, every block passes its component validator, and the kit's
theme tokens pass `validateTokens` (the WCAG 2.2 AA contrast
contracts: ink/accent ≥ 4.5:1, focus/muted ≥ 3:1). Proven per kit in
`tests/unit/site02-px13-catalog.test.ts`; install-level proof
(install through the PX-11 gate with `verification.verified`) in
`tests/integration/site02-px13-catalog.integration.test.ts`.
Browser screenshots: NOT RUN (no browser harness run for the kits).

## Privileged-call baseline

Updated in-lane per the RC4-14 ratchet (zero drops): baseline
entries 628 → 629. New entry: `not-found.tsx` overrideAccess ×1
(site-scoped published-layout read, justified in the baseline).
Count increases with justifications: starters/service.ts 32 → 34
(forms step), starters/verification.ts 1 → 2 (form check family).
One pre-existing ratchet-down candidate on the base
(audience/campaign route processEnv) was left untouched — shrinking
it is a separate deliberate act, not PX-13's.
