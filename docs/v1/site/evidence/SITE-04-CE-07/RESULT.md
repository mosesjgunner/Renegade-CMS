# SITE-04 CE-07 — RESULT (self-host funnel half)

**Packet:** CE-07 — commercial funnel and public-function acceptance.
**Base:** tranche-2 delivery commit `09ca9147`. **Branch:**
`v1-site-04-completion-sweep`. One parked local commit; no push, no PR.
**Verdict:** the **self-host half of the funnel holds end-to-end** —
discovery → guided setup → install → visitor → genuine inquiry →
goal reconciliation, every step over authoritative state. The
**hosted half is BLOCKED** (provisioning is contract + local-sink
adapter only; owner-held) and was not faked; a GO for CE-07 can only
ever cover the half that ran.

## What ran

`tests/integration/site04-ce07-selfhost-funnel.integration.test.ts`
on `site04sweep_release_acceptance` (195/195 migrations), via
`node scripts/run-integration.mjs`: **1/1 PASS**.

**Target honesty:** this is a service-layer run — the same services
and route handlers the HTTP surface wraps (the collect/consent route
handlers are invoked directly, as PX-10's suite does). It is **not** a
browser walk of the production acquisition page; that rendering leg
belongs to the gate run on a production build (this rig class cannot
complete one — CE-06's standing record). Nothing here asserts a
production-bundle or page-latency property.

| Funnel step                  | Verdict | Evidence                                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discovery                    | PASS    | The kit is present in the one catalog model (PX-14) carrying its declared working form — the funnel's entry promise exists before any install.                                                                                                                                                                                        |
| Guided setup (empty site)    | PASS    | `gatherGuidedSiteFacts` on the fresh site reports no published home and no public form — the checklist derives from observed records, not claims.                                                                                                                                                                                     |
| Template selection → install | PASS    | Install through the PX-11 gate; post-install verification `verified`.                                                                                                                                                                                                                                                                 |
| Guided setup (after install) | PASS    | Facts advance from the records: published home observed, public form observed; the guidance checklist marks `publish-home` and `contact` done.                                                                                                                                                                                        |
| Visitor arrival              | PASS    | Consent granted through the real consent route (cookie issued); the page view is recorded through the real collect route (201), consent-gated as designed.                                                                                                                                                                            |
| Genuine synthetic inquiry    | PASS    | The installed quote form submits; intake actions complete; the lead is owner-visible as a contact at status `lead`.                                                                                                                                                                                                                   |
| Reconciliation               | PASS    | The trusted `form_submit` outcome is recorded the way the forms route records it; the owner's goal (`page_view` → `form_submit`) evaluates over PX-10's engine to reached-subjects **[1, 1]** with the final step canonical; no invalid goal definitions. Test data is confined to this run's own site (no shared-fixture pollution). |

## Not run / blocked

- **Hosted half — BLOCKED:** provisioned instance creation, domain /
  TLS handoff. Live suppliers are `adapterImplemented: false` in code
  by design; the unblock is the owner's hosting/provisioning
  authorization (CE-00 §6 item 6). The host pack was 86'd Dec 11 —
  not revived here.
- **Pricing leg:** no truthful-pricing surface exists to walk until
  the pricing rework is ruled and the hosted shelf exists; PX-14's
  guidance language was verified honest in its own packet (no prices
  claimed). Recorded as part of the hosted block, not as a pass.
- **Browser rendering of the acquisition page:** gate-time, on the
  frozen candidate's production build.
