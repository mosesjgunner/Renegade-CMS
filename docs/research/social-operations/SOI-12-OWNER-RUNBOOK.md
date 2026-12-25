# SOI-12 — Social Operations Owner Runbook

The day-to-day operating guide for the Social Operations stack
(SOI-01–10 + the WhatsApp slice), as released by SOI-12. One
product: the Social Command Center at `/admin/social`. Sections
there are Overview, Composer, Calendar, Inbox, Streams,
Analytics, Advocacy and Settings. **Ads is held** — SOI-11 is
off and not built; there is no ad surface, no spend path and
nothing to enable until that pass ships with owner-supplied ad
accounts.

## First run: the onboarding wizard

Open the Overview section and run the wizard (eight steps). It
explains, in plain words: connecting an account, what each
connection can actually do, scopes (publishing is not inbox
permission), cost (X reads and WhatsApp paid sends stay off
until you record a hard cap — no cap, no spend), privacy (DM
content lives only in the inbox; AI drafts only, never sends),
diagnostics, provider app review, and disconnecting. Finishing
it stamps the completion date on the site's release settings;
you can re-open it any time from the Overview.

## Connecting accounts (provider setup)

Per network, the owner legs are the ones recorded in
`CAPABILITY-MATRIX.md` and the SOI-01 `OWNER-APPROVALS.md`
checklist. The shape is the same everywhere:

1. Create the app/registration at the provider, in YOUR account.
2. Register the callback/redirect URLs the provider asks for —
   they point at your own install:
   - Webhooks: `/api/social/inbound/<network>` on your install's
     public origin (exact paths per network are in the inbound
     panel's capability check).
   - OAuth redirects: the connect flow on `/admin/social` shows
     the exact URL to paste for each network before you start.
3. Grant the scopes the connect flow lists — publishing scopes
   and inbox/messaging scopes are separate grants; approve only
   what you intend to use.
4. After connecting, run the capability check in the inbound
   panel: it reports, per action, what is actually in effect.
   Anything not in effect stays disabled with the reason printed.
5. Safe test: schedule one post to a test/disposable account,
   confirm the receipt in the publishing panel shows the real
   provider post ID/URL, then delete it at the provider.
6. Revocation test: disconnect once and confirm syncs stop and
   pending work is held (not rerouted). Reconnect when ready.

Costs and quotas are per provider and per account; the metered
ones (X, WhatsApp) are gated on the hard caps described in the
Settings section below. Expected receipts: a real provider ID
and URL on the queue item / publish attempt. A `manual-handoff`
receipt means a person posted by hand — it is labeled as such
and is never a provider confirmation.

Meta (Facebook / Instagram / Threads) additionally requires the
provider's app review for inbox/messaging features; until Meta
grants it for your app, those actions stay held with the reason
shown. That gate is Meta's, not the software's.

## Settings (per site)

All in the Settings section of the workspace (release settings)
plus the per-surface settings that predate SOI-12:

- **Inbound poll interval (minutes)** — the account schedule:
  how often inbound polls run for this site's accounts.
  Default 5.
- **Inbound envelope retention (days)** — how long raw inbound
  envelopes are kept. It can only shorten the stamped expiry,
  never extend it. Default 30.
- **Default daily alert cap** — stamped onto NEW listening
  streams that don't set their own cap. Existing streams keep
  their own caps (editable per stream). Default 5.
- **Demo fixture mode** — marks the site as a demonstration
  site. The workspace banners it, and its figures are never
  mixed into a live site's analytics.
- **Budgets** live where they already live and are not
  duplicated: per-account transport budgets in the inbound
  panel (this is where the X / WhatsApp hard monthly cap is
  recorded — until then those paid actions stay off), and the
  X read cap in the analytics settings.
- **Plan/tier limits:** none exist in the software. Whether the
  $8 taste / $14 whole-thing plan limits are ever enforced
  inside the product is an open owner decision (see the release
  report); until you decide, the software is unlimited and any
  limits live only in a future hosted layer.

## Queue recovery

- A queue item stuck in `publishing` past its lease: the
  executor's lease expires and the item is picked up again or
  settles `unknown` — never blindly resent.
- **Unknown sends:** an item/attempt in `unknown` means the
  provider may have received it. Reconcile first (the attempt
  detail links the provider lookup where the network supports
  it); only a person may waive it to manual disposition. Never
  requeue an unknown send as new.
- **Emergency pause:** publishing panel → pause by site,
  account or campaign. Paused items stay exactly where they
  are; resume is deliberate, per scope.
- **Kill switch (incident):** Settings → engage. It holds every
  pending item for the site at once and records the act.
  Releasing the switch does NOT resume anything — resume from
  the publishing panel when the incident is over.

## Webhook failures and stale sync

- Webhook deliveries that fail signature verification are
  rejected before any write; ambiguous account mapping is
  quarantined, never guessed. Repeated failures from a provider
  usually mean the signing secret rotated — re-check the
  provider app settings against the connection.
- A stream/account showing stale sync: check the sync
  checkpoint in the inbound panel (status, last error, backoff).
  429s back off with the provider's `Retry-After`; a revoked
  account stops polling entirely until reconnected.

## Account disconnect and data deletion

- Disconnect (accounts surface) stops new sends and syncs
  immediately; pending work is held, never rerouted.
- Disconnect offers the inbound purge: it deletes the account's
  interaction items, conversations, participants, envelopes,
  checkpoints, action intents and WhatsApp opt-ins/templates,
  and reports exact counts per collection.
- A person in a conversation can request deletion of their
  data: the participant purge follows the same path per
  participant; derived search/analytics aggregates contain no
  message bodies, so nothing textual survives to scrub there.
- Retention otherwise: envelopes expire per the retention
  setting; the nightly retention job enforces it and reports
  counts.

## Backup / restore

- Back up the PostgreSQL database and the media store together
  (see `docs/OPERATIONAL_BACKUP.md` and the repo's
  `backup:operational` / `restore:operational` scripts). Social
  operations state is entirely in PostgreSQL — there is no
  second store to keep in sync.
- Restore proof for this release is in the SOI-12 pass file:
  a database-layer rehearsal (dump the acceptance database,
  restore into an empty database, compare counts row for row)
  was run and matched. The full product rehearsal, which also
  boots the restored application and checks its readiness
  endpoint, needs a production build and runs where builds run
  (CI / your host), not on the build machine.
- After a restore: run the capability check per account
  (credentials may have been revoked while you were down), and
  expect unknown-send reconciliation on anything that was
  in-flight at backup time.

## Module disable / uninstall

- The whole social stack is the `social` module: an install
  with the module disabled registers none of its collections,
  tasks or surfaces and boots exactly as a Lean install
  (proven by the registry golden: Lean 86/1/30 with the module
  off). Disabling the module stops the surfaces and jobs; the
  tables remain in the database, untouched, until you drop
  them deliberately.
- **Uninstall / data deletion behavior:** disabling ≠ deleting.
  To remove social data entirely: (1) disconnect every account
  and run the inbound purge per account; (2) delete the
  site's social rows (drafts, queue items, attempts, external
  posts, inbox, listening, analytics, advocacy, release
  settings) — every social table is named `social_*` plus
  `external_posts`, `campaigns`, `acquisition_links`,
  `link_hubs*`; (3) only then disable the module or drop the
  tables with the down-migrations in reverse chain order.
  Provider-side data (posts already published) is NOT deleted
  by any of this — delete at the provider if that is wanted.
- Rollback of this release: the SOI-12 migration's `down`
  drops only `social_release_settings` (and its locked-document
  rel column). No prior table or row is touched by the release,
  so rolling back the release loses nothing but the release
  settings themselves.

## Alerting

- Listening alerts obey per-stream daily caps and silence; a
  capped alert is recorded `suppressed`, never dropped silently.
- Watch: unknown-action count on the Overview (should be 0;
  anything above needs reconciliation), held queue items after
  an incident, and sync checkpoints in `backoff`/`revoked`.
