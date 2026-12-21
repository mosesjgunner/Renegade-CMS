# WhatsApp slice — WhatsApp Business as an extended channel

**Date:** 2026-12-20 · **Recomposed base:** fresh main
`7b63365e` (Merge PR #372), after PR #369 merged as
`c066cc38` and the SITE-PRO #370/#371 content landed. The
slice was first built stacked on SOI-05's commit `cbd1e3c0`
(tree `d118d8d8`) as `bad91fac`; that commit was cherry-picked
onto fresh main on branch `soi-whatsapp-main`, leaving the
original `soi-whatsapp-slice` branch untouched. One local
commit; push remains Matthew's tap.
**Charter:** SOI-00 §7 (SOI-11's WhatsApp line, pulled out by
ruling) · **Pre-clear:** `whatsapp-preclear-2026-12-19` —
defaults ADOPTED by Matthew 2026-12-19 13:08 CT (owner BYO
account/token; Renegade never fronts per-message charges;
reply-first with the 24-hour window as a countdown and the
composer locking to approved templates outside it; utility /
auth templates in, marketing out; no recorded opt-in = no
template initiation; stop/block honored immediately; no bulk
sending as a code path; owner hard monthly cap + spend ledger
before any paid send; app+API coexistence honest-unsupported
with assisted fallback; SOI-05 privacy rules inherited).

## Scope as ruled

In: WhatsApp as an optional module riding SOI-04's
private-conversation machinery and SOI-05's inbox — webhook
inbound, the 24-hour service window on the conversation,
free-form private replies inside the window, approved-template
sends outside it, opt-in records with projection-time STOP
handling, template sync from the owner's own WABA, the §9
spend ledger + hard cap in front of every paid send, the
inbox composer strip (window countdown, opt-in state, masked
phone, month spend vs cap, template composer when the window
is closed).

Out, by ruling: marketing templates (refused at sync, never
stored); bulk sending (no code path exists); publish surface
(no adapter registration in `network-reference.ts` — WhatsApp
has no business publish surface in this slice); reactions as
an outbound action (adapter omits `react` → intents settle
unsupported honestly); app+API coexistence (honest-unsupported
until the hosted layer; assisted fallback carries it); live
provider proof (owner legs below).

## What was built

### Stores (migration `20261220_120000_soi_whatsapp_slice`, 220-chain)

- `whatsapp` joins the five shared network enums (accounts,
  network variants, work items, saved queries, API spend) —
  the SOI-04 google-business pattern.
- `template-message` joins the action-intent operation enum;
  `template-message` / `service-reply` join the API-spend
  action categories.
- `social-whatsapp-opt-ins` — opt-in state per (account, phone
  number): status opted-in / opted-out / blocked, source
  (inbound-message / operator-recorded / import), recordedAt.
  Unique per (account, phoneNumber). Service-written only.
- `social-whatsapp-templates` — the account's synced approved
  templates: name, language, category (utility /
  authentication only), body text, parameter count, syncedAt.
  Unique per (account, name, language). Service-written only.

Both collections are post-baseline (created by this
migration), so no upgrade-migration sentinel covers them;
both are claimed by the social module in the registry
manifest. Registry golden moves 266 → 268 collections (Lean
unchanged 86/1/30).

### Rules + service — `whatsapp-rules.ts`, `whatsapp.ts`

- Pure rules: the 24-hour window (`whatsappWindowExpiresAt`,
  `whatsappWindowState` — an unrecorded window reads closed,
  never open), phone masking (last four digits only),
  whole-body STOP/START keyword detection (a sentence
  containing "stop" is a message, not an opt-out), template
  parameter counting/rendering (missing parameters stay
  visible as placeholders — projected copy never invents
  text), and billable classification (templates always
  billable; service replies free inside Meta's 1,000/month
  free tier, billable past it; default NA rate $0.0034 checked
  2026-12-19, owner-overridable via `transportBudget`).
- Opt-ins: first inbound message records the engagement basis
  (source `inbound-message`); STOP flips to opted-out and
  START restores — at projection time, via the inbound
  projection hook, so a stop is effective before any later
  send is attempted. A plain message never resurrects an
  opted-out/blocked record.
- Template sync: GET `/{wabaId}/message_templates` on the
  owner's own token; stores only APPROVED utility /
  authentication templates; local rows no longer approved are
  deleted — the stored set is the sendable set.
- Spend: every WhatsApp send reserves a `social-api-spend`
  row under the intent's action key before dispatch
  (idempotent — a re-execution finds the row, never
  double-spends) and settles on the outcome: confirmed →
  settled at the estimate, definitive failure → waived,
  unknown → charged at the estimate until reconciled (§9).

### Transport — `engagement-whatsapp.ts`, `inbound-verifiers.ts`

- Inbound is **webhook-only, deliberately**: the Cloud API
  documents no message-history read, so there is no poll
  source and nothing fakes one. The verifier is Meta's
  HMAC-SHA256 + hub challenge with units split per `messages`
  change, bound on `metadata.phone_number_id` vs the
  account's phone-number id — a delivery naming another
  number of the same WABA quarantines.
- The normalizer projects customer messages as direct /
  private items keyed on `wa_id`, carrying
  `policyExpiresAt` = message time + 24h (projection stores
  it on the conversation and only ever advances it).
  Delivery-status entries are receipts, never items, and
  never promote an unknown intent. Media items carry captions
  only — no invented text.
- The adapter confirms only on a genuine `wamid`
  (`messages[0].id`); error 131047 (window closed) is named
  plainly; public reply and moderation settle `unsupported`
  with reasons; reconciliation returns `unknown` (no message
  re-read exists — the Telegram precedent).

### Executor — `action-intents.ts`, `inbound-capabilities.ts`

- New operation `template-message`, gated on the `paidSpend`
  capability. Creation is WhatsApp-only, direct conversations
  only; the content hash binds template identity + parameters
  like any approved content; the stored body is the honestly
  rendered template text (or the named marker when the
  template is not in the local synced set).
- The executor's policy-window failure is skipped for
  `template-message` (the template IS the sanctioned
  outside-window path) and applies to free-form replies.
  Before dispatch, the WhatsApp preflight runs: opt-in state
  (`opt-in-blocked` / `opt-in-missing`) → billable
  classification → hard cap (`budget-cap-missing` /
  `budget-cap`). A refused send never reaches the provider.
- Capability snapshot: WhatsApp `read` / `replyPrivate` /
  `paidSpend` documented (review-gated on the owner's own
  WABA + verification); `paidSpend` stays policy-blocked
  until a cap is recorded — the X rule, extended.

### Inbox — `SocialInboxPanel.tsx`, inbound admin route, `inbox.ts`

- WhatsApp thread strip: masked phone, live window countdown
  (or "window closed"), opt-in status + source, month
  committed vs cap. Controls: sync templates, record
  opt-in / opt-out / block. When the window is closed the
  free-form composer disables and the template composer
  (picker + parameter inputs) is the only send path.
- Phone numbers are PII: the thread payload masks WhatsApp
  participants' remote ids server-side (`inbox.ts`); list
  surfaces never carried them; the full number is resolved
  server-side from the stored record at execution time only.
- Route actions: `whatsapp-thread-state`, `whatsapp-sync-templates`,
  `whatsapp-record-opt-in` — all behind the operator grant +
  per-account access check (privileged-call baseline: route
  overrideAccess 3 → 6, new whatsapp.ts entry ×10, both
  hand-justified).

## Verification (local gauntlet, recomposed tree)

- Unit: 5,237/5,237 (581 files) — including new
  `soi-whatsapp-rules` (14) and `soi-whatsapp-adapter` (11).
- Integration: `soi-whatsapp` 8/8 on a migrations-built DB
  (signed webhook → window + opt-in; in-window reply confirmed
  with wamid + $0 settled ledger row; STOP → sends refused,
  nothing dispatched; template sync utility/auth only;
  template without opt-in refused; template with opt-in + cap
  confirmed with rendered body + ledger settled at the
  template rate; cap-exhaustion and no-cap refusals).
  Neighbors: SOI-02 12 + SOI-03 3 + SOI-04 3 + SOI-05 12 +
  SOI-13A 8 = 38/38 (46/46 total).
- Migrations: fresh chain (220) PASS on a dedicated
  `_release_acceptance` DB; upgrade rehearsal PASS on a
  dedicated `_upgrade_acceptance` DB, zero data loss.
- Typecheck PASS; lint PASS; format check PASS; boundary,
  import-cycle, privileged-call, regression, and RC4-ledger
  ratchets PASS (presentation bundles skipped locally — no
  production build tree). Browser specs grepped: no spec
  references the touched inbox surfaces (production build +
  browser gate are CI's job).

## Honest gaps

- **No live provider proof.** Owner legs gate it: Meta
  business verification, display-name approval, template
  approval on a real number, and a verified WABA token. The
  pass file claims harness proof only (charter A43).
- Coexistence (app + API on one number) is not built and not
  claimed; assisted fallback carries that case.
- Template parameter rendering covers body parameters only
  (header/button components are not sent by this slice).
- The slice has been recomposed onto fresh main
  `7b63365e` after #369's merge; it is not itself on main.
  Its push and PR remain Matthew's taps, and the post-merge
  union diff will be owed after it lands, per standing
  delivery rules.
