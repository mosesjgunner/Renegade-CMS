# V1-00 executable charter

## Ledger and ownership

[area-crosswalk.csv](area-crosswalk.csv) is the 1–90 ownership join, not a replacement for the original RC4 ledger. [requirements.json](requirements.json) has source lines, gate priority, acceptance criteria, explicit V1 prerequisites, named upstream gate labels, a topological order and the 18 inherited inventory assignments. Preserve requirement IDs; append changes with source, reason, review, new candidate SHA and dated receipt. Unknown, skipped and blocked are different from failure or pass.

A graph walk validated all explicit V1 hard-prerequisite edges and checked each area's primary owner resolves to an existing V1 ID. Gate shorthand (e.g. HARD-01/02/05) is retained as evidence provenance, not a new work queue. V1-START aliases V1-00. V1-01/02/03/05 consume Muse and UX receipts; they do not authorize another implementation. Current thin operator crosswalk maps known routes only and does not replace runtime consent/permissions evidence.

**Write boundaries:** this packet owns `docs/v1/evidence/V1-00/**` only. V1-04 discovery uses `docs/v1/evidence/V1-04/**` only while integration blocks remain. Muse owns platform auth/policy, CI/ratchets, shared schemas/migrations and queue/performance enforcement. Harbor assigns a writer before any shared contract mutation. Alternatives considered: cloning every legacy ledger would split ownership and lose status provenance; using only a prose brief would hide duplicates and cycles. Use a verifiable join against source ledgers instead.

## Launch profiles

| Profile                                 | Non-negotiable contract                                                                                                               | What would make it ready                                                                                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sovereign self-hosted (Lean / Standard) | Free AGPL core, no dependency on managed hosting, chain, graph, paid email or external SaaS; optional capabilities can be unavailable | Clean install, upgrade, real public/private workflows, owner recovery and portable backup/restore; measured envelopes per profile                                  |
| Dedicated managed / initial concierge   | Same core, operated services separated; no automatic fleet claims, no shell required for customer, migration assistance and export    | Owner-approved pilot scope/terms and supplier; independent browser-only customer journey and a real recovery witness; no new DNS/mail cutover until parallel proof |
| Research and extensions                 | Standalone app research and supplementary graph/custom-fields decisions tracked separately from the original 90                       | Do not assume this packet changed 1.0 release scope; owner resolves any conflicting later goal before adoption                                                     |

Owner decisions remain open unless separately ratified: A09 effective branch protection/attestation; hosted supplier, purchased rig and concierge terms; actual billing/email economics; mail/DNS authorization; graph/custom-fields scope; archived policy ambiguities (grammar, import-collision policy and federation timing), and any later release-scope changes. V1-00 makes none of those decisions. Do not flip the existing member-standing enforcement policy here.
