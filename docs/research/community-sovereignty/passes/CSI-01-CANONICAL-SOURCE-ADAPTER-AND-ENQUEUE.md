# CSI-01 — Canonical Source Adapter Contract and Durable Distribution Intents

**Program:** CSI — Community Sovereignty & Universal Distribution (CSI-00)
**Deliverable:** CSI-00 charter §9 pass CSI-01; acceptance CSI-00 §10 A01 (intent half) and A07 (intent half)
**Scope of this document:** The complete execution prompt for the CSI-01 pass, written to match
what was built. CSI-01 is the join seam only: a source-adapter registry, the article adapter
wrapping the existing producer behavior, and one programmatic enqueue service that creates
durable distribution intents (social draft + per-account variants) through the existing
persistence shape. The community announcement object and its producer are CSI-02; provider
promotion and assisted sharing are CSI-03. Neither is in this pass.

## Baseline record

| Field           | Value                                                                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Repository      | https://github.com/mosesjgunner/Renegade-CMS                                                                                                           |
| Base commit     | `d793c70a` — "Merge pull request #324" (refs/gh/main at lane start)                                                                                    |
| Branch          | `csi-01-enqueue-contract` (local only; pushes/merges are the owner's)                                                                                  |
| Founding docs   | CSI-00 charter (adopted by the owner 2026-12-14, "Start building"); CSI-00 baseline audit `00-BASELINE-AND-GAP-AUDIT.md` (§8 join point, §9 reuse map) |
| Dependency gate | CSI-00 §7 + audit §9: reuse the durable distribution core as-is. No second scheduler, no parallel queue, no worker changes, no new durable service.    |

## Prerequisites

- The CSI-00 baseline audit is complete and its §8 finding stands: downstream of the social
  draft everything is source-blind; the join is (a) a durable community-side event (CSI-02)
  and (b) this pass's enqueue service + source contract.
- No owner decision is required for this pass. Renegade ID (charter §6) is out of scope by
  the owner's 2026-12-12 ruling (not a product, not to be built out); federation (CSI-10)
  remains gated on the owner's undecided charter call #5; standing enforcement stays OFF.

## What the pass builds

### 1. Source-adapter registry (`src/modules/social/source-adapters.ts`)

- `SocialSourceAdapter` — an explicit adapter per source type declaring capabilities
  (`resolve`, `authorize`, `project`, `stableLink`) and implementing `resolveSource()`:
  resolve the canonical record, bind it to its site, and return a `SocialSourceResolution`
  (site, source id, stable revision token, canonical URL, visibility, moderation state,
  published flag, author, and the permitted public projection — title, text, link,
  approved media attachments only).
- `SOCIAL_SOURCE_ADAPTERS` / `getSocialSourceAdapter()` / `listSocialSourceAdapters()` —
  the registry. A source type not in the registry does not exist. There is no arbitrary
  collection-name dispatch and no generic serialization of arbitrary records.
- `evaluateSocialSourceEligibility()` — the enqueue-time eligibility recheck (CSI-00 §3):
  published AND visibility exactly `public` AND moderation state `clear` AND a stable
  canonical link AND a non-empty projection; every failure is a named reason.
- Deterministic keys: `socialSourceIntentKey()` =
  `src:<sourceType>:<siteId>:<sourceId>:<revision>` and `socialSourceVariantKey()` =
  intent key + account id. Unlike the drafts route's timestamped keys, these are pure
  functions of the intent, so duplicate events, scheduler replay and worker restarts
  converge on the same intent (A07, intent half).
- Code semantics (audit collision C-5): in this codebase a **Space is a member's per-site
  profile home, not a venue**. No adapter may treat a Space as a distributable venue;
  registry referents are real records (articles here; forum discussions and group posts
  are CSI-02's adapters, written against the community module's actual objects).

### 2. The article adapter (first registered adapter)

Wraps the behavior the operator drafts route already implements for `content` documents —
it generalizes the existing producer, it does not invent a new one:

- Resolves a `content` doc by id; site from the doc itself (the caller's claimed site is
  checked against it by the service).
- Canonical URL from the document's stored `canonicalUrl`, falling back to
  `resolvePublicUrl({kind: 'article', …})` from its slug/canonical path.
- Revision token: the pinned revision record when present (`rev:<id>`, also written to the
  draft's `sourceRevision`), else the editorial revision sequence (`seq:<n>`), else the
  document `updatedAt`.
- Projection: title + summary/excerpt (whitespace-collapsed, truncated) + canonical link;
  the hero media is the single approved attachment. Published means `status ===
'published'` — the same bar the drafts route's approve action enforces.

### 3. Enqueue service (`src/modules/social/enqueue.ts`)

`enqueueSocialDistribution(store, { sourceType, sourceId, siteId, accountIds?, createdById? })`:

1. Rejects an unregistered source type (`SOCIAL_SOURCE_TYPE_UNREGISTERED`).
2. Resolves through the adapter; missing source → `SOCIAL_SOURCE_NOT_FOUND`; a source whose
   own site differs from the claimed site → `SOCIAL_SOURCE_SITE_MISMATCH`.
3. Runs the eligibility recheck; ineligible → `SOCIAL_SOURCE_NOT_ELIGIBLE` with the named
   reasons. All refusals happen before any write: **zero rows**.
4. Resolves destination accounts — the caller's explicit list, each tenant-checked
   (TA-P1-1: a foreign account → `SOCIAL_ACCOUNT_SITE_MISMATCH`), or every social account
   of the site. No accounts → `{ enqueued: false, reason: 'no-destination-accounts' }`,
   nothing created (the podcast producer's honest-empty rule).
5. Pre-validates each variant with its destination provider adapter using the drafts
   route's simulation shape, before creating anything; failures →
   `SOCIAL_VARIANT_VALIDATION_FAILED`. YouTube follows the route's rule (validated only
   when upload settings exist; an enqueue projection never carries them, so a YouTube
   destination is completed by the operator in review).
6. Writes the intent through the existing persistence shape, mirroring the drafts route's
   create-draft action and the podcast producer field for field: one `social-drafts` row
   (`site`, `title`, `sourceContent`/`sourceRevision` from the adapter's typed draft link,
   `canonicalUrl`, `status: 'draft'`, `requiresReview: true`, `createdBy`, `provenance`
   naming `{source: 'source-adapter', sourceType, sourceId, sourceRevision, intentKey}`),
   then one `social-network-variants` row per account (`draft`, `account`,
   `label: '<network> variant'`, `network`, `text`, `linkUrl` defaulting to the canonical
   URL, `attachments`, `status: 'draft'`, deterministic `idempotencyKey`). Status fields
   are server-only in the collections, so writes use `overrideAccess: true` and stop at
   `draft` — the intent is **never auto-approved**, exactly like podcast promotion.
7. Idempotency: an existing draft for the same intent key is returned with
   `created: false` and nothing new is written; a partial earlier run converges by
   creating only its missing variants; a variant create that loses the unique-key race
   adopts the winner's row.

Approval, scheduling, queue items, the `social-publish` job and provider dispatch are
untouched and remain the existing operator flow's.

## Non-goals

- No announcement object, no community producer, no durable community event (CSI-02).
- No provider promotion, OAuth lifecycle, reconciliation, or assisted-sharing work (CSI-03).
- No changes to the worker, queue, approval-hash, or any downstream distribution code.
- No Renegade ID work, no federation, no standing-enforcement change, no pricing/plan change.
- No migration: the pass adds no collections, fields, or tables — intents live in the
  existing `social-drafts` provenance JSON and the existing variant unique key.

## Security and migration implications

- Tenant binding is enforced twice: the source's own site must equal the claimed site, and
  every destination account must belong to that site (TA-P1-1 precedent).
- The projection is the only content a network can receive: adapters project permitted
  public content only, and eligibility refuses anything not published + public +
  moderation-clear at enqueue time, so private/member content cannot enter the pipeline
  through this service (CSI-00 §10 A05/A06, enqueue half; execution-time recheck already
  exists downstream via the approval hash).
- No secrets are read or written; credentials stay on `social-accounts` under the existing
  SOC-SEC-1 envelope rules.

## Acceptance tests

- Unit (`tests/unit/csi01-source-enqueue.test.ts`, in-memory store): registry contents and
  capabilities; deterministic key stability; eligibility matrix; route-shape parity of the
  written draft/variant rows; duplicate enqueue creates nothing; new revision = new
  intent; ineligible sources (unpublished, non-public, moderation-held, link-less) refused
  with zero rows; unregistered type rejected; cross-site source and cross-site account
  refused; no-accounts site enqueues nothing and says why.
- Integration (`tests/integration/csi01-source-enqueue.integration.test.ts`, real
  Payload/PostgreSQL on a disposable `*_release_acceptance` database): the same guarantees
  against the real collections, including the variant unique constraint and persisted
  provenance.
- Gates: format, lint, typecheck, unit suite, and the integration file green on the final
  tree. Production build is CI's job and is not run locally.

## Stop conditions

- Stop and report if the drafts route's persistence shape has changed since the audit
  (the parity tests are the tripwire), if a second producer is found re-implementing the
  shape in a way this service contradicts, or if any step requires a schema migration —
  this pass is contractually migration-free.
