# SITE-02 PX-04 — Design: widget kit A (core and business components)

Packet: V1-SITE-02 §8 PX-04 (deps PX-02, PX-03). This document
carries the design recorded in the lane's progress log
(`~/workspace/rc3-wave3-logs/progress-site02-px04.md`) plus the
implementation record. Result: `RESULT.md` in this folder.

## 1. Substrate constraints found first

- **No array/repeatable field type exists.** `PresentationField` has
  no repeatable type; `validateComponentProps` rejects unknown props
  and enforces types strictly. Kit-A list-shaped data (FAQ items,
  pricing tiers, steps, testimonials, business hours) therefore uses
  **bounded fixed slots** — the established
  `publisher.navigation` link/secondaryLink/tertiaryLink pattern —
  or query hydration. No contract change in this packet.
- **Bespoke overrides keep legacy field sets.** Components that
  already shipped through the generic factory keep every legacy
  field and only gain fields; new behavior switches go into **new**
  select fields, never narrowed `variant` options, so published
  snapshots and existing tests keep their meaning.
- Every widget follows the §9 gate: meaningful default, real
  renderer, typed editor fields, honest sample content,
  accessibility behavior, responsive styling under the ratified
  PERF budgets, declared module requirements (`requiresModules`),
  a fallback render, and tests.

## 2. Made REAL (were generic-factory shells)

Via bespoke overrides in `themes/components.tsx` (legacy fields
kept, fields only added):

- **faq** — native `<details>`/`<summary>` accordion: keyboard
  operable by construction, no JS runtime.
- **comparison-table** — semantic `<table>` inside a focusable,
  labelled scroll region; trailing value columns with neither a
  header nor any cell value are dropped so the table stays honest.
- **chart-and-stat** — stats plus bars, via a new `display` select.
- **video / audio** — server resolvers in `public-queries.ts`
  (`resolveVideoBlock` / `resolveAudioBlock`, registered in
  `compositionResolvers`) project media through the media
  publishing policy into `HydratedVideo` / `HydratedAudio`
  contracts. Native video projects only URLs its asset outputs
  support (baseline MP4 required; HLS/poster/captions when
  present); embed URLs pass the approved-provider policy;
  **members-gated episodes project `locked: true` with NO
  enclosure URL**. Both declare `requiresModules: ['media-studio']`.
- **team**, **pull-quote** (gains attribution), **feature-grid**
  (feature slots with icons; falls back to the exact generic render
  when no feature slot is filled).
- **hero split** was already CSS-real; it gains variantStyles
  adoption (§5).

## 3. New components (13)

testimonials, pricing-table, business-hours, service-list,
contact-info, button-group, divider, spacer, callout, badge, icon,
certifications, steps.

- **testimonials** carries provenance fields (name, role/source);
  sample content is labelled sample content — **no fabricated
  reviews** are presented as real.
- A new curated inline-SVG icon module
  (`src/modules/presentation/icons.tsx`, 12 icons, `aria-hidden`
  by default) backs the icon-bearing components; no icon font, no
  external asset, no public-JS cost beyond the components that use
  it.

## 4. PX-00 findings resolved

- **Donation dedup — decision recorded.** `publisher.donation` is
  the publisher-level campaign CTA; `commerce.donation-card` is the
  product-tied tip card. Dedup is by positioning, recorded in a
  code comment at the registry entry. The hard-coded Renegade
  Party defaults are **removed**: neutral defaults ("Support this
  work" / "Make a one-time contribution."), the FEC span and the
  party-red button styling are gone from the shared registry.
- **contact-form-placeholder retired.** It stays registered (so
  published snapshots still resolve) but leaves the palette (via
  `puck-adapter.ts`) and delegates to the real `publisher.form`
  render when a form is selected; with no form selected it renders
  byte-identical legacy output. Its palette slot routes to the
  form resolver.
- **newsletter-cta gains a real capture path.** New `mode` field:
  `link` preserves the legacy rendering exactly; `inline` renders
  `NewsletterCapture` — a client form posting the
  `/api/subscribers/subscribe` JSON contract with honest
  double-opt-in status text (no fake "subscribed" state). Declares
  `requiresModules: ['newsletter']`.

## 5. variantStyles adoption

The PX-02 mechanism (declaration layer from PX-01 R1, engine from
PX-02) is adopted by shipped components: hero, cta, newsletter-cta,
donation, testimonials, pricing-table, team, callout declare
`variantStyles` presets. Pattern **named-variant selection** on
instances stays filed forward — patterns have no variant field;
that is PX-11 territory, not faked here.

## 6. Styling

`starter.css` gains a PX-04 section: `minmax(0, …)` tracks and the
same no-overflow construction as PX-03; the chart-bar collapse
breakpoint sits at ≤640px (moved off 767px so PX-03's pinned
mobile block stays last in the cascade). The PERF-09 token
contract is honored, not forked — kit renderers consume the
existing `var(--presentation-*)` references through the PX-02
`kitShell` attribute set, so the style engine paints kit blocks
unchanged.

## 7. Privileged-call baseline

The two new resolvers raised `public-queries.ts` overrideAccess
occurrences 6 → 8. The baseline entry was updated in this same
delivery per the ratchet's own rule, its justification extended to
name the resolvers and why the override widens no access (read-only
projections through the media publishing policy; gated episodes
project locked with no enclosure URL). Key set vs base `01e71c1`:
616 keys on both sides, zero dropped, zero added.

## 8. Filed forward (recorded during design)

- Background-media / fullscreen hero — no media-background or
  viewport-height in the R1 vocabulary; PX-05 decision point.
- Timeline; location list and restaurant menu (PX-13); review
  list (no provider adapter exists); appointment CTA (PX-11
  preflight); standalone accordion/tabs runtime (PX-06);
  announcement bar (PX-07).
- BuilderShell policy threading (carried from PX-02).
