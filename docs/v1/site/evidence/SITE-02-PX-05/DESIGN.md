# SITE-02 PX-05 — Design: media, motion and interaction components

Packet: V1-SITE-02 §8 PX-05 (deps PX-02, PX-03, PX-04). Design
recorded in the lane's progress log
(`~/workspace/rc3-wave3-logs/progress-site02-px05.md`); this document
carries the decisions and the implementation record. Result:
`RESULT.md` in this folder.

## 1. Dependency decision — no new dependency, with the platform-first proof

PX-00 held Embla (carousel) and Motion (animation) as candidates
behind platform-first proof measured against the ratified PERF
budgets. PX-05 is the packet that had to run that proof, and the
platform met every bar in scope:

- **Carousel** — CSS scroll-snap gives the mechanics (momentum,
  swipe, snap) at zero JS cost; the WAI carousel requirements the
  draft names (keyboard controls, pause, ARIA slide semantics) are
  native buttons + a small island that scrolls the track. Embla's
  remaining edge (physics easing, drag curves) is not a capability
  the packet's acceptance names. **Embla stays uninstalled.**
- **Lightbox** — the native `<dialog>` element supplies the modal
  focus trap, Escape-to-close, and focus return by construction;
  no Radix/Floating-UI primitive is needed for a centered viewer.
- **Motion** — reveal, marquee, and parallax are
  IntersectionObserver + CSS transitions/transforms. Motion (the
  library) stays a candidate for PX-06 only if the trigger/action
  runtime demonstrates a capability this cannot meet; nothing in
  PX-05 does.
- **Before/after** — a native `<input type="range">` is the
  accessible control; the island only maps its value to a clip.

The PX-05 islands are dependency-free own code (six small client
components). No bundle measurement is claimed locally — the
production build does not run on this rig (OOM); CI arbitrates, and
RESULT.md labels it NOT RUN rather than estimating.

## 2. Motion scope reconciliation (recorded, not silent)

The R1 contract (PX-01 REVISION.md §5, and the `LayoutBlock`
comment in `page-builder.tsx`) assigns execution of the recorded
`interactions` vocabulary to **PX-06**. PX-05 does not fork that
assignment: no layout-wide trigger/action engine is built here.
What PX-05 ships is the component-scoped motion layer PX-04 filed
forward ("PX-06 owns the runtime — you own the components' motion
behavior"): motion expressed as typed component props (`autoplay`,
`motion: parallax`, marquee `behavior`, the reveal wrapper) executed
by a bounded, per-component runtime. The general engine, its
negative fixtures (cycles, invalid targets), and the timeline stay
PX-06's.

## 3. Background-media / fullscreen hero — ruling

PX-04 filed this as PX-05's decision point ("needs R1 vocabulary
for media backgrounds / viewport height"). **Ruling: BUILD,
bounded, as the new component `publisher.hero-media`** — not by
widening `publisher.hero`'s variant options, so hero's shipped
behavior and its R1 variant declarations are untouched. The bounds:

- Background = the block's media image through the existing media
  path; height and overlay are closed selects (`standard` /
  `tall` / `fullscreen`; `shade` / `strong` / `none`).
- An optional background video resolves through the media
  publishing policy from a separate `video` reference (the PX-04
  video resolver, generalized to a named reference key). Only a
  **native** projection can become a background; an embed-kind
  video is ignored as a background (an iframe is not a background).
- The video upgrade is client-gated: muted, looping, `playsInline`,
  poster-first, and it never mounts under `prefers-reduced-motion`
  or a data-saver connection. It is decorative (`aria-hidden`); the
  content layer carries all meaning. Nothing autoplays with sound —
  the video is muted by construction and has no audio path.
- Parallax is an opt-in `motion` prop: a bounded ±24px transform on
  the background layer, rAF-throttled, never installed under
  reduced motion.

## 4. Embeds — click-to-load consent state

Before PX-05, `publisher.custom-embed` and the embed kind of
`publisher.video` rendered the provider iframe directly
(`loading="lazy"` defers but does not consent). PX-05 routes both
through `EmbedFacade`:

- The server render contains **no iframe and makes no third-party
  request**. The approved URL (unchanged policy: `assertSafeEmbedUrl`
  approves YouTube only) rides in `data-embed-src`; the facade names
  the provider and states that nothing loads until the visitor
  chooses to play.
- The click swaps in the iframe with the identical sandbox,
  referrer-policy, and permission attributes the direct render used.
- The projections (`HydratedEmbed`, `HydratedVideo`) gain an
  optional `provider` so the facade can name the host honestly.

One existing test changed meaning and was updated in-lane with its
reason recorded: S2-06's "renders only the approved provider URL in
a sandboxed frame" now asserts the facade contract (approved URL
present as facade data, no `<iframe` in initial HTML); the
sandboxed-frame half is asserted interactively by the PX-05 suite.

## 5. Social/profile embeds — BLOCKED, not built

The brief's "social/profile embeds" cannot be honestly built in
this packet: the media publishing policy approves exactly one embed
provider (YouTube). There is no approved social provider, no
consent/privacy policy for one, and approving a third-party social
embed is an owner policy decision (sovereign-first posture), not a
packet-level call. **No social-embed component is registered and
nothing is faked**; the PX-05 suite pins the absence. Filed forward
with the blocker named (§8).

## 6. What was built

**New components (7)** — all in `themes/components.tsx`, all with
the §9 shape (meaningful default or honest configuration state,
real renderer, typed fields, fallback, tests):

- `publisher.carousel` — album-driven image carousel. Hydrates
  through the gallery's own resolver (registered for this
  component), so availability and site scoping are the gallery's.
  Slides render server-side in a scroll-snap track; the `Carousel`
  island adds previous/next buttons, dots, arrow-key/Home/End
  operation, and opt-in autoplay that never starts under reduced
  motion, pauses on hover/focus/manual navigation, and carries a
  pause/play toggle.
- `publisher.content-carousel` — the bounded content query's
  results as linked slides (registered in `hydratePublicQueries`).
- `publisher.hero-media` — §3.
- `publisher.before-after` — two media selections, native range
  control, clip-mapped top layer; both images visible in the
  server render at the configured split.
- `publisher.logo-strip` — bounded logo slots; CSS marquee
  (duplicated track, pause on hover/focus-within) or a static
  wrapped row; under reduced motion the marquee never animates
  (the keyframes exist only under `no-preference`).
- `publisher.playlist` — a show's recent episodes (bounded,
  `limit` clamped 1–12) projected by `resolvePlaylistBlock`
  through the **same** episode projection as PX-04's audio block
  (extracted as `projectEpisodeAudio`, so the lock rule has one
  definition): members-gated episodes list by title with NO audio
  URL; unlocked episodes with no playable audio and unpublished
  episodes are not projected. Renders the shared `PodcastPlayer`
  for the selected episode plus the episode list.
- `publisher.download-card` — a media selection offered via the
  canonical `/media/<id>` URL with a `download` attribute. (Note:
  the `/api/media-assets/file/<id>` href the page-builder's
  placeholder-replacement writes has no route in the tree — a
  pre-existing dangling reference, observed and filed in §8, not
  silently copied.)

**Extended (4):**

- `publisher.album-and-gallery` — `masonry` joins the layout
  options (CSS columns), and an opt-in `lightbox` boolean wraps
  images in trigger buttons + the `MediaLightbox` island (native
  `<dialog>`, arrow keys, counter; the shown image is the rendition
  already on the page). Unset, the rendering is byte-identical to
  the shipped one (fixture-pinned).
- `publisher.testimonials` — `carousel` joins the `display`
  options; the same cards render as slides in the shared carousel.
  `grid`/`featured` are unchanged.
- `publisher.custom-embed`, `publisher.video` (embed kind) — the
  consent facade (§4). Native video is untouched.

**Islands (new client components, zero-dependency):** `Carousel`,
`MediaLightbox`, `EmbedFacade`, `BeforeAfter`, `HeroMedia`,
`PlaylistPlayer`, `MotionReveal` (the bounded reveal runtime:
IntersectionObserver-gated, applies its hidden starting state only
after confirming IO support and no reduced-motion request, so
no-JS and reduced-motion visitors keep the server render exactly).

**Icons:** the curated set grows 12 → 20 (play, pause,
chevron-left, chevron-right, close, lock, download, expand), same
stroke style, still inline SVG with no asset or font.

**Styling:** a PX-05 section in `starter.css`. All animation and
transition declarations live under
`@media (prefers-reduced-motion: no-preference)`; the marquee
keyframes exist only there. Tracks use `min-width: 0` slides so
nothing overflows at 320px (construction + fixtures; a live
viewport proof is NOT RUN — no browser harness in this lane).

## 7. Privileged-call baseline

`resolvePlaylistBlock` adds two site-scoped read-only finds to
`public-queries.ts` (overrideAccess 8 → 10). The baseline entry was
updated in this same delivery per the ratchet's own rule, its
justification extended to name the resolver and why the override
widens no access. Set-compare vs base `01e71c1`: **616 keys on both
sides, zero dropped, zero added**; the only count changes on shared
keys are public-queries.ts 8→10 (PX-05) and the PX-03/PX-04 updates
inside the composition.

## 8. Filed forward

- **Social/profile embeds — BLOCKED** on an owner provider-policy
  decision (§5). Nothing registered.
- **Product carousel** — commerce hydration resolves product
  grids, not a carousel projection; the mechanics ship here and a
  commerce carousel is a resolver variant for a later packet
  (PX-08/PX-13 territory).
- **Filterable portfolio** — filter/sort controls are PX-08's
  dynamic-binding surface per the draft §8; not duplicated here.
- **Standalone tabs runtime, accordion runtime, timeline,
  multi-track motion** — PX-06 (interactions) as recorded in §2.
- **`/api/media-assets/file/<id>`** — the page-builder's
  placeholder-replacement href names a route that does not exist
  in the tree (pre-existing; observed during PX-05 inventory, not
  introduced or worsened here). Whoever owns the placeholder
  replacement path should point it at `/media/<id>` or build the
  route.
- **BuilderShell policy threading** (carried from PX-02) and
  **pattern named-variant selection** (PX-11) — unchanged.
