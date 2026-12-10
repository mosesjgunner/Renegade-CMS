# PERF-09 — Surface × state review (static, from code)

The plan asks for all nine product surfaces reviewed at desktop,
tablet and mobile sizes in populated, empty, error and loading
states. A live visual review needs the production build, which does
not complete on this rig (OOM) — that review is **NOT RUN** here;
the procedure and the harness for it ship in `tests/visual/`
(baseline generation on a build-capable host, three viewports
matching the editor device widths 375/768/1280). What follows is the
static half of the review: for each canonical surface (SHOP-08
enumeration), which shell renders it, which styling system it
actually uses, and how its states are expressed in code. Sources:
the two PERF-09 audits (public/theme and admin/CSS) with counts
reproduced in RESULT.md.

| #   | Surface                       | Shell(s)                            | Styling system in code                                                                                                                                       | State expression                                                                            |
| --- | ----------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| 1   | Content & Editorial           | Payload admin + frontend `/admin/*` | writing-canvas.css + writing-editor.module.css (Payload-class overrides by necessity); frontend centers use inline styles/Tailwind                           | Save-state kit (forms) on some surfaces; UXF-011 tracks the rest (UX-owned)                 |
| 2   | Presentation & Page Builder   | Frontend                            | starter.css `[data-block]` system + `--presentation-*` tokens (the one fully token-driven surface); BuilderShell hand-rolls 154 palette classes beside it    | Builder preview = same `[data-block]` CSS as public output (shared by design)               |
| 3   | Media & DAM                   | Both                                | ImageEditorModal.module.css (47 hex, no reduced-motion guard on its spinner); MediaCommandCenter inline styles (221 hex) + PERF-08 reveal windowing          | Upload/progress states per-module; no shared skeleton                                       |
| 4   | Discovery & Distribution      | Frontend (public)                   | Public pages on starter theme tokens; indexing center = admin inline/Tailwind mix                                                                            | Public search page hand-rolls palette classes (56)                                          |
| 5   | Workflow & Scheduled Releases | Frontend `/admin/*` + Payload       | ReleaseCenter inline styles (251 hex); PublishingCenter.module.css is the token-cleanest center (0 hex) and owns the tree's only pagination                  | Status pills: primitives StatusPill in 3 views; hand-rolled elsewhere                       |
| 6   | Audience & Sovereign Telecom  | Frontend `/admin/*`                 | AudienceCommandCenter: 326 hex / 303 inline-style lines — the least tokenized surface in the tree                                                            | Hand-rolled tabs, hand-rolled pagination, hand-rolled headers                               |
| 7   | Community & Real-Time         | Frontend (public + member)          | Public theme CSS for shells; discussion components use stone palette classes; RecorderWorkspace.module.css is exemplary (focus + reduced-motion in 23 lines) | Loading = text states; discussion tree cost fixed in this lane (B-F11)                      |
| 8   | Commerce & Fulfillment        | Frontend (public + admin)           | Public commerce on theme tokens + `.surface-card`/`.btn` classes; admin commerce centers hand-roll headers/empty states (bare `<h1>`, raw `<p>`)             | Donation form has dedicated a11y unit assertions; checkout covered by browser gate journeys |
| 9   | Operations, Backup & Restore  | Payload admin                       | Registered Payload views: primitives adopted in RedirectManager; NavigationCenter/IndexingCenter/CapabilityCenter/SecurityCenter hand-roll headers           | ErrorState/EmptyState primitives exist; adoption is the gap, not the kit                    |

## Cross-surface conclusions

1. **Two shells, three styling dialects.** Payload-shell views get
   Payload CSS + admin tokens + writing-canvas; frontend-shell pages
   get Tailwind + starter.css; big operator centers mostly use inline
   styles with hard-coded slate hex (1,484 hex occurrences in admin
   TSX). The design system's token layer is respected exactly where
   it was built (primitives, public blocks) and bypassed where it
   wasn't adopted.
2. **The kit is not the gap; adoption is.** Primitives cover header,
   section, action, pill, empty, error, detail, skeleton, validation,
   save-state — but only 3 production views import them, the
   skeleton/validation members are showcase-only, and a parallel
   forms kit duplicates two of the concepts (ownership: UX program,
   UXF-011).
3. **States are expressed, but per-module.** Loading is text
   (`<p role="status">`) in at least five views while a
   reduced-motion-aware LoadingSkeleton sits unused; empty states
   are raw `<p>` copy in most centers; the only shared pagination
   lives in PublishingCenter.
4. **Responsive behavior is systematized on the public side**
   (`.rg-visibility`, one HTML stream, editor-matched breakpoints)
   and per-module on the admin side (each center CSS carries its own
   breakpoints, e.g. PublishingCenter ≤700px, ImageEditorModal two
   breakpoints).

## What this lane changed vs filed

Changed (with proof in RESULT.md/BENCH.md): token-contract
completion (muted/compact/relaxed), focus-rule relocation,
starter.css literal discipline + dead-code removal, discussion
render cost (B-F11), selection-color consistency, CSS ratchets,
visual harness scaffolding.

Filed forward (evidence + fix shape in RESULT.md): the
159-class palette bypass in the presentation components themselves,
the universal transition override, dark-scheme token remapping
(owner decision), ThemeCenter token migration, primitives/forms
adoption program (UX-owned), the CommunityModerationCenter
dual-shell registration, shared Tabs, ImageEditorModal token +
reduced-motion pass.
