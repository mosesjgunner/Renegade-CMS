# SITE-04 CE-04 — DESIGN

**Packet:** CE-04 — destructive editor, layout and persistence testing.
**Type:** TEST/VALIDATION build. The battery is the deliverable. Product
defects are filed in RESULT.md's defect ledger (severity + owning packet,
feeding CE-08); they are never silently fixed in this lane and never
silently dropped. A red battery result with a filed defect is a success
of this packet; a hidden one is a failure.
**Base:** main `75f67e1b` (merge of PR #296; PX-01..09 + CX-03 merged;
registry 91 components; privileged-call baseline 627 keys).

## Scope (from CE-00's execution plan §3/§4 + destructive matrix map)

Assigned §4 rows: D01, D03, D04, D05, D08, D18 (PARTIAL — machinery
proven piecewise, the assembled destructive run missing), D02 and D06
(ALREADY-COVERED — assembled re-runs on the PX-era surface), the
mandatory combination D02+D03+D04 (editor recovery), D12+D18 where it
rides the same journey, and D10 (GAP — the flagship composition attack)
with D10+D11 riding it.

Three deliverables:

1. **The durable-state battery** —
   `tests/integration/site04-ce04-destructive-battery.integration.test.ts`.
   Fault injection at the real save/publish boundary: the layouts PATCH
   route handler invoked in-process with a real passkey session (the
   same cookie strategy the production server resolves), against a
   dedicated `ce04_release_acceptance` database. After every attack the
   battery asserts on _durable state_ (stored revision,
   publishedRevision, revisionHistory, resolved public snapshot) — not
   HTTP status alone. The invariant under every fault: saved work is
   never silently discarded, and the public site changes only by an
   intentional, complete publish — never torn, never leaked from draft.

2. **The PX-era browser journey** —
   `tests/browser/site04-ce04-px-era-journey.spec.ts`. On the PRE-03
   harness pattern (Playwright against the production standalone build,
   passkey session, `bindPresentationSite`): builder → edit PX-02..09
   surfaces (tabs, dynamic query list, popup interaction, motion) →
   save → publish → public render verified. Plus the D02+D03+D04
   combination legs in-browser: a second context's conflicting save,
   a mid-save network sever (route abort), a refresh mid-edit — each
   followed by the recovery the machinery promises. Reduced-motion and
   JavaScript-off legs observe the fallbacks. This closes SITE
   release-blocker #1 (CX-00 ledger §4): no browser test drove the
   PX-era surfaces end to end before this packet.

3. **The D10 composition attack** —
   `tests/browser/site04-ce04-d10-composition.spec.ts`. One published
   page composing sticky header navigation + sticky bar + popup
   (PX-06 interaction) + carousel + motion reveal + nested layout
   (section/columns) + dynamic query list, attacked at desktop and
   mobile widths: keyboard focus order and popup focus trap/return,
   Esc handling, sticky behaviour under scroll, z-order sanity (the
   popup above the sticky chrome), bounded work (the page settles —
   no runaway animation loop), reduced-motion and JS-off visibility.
   D11 rides the same page: an honestly-empty query list and a very
   long string block, asserting no horizontal overflow and no
   sample-content masquerading as results.

## Method notes

- **Route-handler invocation:** the integration battery imports the
  PATCH handler from `src/app/(frontend)/api/layouts/[id]/route.ts`
  and calls it with a standard `Request`. This is the production code
  path (auth, write lock, revision check, validation, publish) minus
  the HTTP transport; the browser specs cover the transport-included
  path. Both are labeled as what they are in RESULT.md.
- **Public resolution:** assertions about "what the public sees" use
  the real public machinery (`hydratePublicLayoutRecord` /
  revision-history resolution at `publishedRevision`), the same code
  the public renderer consumes — never a re-implementation.
- **Serialization:** heavy suites and browser runs never overlap other
  lanes' runs on the shared rig; the production build runs solo.
- **Honesty labels:** anything not run is labeled NOT RUN with the
  reason. D05's app/worker-restart leg is covered by the jobs-plane
  fault suite (`rc415-jobs-webhooks-faults`) and the installer
  interruption harness; this packet's D05 leg proves publish
  _interruption consistency_ (a severed or malformed publish leaves
  either the old or the new published state, whole) and says so.
  D17 (provisioning) is BLOCKED upstream and out of scope here.
