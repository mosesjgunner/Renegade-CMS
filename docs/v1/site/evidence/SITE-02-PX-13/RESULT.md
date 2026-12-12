# SITE-02 PX-13 — Result: flagship catalog and pattern packs

**Verdict: BUILT AND PROVEN, parked as one local commit. No push, no PR.**

- Base: fresh main `75f67e1b` (re-verified at lane start; tip had not moved).
- Composition: PX-11's parked layer (`39febca0`, delta vs `75f67e1b`)
  cherry-picked onto the fresh worktree; `git diff 39febca0 HEAD` was
  EMPTY before building (byte-identical), delta vs main exactly
  PX-11's 11 files. Composed-tree SITE fixtures green before building
  (12 files / 292 tests). The final delivery squashes composition +
  PX-13 into ONE commit on `v1-site-02-px13-catalog`.
- Branch: `v1-site-02-px13-catalog`. Commit: see the lane report
  (squash landed after this file was written; the commit message
  names this evidence folder).

## Per-kit listing table (D5 spot-check)

Spot-check = every page layout renders at 375/768/1440 with no
unavailable-component markers + every block passes its component
validator + theme tokens pass the WCAG 2.2 AA contrast contracts
(`validateTokens`). Install proof = installed through the PX-11
preflight/install gate with post-install `verification.verified`.

| Kit                   | Business             | Page layouts                                                            | Requirements (modules; forms/products/campaign)                      | Spot-check | Install + verify |
| --------------------- | -------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------- | ---------------- |
| local-services        | Hartwell Home Repair | /, /services, /services/kitchen-remodel, /request-quote, /contact, /404 | req: forms; opt: media-studio; forms: 1                              | PASS       | PASS             |
| restaurant-cafe       | Marigold Table       | /, /menu, /visit, /private-events, /reserve, /404                       | req: forms; opt: media-studio; forms: 1                              | PASS       | PASS             |
| agency-consulting     | Northlight Studio    | /, /work, /process, /contact, /404                                      | req: forms; opt: media-studio; forms: 1                              | PASS       | PASS             |
| creator-portfolio     | June Calloway Studio | /, /gallery, /prints, /commissions, /404                                | req: forms; opt: newsletter, media-studio; forms: 1                  | PASS       | PASS             |
| podcast-media         | Signal & Story       | /, /episodes, /start-here, /404                                         | req: media-studio; opt: newsletter                                   | PASS       | PASS             |
| magazine              | The Slow Review      | /, /sections, /issues, /404                                             | req: —; opt: newsletter, media-studio                                | PASS       | PASS             |
| retail-storefront     | Fern & Field Supply  | /, /store, /guides, /404                                                | req: commerce; opt: newsletter, media-studio; products: 4            | PASS       | PASS             |
| professional-practice | Alder & Vance        | /, /practice-areas, /practice-areas/estates, /attorneys, /contact, /404 | req: forms; opt: —; forms: 1; optional provider: appointment-booking | PASS       | PASS             |
| nonprofit             | Open Table Alliance  | /, /our-work, /pantry, /volunteer, /404                                 | req: commerce; opt: newsletter, media-studio; donation campaign: yes | PASS       | PASS             |
| membership-community  | The Makers Guild     | /, /membership, /workshops, /join, /404                                 | req: forms, community; opt: media-studio; forms: 1                   | PASS       | PASS             |
| events-venue          | The Linden Hall      | /, /events, /rent, /space, /book, /404                                  | req: events, forms; opt: media-studio; forms: 1                      | PASS       | PASS             |
| saas-launch           | Ledgerline           | /, /features, /pricing, /waitlist, /404                                 | req: forms; opt: media-studio; forms: 1                              | PASS       | PASS             |

Every kit also ships: content pages /about, /disclosure, /privacy,
/terms; 3 articles; 2 templates; 3 named patterns; 4 global regions;
4 original SVG assets; pairwise-distinct token signatures across the
tranche (asserted in the unit fixtures — distinctness is by palette +
typography + geometry tokens, not recolors).

Pattern library growth: **36 new named patterns** (3 per kit, e.g.
Pattern: Quote Request Band, Pattern: Menu Board, Pattern: Case
Study Index Row, Pattern: Gallery Wall, Pattern: Latest Episode
Spotlight, Pattern: Cover Story, Pattern: Featured Product,
Pattern: Confidentiality Notice, Pattern: Campaign Progress,
Pattern: Membership Tiers, Pattern: Upcoming Events Query,
Pattern: Pricing Table (Launch)) — each composed of blocks the kit
itself uses on its pages.

## Journeys proven at install level

- All 12 kits install ONLY through the preflight/install gate;
  post-install verification reports `verified === true` for each,
  including the new form check family for the 7 forms kits.
- Lead journey (local-services): installed quote form resolves for
  its own site only → visitor submission lands → intake actions
  create the `contacts` row (status `lead`) and the `form-intake`
  workflow item (status `open`).
- Refusal: retail-storefront under a commerce-off profile is refused
  before any write — site record byte-identical, zero rows written,
  no recipe run created.

## Error pages — disposition

- 404: **BUILT** — the site's published `/404` layout renders in the
  public not-found boundary (host→site→layout, same resolution as
  the canonical page route); fixed copy remains as the fallback on
  any failure. All 12 kits ship a branded `/404`.
- global-error: **BUILT** — product-branded last-resort page added
  (own document, PERF-07 chunk-reload guard preserved).
- error.tsx per-site copy: **NOT BUILT, filed with reason** — the
  client boundary would need a public per-site config endpoint that
  does not exist; see DESIGN.md.

## Gauntlet (final tree)

| Check                                                      | Result                                                                                                                                                                                                 |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Composed-tree SITE fixtures (pre-build)                    | PASS — 12 files / 292 tests                                                                                                                                                                            |
| SITE fixture suites (final)                                | PASS — 13 files / 464 tests (incl. new PX-13 catalog fixtures)                                                                                                                                         |
| PX-13 integration (px13_release_acceptance)                | PASS — 14/14                                                                                                                                                                                           |
| Regression integration (PX-09, PX-11, starter-experiences) | PASS — 19/19                                                                                                                                                                                           |
| Full unit suite                                            | PASS — 4576 passed; the only 2 failures on the first run were the RC4-14 privileged-call ratchet, resolved by the justified in-lane baseline update (629 entries, zero drops); ratchet re-run 5/5 PASS |
| Typecheck (NODE_OPTIONS=--max-old-space-size=4096)         | PASS — zero errors                                                                                                                                                                                     |
| Lint (eslint --max-warnings=0)                             | PASS                                                                                                                                                                                                   |
| format:check (Prettier 3.6.2, repo-wide)                   | PASS                                                                                                                                                                                                   |
| check:privileged-calls                                     | PASS — 629 entries (628 base + 1 new), zero drops; 1 pre-existing ratchet-down candidate on the base left untouched                                                                                    |
| Production build                                           | **NOT RUN** — local rig OOM history; CI is the build arbiter                                                                                                                                           |
| Browser journeys / screenshots                             | **NOT RUN** — no browser harness run for the kits; D5 spot-check is the server-render contract above                                                                                                   |

Rig note: a VM replacement mid-lane wiped PostgreSQL and /tmp; PG
was rebuilt (the CE-04 lane's reinstall landed first), the
`px13_release_acceptance` DB and migrations were recreated from
`~/workspace/18b-mig.env`, and the integration suite re-ran green
against the rebuilt rig.

## Filed forward

- **Catalog count: 14 of the D1 50–100 ambition — 36–86 starters
  remain.** The tranche structure (kits/ folder, shared helpers,
  forms machinery) is the template for further tranches.
- Per-site error.tsx copy: blocked on a public site-config endpoint
  that does not exist; revisit only if that endpoint is built for
  other reasons (see DESIGN.md).
- PX-11's provider warning posture is unchanged: kits declaring an
  optional provider (professional-practice: appointment-booking)
  warn until a provider is configured — by design.
- R2-a (products in the bounded query vocabulary) and R2-b
  (exit-intent trigger) remain owner decisions from earlier packets;
  PX-13 did not need either.
- The pre-existing privileged-call ratchet-down candidate
  (audience/campaign route, processEnv) predates PX-13 and was left
  for its own deliberate shrink.
