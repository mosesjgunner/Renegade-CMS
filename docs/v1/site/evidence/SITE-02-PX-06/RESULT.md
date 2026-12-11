# SITE-02 PX-06: first reusable block motion slice

**Partial.** The Puck block inspector can set or clear a self-animation on
the existing R1 interaction record. The first supported rule runs once on
viewport entry (the inspector default) or load, and offers reveal, fade,
slide and scale. It accepts only the existing duration tokens. Editing
it preserves other recorded rules; those rules remain inactive in this
slice. No authored CSS, code, selectors or cross-block dispatch run.

The published renderer and preview use the same presentation path. Blocks
with no supported motion have unchanged markup. Motion does not hide
server-rendered content. Mobile uses the same bounded recipes; reduced
motion, a missing browser capability, keyboard focus, or disabled JS
leaves the content visible. No dependency was added.

Local proof: the six PX-01 through PX-06 unit suites passed (125 tests).
The new fixtures round-trip Puck data through the publish contract, reject
unknown recipes and malformed targets, and show that cross-block cycles
do not execute in this subset. A local 375 px Chromium component harness
hydrated the real motion scope, observed one reveal on scroll, and verified
the reduced-motion and JavaScript-off fallbacks and keyboard focus.

Not yet proven: a full authenticated builder save/publish browser journey
against a running CMS, or a production bundle budget measurement. Other
trigger/action recipes, cross-target graph behavior, the remaining P0
effects, and P1 timeline authoring are not claimed here.
