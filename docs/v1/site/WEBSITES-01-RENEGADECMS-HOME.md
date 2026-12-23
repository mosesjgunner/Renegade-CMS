# WEBSITES-01 — renegadecms.com, first slice: site map + homepage

**Lane:** Websites (Harbor, per Matthew's Dec 23, 2026 ruling — "Start the
websites lane with renegadecms.com — Harbor runs it from the brief").
**Brief:** `~/workspace/proactivity/temp-websites-brief-2026-12-23/temp-websites-brief.md`
**Base:** fresh GitHub main `eb07ece6` (includes the dots' PR #377).
**Branch:** `websites-renegadecms-home`. No domain, no host, no spend —
the domain registration stays Matthew's leg, paced by his Friday pay.

## What was built

renegadecms.com as a site **inside Renegade itself** (dogfood), using only
the product's own mechanisms — no parallel invention, no schema change:

- **Site record** (`sites`, slug `renegadecms`), **brand** (`brands`,
  "Renegade"), and **main publication** (`publications`, canonical base
  path `/`, primary navigation = the site map below, RSS feed) — written
  idempotently by a new Payload bin script, `seed-renegadecms`
  (`src/scripts/seed-renegadecms.ts`), following the canonical fixture
  seed's upsert pattern. Guarded by `ALLOW_RENEGADE_SEED=true`, like the
  fixture seed's own guard. Run it with:
  `ALLOW_RENEGADE_SEED=true npm run payload -- seed-renegadecms`
- **Host routing:** the seed merges this site's entry into the
  site-settings global's `canonicalOriginsBySite`
  (`{ [siteId]: "https://renegadecms.com" }`), preserving every other
  site's entry — that map is how the public routes resolve a host to a
  site. Homepage selection is deliberately **not** set: the root route's
  default mode resolves the published `/` layout for the host's site,
  which stays correct on a multi-site install (see WEB-D02).
- **Homepage** (`page-layouts`, path `/`, surface `page`, slot `main`,
  theme `neutral-starter`, status `published`): eight shipped starter
  components, nothing custom —
  1. `publisher.hero` — "Your content. Your audience. Your business.
     Yours." + what Renegade is (Content Creator Operating System;
     creator management the flagship) + Pages CTA.
  2. `publisher.feature-grid` — content, audience, selling, podcasting
     (one capability among six), social without the apps, start where
     you are.
  3. `publisher.comparison-table` — **Renting vs. owning** (five rows;
     no competitor named anywhere — renting vs. owning, never anchored
     on WordPress).
  4. `publisher.rich-content` — **Run it from your phone** (phone-first
     admin as the proof section).
  5. `publisher.pricing-table` — Self-hosted $0 forever / **Pages $8/mo**
     (featured) / The whole thing $14/mo. Whole-dollar prices only.
  6. `publisher.steps` — sovereignty and pack-up-and-move: start with an
     idea → grow on your own ground → pack up and move, anytime.
  7. `publisher.faq` — five straight answers (code? own? leave?
     podcast thing? cost to start?).
  8. `publisher.cta` — "Start with an idea. Keep what you build."
- **Content as data:** the homepage copy and block composition live in
  `src/modules/public/renegadecms-home.ts` as a pure builder
  (`buildRenegadeHomepageLayout(siteId)`), so the exact record the seed
  writes is validated and rendered in unit tests with no database.

## Site map

| Path          | Page       | Status                                          |
| ------------- | ---------- | ----------------------------------------------- |
| `/`           | Home       | **Built this slice** (published layout, seeded) |
| `/features`   | Features   | Planned — linked from home, not yet built       |
| `/pages`      | Pages      | Planned — the $8 funnel head page               |
| `/podcasting` | Podcasting | Planned — one capability, its own page          |
| `/pricing`    | Pricing    | Planned                                         |
| `/community`  | Community  | Planned — in the map, not yet in primary nav    |
| `/about`      | About      | Planned                                         |
| `/contact`    | Contact    | Planned                                         |

Primary navigation on the publication record: Features, Pages,
Podcasting, Pricing, About, Contact.

## Defects filed (dogfooding receipts — named, not worked around)

- **WEB-D01 — Code-authored layouts must fabricate link chooser
  references.** The layout validator requires every link/media prop to
  be a chooser `ReferenceValue` (`{id, siteId, label, href}`). An
  editor user gets ids minted by the chooser; a seed or coded site must
  invent stable ids by hand — including for pages that don't exist yet.
  There is no path-only link form. Hit immediately by this slice.
- **WEB-D02 — `homepageSelection` is install-global, not per-site.** The
  site-settings global holds one homepage mode/page/layout for the
  whole install. On a many-worlds install only one site can pin its
  homepage by selection; the rest must rely on the path-`/` fallback.
  The fallback works (this slice uses it), but the asymmetry is a real
  multi-site gap an operator will trip on.
- **WEB-D03 — No brand media assets exist for renegadecms.com.** No
  logo, hero image, or social card has been created for the product
  site, so the hero ships text-only. No placeholder or stock art was
  substituted. Assets are a named follow-up slice.
- **WEB-D04 — Homepage links lead to unbuilt pages.** `/features`,
  `/pages`, `/podcasting`, `/pricing`, `/about`, `/contact` are in the
  site map and linked from the homepage, but none are built yet; on a
  live install they 404 until their slices land. The homepage is a
  first slice, not a complete site — stated here so nobody mistakes it
  for one.

## Verification (this tree, this commit)

- **Unit (new):** `tests/unit/websites-renegadecms-home.test.ts` —
  5/5 passed. Proves: the layout validates with **zero errors** against
  the shipped registry; the full homepage renders with every section's
  copy present and no unavailable-component holes; exactly one `<h1>`;
  copy guardrails (no competitor anchor, whole-dollar prices only);
  every internal link stays inside the site map.
- **Phone-first check at 375px — structural, RUN; live browser, NOT
  RUN.** The unit suite renders the real homepage markup and asserts
  the phone discipline: no block hides from mobile, no inline fixed
  pixel widths or fixed-width utility classes that could force
  horizontal overflow at 375px, and the one wide element (the
  comparison table) renders inside the codebase's intentionally
  scrollable `rg-table-scroll` region. A real-device/browser pass at
  375px was **not** run in this slice — no live install was stood up.
- **Unit (neighbors):** page-builder, CAT-01 contract freeze, PRE-03,
  PRE-04 suites — 34/34 passed.
- **Typecheck:** `npm run typecheck` (4096 MB heap) — passed.
- **Format:** `npm run format:check` repo-wide, exactly as CI runs it —
  passed.
- **Seed write path: NOT RUN.** No database was stood up for this
  slice; the script follows the fixture seed's proven upsert pattern
  and its content is proven above, but the actual write into a live
  install is unproven until someone runs it.
- **Production build: NOT RUN locally** (OOM on this VM; CI is the
  build arbiter). No migrations (no schema change), so the
  upgrade-migration stage does not apply.

## Handover log

- 2026-12-23 — Lane started on Matthew's ruling; first slice built as
  above. Decisions: seed-script delivery over a starter kit (a starter
  would put the product's own site in the customer template catalog —
  wrong shelf); homepage selection left unset (WEB-D02); testimonials
  block deliberately unused — no real quotes exist yet and the block
  (by design) refuses to fabricate them.
- Parked, awaiting Matthew's word: domain registration (his leg,
  ~Friday pay), hosting, brand assets (WEB-D03), the remaining site-map
  pages (WEB-D04) as follow-up slices.
- Next slice candidates, in site-map order: `/pages` (the funnel head)
  or `/features`.
