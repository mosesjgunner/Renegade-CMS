# SP-12H Framer local CMS snapshot

**Scope:** owner-supplied, reviewed, public CMS data only. No live Framer connection, key, project writes, SDK dependency, proprietary layout reproduction, commerce, member records or billing. The synthetic fixture is not a Framer-native export.

## Inspected source contracts

- [Server API reference](https://www.framer.com/developers/server-api-reference), [quick start](https://www.framer.com/developers/server-api-quick-start), [getCollections](https://www.framer.com/developers/reference/plugins-get-collections), [getFields](https://www.framer.com/developers/reference/plugins-collection-get-fields), [getItems](https://www.framer.com/developers/reference/plugins-collection-get-items), [CollectionItem](https://www.framer.com/developers/reference/plugins-collection-item), and [changelog](https://www.framer.com/developers/changelog). The Server API uses project-bound credentials and exposes the Plugin API getters; the documented list includes drafts. A credential is not necessarily read-only. The only accepted input here is a local capture prepared by an authorized operator.
- Inspected the published `framer-api@5.2.1` package tarball without installing or executing it; MIT license, SHA-1 `f693eaacdbb05236f66bd3e9199d9e2112be00da`. Type declarations distinguish `managedBy`, collection fields, typed item field data, native user-managed slug references, project identifier and explicit image asset properties. Serializing the reviewed public properties is the operator's responsibility; no raw SDK class or credential is required.

## Reproduce

- JSON wrapper `renegade-framer-cms-snapshot-v1` with timestamp, HTTPS origin, authorization affirmation, primary locale and project identifier; project info and collection inventory receipts bind getter responses to the same project. For mapped user-managed collections include complete `getFields` and `getItems` responses, count, explicit field mapping and independently reviewed anonymous route and field receipt per imported item. Include only reviewed default-locale values. Draft or protection-unknown items are excluded even if their data exists in the capture. References resolve via native user-managed item slugs to explicitly public mapped tag records; missing, private or foreign references fail closed. Image properties bind ID and HTTPS URL to a separate anonymous and rights receipt; no remote fetching by this importer.
- Fixture: `tests/fixtures/framer-data/snapshot.json` SHA-256 `54da3ac10a64325cc56ef2e84b5eddbda8b8f455b9d7a28d34f5e3a2c4c7f127`. Upload through the same isolated legacy migration workflow as other snapshots. Include local image bytes separately for the media leg. Preflight writes no site; apply stages native drafts; verify before activation; rollback refuses if native records changed. Do not interpret creation time as an original publication receipt. No source media or source site mutation.
- Scope bounds: 1 MiB input, up to 20 mapped collections, 1,000 captured items in total, 100 fields per collection, 100 references per item, 250 images; stricter existing slug, HTML and file handling remain in force.

## Test evidence

- 35 focused unit tests across six files, including the existing portability contract/workflow/preflight and Wix/Webflow parser suites, passed. Fresh PostgreSQL 17.6: 230/230 migrations applied. Two route integration tests passed, including anonymous/staff denial, no preflight writes, replay, tag and generated 4x4 PNG association, activation and rollback, refusal after native change.
- Chromium, 390px viewport: one browser journey passed (2.1 minutes test, 3.3 minutes total), using the actual file picker, preflight, isolated import, denied draft/private routes, explicit verify/activate, article and page readback, source alias redirect and rollback; zero source/API/CDN network requests.
- Full typecheck passed after correcting the adapter key union; scoped ESLint and Prettier passed. Deterministic regression gates passed; production bundle gate was skipped locally (no production build), not claimed as passed.

## Not verified

Live Framer project authorization, SDK transport/capture from a real project, actual anonymous source page/field and image rights receipts, multilingual or scale acceptance are NOT VERIFIED. The synthetic receipts exercise the local normalization and native staging boundary, not real external-system proof.
