# SP-12E — local reviewed apply and draft rollback

Inspected base main `d2817a847201c708838944e38fbdae4dfdfcc1e9` (0.5.1). The
previous local preview is merged in #398. No schema migration, new provider,
external credentials, source modification, live external calls or production
deployment is part of this slice.

## Native path

- The existing bounded design-preview POST now issues a deterministic HMAC
  receipt over operator, target revision, selected frame and exact native
  preview. Explicit apply resubmits the local file and reviewed receipt,
  reauthenticates, rechecks site and content.edit inside the existing
  layout write lock, re-derives the preview, and refuses stale or changed
  input. No external request occurs.
- `figma-apply.ts` feeds the existing three-way conversion planner: exactly
  one owning source region per top-level block, nested/flattened accounting
  separate from ownership. Per-layer digests and serialized source lengths
  are retained, never the raw Figma JSON or image reference. Existing
  unrelated authored sections and theme remain intact. One canonical
  Payload update appends a revision and conversion review, explicitly
  withholding publication. Identical bytes do not duplicate blocks.
- A revised local file requires explicit confirmation of same frame
  lineage (local JSON does not prove a globally unique Figma file identity).
  Untouched converted regions can update; conflicts return without any
  write. Current local edits are never silently replaced. Resolution UI
  for multiple conflict choices is not yet implemented.
- The native conversion review route serializes decisions against writes;
  design decisions require the current source hash and scoped permission.
  Native publication and immediate rollback-publication refuse unresolved
  entries. The existing draft rollback preserves the published snapshot,
  selects the prior conversion/review state from the existing revision
  history, and leaves superseded rows in the audit trail. A manual restore
  selects the complete prior revision, not a merge of later independent
  edits; later edits remain recoverable from history.
- Builder applies only from a clean saved draft after explicit checkbox
  confirmation. An edit made during the request is preserved as a local
  conflict rather than overwritten. No theme token proposals are applied.

## Scope and limits

Test assets are synthetic owned fixture JSON. Live Figma OAuth/PAT,
rate-limit, image export and cross-device provider acceptance are NOT
VERIFIED (owner-approved account, scope and budget needed); Penpot and
Canva approved export-file methods remain separate unverified legs.
No image/stock rights acquisition, unsupported geometry or source
execution is added. The existing PostgreSQL layout write lock is reused;
single-connection installations are not qualified by this pass and the
separate startup/resource repair remains outstanding. Source-layer
review does not establish pixel fidelity or mobile performance budgets.

## Executed receipts (isolated Dot environment, PostgreSQL 17.6)

- `node --import tsx src/scripts/run-migrations.ts`: exit 0, 229/229
  fresh migrations applied on exact base; `npm run db:seed`: exit 0.
- `npm run test:integration -- tests/integration/sp12e-design-preview.integration.test.ts`:
  final 5/5, 14.56s. Actual preview/apply authorization, actor-bound
  receipt, changed file, wrong revision, duplicate retry, preservation
  of independently authored sections and published bytes, withheld
  publication, stale versus current review decisions, real same-frame
  revision update, explicit accepted publication, conflict preservation,
  and native rollback.
- `vitest run tests/unit/s2-13-conversion-apply.test.ts tests/unit/s2-14-conversion-review.test.tsx tests/unit/sp12e-figma-preview.test.tsx`:
  9/9, 3.21s (existing WordPress conversion/review behavior included).
- `npm run test:browser -- --config playwright.stock-local.config.ts tests/browser/sp12e-local-design-preview.spec.ts`:
  final 1/1, test 40.6s, total 1.1m. Temporary local config uses Chromium
  and Next dev on loopback, not the standalone production artifact.
  Actual preview, explicit review checkbox, native applied draft,
  blocked review panel, and restore as a new draft with no published
  snapshot; no Figma network requests. Initial browser run revealed
  duplicate sibling keys; distinct panel keys fixed. Intermediate
  parallel browser/typecheck run exhausted the local machine; isolated
  rerun passed. This is not a hosted production build receipt.
- Scoped Prettier and ESLint, `git diff --check`, and
  `npm run check:regression` passed; regression bundle section skipped
  without production artifact.
- `NODE_OPTIONS=--max-old-space-size=4096 npm run typecheck`: isolated final exit 0.
