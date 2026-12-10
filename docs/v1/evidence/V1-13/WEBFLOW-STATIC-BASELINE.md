# V1-13 first fixture: Webflow-style static page

Baseline: `16205d0fe8b1e3c1cac926de498555b7e0812875`. This deliberately small fixture was authored locally. It is not a live Webflow site, a provider export, or a passing R3 launch fixture. No provider account, remote fetch, script execution, form submission, or public write is involved.

| Source feature            | Observed against the existing converter                                                        | First acceptance check                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Heading and workshop copy | One editable native rich-content block; markup and hierarchy not preserved.                    | Compare text and heading hierarchy in browser and edit the native block.                         |
| Workshop link             | Label survives as text; href is not carried over.                                              | Click native link and assert the route, query and fragment.                                      |
| Workbench image           | Source reference has no bytes in this fixture; no native image is emitted.                     | Supply owned image bytes and match the staged digest and alt text.                               |
| Contact form              | Label and button copy survive as text. No form, local submission or source endpoint migration. | Replace with Renegade's native form and verify a local submission without contacting the source. |
| Exported runtime script   | Identified in the quarantine report and absent from the draft.                                 | Keep source runtime unexecuted; the site must work with the source host unavailable.             |

Read-only comparison: an independent HTML inventory found one navigation link, one image reference, one form and one script. The existing converter emitted one approximated text block and one quarantined script. Its zero unaccounted **WordPress parser regions** does not mean every element in the source page was converted. The unit test validates the native draft shape, not a committed staging import.

**NOT VERIFIED:** layout screenshots, asset bytes, click-through, local contact submission, and a real Webflow export. Wix, Squarespace and Framer have not been exercised by this fixture. Keep booking/store behavior in the review queue until replaced and verified; do not publish a text-only approximation as a successful migration.
