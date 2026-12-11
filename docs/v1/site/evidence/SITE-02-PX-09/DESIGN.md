# SITE-02 PX-09 — Design: forms and overlays

Packet: V1-SITE-02 §8 PX-09 (deps PX-01, PX-02, PX-06): "Extend
canonical forms; conversion overlays, spam/rate controls, delivery
state and real lead journey. Prove validation, idempotency,
accessibility and no secret exposure." Design recorded in the lane's
progress log (`~/workspace/rc3-wave3-logs/progress-site02-px09.md`);
this document carries the decisions and the implementation record.
Result: `RESULT.md` in this folder.

## 1. The form journey: one canonical form, two surfaces, one contract

The substrate already existed and was not rebuilt: the audience
collections (`form-definitions`, `form-schemas`, `form-submissions`),
`loadPublicForm`/`submitPublicForm` in the audience service (schema
validation, consent snapshot, execution-lock + key-lookup
idempotency), the intake executor (`executeIntakeActions`:
create-contact → a `contacts` row at `lead` status, create-task → a
`workflow-items` task, `actionState` journal, submission status →
`triaged`/`held`/`received`), and the public endpoint
(`api/forms/[formId]`: same-origin check, per-client rate limit,
honeypot → 422, 64 KB body cap, idempotency-key format gate). The
dedicated form page already had the client half of the journey
(`PublicForm`). The gap PX-09 closes: the embedded `publisher.form`
block rendered a plain HTML form against that JSON-only endpoint —
no key minting, no state, no journey.

**Decision:** the block's server markup is unchanged; it is wrapped
in a new client island, `EmbeddedForm`, which mirrors `PublicForm`'s
semantics exactly (same endpoint, same key discipline, same honest
states), so an embedded form and a form page behave identically:

- **Idempotency:** one key per answer set — minted on first submit,
  reused for retries of the same answers, regenerated when any
  answer changes. The island blocks re-entry while a request is in
  flight and disables the submit control; the endpoint's own
  idempotency is the second layer. A double click, a double tap, or
  a network retry cannot create a second submission.
- **Honest delivery state:** success language appears only after a
  2xx response with `received: true`. 422 field errors render as a
  summary whose entries focus the offending control, mark it
  `aria-invalid`, and preserve the visitor's answers; focus moves to
  the first errored control. 429 and network failures say so plainly
  and claim nothing. The status region is `aria-live="polite"`.
- **No secret exposure:** the request body carries exactly
  `{values, honeypot, idempotencyKey}`; the island logs nothing; the
  hydrated definition the block renders from is the resolver's
  whitelist projection (id/title/fields/consentText/endpoint) — a
  fixture poisons the definition with planted secrets and proves
  none reach the markup.
- **Spam/rate controls** stay where the comms-security rules put
  them: the endpoint's honeypot, per-client rate limit, same-origin
  check, and the `MESSAGING_HALT` gate downstream. PX-09 builds no
  parallel sender and no second limiter; the island surfaces the
  endpoint's verdicts honestly.

Owner-side delivery state already existed (the admin submission
record and its `actionState` journal); PX-09's integration proof
walks it end to end (see RESULT).

## 2. Conversion overlays on the PX-06 engine — no second runtime

PX-00 found no overlay system; PX-06 built the interaction engine
and its `open-overlay` action (dialog `showModal` when a `<dialog>`
is present, focus in, Escape, focus return). PX-09 adds the two
overlay components the audit filed forward and one runtime rule:

- **`publisher.popup`** — slot children rendered inside a native
  `<dialog>`. A closed dialog is `display: none` from the UA
  stylesheet, which solves the hidden-until-open problem by
  construction: no visibility state, no teaser markup, no layout
  trace. The close button carries the runtime's
  `data-overlay-close` hook; presentation is `modal` or `slide-in`.
  Opening is any block's `open-overlay` interaction (a CTA click is
  the canonical pattern) — the component invents no trigger of its
  own.
- **Frequency caps in the runtime** — the popup declares its cap as
  data on the dialog (`data-frequency="session" | "once"` +
  `data-frequency-key`, a content hash). The runtime's open-overlay
  path consults the cap only for AUTOMATIC triggers (load,
  viewport-enter, scroll-progress); visitor-initiated opens (click,
  focus, hover) are never capped. Any successful open records the
  key, and closing records it too, so a dismissed popup never
  auto-reopens inside its window. Default is `session`; `always`
  emits no cap data. Storage failures fail open — a cap is an
  annoyance control, not a security boundary.
- **`publisher.announcement-bar`** — the announcement region's
  dedicated block (the slot existed; only cta/rich-content/pattern
  were allowed). Server-rendered visible — an announcement is
  content, not a teaser. The `AnnouncementBar` island adds dismissal:
  remembered in `sessionStorage` under a key derived from the bar's
  content, so dismissal persists for the session and an owner
  editing the message (changing the key) brings the bar back. On
  dismiss, focus is released to the document body if it was inside
  the bar. Added to the announcement slot allowlist in both bundled
  themes.

**Exit-intent is deliberately not built.** The frozen R1 trigger
vocabulary (PX-01) has no exit-intent trigger; inventing one inside
a component would fork the vocabulary every other packet compiles
against. Filed forward: exit-intent arrives only through a recorded
contract revision that adds the trigger to the vocabulary, the
compiler, and the runtime together.

**Canvas limitation (recorded, PX-06 precedent):** the popup's
dialog stays closed in the editor canvas — the canvas does not
execute interactions — so the popup's fields and slot are edited
through the outline and fields panel, exactly as interaction-driven
states are. The dialog content is fully present in the document
structure; nothing about the published page is affected.

## 3. The PX-10 seam

Form outcomes already flow through the endpoint's
`recordBrowserOutcome` `form_submit` telemetry. Overlay open/close
events are NOT recorded today — the runtime performs them silently.
PX-10 (analytics) consumes conversion events from those two seams;
adding an overlay event stream is PX-10's work, named here so it is
not faked in PX-09.

## 4. Budgets and gates (§9 / PERF)

No new dependency. Two small islands (`EmbeddedForm`,
`AnnouncementBar`) join the presentation layer; the popup and bar
are server-rendered components. CSS is one appended starter.css
section; the single animation (slide-in) exists only under
`prefers-reduced-motion: no-preference`, and the dialog's `display`
is never overridden (a fixture pins this, since overriding it would
unhide closed dialogs). Registry growth is exactly +2 (80 → 82),
pinned in-lane in the PX-05/PX-06 suites per the registration rule.
