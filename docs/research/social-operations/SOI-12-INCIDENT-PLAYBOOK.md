# SOI-12 — Social Operations Incident Playbook

Short, ordered plays for the failures the charter §11 names.
Each play ends at a verified state, not a hope. The Overview
section of the workspace (`/admin/social`) is the incident
dashboard: operations-paused banner, unknown-action count,
held-item count, per-account credential health.

## 1. Sends are going out that should not (wrong content, wrong account, runaway automation)

1. Settings → **engage the kill switch** for the site. Every
   pending queue item is held in place; the executor skips
   paused items even if a dispatch job fires late.
2. Check the Overview: operations paused, held count matches
   the queue you expected.
3. In the publishing panel, inspect the held items; cancel the
   wrong ones individually. Do NOT resume the scope wholesale.
4. Posts already published are provider-side: delete them at
   the provider (the attempt row carries the provider ID/URL),
   or via the item's delete action where the network supports
   it.
5. When the cause is fixed: release the kill switch, then
   resume deliberately per scope from the publishing panel.
   Residual risk: a send whose dispatch raced the pause may be
   `unknown` — reconcile it (play 2) before assuming anything.

## 2. A send's outcome is unknown

1. Do nothing hasty: an `unknown` attempt may have landed.
   Blind resend = duplicate post.
2. Open the attempt: where the network supports lookup, the
   executor reconciles against the provider's own record and
   settles `confirmed` or `failed` with the receipt attached.
3. Where no lookup exists, a person reviews the provider
   surface by hand and records the disposition (waived to
   manual with the evidence noted). The state machine refuses
   to call a manual check a provider confirmation.

## 3. Webhook storm / forged deliveries

1. Forged or unsigned deliveries are rejected before any
   write; a flood shows up as rejected requests, not data.
2. If deliveries from a real provider start failing
   verification, assume the signing secret rotated: re-check
   the provider app secret against the connection, in that
   order. Do not loosen verification — there is no such switch.
3. Ambiguous account mapping quarantines the event. Resolve
   the binding (the remote account ID must map to exactly one
   connection) and let the replay path reprocess; duplicates
   are idempotent by envelope key.

## 4. Provider 429 / outage

1. Poll checkpoints back off exponentially with jitter and
   honor `Retry-After`; sync health shows `backoff` with the
   last error. No action is needed for a provider-side outage.
2. If backoff persists past the provider's recovery, check the
   account's credential health — an expired token disguises
   itself as an outage. Reconnect the account; polling resumes
   from the durable checkpoint, and the overlap window +
   dedupe keys make the catch-up write each item once.

## 5. Token revoked / account disconnected mid-flight

1. The runtime rechecks capability at dispatch: a revoked
   account's queued sends stop and its polling stops; the
   account shows reconnect-required. Nothing is rerouted to
   another account, ever.
2. Reconnect (owner, provider sign-in) or leave it stopped.
   Pending items for the account stay held until you pause or
   cancel them deliberately.

## 6. Private content suspected outside the inbox

This is the fail-closed case (charter §11). Treat as a
security incident:

1. Engage the kill switch for the site.
2. Preserve evidence: which surface showed it (preview, search,
   analytics, export), which account/site, timestamps.
3. The standing invariants say it cannot happen by design: DM
   bodies are read by no report, preview, search index or
   export path. If it did, a code path regressed — do not
   "fix forward" quietly; capture the route and payload shape
   for the report.
4. Rotate the affected account's credentials at the provider
   if exposure touched tokens.

## 7. Spend looks wrong (X / WhatsApp)

1. Metered actions run only under a recorded hard cap; the
   spend ledger (`social-api-spend`) has the per-action
   estimates and settlements. Read it first.
2. To stop spend now: set the account's transport budget cap
   to remove the recorded cap (inbound panel) or zero the X
   read cap (analytics settings) — with no cap recorded, the
   policy gate closes and metered actions stop. WhatsApp paid
   sends stop the same way.
3. Residual risk, stated plainly: a local cap cannot recall a
   charge the provider already accepted, and cannot see
   charges made outside Renegade (e.g. in the provider's own
   ads/native tools). Reconcile against the provider bill.

## 8. Kill switch for listening / cost runaway

1. Listening cost is bounded per stream (cadence floor, query
   limits, monthly cost cap, alert caps). A stream at its cap
   reports `cost-blocked`, it does not overspend quietly.
2. To stop a stream now: pause/silence it in the Streams
   section. To stop a connector class entirely, disable its
   accounts (disconnect) — the CMS and the rest of social keep
   running; a disabled connector never takes the site down.

## 9. Database restore during an incident

1. Follow `docs/OPERATIONAL_BACKUP.md` restore, then this
   play: every account gets a capability check (credentials
   may have been revoked in the gap).
2. Anything in-flight at backup time reconciles as play 2 —
   expect `unknown`s and work them, do not mass-resume.
3. Webhook senders will replay; envelope dedupe makes replays
   no-ops. Poll checkpoints resume from durable cursors.
