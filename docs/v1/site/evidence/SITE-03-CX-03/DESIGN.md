# SITE-03 CX-03 (remainder) — Design: Site Health / launch control center

**Scope authority:** CX-00 gap ledger §CX-03 + §5 acceptance fixtures
(`site03-cx00-gap-ledger-2026-12-11.md`), adopted draft §2 CX-03, and
Harbor's SITE-03 reconciliation. CX-00's verdict: the check _engines_
are ALREADY at HEAD; the one genuinely-new build is the **assembly** —
a single customer-facing launch surface joining them. CX-06's
post-launch remainders (health surfacing, broken-link/held-form
visibility, restore-drill surfacing) ride the same surface as its
post-launch mode.

## What is joined (engines stay with their owners)

| Engine                        | Owner module                                                          | How the launch center uses it                                                                                                                                               |
| ----------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Quality findings store        | `src/modules/quality/` (`quality-scans/issues/waivers`)               | All launch findings persist here via `persistQualityFindings`; acknowledge/waive call `ignoreQualityIssue`/`waiveQualityIssue`. No second findings store.                   |
| DISC-05 rendered-output audit | `src/modules/public/discovery-audit.ts` + `discovery-lifecycle.ts`    | Its persisted issues (targetType `rendered_audit`) are read into the same list; the crawl itself stays behind `/api/admin/discovery/audit` and the Rendered Quality center. |
| Indexing / sitemap / robots   | `src/modules/public/discovery.ts`, `src/app/robots.ts`, site settings | Sitemap size from `getAllIndexableDiscoveryDocuments`; robots/indexing state derived from `resolveSiteSettings` (the same inputs `robots.ts` uses).                         |
| Publish state                 | `page-layouts` + `readPublishedPresentation`                          | Page status counts and the site-level change review (draft revision vs published revision per page/global).                                                                 |
| Canonical forms               | `src/modules/audience/form-runtime.ts`                                | `validateIntakeActions` + the `loadPublicForm` preconditions, evaluated per public form and per form referenced from a published page.                                      |
| Starter provenance            | `src/modules/starters/provenance.ts`, `service.ts`                    | `contentMatchesInstallChecksum` (content) and `starterBaselineBlocks` + `blocksMatch` (layouts) detect still-pristine sample content.                                       |
| Domain / HTTPS diagnosis      | `src/modules/operations/https-diagnosis.ts`                           | Self-host leg only, run with the node probes. See the honesty boundary below.                                                                                               |
| Site settings                 | `src/modules/core/site-settings.ts`                                   | Canonical origin (+ its source), launch switch, indexing mode. Repair link: `/admin/globals/site-settings`.                                                                 |

## What is genuinely new

1. `src/modules/site-health/contracts.ts` — the normalized report
   types, the launch-state gate, and the plain-language rule layer.
2. `src/modules/site-health/service.ts` — `runLaunchPreflight`
   (persists the new rules below through the quality store) and
   `buildLaunchReport` (the join).
3. New preflight rules (all persisted as quality findings under a
   `launch_preflight` scan, targetType `site`):
   - `launch-placeholder-content` — **blocking**. A published page or
     content record still matches its starter install baseline
     word-for-word (checksum / block comparison).
   - `launch-form-intake-missing` — **blocking**. A public form has no
     intake action configured (or an unsupported one): submissions
     would be accepted and then go nowhere the owner can see.
   - `launch-form-not-live` — **blocking**. A published page embeds a
     form that cannot load publicly (no published schema, retention
     mode blocks it, or the form is not public), with the specific
     reason in the message.
   - `launch-staging-exposure` — **blocking**. Tripwire: an anonymous
     read (the collection's own access control, no override) can see
     a draft layout of this site. Expected to never fire; if the
     access rules ever regress, launch blocks.
   - `launch-homepage-missing` — warning. Other pages are published
     but nothing is published at `/`.
4. API routes under `src/app/(frontend)/api/admin/site-health/`:
   `GET /` (report), `POST /run` (preflight), `POST
/issues/[id]/acknowledge` (ignore-with-reason or owner waiver,
   delegated to the quality service). All staff-gated with
   `checkOperatorSiteAccess`, and 503 when the quality module is not
   enabled (the discovery-audit route's precedent).
5. `src/modules/admin/LaunchControlCenter.tsx` — the Payload admin
   view at `/admin/launch-control`, registered only when the quality
   module is enabled (the rendered-quality precedent). Two modes on
   one surface: pre-launch checklist and post-launch health.

## The launch gate (cannot be silently passed)

`computeLaunchState` counts a finding as blocking when its severity
is `publication_blocking` and its status is `open`, `uncertain`, or
`ignored`. The quality contract (`canWaive`/`canIgnore`) already
refuses waivers and ignores for blocking findings, so no acknowledge
path in this surface can clear one; an `ignored` status recorded for
a blocking finding through any other surface still counts here —
the gate honors the contract, not the row's status. Blocking
findings clear only by being resolved (the underlying issue fixed
and a re-scan no longer detecting it). Advisory findings
(informational/warning) can be ignored with a recorded reason or
waived by the owner with a reason and expiry, through the quality
service's own functions.

Derived checks (public origin configured, launch switch, robots /
indexing state) are read live from site settings at report time and
never persisted — they describe configuration, not findings, and
must never go stale in a store.

## Honesty boundaries

- **Accessibility:** the surface relays the existing audits'
  findings. Copy states plainly that automated checks cover only
  part of accessibility and visual quality; nothing here claims
  comprehensive coverage the engines do not have.
- **Domain/TLS:** `diagnoseHttps` cannot verify that DNS points at
  _this_ host without operator-supplied expected addresses, which
  the install does not hold. The domain section therefore reports
  `not-configured` / `attention` / `handoff` states with the
  diagnosis findings and next actions — it never reports a domain
  "verified" or "connected". Where hosting is external, the section
  is a handoff checklist, labelled as such.
- **Crawls:** the launch preflight itself performs no crawling. The
  rendered audit remains bounded to same-site canonical documents
  behind its own route and SSRF guards.
- **Post-launch alerts:** open blocking findings and held form
  submissions are surfaced on the surface itself. No email/SMS
  alerting for these events exists in the tree and none is claimed.
- **Restore drills** remain operator tooling (HARD-09 rehearsals);
  the surface links to it and says so.

## Not built (by design)

- No new publish mechanism, no staging-promotion semantics (the
  per-layout publish review in BuilderShell remains canonical), no
  new findings store, no schema changes, no migrations.
- The hosted domain/TLS leg (provisioning plane) — BLOCKED per
  CX-00; only the self-host leg ships.
