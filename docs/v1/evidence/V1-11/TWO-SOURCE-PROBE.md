# V1-11: two-source native staging probe

**Local contract result: PASS on this limited synthetic probe; integrated V1-11 remains open.**

Base `e951ec054ff0aeb019065489dc3c779abdc2b617`; Node 24.22.3; fresh disposable PostgreSQL 17.6 with all modules. No app source or registration change. Separate from the [first baseline slice](https://github.com/mosesjgunner/Renegade-CMS/pull/239).

The probe takes one populated page from the existing repo WXR fixture and a separate, hand-authored static HTML page. It uses the existing converter's freeform text projection and native `PresentationPackage` v1. It does not create a second layout format or a commercial HTML/CSS adapter.

1. Rebuild the same native packages and compare their page definitions.
2. Dry-run the native importer and confirm PostgreSQL still has zero layouts for the fixture site.
3. Stage both sources in the existing importer under an outer database transaction. Read back two native drafts.
4. Persist a real native layout edit, reject re-import of the now-stale original package, and verify the edit remains with two layouts total.
5. Roll back the outer transaction and verify no imported layouts remain.

Commands: `node --import tsx src/scripts/verify-fresh-migration.ts`, then `npm run test:integration -- tests/integration/v111-two-source-staging.integration.test.ts`. Both passed. The test is service-level, not a browser/Puck acceptance result. It does not prove rollback after a committed whole-site migration, multiple live providers, structured Drupal/Joomla mapping, page fidelity, upload safety, or customer cutover.

The owner selected R3: include Joomla and Drupal in launch scope, with modern supported sources first and bounded legacy export-based migration only. The legacy cases remain visible, no in-place upgrade engine or old plugin runtime recreation. The 25 real fixture minimum remains; these synthetic inputs do not count. Next non-overlapping proof: compare source accounting and explicit loss/unsupported statuses for more synthetic source shapes, and preserve draft edits under staging/retry. Public intake and product integration still need scoped HARD and destination-contract evidence.
