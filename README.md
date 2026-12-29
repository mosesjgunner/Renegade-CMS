<div align="center">

# ⚡ Renegade CMoS

### The Sovereign Content Operating System

[![Release: RC3](https://img.shields.io/badge/Release-RC3%20Shipped-green.svg?style=for-the-badge)](docs/release/RC3_RELEASE_NOTES.md)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/License-AGPL--3.0--or--later-blue.svg?style=for-the-badge)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6.svg?style=for-the-badge&logo=typescript)](tsconfig.json)
[![Next.js 16](https://img.shields.io/badge/Next.js-16%20Turbopack-black.svg?style=for-the-badge&logo=nextdotjs)](https://nextjs.org)
[![Payload CMS](https://img.shields.io/badge/Payload-3.90.2-black.svg?style=for-the-badge)](https://payloadcms.com)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17.6-336791.svg?style=for-the-badge&logo=postgresql)](compose.production.yaml)

<p align="center">
  <strong>A free, self-hosted, portable platform uniting publishing, visual page building, media DAM, audience telecom, community forums, and sovereign commerce into a single lean appliance.</strong>
</p>

<p align="center">
  <a href="#-the-nine-product-surfaces">Product Surfaces</a> •
  <a href="#-quickstart-local-development">Quickstart</a> •
  <a href="#-production-deployment">Production Deployment</a> •
  <a href="#-architecture--principles">Architecture</a> •
  <a href="#-documentation">Docs</a> •
  <a href="docs/release/RC3_RELEASE_NOTES.md">RC3 Release Notes</a>
</p>

---

</div>

## 🌐 Why Renegade CMoS?

> **Built for someone with ideas and not much else.** SEO, templates, and community — the three things the average builder gets fleeced on, wrapped in hype, scams, and rugpulls — are in the box, on a server you own. The hope is simple: this lands hard enough that a young builder with no budget finds it and makes something really cool with little friction.

> **Current release: RC3** — the breadth release, shipped November 27, 2026. Every one of the 90 feature areas exists and works at least at a proven first level; what is proven, and to what level, is recorded per area in the [RC3 90-area ledger](docs/rc3/RC3-90-AREA-LEDGER.md). See the [RC3 release notes](docs/release/RC3_RELEASE_NOTES.md).

Traditional web publishing has degraded into **SaaS sprawl**: a WordPress site tethered to Substack or Mailchimp for newsletters, Discourse or Circle for forums, Cloudinary or S3 for assets, Shopify or Gumroad for commerce, and Zapier to glue them together.

**Renegade CMoS is a Content & Media Operating System.** Instead of gluing ten subscriptions together with brittle webhooks, Renegade provides a single, resource-efficient appliance running on your own VPS. It requires **no Redis, Kafka, or RabbitMQ message brokers**—durable PostgreSQL queues and standalone Next.js handle everything.

---

## 🏛️ The Nine Product Surfaces

Renegade CMoS is organized into nine product surfaces; current acceptance is recorded per area in the [RC3 90-area ledger](docs/rc3/RC3-90-AREA-LEDGER.md):

```mermaid
graph TD
    subgraph Core ["Sovereign Kernel & Operations"]
        OP[Operations, Health & Database Migrations]
        WF[Workflow & DST-Safe Release Scheduler]
        DS[Discovery, Schema.org & PostgreSQL Search]
    end

    subgraph ContentZone ["Editorial & Presentation Floor"]
        ED[Editorial Floor & Lexical Rich-Text AST]
        PB[Puck Visual Builder & Theme Engine]
        DAM[Media & DAM Asset Governance]
    end

    subgraph Interaction ["Audience, Community & Commerce"]
        AUD[Sovereign Audience & Direct SMTP/Telecom]
        COM[Community Spaces, Passkeys & Forum Trees]
        SHP[Commerce Command Center, Donations & POD]
    end

    Core --> ContentZone
    ContentZone --> Interaction
```

| #     | Surface                               | Status           | Highlights                                                                                                                                                                                                           |
| ----- | ------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | **Editorial Floor**                   | `Shipped in RC3` | Canonical document model, multi-author workflows, Lexical rich-text AST, revision history, preview tokens, and unpublishing safety guards.                                                                           |
| **2** | **Presentation & Page Builder**       | `Shipped in RC3` | Isolated Puck visual editor (0 byte bundle leak to public routes), custom theme tokens, layout IR schemas, global shell slots (`header`, `footer`, `announcement`, `cta`), and legacy WordPress/WXR site migrations. |
| **3** | **Media & DAM Governance**            | `Shipped in RC3` | Sharp responsive variant generation, interactive canvas image editor, audio/podcast ID3 metadata parser, chunked upload sessions, rights/consent governance, and tombstone lifecycle.                                |
| **4** | **Discovery & Distribution**          | `Shipped in RC3` | Native PostgreSQL `tsvector` full-text search projections, Schema.org JSON-LD graphs, auto-updating sitemaps, RSS 2.0 / JSON Feed 1.1 / ICS syndication, and 308 redirect loop prevention.                           |
| **5** | **Workflow & Scheduled Releases**     | `Shipped in RC3` | Multi-stage review queues, quality assurance gates, DST-safe worker execution, lease locking, and coordinated atomic releases.                                                                                       |
| **6** | **Audience & Sovereign Telecom**      | `Shipped in RC3` | Double opt-in consent lifecycle, preference centers, responsive email compilation, RFC compliant direct-to-MX SMTP transport, and quiet-hours-compliant SMS/RCS telecom emulators.                                   |
| **7** | **Community & Real-Time Interaction** | `Shipped in RC3` | WebAuthn passkey member authentication, privacy profiles, nested discussion trees, forum spaces, topic locking, moderation triage, and direct messaging with attachments.                                            |
| **8** | **Commerce Command Center**           | `Shipped in RC3` | Server-authoritative totals, cart tamper-proofing, deterministic payment webhooks, subscription dunning, donation anonymity walls, affiliate referral tracking, and POD preflight.                                   |
| **9** | **Operations, Backup & Restore**      | `Shipped in RC3` | Migration, backup and restore tooling; acceptance and recovery limits are recorded in the release ledger.                                                                                                            |

"Shipped" means the surface is part of the RC3 release — not that every area in it is at full operational proof. Per-area proof levels (E0–E4) live in the [RC3 90-area ledger](docs/rc3/RC3-90-AREA-LEDGER.md); RC4 takes all 90 areas to E3.

---

## ⚡ Quickstart: Local Development

### Prerequisites

- **Node.js**: `20.9.0+` (Node 24 LTS recommended)
- **npm**: `10+`
- **Docker**: Engine & Docker Compose

### 1. Clone & Install

For a local all-modules verification, create a **new disposable PostgreSQL database**,
set `DATABASE_URL`, `APP_URL`, and a unique 32+ character `PAYLOAD_SECRET`, then run
`npm run db:migrate` before `npm run test:integration`. The integration command does
not migrate an empty database. `db:seed` additionally requires
`ALLOW_FIXTURE_SEED=true` and is for disposable demo data only. On Windows
PowerShell, use `npm.cmd` in place of `npm`.

```bash
git clone https://github.com/mosesjgunner/Renegade-CMS.git
cd Renegade-CMS
npm ci
```

### 2. Configure Environment

```bash
cp .env.example .env
# Set PAYLOAD_SECRET in .env with at least 32 random characters
```

### 3. Start Database & Apply Migrations

```bash
docker compose up -d --wait
npm run db:migrate
```

### 4. Boot Dev Server & Background Worker

```bash
# Terminal 1: Next.js dev server
npm run dev

# Terminal 2: Payload background jobs worker
npm run jobs:worker
```

### 5. Complete First-Run Passkey Setup

1. Open [http://localhost:3000/setup](http://localhost:3000/setup) in your browser.
2. The terminal prints a short-lived single-use setup token.
3. Enroll your passwordless WebAuthn passkey, create your initial owner account, and save your emergency recovery codes.
4. Access the admin dashboard at [http://localhost:3000/admin](http://localhost:3000/admin).

---

## 🚀 Production Deployment

Renegade CMoS includes a Docker Compose deployment configuration. RC3 shipped on November 27, 2026; per-area proof levels and known limits are recorded in the [RC3 90-area ledger](docs/rc3/RC3-90-AREA-LEDGER.md):

- `postgres`: PostgreSQL 17.6 database (isolated on private Compose network)
- `migrate`: One-shot migration runner (guarantees schema integrity before boot)
- `renegade-web`: Next.js standalone application running as unprivileged `nextjs` user
- `renegade-worker`: Durable background scheduler and asynchronous jobs processor

### Production Setup (Standard or Lean VPS)

```bash
# 1. Copy production configuration
cp .env.production.example .env.production

# 2. Generate cryptographically strong secrets
# Replace POSTGRES_PASSWORD and PAYLOAD_SECRET in .env.production with random values
# Set APP_URL to your public HTTPS origin (e.g. https://cms.example.com)

# 3. Launch the containerized appliance
docker compose --project-name renegade-cms --env-file .env.production -f compose.production.yaml up --build -d --wait
```

### One-Command VPS Installer

On a fresh Linux VPS (Ubuntu/Debian), use the official bootstrap script:

```bash
./install.sh --instance renegadeparty --app-url https://cms.example.com --profile Standard
```

_Use `--profile Lean` for 1 GB RAM virtual servers or `--profile Standard` for 2 GB+ servers._

---

## 🛡️ Truthful Provider Architecture

Renegade CMoS follows a strict **sovereign-first** architectural invariant: **no feature requires external SaaS accounts to operate safely**.

```
┌────────────────────────────────────────────────────────┐
│                   Renegade CMoS Core                   │
│  (Database, Editorial, Presentation, Media, Security)  │
└───────────────────────────┬────────────────────────────┘
                            │
        ┌───────────────────┴───────────────────┐
        ▼                                       ▼
  [Local Default]                       [Connected Provider]
  • Direct RFC SMTP Mail Sink           • Twilio Telecom SMS/RCS
  • SMS / RCS Quiet-Hours Emulator      • Stripe Payments Webhooks
  • Native Web3 Crypto Ledger           • Printful / Printify POD
  • Local Persistent Disk Storage       • S3 / R2 Object Storage
```

Every external provider integration degrades gracefully to an in-memory emulator, local sink, or non-mutating preflight when credentials are unconfigured.

---

## 🧪 Verification & Quality Standards

Every release candidate is subjected to strict verification before tagging:

```bash
# Static analysis & formatting
npm run typecheck            # TypeScript strict (0 errors)
npm run lint                 # ESLint 9 (0 errors, 0 warnings)
npm run format:check         # Prettier compliance (100%)

# Test suites
npm run test                 # Unit test suite; per-release results in docs/rc3/evidence/
npm run test:integration     # Integration suite with live PostgreSQL 17
npm run verify:presentation-bundles  # Proof of 0 Puck bundle leaks to public routes

# Database migration gates
npm run test:migrations:fresh    # Fresh migration verification; per-release results in docs/rc3/evidence/
npm run test:migrations:upgrade  # Non-destructive upgrade migration rehearsal
```

---

## 📂 Repository Structure

```
Renegade-CMS/
├── src/
│   ├── app/                 # Next.js App Router (frontend, admin, API routes)
│   ├── collections/         # Payload CMS collections (Sites, Articles, Media, etc.)
│   ├── modules/             # Sovereign feature domains
│   │   ├── admin/           # Unified Admin Command Centers
│   │   ├── audience/        # Newsletter compiler, double opt-in, SMTP transport
│   │   ├── commerce/        # Server-authoritative carts, webhooks, POD, referrals
│   │   ├── community/       # Member passkeys, forums, comment trees, direct messages
│   │   ├── discovery/       # Search projections, Schema.org, sitemaps, RSS feeds
│   │   ├── editorial/       # Multi-author editorial floor & review pipelines
│   │   ├── media/           # Sharp variant generator, canvas editor, DAM governance
│   │   ├── presentation/    # Puck visual builder, design tokens, theme packages
│   │   └── workflow/        # DST-safe scheduling engine & distributed lease locks
│   └── migrations/          # Registered database migrations; see the RC report
├── compose.production.yaml  # Production Docker Compose specification
├── install.sh               # Autonomous VPS installation & verification script
├── docs/                    # Architectural decision records, release runbooks & guides
│   ├── release/             # Release notes & verification reports
│   └── execution/           # SHOP-08 and nine-surface empirical evidence
└── tests/                   # Unit, integration, smoke, and Playwright browser suites
```

---

## 📚 Documentation Index

Start with the [documentation guide](docs/README.md) for development, operations, UX work and release evidence.

- **[RC3 Release Notes](docs/release/RC3_RELEASE_NOTES.md)**: What RC3 is, in plain language.
- **[RC3 90-Area Ledger](docs/rc3/RC3-90-AREA-LEDGER.md)**: The single source for per-area proof levels.
- **[RC1 Subpass Ledger](docs/rc/RC1-70-SUBPASS-LEDGER.md)**: Historical RC1-era acceptance record.
- **[Beta UX Audit](docs/beta/GUI-01A-UX-AUDIT.md)**: Interface inventory and implementation priorities.
- **[Beta Release Notes (historical)](docs/release/BETA_RELEASE_NOTES.md)**: RC1-era release draft, kept as a historical snapshot.
- **[Production Deployment](docs/PRODUCTION_DEPLOYMENT.md)**: Complete guide to VPS deployment, multi-instance setups, and reverse proxy configuration.
- **[Operational Backup & Restore](docs/OPERATIONAL_BACKUP.md)**: Zero-data-loss backup manifests and cold-start disaster recovery rehearsals.
- **[Beginner Quick Start](docs/rc/install-ux/BEGINNER_QUICK_START.md)**: The one-command install and browser finish, written for a first-time owner.
- **[Operator Recovery Runbook](docs/rc/install-ux/OPERATOR_RECOVERY_RUNBOOK.md)**: Lockouts, interrupted installs, and day-two recovery for the person who runs the server.
- **[Recovery Decision Tree](docs/operations/recovery-decision-tree.md)**: Symptom → first safe check → fix → escalation, for upgrades and installations in a bad state.
- **[Project State & Audit Ledger](PROJECT_STATE.md)**: Chronological verification audit and proof history.

---

## 🤝 Contributing

We welcome contributions from developers, designers, and open-source advocates. Please review our [Contributing Guidelines](CONTRIBUTING.md) and [Security Policy](SECURITY.md) before opening a pull request.

---

## License and managed hosting

Renegade-developed code is distributed under the [GNU Affero General Public License v3.0 or later](LICENSE) (AGPL-3.0-or-later, an OSI-approved open-source license). Individuals, creators, nonprofits, and businesses may self-host their own sites, including commercial sites, without paying Renegade. Renegade makes its money on managed hosting and services: the operated layer (provisioning, updates, backups and restore, email and AI plumbing, support escalation, fleet tools) is Renegade's commercial service, and the Renegade name is protected as a trademark. Anyone may run the code themselves under the AGPL, including offering services built on it, subject to the AGPL's terms — notably, if you modify Renegade and offer it to users over a network, you must offer those users the corresponding source under the AGPL. Third-party components retain their own licenses. See [license notes](docs/legal/MANAGED_HOSTING_LICENSE.md).
