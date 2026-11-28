# RC4 Pass Plan

The working structure for RC4, adopted from the reconciled charter
(2026-11-28): spine first, then domains, then integration. Matthew's
rulings govern; Sol's Engineering Master Plan (Nov 28, 2026) supplied
the structure and the per-area acceptance journeys as input. The gate
is unchanged from the owner's Nov 21, 2026 ruling: **all 90 areas at
evidence-backed E3, no exclusions** — including shared-runtime
multi-tenancy (#71), enterprise SSO (#64), managed hosting (#78),
marketplace (#52), IPFS (#56), Web3 (#54), livestreaming (#16),
offline authoring (#22), AI agents (#60), cross-install networking
(#70) and federation (#69). Mocks are development evidence only; real
provider receipts are required; blocked external legs stay blocked
on the owner's authorization, labeled blocked, never faked.

Sequencing follows the owner's rule: importance order, worked to
done; priority labels are queue positions, never deferrals. There is
no timetable. Each pass ends with code, migration (if any), UI,
tests, docs, evidence (`docs/rc4/evidence/<pass>/RESULT.md`) and an
updated RC4 ledger in one reviewable delivery. Per-pass dependencies
are recorded per row in `RC4-90-AREA-LEDGER.csv`.

## The passes

| Pass   | Depends on     | What it must prove                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------ | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RC4-00 | —              | **Baseline (this pass).** Pin the SHA, inventory the surface, reconcile every row and split subclaim, publish the RC4 ledger + provider register + gate checks. Docs and gate code only.                                                                                                                                                                                                                                                                                                                                                                        |
| RC4-01 | 00             | **Security spine.** Scoped authorization, member-standing enforcement machinery, private media, privileged-call inventory, secure origin handling, credential vault, outbound streaming limits, abuse throttles. Two-site adversarial matrix across REST, GraphQL, Local API, worker, export, media and cache paths. Primary areas: #65, #67, #71. Closes the A01 proof gap (Creator Studio tenant isolation included). The standing _flip_ itself waits on owner call #4 — machinery and tests are built here, the enforcement default stays the owner's word. |
| RC4-02 | 00, 01         | **Durability spine.** Shared idempotency/outbox/lease contract and reconciliation; external send states including `delivery_unknown` with reconcile-before-resend (closes the A02 residue); backup/restore job and secret handling; import collision preflight machinery (the policy _default_ is owner call #3 — detection is built here, the default is not presumed); retention machinery. Fault injection: duplicate, reorder, timeout-after-send, kill/restart, restore — no duplicate local effects. Primary areas: #83, #84.                             |
| RC4-03 | 00, 01         | **Delivery/CI/UX spine.** Browser journeys in the canonical gate (closes A06); deterministic clean-clone gate; immutable artifacts, SBOM/scans, attestations; accessibility component contracts; FFmpeg verified per binary with bounded streaming downloads, explicit timeouts and atomic activation (closes the A05 remainder).                                                                                                                                                                                                                               |
| RC4-04 | 01, 03         | **Publishing & presentation.** Areas #1–#11: core and advanced publishing, taxonomy, search, SEO, Site Quality Center, grammar, themes, page builder, template conversion (#10's deciding journey runs at last), starter generator. Grammar's engine is owner call #2 — the pass proves the area against whichever engine the owner settles.                                                                                                                                                                                                                    |
| RC4-05 | 01, 02, 03     | **Collaboration & community.** Areas #19–#25, #37–#45, #68: branch/review/merge collaboration, realtime co-editing, offline sync, coordinated releases, calendar, member accounts/profiles/Spaces (incl. the three room forms from RC3 direction), comments, forums, moderation, relationships, messaging, notifications, retention.                                                                                                                                                                                                                            |
| RC4-06 | 01, 02, 03     | **Creator media.** Areas #12–#18: media studio, DAM, graphics, podcast studio, video/livestream, interviews, events. The podcaster build delivery (local branch, POD-RC-01 verdict HOLD) is recovered by review/cherry-pick, never blind-merged. Directory legs ride the provider register.                                                                                                                                                                                                                                                                     |
| RC4-07 | 02, 04, 05, 06 | **Distribution & audience.** Areas #25–#33: campaign orchestration, social studio and queue with receipt reconciliation, repurposing, newsletter, automation, SMS/RCS, forms, funnels. Live legs ride the provider register.                                                                                                                                                                                                                                                                                                                                    |
| RC4-08 | 01, 02, 04     | **Analytics & AI.** Areas #34–#36, #57–#61: analytics, personalization, experiments, AI gateway/writing/intelligence/agents, localization. BYO providers with real-provider acceptance where the owner supplies keys.                                                                                                                                                                                                                                                                                                                                           |
| RC4-09 | 01, 02, 03     | **Commerce core.** Areas #46–#51, #53: checkout/settlement/recurring/POD/crypto, digital fulfillment and entitlements, authoritative price and tax/shipping receipts. Live/test provider proof as authorized; no custody. F-02's recurring leg closes here or stays labeled.                                                                                                                                                                                                                                                                                    |
| RC4-10 | 07, 09         | **Marketplace & business.** Area #52 in the **owner's Market shape** (below), plus the shelf: Business Engine visibility over the existing ledger, Earn Center depth. Real order through real distinct shops.                                                                                                                                                                                                                                                                                                                                                   |
| RC4-11 | 01, 02, 04, 09 | **Provenance / Web3 / IPFS.** Areas #54–#56: signed wallet link and credentials, signed version manifests with independent verification, optional public-only IPFS publishing. No chain dependency for the core; no private data pinning.                                                                                                                                                                                                                                                                                                                       |
| RC4-12 | 01, 02, 05     | **Identity / network / SDK.** Areas #62–#75: authentication, Renegade ID across two real installs, enterprise identity (external OIDC), Security Center, federation against a real public peer, R2R networking, modules, provider architecture, headless/API, SDK.                                                                                                                                                                                                                                                                                              |
| RC4-13 | 02, 03, 12     | **Operations & hosting.** Areas #76–#86: guided installation, one-command Docker provisioning (live bring-up — the RC3 residual), managed hosting at the decided halfway scope, backup/restore re-proof, export/import, updates, health, Command Center.                                                                                                                                                                                                                                                                                                        |
| RC4-14 | 03, 04–13      | **Performance & accessibility.** Areas #87–#89: measured cold/warm baselines and budgets on exact hardware/profiles, mixed-workload soak, WCAG-scoped browser audit, dependency-graph ratchet (A07), proxy measurement before any optimization (A08).                                                                                                                                                                                                                                                                                                           |
| RC4-15 | 04–14          | **Integrated journeys.** Area #90 and replay of all 90: composite creator/business/community/offline/migration/hosting/identity journeys with fault injection and restore; outside operator pilot.                                                                                                                                                                                                                                                                                                                                                              |
| RC4-16 | 15             | **Candidate freeze.** Pin the exact SHA; fresh install + real predecessor upgrade; backup restore; full CI and Docker; provider receipts; security review; SBOM/signature; 90/90 E3 ledger; independent exit audit. No product changes after the freeze without re-running the impacted gates.                                                                                                                                                                                                                                                                  |

Cross-cutting: provider credentials and test accounts are started
during RC4-00 (the register, `PROVIDER-ACCEPTANCE.csv`) because
external approvals dominate the critical path. The four RC3 E3 areas
(#79, #82, #83, #89) are retained by replay on the candidate, not by
carrying the old evidence forward.

## Decided for RC4 (owner rulings — not open)

- **Managed hosting (#78): HALFWAY** (Nov 27, 2026). In: provisioning,
  updates, backups/restore for Renegade's own hosted customers,
  proven end to end. Not yet: partner/agency licensing enforcement,
  resale/white-label machinery, fleet tooling, polished self-serve
  signup/billing. The exact line is not worried over until the
  owner's own sites are up.
- **Market (#52) shape** (Nov 22–23, 2026): free for hosted sites
  (a buyer-traffic funnel); self-hosted submissions pay $0.50 + 2%
  per transaction; local-centric discovery (nearest shops first,
  USPS shipping); shops stockable by affiliate storefront, any
  dropshipping API, or own inventory. Sol's "no central custody,
  seller-direct checkout" is compatible and noted.
- **The evidence ladder is the one RC3 used.** Sol's proposed E3
  "overlay" (accessibility + published operator guide + recovery
  proof for every area, "whichever is stronger") is **not adopted**;
  it is recorded as an open proposal for the owner, below.
- Custom fields, the Neo4j program and Mobile/App Studio stay
  **outside the 90** as separate tracked commitments and cannot pad
  the score.

## Five open owner calls (UNDECIDED — recommendations are not decisions)

1. **Neo4j** — keep / cut / halfway. Sol recommends: optional
   benchmark spike only, no core service, no 90-area credit.
   Harbor's Nov 27, 2026 brief leans halfway (one narrow demo).
   **UNDECIDED.**
2. **Grammar engine (#7)** — measured Nov 26, 2026: Harper as
   shipped 49% overall; LanguageTool self-hosted 57%, with its data
   pack 61%; the best combination 69%, still missing most verb
   agreement. Sol recommends Harper built-in + an optional deeper
   service only on proven corpus gain. **UNDECIDED.**
3. **Import collisions (#80)** — Sol recommends preflight fail-fast
   by default, with explicit deterministic rename or skip where the
   dependency graph permits, and transactional rollback.
   **UNDECIDED** (RC4-02 builds detection without presuming it).
4. **Member-standing enforcement** — model C (one identity, per-site
   standing) was decided Nov 12, 2026; the posting gates are **not**
   enforced today. Sol recommends enforcing after a migration
   preview and admin review. The flip is **UNDECIDED** (RC4-01
   builds the machinery and tests; the default stays the owner's).
5. **Federation (#69) labeling / public leg** — sandbox proven;
   public interop NOT VERIFIED; RC4 needs the real public leg.
   Timing and labeling are **UNDECIDED**.

## Also open, recorded so they are not lost

- **License (audit A03) — CONTESTED, owner decision pending.**
  LICENSE and package.json currently carry Elastic License 2.0
  (the owner's Nov 22, 2026 proposal commits); the README
  contradicts itself (proposal framing vs an AGPL closing section).
  Which license governs is the owner's legal call. **No RC4 pass
  changes license text**; RC4-00 records the state and touches
  nothing.
- **Branch protection (audit A09)** — RC4-00 recorded the state
  read-only: release tags `rc2`, `rc2.1`, `rc3` and
  `ffmpeg-bundle-7.0.2` are present; branch-protection/ruleset
  state for `main` could not be verified with the read tools
  available (recorded UNVERIFIED in the RC4-00 RESULT — the Nov 28
  audit reported main unprotected, rulesets unverified). Main is
  unprotected by the owner's current choice unless he changes it.
- **E3 overlay proposal** (above) — the owner's call, anytime.
- **Sol's quality budgets** (master plan §8: TTFB/load/soak/RPO/RTO
  targets) — engineering proposals to validate in RC4-00/14, not
  adopted gates.

## The shelf (needed before or by 1.0 — owner's word, Nov 24, 2026)

SHOP-UX depth, the Business Engine (a demand-led menu / premium
packs, not a roadmap obligation), Creator Earnings depth and
Mainstream Monetization Providers are built inside RC4 alongside
the 90. Pieces outside the 90 (Earn Center depth, sponsorship
agency, opportunity finder) reconcile as their own tracked
commitments — they do not inflate the 90.

## Evidence discipline (unchanged)

Per-pass `RESULT.md` plus machine-readable results under
`docs/rc4/evidence/`; the RC4 ledger is checked mechanically
(`npm run check:rc4-ledger` rejects missing/duplicate rows,
unresolved split claims, vocabulary violations and MD/CSV level
disagreement). Large artifacts live outside Git. No fake success,
no E0 relabeling; a red gate (security/privacy/data-loss/tenant/
payment defect) blocks regardless of priority.
