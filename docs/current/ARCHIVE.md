# Engineering archive

The repository accumulated years of plans, release ledgers, prompt packs and verification material while the product was built. They are important evidence, but should not be the first thing a customer or new contributor reads.

| Historical material                                   | Location                                                                                                   |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Initial and RC1–RC3 milestones                        | [RC1](../rc/), [RC2](../rc2/), [RC3](../rc3/)                                                              |
| RC4 charter, pass plan and evidence                   | [RC4](../rc4/)                                                                                             |
| v1 development pass evidence (not a v1 release claim) | [v1](../v1/)                                                                                               |
| Proposals and research                                | [research](../research/), [requirements](../requirements/), [tasks](../tasks/), [execution](../execution/) |
| Audits and legacy proof records                       | [audits](../audits/), [evidence](../evidence/), [beta](../beta/)                                           |

## Archival plan — not yet executed

At main commit `c356ab4df879717e86d39085354f517a5b7c29b5`, the tracked tree contains 8,431 files (874,767,321 uncompressed bytes), with 4,689 files in `docs/` (833,663,630 bytes). The 230 tracked documentation ZIPs account for 692,965,442 bytes (about 661 MiB). These are Git blob sizes, not checkout or Git history disk usage.

The [archive ZIP inventory](archive-zip-inventory.csv) records every ZIP's original path, exact byte count, SHA-256 of its Git blob bytes and Git blob SHA. A conservative basename scan of 7,389 relevant text files found candidate name references to all 230 ZIPs in 152 files. The reference list is a triage aid, not a complete link graph: duplicate basenames can overcount and computed paths can be missed. A separate broad search found 252 source, test, script or workflow files referencing the existing RC, v1, release, operations or research docs paths. No archive relocation or restoration has yet occurred. The first documentation cleanup changes navigation and writes concise current guides; historical files remain untouched at their original locations.

Before physically moving the old evidence out of the current tree:

1. Inventory each artifact's exact path, byte count and SHA-256; record the repository commit and every source/test/workflow reference to it.
2. Separate artifacts required by a reproducible build, test, migration or evidence gate from historical artifacts that can be retrieved separately.
3. Agree on a durable archive destination and audience. Preserve original bytes, verify checksums after transfer, and run a real retrieval/restore rehearsal before any deletion.
4. Repair links and automated references. Verify the affected gates using a clean checkout; retain a manifest mapping original paths to stable archive references.
5. Only after the owner approves the archive and the retrieval proof, remove eligible bulky copies from the current branch in a separate reviewable PR. Do not rewrite Git history as part of ordinary cleanup.

New evidence should be concise, redacted and source-bound. Store bulky raw debug traces outside the product tree unless an explicit evidence requirement justifies retaining them. Never archive customer data, credentials, private exports or production backups as public project evidence.
