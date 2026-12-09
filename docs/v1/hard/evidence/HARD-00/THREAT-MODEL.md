# V1-HARD-00 — Threat-model baseline

Baseline for the V1-HARD-01 program, drawn at main `19a799f` (Dec 8, 2026).
This is a _baseline_: it maps the attack surface and the controls that exist
today, with their evidence. It certifies nothing by itself — each HARD lane
proves its own controls on its own candidate. Coverage references: OWASP
ASVS 5.0 and NIST SSDF, used as checklists, not certification claims.

## 1. System shape (inventory at this commit)

- Modular monolith: Next.js + Payload CMS + PostgreSQL. No Redis/Kafka;
  durable work runs on PostgreSQL-backed queues (`src/modules/operations/
job-runner.ts`, per-queue advisory execution locks).
- **349 API route files** (318 under `src/app/(frontend)/api`, the rest the
  Payload API surface), **27 Payload collections + 1 global**, **~40 feature
  modules** under `src/modules/` gated by the module registry
  (`RENEGADE_MODULES`; a lean floor registers by default, optional modules
  register only when enabled — and UX-01 proved module-gated navigation and
  routes follow registration).
- Principals: **owner** (bootstrap, passkey-only staff auth), **staff**
  (passkey-only; per-site roles via `member-site-roles`), **members**
  (magic-link + member passkeys + recovery codes; session cookie
  `renegade-member`, never the staff `renegade-passkey` cookie), **public**
  (unauthenticated), **worker** (job runner principal), **providers**
  (inbound webhooks / federation peers / OIDC IdP).
- Provider integrations (outbound + inbound): email adapters, 12 social
  adapters, telecom (Twilio, httpSMS), commerce (Stripe, BTCPay, Printful),
  AI providers (operator BYO keys), IPFS provenance, ActivityPub-style
  federation (`/ap`, nodeinfo, webfinger surfaces), enterprise OIDC.
- Operator surfaces: web admin, CLI/ops scripts (`src/scripts/operational-*`,
  `mint-bootstrap`, backup/restore/rollback tooling), installer
  (`install.sh`, production installer module), Docker/compose profiles.

## 2. Assets (what a failure costs)

| Asset                                                   | Harm if compromised                                    |
| ------------------------------------------------------- | ------------------------------------------------------ |
| Published content + drafts                              | Defacement, embargo/draft disclosure                   |
| Member identities + PII                                 | Privacy breach, account takeover                       |
| Staff/owner credentials (passkeys, recovery codes)      | Full installation takeover                             |
| Provider credentials (stored, encrypted)                | Spam cannon, money movement, impersonation             |
| Money state (orders, subscriptions, donations, payouts) | Duplicate/lost financial effects                       |
| Sessions (staff + member)                               | Impersonation within role scope                        |
| Signing material (webhook/federation)                   | Forged deliveries, forged federation                   |
| Backups + exports                                       | Bulk data disclosure; silent data loss if unrestorable |
| Audit/security event records                            | Loss of accountability; undetected abuse               |
| Availability (jobs, queues, quotas)                     | Silent stalls, runaway provider spend                  |

## 3. Trust boundaries

1. **Internet → proxy → web.** The install declares its proxy posture;
   client-IP-dependent controls (rate limits) follow that declaration and
   fail closed (RC4-07 fix, verified in HARD-00 reconciliation).
2. **Browser ↔ web.** Two disjoint session systems (staff passkey /
   member), CSRF posture, passkey ceremonies (WebAuthn), magic-link tokens
   (single-use, 15-minute expiry — copy verified in UX-03).
3. **Web ↔ PostgreSQL / media store.** Payload access control + explicit
   seams; the privileged-call baseline (`docs/rc4/privileged-call-baseline.json`)
   inventories calls that bypass ordinary access checks.
4. **Web ↔ worker.** Jobs are claimed under advisory locks; the RC4-16
   in-lock re-check (dots' PR #199) removed the scheduled-publishing race.
   Worker actions inherit the authority of the job's recorded context —
   a boundary HARD-07 owns.
5. **App ↔ providers.** Outbound sends pass choke points (kill switch,
   rate limits, consent/suppression); inbound webhooks are authenticated
   per provider; provider receipts must be honest (a send is not a
   delivery — RC4-07/08 receipt-honesty fixes).
6. **Tenant boundary (site ↔ site).** Every object is site-scoped;
   denial responses must be indistinguishable from nonexistence
   (proven for invites, profiles, session revoke in UX-03).
7. **Module boundary.** Disabled modules must be unreachable through
   alternate endpoints, jobs, or stale links (HARD-01 acceptance).
8. **Operator ↔ host.** Installer, bootstrap minting, backup/restore and
   rollback run with host privilege; their inputs (env, files, archives)
   are untrusted until validated (HARD-09/10 own the drills).
9. **Federation boundary.** Remote peers are untrusted: deliveries are
   signed, replays/tampering/loops refused locally (RC4-12); public
   interop is unproven and must stay labeled as such (owner decision #5).

## 4. Attacker classes

- **A1 Unauthenticated remote** — probing, credential attacks against
  magic-link/recovery flows, webhook forgery, federation forgery,
  resource exhaustion.
- **A2 Malicious member** — cross-site curiosity/attacks, privilege
  escalation via stale roles, abuse of audience/comms features (spam).
- **A3 Malicious or careless staff of one site** — cross-tenant reach,
  over-broad exports, destructive actions without review.
- **A4 Compromised provider or webhook sender** — forged callbacks,
  replayed events, poisoned receipts.
- **A5 Compromised credentials** — stolen session cookie, phished
  magic link, leaked provider key, lost passkey device (recovery path is
  the control).
- **A6 Malicious content** — hostile imports, uploaded media, embedded
  content, untrusted app/AI inputs (AI tool execution is dispatch-gated;
  no production mutating agent tool is mounted — RC4-08 boundary).
- **A7 Supply chain** — dependency or build compromise; SBOM + clean-clone
  verification (RC4-03) and branch protection (owner decision #1) are the
  controls.
- **A8 Host-level attacker** — largely out of product scope; the product's
  duty is that backups/exports don't hand them (or a thief of them) more
  than the install itself holds, and secrets aren't in logs/bundles.

## 5. Control map (baseline state; per-lane proof still required)

| Domain                                    | Owning lane | Baseline state at 19a799f                                                                                                                                        |
| ----------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity, authorization, tenant isolation | HARD-01     | Passkey-only staff; per-site roles; denial≡nonexistence proven on audited surfaces (UX-03). Full negative-case sweep is HARD-01's.                               |
| Secrets & provider trust                  | HARD-02     | Encrypted provider credential store exists; inventory in RESULT.md. Rotation/revocation drills are HARD-02's.                                                    |
| Communications safety                     | HARD-03     | Kill switch + receipt honesty + proxy-posture rate limits verified (HARD-00 reconciliation); RC4-07 requirements 1/2/3/8 remain PARTIAL → HARD-03 closure scope. |
| AI execution governance                   | HARD-04     | Dispatch enforcement built in RC4-08 with negative tests; no production mutating agent tool mounted (stated boundary).                                           |
| App/integration attack surface            | HARD-05     | 349 routes inventoried; systematic negative sweep is HARD-05's.                                                                                                  |
| Data integrity & money                    | HARD-06     | Commerce money proofs green in RC4-09; refund UI gap closed by dots' UX-10.                                                                                      |
| Worker durability & abuse controls        | HARD-07     | Advisory-lock job runner; stale-job reconciler (RC4-16).                                                                                                         |
| PostgreSQL & migrations                   | HARD-08     | Stock defaults mandated; RC4-03 chunked-cleanup lesson on record.                                                                                                |
| Backup/restore/DR                         | HARD-09     | Backup→restore proven at RC4-16 freeze; RPO/RTO custody objectives still owner-open.                                                                             |
| Install/upgrade/rollback                  | HARD-10     | Fresh install + predecessor upgrade proven at RC4-16 freeze.                                                                                                     |
| Infra resilience                          | HARD-11     | #88 memory-envelope re-proof outstanding → PERF-00.                                                                                                              |
| Observability & audit                     | HARD-12     | `security-events` + operations logging exist; coverage map in RESULT.md; gaps filed to HARD-12.                                                                  |
| Supply chain & release integrity          | HARD-13     | SBOM byte-identical at freeze (RC4-16); attestation permissions missing (owner web-UI item); branch protection = owner decision #1, NOT enacted.                 |
| Adversarial regression automation         | HARD-14     | Negative tests exist per-pass; consolidation is HARD-14's.                                                                                                       |
| Final gate                                | HARD-15     | Not run; runs on the frozen 1.0 candidate.                                                                                                                       |

## 6. 90-area coverage

Every RC4 area maps to at least one control domain above by family:
Publishing/Presentation/Workflow → HARD-01/05/06; Audience/Distribution →
HARD-03; Commerce → HARD-06 (+02 for provider keys); Community → HARD-01/03;
Media → HARD-05/11; Discovery → HARD-05; Intelligence (AI) → HARD-04;
Network (federation/identity) → HARD-01/02/05; Platform (28 areas) →
HARD-07/08/09/10/11/12/13 by sub-function. Areas whose RC4 status is
BLOCKED on owner authorization (26) keep that label — hardening lanes do
not relabel them; they verify the disabled/unconfigured state is safe and
honestly labeled (HARD-05 scope).

## 7. Baseline gaps filed from HARD-00

See RESULT.md §Findings — each gap carries severity and its owning lane.
No gap found in this lane met the P0 bar; the live-critical stop rule was
not triggered.
