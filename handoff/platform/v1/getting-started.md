# EXTENSION-PRO v1 — Getting started (for a third developer)

You are building a package against the Renegade CMS extension
platform v1. Everything you need is in the handoff tree; nothing
here requires access to the platform authors' working branches.

## 1. Pin the platform

- CMS candidate of record: **rc6** — product 0.5.6, commit
  `9e99db69`, archive
  `handoff/A/A11-rc6/candidates/renegade-cms-extpro-rc6.tar.gz`
  (sha256 `ca2141f0…a63`, 240 migrations).
- SDK: `@renegade/extension-sdk` **0.1.0**, pinned by digest —
  `handoff/A/A11-rc6/sdk/renegade-extension-sdk-0.1.0.tgz`
  (sha256 `55fd6bc9…`). Install from the tarball, never from a
  floating range; the digest is part of the contract.
- Contract: `handoff/A/A01/` — `contract.md`, `grants.json`
  (the 9-key grant catalogue), `errors.json` (24 frozen error
  codes), `lifecycle.json` (9 states, 27 transitions),
  `compatibility-policy.md`. Protocol major **1**, contract
  version **1**, schema **1.0.0**.

## 2. Bring up the host

```sh
# disposable PostgreSQL 16 database, name ending _release_acceptance
handoff/A/A11-rc6/install/install-candidate.sh \
  handoff/A/A11-rc6/candidates/renegade-cms-extpro-rc6.tar.gz \
  /path/to/fresh/rc6 \
  postgres://postgres@127.0.0.1:5432/dev_release_acceptance
```

The script extracts, installs, builds the in-tree SDK, migrates
(240/240) and runs the boot/smoke evidence. For interactive
work afterwards see `handoff/A/A11-rc6/install/startup.md` —
module profiles (`RENEGADE_MODULES`), staged-package
environment, and deployment-bound egress all live there.

## 3. Build a package

Use the authoring kit that ships in the candidate
(`packages/extension-sdk` + the repo CLI): `init`, `validate`,
`pack`, `inspect`, `simulate`, `conformance` — documented in
`handoff/A/A03/kit.md` and `handoff/A/A03/simulator.md`. The
two reference consumers are complete worked examples:

- `example.reading-guide` (publishing; custom records through
  the host records channel, editor insertion, surfaces) —
  archives + descriptors in `handoff/B/B05-fix-4/releases/`.
- `example.workshops` (booking + commerce; own PostgreSQL
  schema, durable entitlement events, workflows and agent
  tools) — archives + descriptors in
  `handoff/B/B05-fix-3/releases/`.

Rules that will save you a findings round-trip (each was a real
finding in the program's history):

- Your entry must export the `extension` object the descriptor
  declares — one tool per descriptor command, and an
  `hooks.onEvent` if you consume commerce events. A
  manifest-only package is refused at staging.
- Vendor your runtime closure into the archive; the host
  materializes archive + SDK only. No transitive imports from
  the host tree, no core imports at all.
- Declare outbound needs honestly: provider capabilities in
  `provides`/`requires`; deployment-bound endpoints (your own
  database included) are bound by the operator through
  deployment policy (`RENEGADE_EXTENSION_BINDINGS`), never by
  requesting `network.egress` for them.
- Declare `records[]` in the descriptor if you need durable
  package data; the host-mediated records channel is the only
  worker-reachable store. Do not keep business state in worker
  memory — it dies with the worker.
- Request only the grants you can justify; effective authority
  is the intersection of deployment policy, the operator's
  recorded review, actor, tenant, resource and operation.

## 4. Stage and run it

Stage the descriptor + `.repkg` pair outside the image
(operator staging: `handoff/A/A03/operator-staging.md`), pin
your publisher in `RENEGADE_EXTENSION_PUBLISHERS`, and drive
the lifecycle through the Extension Center / integrations
route: review (the operator records the grant intersection) →
install → enable. Upgrades stage the successor as a pending
candidate bound to its own review; rollback returns to the
previous pointer. Dead-lettered commerce deliveries are
recovered with the operator re-drive, never by editing rows.

## 5. Verify your position

- The release record: `handoff/platform/v1/release.json`, and
  its verifier: `node handoff/platform/v1/verify-release.mjs`.
- The independent verdict your platform passed:
  `handoff/B/B09/report.json` (+ `status.md` scorecard).
- Known limits, stated once here and in the record: the
  production build and browser evidence are **not** part of
  this verification (CI-class hardware steps); the performance
  regression target carries an open item in the record. This
  record authorizes **local package development only**.
