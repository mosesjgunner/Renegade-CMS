# SP-12H Squarespace reviewed local WXR snapshot

Base: exact tree `e1c1ac4095188b43ada49a97dbb3f7af15bbeeda` (Framer #414), package 0.5.1, Node 24.24.0/npm 11.21.3. AGPL-3.0-or-later.

**Scope:** public published posts and pages from a lawful operator-supplied export, with reviewed terms and local images. No source network calls, keys, proprietary layout copying, commerce, comments, users or membership import. This is a Renegade review wrapper, not a claim that Squarespace emits this JSON.

## Inspected source and parsing boundary

- [Squarespace export help](https://support.squarespace.com/hc/en-us/articles/206566687-Export-your-site-content): published public site export produces WordPress XML; one blog, selected pages/text/images, some comments. Layout/styling, multiple blogs, video/audio, commerce and drafts are outside the export's supported scope. The real export and live public-page receipts remain NOT VERIFIED.
- The generic WordPress WXR reader remains intact. For this explicit snapshot the new parser uses the already-locked `sax@1.6.1` runtime dependency, directly pinned with no transitive version change. Strict namespace-aware XML parsing rejects DTDs, custom entities, malformed/ambiguous fields, duplicate identity, nested scalar markup and false status in CDATA. Input is bounded to 1 MiB, 50,000 nodes, 32 depth, 1,000 items and 250 reviewed media records. See THIRD_PARTY_NOTICES for Blue Oak Model License 1.0.0.
- No author, comment, arbitrary metadata, unrelated attachment or custom post type is copied. Explicit published status, unique stable source ID, dates in GMT and same-origin HTTPS routes are required; even a published item is excluded unless an operator affirms anonymous access, no password protection and the exact reviewed field groups. Nonempty export passwords override any positive receipt.

## Reproduce a reviewed snapshot

1. Export through the authorized Squarespace owner interface as documented in the linked guide. Record the actual public HTTPS origin. Do not fetch a private or protected site through this importer.
2. Wrap the WXR text in JSON with `format: "renegade-squarespace-wxr-snapshot-v1"`, `authorizedContentExport: true`, `sourceOrigin` and `wxr` fields.
3. In `anonymousItems`, key each independently reviewed public post/page receipt by the original WXR post ID. Each receipt has `anonymousRead: true`, `passwordProtected: false`, exact anonymous public `route`, `publicFields: ["title","content","excerpt","date","terms","media"]`, and `mediaIds` (attachment IDs explicitly used by that item; empty if none). Do not mark a field reviewed if inaccessible or uncertain. A missing receipt excludes the item.
4. In `media`, key each referenced public image by the original attachment ID, with exact `sourceUrl`, `anonymousRead: true`, `rightsConfirmed: true` and optional reviewed `altText`. Provide corresponding authorized local image files through the existing migration package. No remote acquisition; unreviewed images are not acquired.
5. Upload JSON in Migration Workstation. Preflight creates no site. Execute creates an isolated draft site; inspect, verify, then activate deliberately. Rollback refuses if imported entities change. Existing native content and URLs are not modified.

Synthetic fixture: `tests/fixtures/squarespace-wxr/snapshot.json`, SHA-256 `b70a5938f54967cbdd6fab0674e39c2bdf42cc64a2eb1a15969ca4d281884c27`. This exercises review boundaries; it is not a captured provider export.

## Test evidence

- 36 focused Squarespace, Framer, Wix, Webflow, WordPress/Joomla/Drupal and portability unit tests passed (8 files, 10.99 seconds, exit 0), including namespace/status spoofing, CDATA, DTD, duplicate ID, foreign route, rights and private/commerce exclusion.
- Fresh PostgreSQL 17.6: 230/230 migrations applied; final 2/2 route integration tests passed, 20.35 seconds overall (initial run also passed in 15.31 seconds). Denied anonymous/staff operation, preflight without site creation, native drafts with reviewed image/term, replay, verify/activate, rollback and refusal after manual edit.
- Final Chromium localhost 390px mobile journey: 1/1 passed (2.3 minute test, 3.2 minutes overall; initial journey also passed in 1.5/2.7 minutes). File picker, keyboard dry run, isolated drafts, verify/activation, public article/page and alias, private denial, rollback, zero source requests. Final journey ran after stricter protection-field handling; final unit suite and full typecheck passed. Changed-file Prettier, ESLint and diff check passed. Deterministic regression passed; production bundle skipped locally, not claimed as passed.

## Not verified

Real Squarespace account authorization and actual export format/contents, independently observed anonymous fields/routes/media rights, high-volume archives, other layouts, commerce, translations and private content are NOT VERIFIED. The fixture cannot establish that all actual native exports satisfy the explicit stable-ID/GMT/route requirements.

## Security-upgrade recheck (Dec 26)

After Framer merged, main upgraded Next.js to 16.5.2 (base `c5e249a64c9c619c80b14e557f9778acbf481519`). Clean npm install retained that security update; the Square dependency change remains only the direct sax pin. Local tree `bf82dc4de4176dec9e192e463a3f18385f81fa3d`: 14 focused units passed (5.49s), fresh PostgreSQL 17.6 applied 230/230 migrations, 2 integration tests passed (19.34s), mobile Chromium passed (1.4m test/2.3m total), full typecheck and deterministic regression passed. Production bundle remains unverified locally. Then phpBB #413 merged (`caa55216dc9e5740763ebb8186c5828df1334483`); its only overlapping file is the adapter registry, where the new phpBB entry and Squarespace entry are disjoint. Combined tree `e1865360d795e93d50316e8f667f7b786532566c`: 37 focused Square/Framer/Wix/phpBB/registry tests passed (5.28s), scoped ESLint and diff check passed. No claims about live providers.
