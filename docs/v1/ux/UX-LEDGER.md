# V1-UX-01 — UX ledger (seeded by UX-00)

One row per RC4 area (90). RC4 status and proof labels are preserved verbatim from
`docs/rc4/RC4-90-AREA-LEDGER.csv`; this ledger records the UX baseline verdict and
the owning V1-UX-01 lane per area. Surface IDs refer to `UX-SURFACE-INVENTORY.csv`.
Verdict vocabulary: BASELINED (live-measured in UX-00) · BASELINED-WITH-FINDINGS
(measured, findings filed) · STATIC-ONLY (code/copy evaluation only) · NOT-MEASURED.

| Area | Name                                   | RC4         | Surfaces | UX lane | UX-00 verdict           | Top findings                                                                         |
| ---- | -------------------------------------- | ----------- | -------- | ------- | ----------------------- | ------------------------------------------------------------------------------------ |
| 1    | Core CMS                               | PASS        | 13       | UX-07   | BASELINED               |                                                                                      |
| 2    | Advanced publishing                    | PASS        | 3        | UX-07   | BASELINED-WITH-FINDINGS | UXF-027 titles; UXF-029 contrast                                                     |
| 3    | Taxonomy & relationships               | PASS        | 1        | UX-07   | BASELINED-WITH-FINDINGS | UXF-032 publish is a Status select, no Publish button                                |
| 4    | Search & discovery                     | PASS        | 4        | UX-12   | BASELINED               |                                                                                      |
| 5    | Complete SEO                           | PASS        | 4        | UX-12   | STATIC-ONLY             |                                                                                      |
| 6    | Unified Site Quality Center            | PASS        | 1        | UX-12   | STATIC-ONLY             |                                                                                      |
| 7    | Grammar & editorial intelligence       | PASS        | 1        | UX-07   | BASELINED               |                                                                                      |
| 8    | Theme engine                           | PASS        | 7        | UX-07   | STATIC-ONLY             |                                                                                      |
| 9    | Visual page builder                    | PASS        | 5        | UX-07   | STATIC-ONLY             |                                                                                      |
| 10   | Adaptive template conversion           | PASS        | 4        | UX-07   | BASELINED               |                                                                                      |
| 11   | Starter-site generator                 | PASS        | 1        | UX-02   | STATIC-ONLY             |                                                                                      |
| 12   | Media Studio                           | PASS        | 10       | UX-08   | BASELINED-WITH-FINDINGS | UXF-005/UXF-030/UXF-029 studio labels+contrast                                       |
| 13   | DAM                                    | PASS        | 2        | UX-08   | BASELINED-WITH-FINDINGS | UXF-010 delete permanence copy (fixed)                                               |
| 14   | Graphics Studio                        | PASS        | 3        | UX-08   | STATIC-ONLY             |                                                                                      |
| 15   | Podcast Studio & Production Management | BLOCKED     | 13       | UX-08   | STATIC-ONLY             |                                                                                      |
| 16   | Video & livestreaming                  | BLOCKED     | 15       | UX-08   | STATIC-ONLY             |                                                                                      |
| 17   | Interviews                             | PASS        | 5        | UX-08   | STATIC-ONLY             |                                                                                      |
| 18   | Events & timelines                     | PASS        | 3        | UX-07   | BASELINED-WITH-FINDINGS | UXF-029 calendar grid contrast (27n, partly fixed)                                   |
| 19   | Editorial workflow                     | PASS        | 3        | UX-07   | STATIC-ONLY             |                                                                                      |
| 20   | Git-like content collaboration         | PASS        | 1        | UX-07   | STATIC-ONLY             |                                                                                      |
| 21   | Realtime collaboration                 | PASS        | 0        | UX-07   | NOT-MEASURED            |                                                                                      |
| 22   | Offline/local-first authoring          | PASS        | 0        | UX-07   | NOT-MEASURED            |                                                                                      |
| 23   | Coordinated releases                   | PASS        | 2        | UX-07   | STATIC-ONLY             |                                                                                      |
| 24   | Unified scheduling calendar            | PASS        | 4        | UX-04   | BASELINED-WITH-FINDINGS | UXF-028 loading-state headings                                                       |
| 25   | Campaign orchestration                 | PASS        | 0        | UX-09   | NOT-MEASURED            |                                                                                      |
| 26   | Social Media Studio                    | BLOCKED     | 3        | UX-09   | STATIC-ONLY             |                                                                                      |
| 27   | Social queue & evergreen publishing    | BLOCKED     | 3        | UX-09   | STATIC-ONLY             |                                                                                      |
| 28   | Content repurposing engine             | PASS        | 2        | UX-09   | STATIC-ONLY             |                                                                                      |
| 29   | Newsletter publishing                  | BLOCKED     | 9        | UX-09   | STATIC-ONLY             |                                                                                      |
| 30   | Marketing automation                   | PASS        | 5        | UX-09   | STATIC-ONLY             |                                                                                      |
| 31   | SMS/RCS                                | BLOCKED     | 1        | UX-09   | STATIC-ONLY             |                                                                                      |
| 32   | Forms & lead capture                   | PASS        | 5        | UX-06   | BASELINED-WITH-FINDINGS | UXF-006/UXF-007/UXF-021 email scheduling+labels (partly fixed)                       |
| 33   | Landing pages & funnels                | PASS        | 1        | UX-07   | BASELINED               |                                                                                      |
| 34   | Unified analytics                      | PASS        | 5        | UX-04   | STATIC-ONLY             |                                                                                      |
| 35   | Privacy-conscious personalization      | PASS        | 1        | UX-14   | BASELINED-WITH-FINDINGS | UXF-029 contrast instances (fixed); reflow on admin views                            |
| 36   | Experimentation / A-B testing          | PASS        | 0        | UX-12   | NOT-MEASURED            |                                                                                      |
| 37   | Public member accounts                 | PASS        | 4        | UX-03   | BASELINED               |                                                                                      |
| 38   | Member profiles                        | PASS        | 3        | UX-11   | BASELINED-WITH-FINDINGS | UXF-002 deactivation confirmation (fixed)                                            |
| 39   | Member Spaces                          | PASS        | 7        | UX-11   | STATIC-ONLY             |                                                                                      |
| 40   | Comments                               | PASS        | 4        | UX-11   | STATIC-ONLY             |                                                                                      |
| 41   | Forums                                 | PASS        | 6        | UX-11   | STATIC-ONLY             |                                                                                      |
| 42   | Moderation & trust                     | PASS        | 2        | UX-11   | STATIC-ONLY             |                                                                                      |
| 43   | Social relationships                   | PASS        | 4        | UX-11   | STATIC-ONLY             |                                                                                      |
| 44   | Private messaging                      | PASS        | 4        | UX-11   | STATIC-ONLY             |                                                                                      |
| 45   | Notification Center                    | BLOCKED     | 4        | UX-11   | STATIC-ONLY             |                                                                                      |
| 46   | E-commerce engine                      | BLOCKED     | 14       | UX-10   | BASELINED-WITH-FINDINGS | UXF-029 contrast instances (fixed)                                                   |
| 47   | Payment gateway system                 | BLOCKED     | 8        | UX-10   | BASELINED-WITH-FINDINGS | UXF-001 refund operator UI shipped (closed by #208)                                  |
| 48   | Subscriptions & memberships            | BLOCKED     | 1        | UX-10   | STATIC-ONLY             |                                                                                      |
| 49   | Donations & crowdfunding               | BLOCKED     | 3        | UX-10   | STATIC-ONLY             |                                                                                      |
| 50   | Affiliate marketing                    | BLOCKED     | 4        | UX-10   | STATIC-ONLY             |                                                                                      |
| 51   | Print-on-demand                        | BLOCKED     | 1        | UX-10   | STATIC-ONLY             |                                                                                      |
| 52   | Marketplace / P2P commerce             | PASS        | 4        | UX-10   | BASELINED               |                                                                                      |
| 53   | Simple Crypto Pay                      | BLOCKED     | 4        | UX-10   | STATIC-ONLY             |                                                                                      |
| 54   | Web3 gateway                           | BLOCKED     | 2        | UX-10   | STATIC-ONLY             |                                                                                      |
| 55   | Content provenance                     | PASS        | 0        | UX-12   | NOT-MEASURED            |                                                                                      |
| 56   | Optional IPFS                          | BLOCKED     | 0        | UX-12   | NOT-MEASURED            |                                                                                      |
| 57   | AI provider gateway                    | BLOCKED     | 4        | UX-12   | STATIC-ONLY             |                                                                                      |
| 58   | AI writing tools                       | BLOCKED     | 1        | UX-12   | STATIC-ONLY             |                                                                                      |
| 59   | AI content intelligence                | BLOCKED     | 1        | UX-12   | STATIC-ONLY             |                                                                                      |
| 60   | AI agent system                        | PASS        | 1        | UX-12   | STATIC-ONLY             |                                                                                      |
| 61   | Translation & localization             | BLOCKED     | 0        | UX-12   | NOT-MEASURED            |                                                                                      |
| 62   | Authentication infrastructure          | PASS        | 6        | UX-03   | BASELINED-WITH-FINDINGS | UXF-002 deactivation confirmation (fixed); UXF-020 passkey naming (fixed)            |
| 63   | Renegade ID                            | BLOCKED     | 4        | UX-03   | BASELINED               |                                                                                      |
| 64   | Enterprise identity                    | BLOCKED     | 1        | UX-03   | STATIC-ONLY             |                                                                                      |
| 65   | Roles & permissions                    | PASS        | 3        | UX-03   | STATIC-ONLY             |                                                                                      |
| 66   | Security Center                        | PASS        | 2        | UX-03   | STATIC-ONLY             |                                                                                      |
| 67   | Privacy & data governance              | PASS        | 4        | UX-03   | BASELINED               |                                                                                      |
| 68   | Retention & ephemeral content          | PASS        | 0        | UX-13   | NOT-MEASURED            |                                                                                      |
| 69   | Open social federation                 | BLOCKED     | 1        | UX-12   | STATIC-ONLY             |                                                                                      |
| 70   | Renegade-to-Renegade networking        | BLOCKED     | 1        | UX-12   | STATIC-ONLY             |                                                                                      |
| 71   | Multi-tenancy                          | PASS        | 1        | UX-01   | BASELINED-WITH-FINDINGS | UXF-033 setup draft false cross-tab conflict warning                                 |
| 72   | Plugin/module system                   | PASS        | 4        | UX-12   | STATIC-ONLY             |                                                                                      |
| 73   | Provider adapter architecture          | PASS        | 4        | UX-12   | STATIC-ONLY             |                                                                                      |
| 74   | Headless CMS & API                     | PASS        | 1        | UX-12   | STATIC-ONLY             |                                                                                      |
| 75   | Developer & agent SDKs                 | PASS        | 0        | UX-12   | NOT-MEASURED            |                                                                                      |
| 76   | Guided installation                    | PASS        | 4        | UX-02   | BASELINED-WITH-FINDINGS | UXF-027 admin titles (fixed); UXF-034 admin reflow; UXF-033 + UXF-036 fixed in UX-02 |
| 77   | One-click-style provisioning           | BLOCKED     | 3        | UX-02   | BASELINED-WITH-FINDINGS | UXF-027 titles (fixed)                                                               |
| 78   | Managed hosting capabilities           | BLOCKED     | 1        | UX-13   | BASELINED-WITH-FINDINGS | UXF-029/UXF-034 admin-center contrast + reflow cluster                               |
| 79   | Backup & restore                       | PASS        | 5        | UX-13   | STATIC-ONLY             |                                                                                      |
| 80   | Export & portability                   | PASS        | 3        | UX-13   | STATIC-ONLY             |                                                                                      |
| 81   | Import & migration                     | PASS        | 3        | UX-13   | STATIC-ONLY             |                                                                                      |
| 82   | Updates & version management           | PASS        | 5        | UX-13   | STATIC-ONLY             |                                                                                      |
| 83   | Background job engine                  | PASS        | 2        | UX-13   | BASELINED-WITH-FINDINGS | UXF-027 operations title (fixed)                                                     |
| 84   | Webhooks & events                      | PASS        | 2        | UX-13   | STATIC-ONLY             |                                                                                      |
| 85   | System health & diagnostics            | PASS        | 7        | UX-13   | STATIC-ONLY             |                                                                                      |
| 86   | Unified admin Command Center           | PASS        | 2        | UX-04   | STATIC-ONLY             |                                                                                      |
| 87   | Accessibility infrastructure           | PASS        | 5        | UX-14   | BASELINED-WITH-FINDINGS | UXF-029 muted-text contrast class (instances fixed)                                  |
| 88   | Performance optimization               | IN PROGRESS | 2        | UX-15   | STATIC-ONLY             |                                                                                      |
| 89   | Development & maintainability          | PASS        | 5        | UX-16   | STATIC-ONLY             |                                                                                      |
| 90   | Unified CMoS coordination              | PASS        | 13       | UX-04   | BASELINED               |                                                                                      |
