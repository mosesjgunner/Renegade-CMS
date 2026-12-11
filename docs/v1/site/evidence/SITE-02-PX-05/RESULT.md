# SITE-02 PX-05 — Result: media, motion and interaction components

Packet: V1-SITE-02 §8 PX-05. Status: **BUILT, parked as ONE local
commit — no push, no PR** (pushes wait for the owner's tap).
Design: `DESIGN.md` in this folder.

## 1. Base, branch, composition

- **Base**: fresh GitHub main `01e71c1` (merge of #278; fetched and
  verified by this lane before the worktree was cut).
- **Branch / worktree**: `v1-site-02-px05-media-motion` in
  `~/workspace/v1-site-02-px05-tree`.
- **Composition**: PX-04's commit `140be60` (which composes PX-03
  `86a3876` → PX-02 `44076d2` → PX-01 R1 `58e6816`) cherry-picked
  `--no-commit` onto the base; all 38 files cmp-verified
  **byte-identical** to the PX-04 tree. Baseline fixtures on the
  composed tree before PX-05 work: PX-01 18/18 + PX-02 23/23 +
  PX-03 23/23 + PX-04 29/29 PASS.
- The single commit = composition + PX-05 layer (whichever packet
  pushes first carries the earlier work; identical hunks compose
  out).

## 2. What was built

Per `DESIGN.md`: seven new components (carousel, content-carousel,
hero-media, before-after, logo-strip, playlist, download-card),
four extensions (gallery masonry + opt-in lightbox, testimonials
carousel display, click-to-load consent facade on custom-embed and
the video block's embed kind), seven zero-dependency client islands
(Carousel, MediaLightbox, EmbedFacade, BeforeAfter, HeroMedia,
PlaylistPlayer, MotionReveal), the curated icon set grown 12 → 20,
a PX-05 section in `starter.css` with every animation declared
only under `prefers-reduced-motion: no-preference`, and the
playlist resolver in `public-queries.ts` sharing PX-04's episode
projection (`projectEpisodeAudio`) so the members-lock rule has one
definition. The registry now holds **77 components** (53 at the
PX-00 base + 4 PX-03 + 13 PX-04 + 7 PX-05).

Decisions of record (DESIGN.md): **no new dependency** (platform
APIs met every bar; Embla/Motion stay uninstalled candidates);
**background-media/fullscreen hero BUILT bounded** as a new
component (hero's variants untouched); the layout-wide R1
interaction engine **stays PX-06's** — PX-05 ships the
component-scoped motion layer only; **social/profile embeds
BLOCKED** (the media policy approves YouTube only; no component
registered, absence pinned by test).

## 3. Gauntlet

- **PX-05 unit fixtures: 28/28 PASS**, including interactive
  island proofs under happy-dom (carousel dots + arrow keys move
  `aria-current`; the embed facade contains no iframe until a
  click, then swaps in the identically-sandboxed frame; the
  playlist projection AND its rendered HTML contain the locked
  episode's enclosure URL **nowhere**).
- **Full unit suite: 493 files / 4,141 tests, ALL PASS**
  (`vitest run tests/unit`, run solo to completion; PX-04's final
  tree was 492 / 4,092 — the delta is the PX-05 suite plus RC4-03's
  automatic coverage growth over the seven new components).
- **RC4-03 a11y contracts: PASS** — every new component is covered
  by the suite's registry-wide accounting; the carousel carries a
  `galleryItems` fixture added in-lane. The playlist deliberately
  has no projection fixture there (PodcastPlayer renders its own
  episode headings by design — the same reason `publisher.audio`'s
  projection is not in that suite); its projected render is proven
  in the PX-05 suite instead.
- **Adjacent suites on the final formatted tree: 357/357 PASS**
  (PX-01, PX-02, PX-03, PX-04, RC4-03, S2-06, page-builder).
- **Privileged-call ratchet: PASS** after the in-lane baseline
  update (public-queries.ts overrideAccess 8 → 10 for the playlist
  resolver's two site-scoped finds; justification extended).
  Set-compare vs base `01e71c1`: **616 keys both sides, zero
  dropped, zero added**.
- **Integration: 17/17 PASS** — dedicated `px05_release_acceptance`
  DB created fresh, **195/195 migrations**; legs:
  site02-px03-layout-patterns + page-builder-acceptance +
  pre-06-presentation-pass-gate + rc404-presentation-journeys.
- **Format**: first repo-wide `format:check` (pinned Prettier
  3.6.2) flagged exactly the four PX-05-layer files; formatted;
  repo-wide re-check **PASS** on the final tree.
- **Typecheck**: `NODE_OPTIONS=--max-old-space-size=4096`, exit 0,
  **zero errors** (main was type-clean at `01e71c1` and stays that
  way). The typecheck script's `next-env.d.ts` rewrite was
  restored — tooling side effect, not part of this delivery.
- **Lint**: ESLint `--max-warnings=0` on all touched code files —
  clean, re-verified after formatting.
- **Existing-test change, recorded**: S2-06's embed test asserted
  the sandboxed iframe in the initial HTML. The PX-05 consent
  facade changes that contract deliberately; the test now asserts
  the approved URL as facade data with **no** `<iframe>` in the
  initial HTML, and the PX-05 suite asserts the sandboxed frame
  after a click. The resolver-side assertions (approved URL only,
  tampered/removed/foreign rejected) are unchanged.

## 4. NOT RUN (honest labels)

- **Production build: NOT RUN locally** (rig OOM on this VM; CI is
  the build arbiter, per the standing pattern). Consequently
  **`verify:presentation-bundles` is NOT RUN** — it gates on build
  output (`.next`) that does not exist locally; it runs in CI.
  No bundle-size figure is claimed for the new islands anywhere in
  this delivery; they are dependency-free own code, and the
  ratified PERF budgets will be measured by CI on push.
- **Browser journeys / live viewport proof: NOT RUN** — no browser
  harness in this lane. The 320px no-overflow claim rests on the
  CSS construction (`min-width: 0` slides, wrapping controls)
  pinned by fixtures, and the island interactions are proven under
  happy-dom, not a real browser. Reduced-motion behavior is proven
  at the CSS-contract level (keyframes exist only under
  `no-preference`) and by the islands' `matchMedia` gates in code,
  not by a live browser with the preference set.
- **Full `verify:release` chain: NOT RUN locally** — the stages
  this packet touches were run individually above; the canonical
  chain runs in CI on push.

## 5. Filed forward (DESIGN.md §8)

- Social/profile embeds — BLOCKED on an owner provider-policy
  decision; nothing registered.
- Product carousel (commerce resolver variant); filterable
  portfolio (PX-08's surface); standalone tabs/accordion runtime,
  timeline, and the layout-wide R1 interaction engine (PX-06).
- `/api/media-assets/file/<id>` — a pre-existing dangling href in
  the page-builder's placeholder replacement (no such route in the
  tree); observed during inventory, not introduced here. The
  download card uses the canonical `/media/<id>` route instead.
- BuilderShell policy threading (PX-02 carry) and pattern
  named-variant selection (PX-11) — unchanged.
