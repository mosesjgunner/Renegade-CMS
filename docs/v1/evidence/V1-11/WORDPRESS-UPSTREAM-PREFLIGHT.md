# V1-11 WordPress upstream export preflight

Renegade baseline: `19c62ca206cb1d369b1ff3898cd8ab244d0429aa`. This is a read-only replay of WordPress's [published Theme Unit Test Data](https://developer.wordpress.org/themes/advanced-topics/testing/#theme-unit-test-data), not a customer site, launch fixture pass, or deployment.

Input: [pinned WXR export](https://github.com/WordPress/theme-test-data/blob/b47acf980696897936265182cb684dca648476c7/themeunittestdata.wordpress.xml), 609,142 bytes, SHA-256 `457aace6ec93cf77369bbcc6158996e52da8798bd5e39c83d58dfab9b50d64fa`. The export was not copied into this repo. No links or referenced assets were fetched.

## Receipt

| Source                | Independent XML inventory                                                        | Renegade parser result                                                                                                                                            |
| --------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Posts and pages       | 58 posts and 21 pages                                                            | All 79 item IDs and original URL fields retained.                                                                                                                 |
| Attachment references | 37 records                                                                       | All 37 IDs and original attachment URLs retained. Asset bytes not tested.                                                                                         |
| Navigation            | Six named menu terms, one empty; 70 item occurrences across five populated menus | All 70 occurrences retained, but merged into one menu. Eighteen IDs are shared between the nested and flat page menus, so a global ID dedupe would also be wrong. |

Ran the exact baseline `parseWxr` from `src/modules/portability/legacy-migration/parser.ts` in Node 24 against the saved XML, then separately inventoried the same file using Python ElementTree. Compared item ID multisets and source URL values. For navigation the oracle reads channel-level `wp:term` rows with taxonomy `nav_menu`, and each menu item's `category[domain="nav_menu"]` membership. Empty menus are declarations, not missing item rows.

## Customer gate

The next narrow regression should retain menu grouping and parent relationships per source menu, with stable membership-scoped identities for repeated source IDs. Verify each internal href separately before claiming link parity. A one-menu customer pilot is the simplest starting point, but if a source has several menus, do not claim they survived unless the full navigation diff passes.

To greenlight a real site, still need an authorized export and media inventory, staging browser checks for the URLs and menus that matter, byte verification of media, and rollback. No live migration or real-site acceptance is proven by this replay.
