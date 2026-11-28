# RC4-00 — Baseline — RESULT

**Verdict: BASELINE ESTABLISHED.** The RC4 ledger is published on a
pinned SHA, every one of the 90 rows reconciled against the RC3 exit
record with its split subclaims intact, Sol's two planning ledgers
audited against that record (mismatches listed in full below, none
silently adopted), the provider register seeded with every blocked
leg, and a mechanical gate that fails if the ledger ever drifts from
itself. No product code changed. No license text changed. No owner
call was decided by this pass.

**Baseline pin**

- Tree: `d426d76ead7c93a504ad05c91f60c30e6fd52631` — `main` at the
  start of this pass (the merge of PR #157). PR #158
  (documentation-only) had not landed yet; either state is fine for
  a docs baseline, and the pin records what was actually used.
- Sources reconciled: `docs/rc3/RC3-90-AREA-LEDGER.md` / `.csv`,
  `docs/rc3/evidence/RC3-25/RESULT.md` (the exit review), the
  reconciled RC4 charter (2026-11-28, governing), Sol's RC4
  Engineering Master Plan + Acceptance Ledger (Nov 28, 2026) and
  Sol's RC4-90-E3 Target Ledger (Nov 21, 2026) as secondary sources.

## Surface inventory (counted from the code at the pin)

The factual floor the 90 areas rest on, extracted mechanically
(methods named so any pass can recount):

| Surface                          | Count | Method                                                                                                                                                                                                                                                                                         |
| -------------------------------- | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Optional modules in the registry |    18 | `OPTIONAL_MODULES` entries in `src/modules/module-registry.ts` (collaboration, community, events, sources, media-studio, social, network, integrations, releases, forms, crm, newsletter, notifications, analytics, experiences, quality, commerce, monetization), plus the derived lean floor |
| Payload collections              |    66 | Unique collection slugs across `src/collections/*.ts` (67 slug literals, minus `network-settings`, which is a global)                                                                                                                                                                          |
| Payload globals                  |     2 | `site-settings`, `network-settings`                                                                                                                                                                                                                                                            |
| Background tasks                 |    35 | Unique task slugs across the 12 `tasks.ts` / `form-tasks.ts` files under `src/modules/`, registered per domain and run by the Payload jobs engine (#83)                                                                                                                                        |
| Social provider adapters         |    12 | Files in `src/modules/social/adapters/` (Bluesky, Discord, Facebook, Instagram, LinkedIn, Mastodon, Pinterest, Telegram, Threads, TikTok, X, YouTube) — all twelve receipt-honest after PR #154                                                                                                |
| Commerce adapter keys            |    12 | `src/modules/commerce/adapters.ts`: fulfillment (own-inventory, affiliate-referral, pod-provider, pod-supplier, generic-dropship, self-manual, digital-delivery) and payment (stripe-test, btcpay, custodial-crypto, fixture-crypto, deterministic-test)                                       |
| Affiliate report translators     |     4 | `src/modules/monetization/network-adapters.ts`: Awin, CJ, impact.com, Amazon Associates                                                                                                                                                                                                        |
| Telecom providers                |     2 | `src/modules/telecom/`: emulator + Twilio real-provider                                                                                                                                                                                                                                        |
| Migrations                       |   180 | Files in `src/migrations/` (excluding `index.ts`) — matches the RC3 freeze count                                                                                                                                                                                                               |

The AI gateway (#57) is bring-your-own-model by design: it has a
connection/credential surface, not named hosted-provider adapters —
which is why no hosted AI provider has ever been verified (register
row below).

## Reconciliation summary

- **RC3 MD vs CSV: full agreement.** All 90 `e_level_rc3` values in
  `RC3-90-AREA-LEDGER.csv` match the MD ledger's level cells exactly
  (machine-compared, cell by cell). No disagreement to report. The
  two supplementary rows (CF custom fields, NEO4J) are carried by
  neither RC4 ledger — they stay outside the 90 per the charter.
- **Distribution carried forward unchanged:** E3 4 (#79, #82, #83,
  #89); E2 61 whole + 4 in part (#16, #59, #68, #74); E1 15 whole +
  2 in part (#59, #68); E0 5 (#52, #54, #55, #56, #78); NOT
  VERIFIED 1 (#10); E4 0.
- **Split claims preserved as explicit subclaims** in the RC4
  ledger for every row the RC3 record splits or qualifies: #16,
  #26, #31, #45, #47, #48, #49, #50, #57, #58, #59, #61, #63, #64,
  #68, #69, #71, #74 — each with its own level, including every
  NOT VERIFIED part (live legs, recurring checkout, public interop,
  shared-runtime multi-tenancy, the full enterprise-SSO program).
- **Starting statuses:** NOT RUN for 88 areas; BLOCKED for #15
  (Podcast Studio — its deciding directory-acceptance legs need
  accounts that do not exist yet) and #51 (Print-on-demand — its
  deciding leg needs a live Printful account). Every other row has
  buildable local scope at baseline; its blocked legs are named in
  its row and tracked in `docs/rc4/PROVIDER-ACCEPTANCE.csv`
  (23 legs).

## Sol-baseline audit (full mismatch lists)

Sol's numbers never silently replace the ledger's. Three lists,
all machine-generated by comparing tokens cell by cell:

### Sol Nov 28 acceptance ledger — level disagreements: NONE

Zero rows disagree with the RC3 exit ledger on level. Two kinds of
lossy compression were found instead:

**Split collapses (2)** — two subclaims compressed into one starred
token; the RC4 ledger restores both parts:

| Area | RC3 exit ledger                              | Sol Nov 28 |
| ---- | -------------------------------------------- | ---------- |
| 16   | E2 (video) / E2 (livestreams -- local proof) | E2\*       |
| 74   | E2 (REST) / E2 (GraphQL)                     | E2\*       |

**Qualifier compressions (12)** — the level agrees; a qualifier that
bounds the claim is dropped or starred away. Notable: #49, #50 and
#65 lose the qualifier entirely (plain `E2`), so a reader of Sol's
sheet alone would not know the proof is journey-backed-only (#49,
#50) or server-side-only with the browser matrix unproven (#65);
#59 and #68 keep both parts but reverse their order:

| Area | RC3 exit ledger                                                                                  | Sol Nov 28 |
| ---- | ------------------------------------------------------------------------------------------------ | ---------- |
| 45   | E2 (in-app)                                                                                      | E2\*       |
| 47   | E2 (Renegade-side contract)                                                                      | E2\*       |
| 48   | E2 (journey-backed: operator grant lifecycle)                                                    | E2\*       |
| 49   | E2 (journey-backed)                                                                              | E2         |
| 50   | E2 (journey-backed)                                                                              | E2         |
| 57   | E2 (harness-bounded)                                                                             | E2\*       |
| 58   | E2 (harness-bounded)                                                                             | E2\*       |
| 59   | E2 (journey-backed: metadata-seo proposal → review → apply, G-01) / E1 (taxonomy, related-links) | E1/E2      |
| 65   | E2 (server-side)                                                                                 | E2         |
| 68   | E2 (analytics purge journey) / E1 (community/content retention — read-path only)                 | E1/E2      |
| 69   | E2 (local-peer bounded)                                                                          | E2\*       |
| 71   | E2 (single-install multi-site form)                                                              | E2\*       |

**Name abbreviations (48)** — Sol shortens capability names; the
RC4 ledger keeps the RC3 names verbatim:

| Area | RC3 ledger name                        | Sol Nov 28 name          |
| ---- | -------------------------------------- | ------------------------ |
| 6    | Unified Site Quality Center            | Site Quality Center      |
| 7    | Grammar & editorial intelligence       | Grammar intelligence     |
| 15   | Podcast Studio & Production Management | Podcast Studio           |
| 16   | Video & livestreaming                  | Video/livestream         |
| 18   | Events & timelines                     | Events/timelines         |
| 20   | Git-like content collaboration         | Git-like collaboration   |
| 22   | Offline/local-first authoring          | Offline authoring        |
| 24   | Unified scheduling calendar            | Unified calendar         |
| 27   | Social queue & evergreen publishing    | Social queue/evergreen   |
| 28   | Content repurposing engine             | Content repurposing      |
| 29   | Newsletter publishing                  | Newsletter               |
| 33   | Landing pages & funnels                | Landing pages/funnels    |
| 35   | Privacy-conscious personalization      | Privacy personalization  |
| 36   | Experimentation / A-B testing          | A/B experiments          |
| 42   | Moderation & trust                     | Moderation/trust         |
| 45   | Notification Center                    | Notifications            |
| 46   | E-commerce engine                      | Commerce engine          |
| 47   | Payment gateway system                 | Payment gateways         |
| 48   | Subscriptions & memberships            | Membership subscriptions |
| 49   | Donations & crowdfunding               | Donations/crowdfunding   |
| 50   | Affiliate marketing                    | Affiliates               |
| 52   | Marketplace / P2P commerce             | Marketplace/P2P          |
| 58   | AI writing tools                       | AI writing               |
| 60   | AI agent system                        | AI agents                |
| 61   | Translation & localization             | Localization             |
| 62   | Authentication infrastructure          | Authentication           |
| 65   | Roles & permissions                    | Roles/permissions        |
| 67   | Privacy & data governance              | Data governance          |
| 68   | Retention & ephemeral content          | Retention/ephemeral      |
| 69   | Open social federation                 | Open federation          |
| 70   | Renegade-to-Renegade networking        | Renegade networking      |
| 72   | Plugin/module system                   | Modules/plugins          |
| 73   | Provider adapter architecture          | Provider architecture    |
| 74   | Headless CMS & API                     | Headless/API             |
| 75   | Developer & agent SDKs                 | Developer/agent SDK      |
| 77   | One-click-style provisioning           | One-click provisioning   |
| 78   | Managed hosting capabilities           | Managed hosting          |
| 80   | Export & portability                   | Export/portability       |
| 81   | Import & migration                     | Import/migration         |
| 82   | Updates & version management           | Updates/version          |
| 83   | Background job engine                  | Background jobs          |
| 84   | Webhooks & events                      | Webhooks/events          |
| 85   | System health & diagnostics            | Health/diagnostics       |
| 86   | Unified admin Command Center           | Admin Command Center     |
| 87   | Accessibility infrastructure           | Accessibility            |
| 88   | Performance optimization               | Performance              |
| 89   | Development & maintainability          | Maintainability          |
| 90   | Unified CMoS coordination              | Unified coordination     |

### Sol Nov 21 target ledger — baselines stale on 22 rows

That ledger was written against RC2-era levels (the charter
already flags its grammar baseline, E0, as the known example), so
its `baseline` column disagrees with the RC3 exit on 22 rows. Its
`e3_proof` texts remain usable as a secondary requirement source;
its baselines are used nowhere in the RC4 ledger:

| Area | RC3 exit                                                                                         | Sol Nov 21 baseline |
| ---- | ------------------------------------------------------------------------------------------------ | ------------------- |
| 2    | E2                                                                                               | NOT VERIFIED        |
| 3    | E2                                                                                               | E1                  |
| 6    | E2                                                                                               | E1                  |
| 7    | E2                                                                                               | E0                  |
| 13   | E2                                                                                               | E1                  |
| 14   | E2                                                                                               | E1                  |
| 16   | E2 (video) / E2 (livestreams -- local proof)                                                     | E0                  |
| 17   | E2                                                                                               | E0                  |
| 22   | E2                                                                                               | E0                  |
| 27   | E2                                                                                               | E1                  |
| 28   | E2                                                                                               | E0                  |
| 30   | E2                                                                                               | E1                  |
| 33   | E2                                                                                               | E1                  |
| 35   | E2                                                                                               | E1                  |
| 53   | E2                                                                                               | E1                  |
| 59   | E2 (journey-backed: metadata-seo proposal → review → apply, G-01) / E1 (taxonomy, related-links) | E1                  |
| 60   | E1                                                                                               | E0                  |
| 63   | E1                                                                                               | E0                  |
| 64   | E1                                                                                               | E0                  |
| 68   | E2 (analytics purge journey) / E1 (community/content retention — read-path only)                 | E1                  |
| 70   | E1                                                                                               | E0                  |
| 74   | E2 (REST) / E2 (GraphQL)                                                                         | NOT VERIFIED        |

## Gate checks

`scripts/check-rc4-ledger.mjs`, registered as
`npm run check:rc4-ledger` (one added line in `package.json`; no
other change there — the license field is untouched). It validates:
exactly 90 areas with unique IDs 1..90; every row carrying an E3
target, a requirement with a source from the enforced vocabulary, a
primary pass, dependencies, a provider mode and a status from the
enforced vocabularies; split exit levels carrying explicit
per-subclaim levels; MD/CSV agreement on all 90 exit levels; a
distribution recount equal to the RC3 exit distribution; and the
provider register's shape. Output on the delivered ledger:

```
RC4 ledger gate: PASS
  - 90 areas, IDs 1..90 unique
  - every row: E3 target, sourced requirement, primary pass, provider mode, status
  - split claims resolved: areas 16, 59, 68, 74 carry per-subclaim levels
  - MD and CSV agree on all 90 exit levels
  - distribution recount: E3 4 · E2 61 whole + splits · E1 15 whole · E0 5 · NOT VERIFIED 1
  - provider register: 23 blocked legs recorded
```

Negative test: a copy of the ledger with one MD level altered
(#10 NOT VERIFIED → E1) fails the gate with exit 1 and names the
row. The gate is registered as a standalone script; wiring it into
`verify:release` was deliberately **not** done — that changes the
canonical release gate and is a lead/owner decision, not a
baseline-pass side effect.

## GitHub state, read-only (audit A09 record)

- Release tags present (read via `git ls-remote`, a read-only
  protocol query): `rc2` → `2d4cb3d`, `rc2.1` → `577fa38`,
  `rc3` → `1d6930a`, `ffmpeg-bundle-7.0.2` → `369e854`.
- Branch protection / rulesets for `main`: **UNVERIFIED** — the
  GitHub connector's reviewed read-only tool set available to this
  pass does not expose branch-protection or ruleset reads, and no
  other read was substituted for a guess. The Nov 28 audit
  reported main as not protected with rulesets unverified; the
  charter records main as unprotected by the owner's current
  choice. Nothing in this pass changed any GitHub setting.

## Open calls and license — recorded, untouched

The five owner calls stand exactly as the charter carries them,
**all UNDECIDED**: (1) Neo4j keep/cut/halfway; (2) grammar engine
(#7); (3) import collision policy default (#80); (4)
member-standing enforcement flip; (5) federation (#69) public-leg
timing/labeling. Sol's recommended defaults are recorded in
`PASS-PLAN.md` as recommendations, never as decisions. Managed
hosting (#78) stands DECIDED (halfway, Nov 27, 2026) and is written
into row #78's requirement.

**License: CONTESTED — owner decision pending, untouched by this
pass.** LICENSE and `package.json` currently carry Elastic License
2.0 (the owner's Nov 22, 2026 proposal commits); the README
contradicts itself (proposal framing vs an AGPL closing section).
Which license governs is the owner's legal call. (For the record:
the RC3 ledger's own standing-facts section still says "AGPL-3.0
(settled Nov 16, 2026)" — that text is part of the frozen RC3 exit
record and was not edited; the contradiction is recorded here and
in `PASS-PLAN.md`.) The diff of this pass contains zero
license-bearing lines.

## What remains UNVERIFIED after this pass

- Branch-protection/ruleset state for `main` (above).
- Everything the RC3 exit itself left unverified — this pass
  re-proves nothing; it baselines. In particular: #10's deciding
  conversion journey (never run), #69 public interop, #48
  recurring checkout (F-02), all live provider legs in the
  register, the #77 live Compose bring-up (no Docker rig), a fresh
  runtime-envelope measurement (#88), and the Creator Studio
  tenant-isolation dynamic proof (RC4-01's to close).
- Sol's §8 quality budgets and §1 E3 overlay: proposals, not
  validated, not adopted (charter).

## Files in this pass

- `docs/rc4/RC4-90-AREA-LEDGER.md` / `.csv` — the RC4 ledger
  (CSV carries CRLF line endings, matching the RC3 convention).
- `docs/rc4/PASS-PLAN.md` — pass structure, decisions, open calls.
- `docs/rc4/PROVIDER-ACCEPTANCE.csv` — 23 blocked/needs-account
  legs with owners.
- `docs/rc4/evidence/RC4-00/RESULT.md` — this file.
- `scripts/check-rc4-ledger.mjs` + one `package.json` script line —
  the gate. Not imported by product code; the commit contains zero
  files under `src/`, so the unit/integration suites are
  unaffected by construction (stated, per the pass rules, in lieu
  of running them).
