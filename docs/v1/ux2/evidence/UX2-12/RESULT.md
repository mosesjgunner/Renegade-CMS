# UX2-12 — Visitor-first website and conversion journeys: RESULT

**Lane:** V1-UX-02 / UX2-12 (proof work on the changed catch-all/public
surfaces). **No product code changed; no verified UX gap was found on
this candidate, so no in-lane fix exists — this lane is evidence-only,
which the pack accepts as a complete deliverable.**
**Base (integrated candidate):** `195c715300c355e3acf16aae0c544cc0e84cdb25`
— GitHub main fetched fresh 2026-12-12 (~23:58 CT), merge of PR #314.
Branch `v1-ux2-12-public-proofs`, one local commit; no push, no PR.
**Scoping:** pack §2 closure contract + §UX2-12; UX2-00 RESULT §1/§8
("public journey proofs on the changed catch-all/public surfaces —
44 CHANGED surfaces concentrate here and in admin") and its
surface-inventory. The CHANGED public surfaces in scope:
`S002 /[...path]` (catch-all), `S021 /browse`, `S024 /calendar`,
`S027 /checkout`, `S032 /community`, `S037 /enroll`, `S045 /login`,
`S047 /member-auth`, `S058 /`, `S068 /search`, `S129 DonationForm`.
Existing suites were consolidated, not forked; no new harness was built.
`src/modules/creator-studio/CreatorWorkspace.tsx` was not touched, and
no public theme CSS was altered.

**Overall verdict for UX2-12: PASS on every leg the rig honestly ran.**
One sub-leg (coming-soon runtime rendering) and the production browser
vehicle are NOT RUN with reasons in §5 — neither is dressed up as a pass.

---

## 1. Per-leg verdicts

| #   | Leg                                                               | Verdict                             | Suite + counts + vehicle behind it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --- | ----------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Visitor discovery: home → content/archive/search → meaningful 404 | PASS                                | `rc404-discovery-journeys` **11/11** (relevance order, only public same-site hits, pagination without repeats, edit/unpublish/delete reflected in the public index); browser route sample (dev-server vehicle, §3): `/`, article, `/articles`, `/search`, `/videos`, `/community`, `/member-auth`, `/store`, `/cart`, `/checkout` all 200 with visible `<main>`; dev-server curl probe: `/` 200, unknown path **404** rendering the site's own not-found copy ("This published page was not found.", Return home + Search site links, hoisted title "Page not found" — `src/app/(frontend)/not-found.tsx`, site `/404` layout when published, fixed fallback otherwise); no-results search renders "No public results found for …" with spelling/broader-keywords guidance (`src/app/(frontend)/search/page.tsx`, verified in the curl probe) |
| 2   | Page title / share metadata on changed public surfaces            | PASS                                | `rc404-discovery-journeys` metadata leg (metadata, canonical URL, parseable JSON-LD for a published page; noindex page excluded from sitemap and carrying the directive); `rc309-seo-journey` **5/5** (rendered metadata/JSON-LD plus sitemap and robots verified before/after operator fixes, cross-site independent); curl probe read the **rendered** metadata, not route presence: `/` → `<title>My publication</title>` and `og:title` "My publication"; `/search?q=…` → `<title>Search — My publication</title>`                                                                                                                                                                                                                                                                                                                        |
| 3   | Contact form + opt-in against the test sink; podcast/video embeds | PASS                                | `site02-px09-lead-journey` **1/1** (published lead form → submission taken once → owner-visible lead); `aud-public-subscription-journey` **4/4** (full opt-in journey request → confirmation → preferences → unsubscribe → suppression → re-subscribe against the sink; invalid input rejected; public rate limiting enforced; unconfigured email provider reports degraded/disabled safely); `med-04-podcast-acceptance` **1/1** (show + episodes, player/pages render, RSS validated, range requests, invariant GUIDs); `cre06-external-video` **2/2** (channel video import renders publicly; native video dispatch)                                                                                                                                                                                                                       |
| 4   | Member handoff + checkout handoff from public store surfaces      | PASS                                | `rc313-membership-journey` **11/11** (no access before payment; signed payment events grant gated page + media access; duplicate delivery is a no-op replay; cancel/grace/refund consequences; second site isolated; shop order readback with session and amounts in agreement; one-time donation settles with receipt readback); `rc320-shop-journey` **4/4** (guest discovers, buys once in the sandbox leg, reads the confirmation with the possession token). The deep commerce proof remains UX2-09's, per the pack                                                                                                                                                                                                                                                                                                                      |
| 5   | Private / coming-soon / permission behavior on public routes      | PASS (with one NOT RUN sub-leg, §5) | `rc404-discovery-journeys`: search returns **only public same-site hits**; `rc404-publishing-journeys` **5/5** (unauthorized draft reads rejected; draft chapter hidden anonymously; embargoed item unreachable before its slot); `cre06-external-video`: private/missing remote video data hidden from public output. No non-public content was observed in any rendered output, payload or search result in these runs. Coming-soon runtime rendering: NOT RUN (§5); the gate itself is source-verified (`src/app/(frontend)/page.tsx`: `resolvePublicSiteAccess` renders only `ComingSoonPage` for anonymous visitors and runs no content queries past that point)                                                                                                                                                                         |
| 6   | Keyboard / touch reachability of critical public journeys         | PASS                                | Browser `v1-ux14-public` **3/3** on the dev-server vehicle (valid solo rerun, §4): mobile navigation bypasses the header, skip-link focus, disclosure summary ≥44px touch height, focus restored on Escape, long labels wrap, 320px reflow on the route sample, axe scan on the header; checkout announces an unavailable cart and retries by keyboard without starting a payment. Widths are those the in-tree harness supports (320 / 667 CSS px in this spec)                                                                                                                                                                                                                                                                                                                                                                              |

## 2. Fabricated trust signals — none found

Per the pack's rule, public surfaces were scanned for fabricated
reviews, urgency, analytics or trust claims. None was found, and none
was invented as a fix. The one social-proof component in the bundled
themes is honest by construction
(`src/modules/presentation/themes/components.tsx`, `publisher.testimonials`):
a quote renders only with its operator-entered author name attached,
a rating is an explicit operator-entered value (never a default), and
zero entries render a configuration notice ("nothing is shown here
until you do") instead of invented praise. A source scan of the public
presentation/store/donate/checkout surfaces found no star-rating,
review-count, scarcity or urgency copy outside that operator-entered
path.

## 3. Vehicles

- **Integration suites:** repo runner `node scripts/run-integration.mjs`,
  each suite on its own dedicated migrated database (pattern
  `ux212_<suite>_release_acceptance`, 196/196 migrations applied via
  `npm run db:migrate` from the `~/workspace/18b-mig.env` template with
  only the database name changed), serially and solo.
- **Browser suites:** the repo's Playwright harness on the
  **dev-server vehicle** (`E2E_WEB_SERVER_COMMAND='npx next dev -p 3110
-H localhost'`, dedicated browser database) — the CE-04-style vehicle
  UX2-04 used. The production standalone vehicle needs a production
  build and is NOT RUN (§5).
- **Curl probe:** a short-lived dev server on port 3112 against the
  browser database, reading rendered HTML/metadata for `/`, an unknown
  path, and a no-results search; server stopped after the probe.

## 4. Rig notes (honest record, not product findings)

1. The first browser attempt reported **2 failed / 1 passed**: both
   failures were 5-second assertion timeouts whose error-context
   snapshots show mid-load states, not wrong content — the cart page
   still at "Loading your cart…" and a client-side navigation to
   `/search` not completing inside the timeout on a cold dev server.
   No chrome-error cell and no product assertion about content failed.
2. A **VM replacement** then landed (uptime reset): PostgreSQL came
   back with a fresh data directory — the `renegade` role and all
   dedicated databases were gone, and the immediate browser rerun
   failed at web-server readiness ("cannot connect to Postgres").
   That attempt is invalid and is not counted either way. The role was
   recreated with `CREATEDB`, the browser database was recreated and
   re-migrated (196/196), and the **solo rerun on identical code passed
   3/3 (3.1m)** — that rerun is the browser verdict claimed above.
3. All integration suites (§6) ran **before** the replacement on their
   own migrated databases and are unaffected by it; the unit,
   typecheck and format gates ran after it on the final tree.

## 5. NOT RUN (with reasons)

- **Production build and the production standalone browser vehicle —
  NOT RUN (rig).** Production builds OOM on this shared VM and this
  lane's tasking forbids running one; browser proofs ran on the
  dev-server vehicle exactly as CE-04/UX2-04 did. Nothing the spec
  asserts is a production-bundle property. CI arbitrates the
  production target on the merged PRs; the frozen-candidate re-run
  belongs to CE-06 / UX2-16.
- **Coming-soon runtime rendering — NOT RUN.** No existing suite
  stands up a coming-soon/private site and renders it anonymously;
  building a new harness was out of scope for this proof lane. The
  gate is source-verified (§1 leg 5) and its unit-level coverage sits
  inside the passing unit run, but no runtime verdict is claimed.
- **Live provider legs (real payment, real email delivery) — NOT RUN.**
  Sandbox/test-sink only, per the pack; the subscription journey's
  unconfigured-provider leg proves the degraded state is reported
  safely rather than simulated as live.

## 6. Commands and runner counts (all on the final tree, serial)

- `npm ci` — 877 packages, exit 0.
- Integration (each suite's own counts, runner-reported):
  - `rc404-discovery-journeys` — **11/11 PASS**
  - `rc404-publishing-journeys` — **5/5 PASS**
  - `rc309-seo-journey` — **5/5 PASS**
  - `aud-public-subscription-journey` — **4/4 PASS**
  - `site02-px09-lead-journey` — **1/1 PASS**
  - `med-04-podcast-acceptance` — **1/1 PASS**
  - `cre06-external-video` — **2/2 PASS**
  - `rc313-membership-journey` — **11/11 PASS**
  - `rc320-shop-journey` — **4/4 PASS**
  - Integration total: **44 passed across 9 files, 0 failed.**
- Browser (dev-server vehicle): `v1-ux14-public` — **3 passed,
  0 failed (3.1m)** on the valid solo rerun (§4).
- Dev-server curl probe: `/` 200 with rendered title/OG title; unknown
  path 404 with the site's own not-found copy and home/search links;
  no-results search 200 with the no-results message and rendered
  search title.
- Unit: `npx vitest run tests/unit` — **524 files / 4,676 tests PASS**.
- Typecheck: `NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck`
  — exit 0, zero errors.
- Format: `npm run format:check` — PASS (repo-wide, exactly as CI;
  re-run after this file was added).
- Production build: **NOT RUN** (§5).

## 7. Findings

**No gap verified.** Every proof that ran passed; no `UX2F-*` finding
is filed by this lane and no product code was changed. The legs that
did not run are a rig limit (production vehicle), a coverage gap in
existing suites (coming-soon runtime rendering) and owner-gated live
providers — recorded in §5, none of them a reproduced product defect.
