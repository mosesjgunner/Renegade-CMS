# Hosting Operations — Concierge Runbook (RC4-13, #78)

Managed hosting is built **halfway**, on purpose. There is one provisioning
plane, one golden image, one standard VPS configuration, and three policies —
Lite, Unmanaged, Managed — that differ only in who operates what. Onboarding
is **concierge**: a human runs the procedure below. Automation comes later,
after the concierge rounds have taught us what is actually repetitive.

What exists in code today (RC4-13):

- The provider seam: `hosting.instance.provision` /
  `hosting.instance.lifecycle` capabilities on the extension provider
  contract (`src/modules/extensions/contracts.ts`).
- The three policies and the standard instance / golden image as typed
  configuration (`src/modules/hosting/policies.ts`,
  `src/modules/hosting/standard-instance.ts`).
- The hosting provider contract with supplier selection as configuration —
  **NODED primary, UpCloud automatic fallback** — in
  `src/modules/hosting/provider-contract.ts`.
- A **local-sink proof adapter** (`src/modules/hosting/local-sink-adapter.ts`)
  that renders the standard instance configuration into a local directory and
  passes the provider conformance kit for real, including execute-receipt
  and revoke (revoke deletes the rendered local instances).

What does **not** exist: any live supplier adapter, any supplier account, any
billing portal. See "NOT VERIFIED live legs" before claiming otherwise.

## The standard shape

- **Golden image** `renegade-golden-v1`: minimal Ubuntu LTS, Docker + compose,
  the Renegade standard stack (app, PostgreSQL, reverse proxy with automatic
  TLS), host firewall (SSH/HTTP/HTTPS only), a non-root operator user with
  sudo, backup hooks, log rotation. The image carries **no** customer content,
  secrets, or supplier credentials. First boot generates per-instance secrets,
  binds the domain, issues TLS, walks the customer through first-run setup,
  and takes a verified first backup.
- **Standard instance** `standard-v1`: 2 vCPU / 4 GB RAM / 80 GB SSD. One
  configuration for every dedicated instance. Supplier SKUs are chosen at
  order time to match or exceed this shape; the SKU mapping lives with the
  operator, not in code.

## The three policies (configuration, not separate products)

| Policy    | Operator manages                                          | Customer manages                     | Root                        |
| --------- | --------------------------------------------------------- | ------------------------------------ | --------------------------- |
| Lite      | The shared host end to end                                | Their content and shop               | None — shared tier          |
| Unmanaged | Provisioning from the golden image, and the handover      | Everything after handover            | Customer's, from handover   |
| Managed   | The machine: updates, backups, monitoring, first response | Their content, audience and business | Available, but never needed |

The authoritative wording is the typed config in
`src/modules/hosting/policies.ts`; this table is a summary of it.

## Concierge procedure

1. **Owner's own sites first.** Provision Renegade's own sites through the
   exact customer path. Every friction found here is a product bug, not a
   customer problem. Do not onboard anyone else until the owner's sites run
   clean through provision → domain/TLS → first backup → restore check.
2. **Pilot cohort of ten.** Ten hand-held customers, onboarded one or two at
   a time by a human who watches the whole journey. The cohort exists to
   learn, not to scale: log every manual step, every question, every place
   the customer hesitated.
3. **Learn.** After the cohort, write down which steps were identical every
   time (automation candidates), which were judgment calls (stay concierge),
   and which were defects (fix before any launch).
4. **Automate last.** Only the proven-identical steps get automated, in that
   order. **Lite launches after this**, on the shared plane, once the paid
   rungs are boring.

### Signup and billing are the supplier's step — not ours

Signup and billing run through the **supplier's own branded tooling**. We
build **no billing portal**. The operator sends the customer the supplier's
signup link, the customer contracts with the supplier there, and the
operator provisions against that account.

The supplier account itself is **owner-only and held**: the owner submits
the NODED reseller application personally. The application packet exists
outside this repo. No one else creates accounts, submits applications, or
agrees to supplier terms, and no supplier credentials or commercial terms
are recorded in this repo — ever.

### NODED → UpCloud fallback triggers

UpCloud engages **automatically** — no new decision needed — when any of
these fires:

- the NODED reseller application is **declined**;
- **post-application prices fail** (the reseller pricing cannot carry the
  published policy prices);
- a **trial deploy fails** (a golden-image instance cannot be provisioned
  and verified on NODED).

The triggers are configuration (`HOSTING_SUPPLIER_SELECTION` in
`src/modules/hosting/provider-contract.ts`). If a trigger fires, record
which one, when, and the evidence — then proceed with UpCloud as the
supplier of record and update the selection config in the same change.

## Root posture

Root is **available to customers but not needed**. Managed customers can
have root on request; Unmanaged customers hold it from handover; Lite is
shared and has no per-customer root. Handing over root does not silently
move duties: if a customer changes managed components, that is a support
boundary crossing (below), discussed plainly — not a gotcha.

## Support boundary

The published boundary is a **floor, not a wall**. It states the minimum
Renegade commits to under each policy (see the table above); it is never a
reason to refuse help we can give.

- Help inside the boundary is the job. No counting, no friction.
- Help **outside** the boundary is given when we reasonably can — and it is
  **counted**: log the customer, the policy, what was asked, what was done,
  and roughly how long it took.
- The counts are product data. A crossing that recurs across customers is a
  policy that is drawn wrong, or a feature that is missing — feed it into
  the learn step, do not just absorb it forever.

## Per-customer isolation checklist

Every dedicated instance, before handover:

- [ ] Distinct domain, bound to this instance only.
- [ ] TLS issued for that domain on this instance (no shared certificates).
- [ ] Distinct volumes — no storage shared with any other customer.
- [ ] Distinct secrets, generated on this instance's first boot (never
      copied from the golden image or another customer).
- [ ] Distinct backup target, and a first backup verified to land in it.
- [ ] Restore from that backup target proven once before handover.
- [ ] Customer's own owner account created by the customer in first-run
      setup — the operator does not keep the keys.

## Failed-provision cleanup rule

**Reconcile first; clean only known run-owned resources.** When a provision
fails partway:

1. Reconcile: list what the run actually created (from the run's own
   records) against what exists at the supplier.
2. Delete only resources the run's records prove this run created.
3. Anything ambiguous is left in place, flagged for the owner, and reported
   — never guessed at. A cleanup that deletes a neighbor's resource is
   worse than a leaked one.

## NOT VERIFIED live legs

None of the following has been exercised. Do not describe any of it as
working:

- The NODED reseller application (submitted and approved in December 2026) — but no live provisioning leg below has been exercised through it.
- Any NODED or UpCloud account, API, or provisioning call.
- A live VPS provisioned from the golden image at any supplier.
- Supplier-branded signup/billing with a real customer.
- The NODED → UpCloud fallback against a real trigger.
- Concierge onboarding of the owner's own sites or the pilot cohort.

What **is** proven: the provider seam, the policy/standard configuration,
and the local-sink adapter passing the full provider conformance kit
(contract version, config validation, test success/failure shapes,
execute receipt, revoke) in unit tests.
