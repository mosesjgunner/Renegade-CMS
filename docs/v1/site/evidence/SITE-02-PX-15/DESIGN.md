# SITE-02 PX-15 — Security, Accessibility, Performance hardening sweep: DESIGN

**Packet:** V1-SITE-02 PX-15 (§8: "Threat model, dependency review/SBOM,
negative security tests, axe/manual keyboard/reduced-motion checks,
production bundle budgets and viewport screenshots. Coordinate
HARD/PERF/UX.") — executed as a rolling sweep over the merged
SITE-01/SITE-02 surface at base `75f67e1b` (PX-01..09 + SITE-03 CX-03
merged), under the owner's Dec 11 freeze direction: hardening and
evidence over what exists, no new features.

**Base:** `75f67e1b2a2eecaa43d75b9261e2159b7cf1d463` (merge of PR #296)
**Branch:** `v1-site-02-px15-hardening`

## Method

Read-only survey first, across the whole surface the packet owns —
`src/modules/presentation/`, `src/modules/public/page-builder.tsx` and
the public shell, `src/modules/site-health/` (CX-03), and the layout
API routes — then fixes only where the survey produced a concrete
defect, each with a regression fixture. Everything the survey found
already sound is recorded in RESULT.md with its evidence, so the sweep
is auditable rather than asserted.

## The three fixes

### F1 — Layout trash/restore (CX-01 fold from the CX-00 ledger)

Editorial content has always had soft trash (retention tombstone,
history kept, public access removed). Layouts had the retention
_fields_ and every public consumer already honored them (page route
and global-region shell gate on `canRenderPublic`; discovery excludes
tombstones) — but no trash/restore _path_: the only removal was the
safeguarded hard DELETE. The fix is the missing path, nothing more:

- `setLayoutTrashed(payload, { layoutId, trashed, req? })` in
  `composition.ts` flips `retentionMode`/`removeFromDiscovery`; the
  mutation runs through the caller's request (`overrideAccess: false`)
  whenever one is supplied, following the rollback service's pattern.
  Idempotent in both directions. `isLayoutTrashed` is the shared
  predicate.
- `POST { action: 'trash' | 'restore' }` on
  `api/layouts/[id]/route.ts`, behind the same staff check, operator
  record access, and layout write lock as PATCH/DELETE.
- PATCH refuses a trashed layout with 409 ("Restore it before
  editing") so a stale editor session cannot silently resurrect or
  mutate trashed content.
- Defense in depth: the `page-layouts` anonymous read now excludes
  `tombstone`/`manual-burn`/`expire-at` retention — the exact
  exclusion `CreatorProjects`' public read already uses — so a trashed
  layout's published snapshot cannot be pulled through the collection
  API even though the page route already 404s it.

### F2 — Launch-center favicon/OG checklist leg (CX-02 fold, shared with PX-13)

Site settings carry a logo, a favicon relationship, and a default
social image; per-page OG images resolve through discovery. But the
CX-03 launch report never checked any of them, so a site could pass
preflight with no icon and no share image — and the settings resolver
never surfaced the favicon at all, even though the global stores it
and the media workflow already treats the favicon asset as public.
PX-15's share of the fold is the checklist leg plus the missing
resolution (the starter-side icon assets and any shell emission
belong to PX-13):

- `resolveSiteSettings` now resolves `faviconId`/`faviconUrl` exactly
  as it resolves the logo and the default social image.
- New `DerivedCheck` `site-icon-social` in `buildLaunchReport`:
  `pass` when a logo, a favicon, or a default social image is set,
  `attention` otherwise, repair link to site settings. Advisory by
  design — it gates nothing, matching the launch gate's semantics
  (attention ≠ blocked).

### F3 — Demo-brand leakage regression lock (CX-02 fold)

PX-00 found a shipped component default carrying a real site's
identity; PX-04 cleaned it. The sweep re-rendered every neutral-starter
component with empty props (what a freshly inserted block shows): no
external URLs, no real email addresses, no first-party brand strings —
clean today. The fix is the lock: a unit fixture renders the whole
registry (asserting ≥60 components actually render, so silent coverage
loss fails too) and fails on any leak. The `renegade-party` theme is
out of scope by construction — it is a first-party publication theme,
not a starter default.

## What was deliberately not built

- No new check engines, no second findings store, no new publish or
  trash mechanism beyond the retention layer that already existed.
- The frontend shell emits no `icons` metadata today (no favicon is
  ever served for a site). Filed to PX-13 with evidence — starter
  kits are where a site's icon ships; F2's checklist leg is what makes
  the gap visible at launch time until then.
- PX-10/PX-11/PX-14 are building in parallel on their own bases;
  their surfaces are not swept here. Their hardening is filed forward
  (RESULT.md).
