# Developer guide

Use the repository's actual package scripts and lockfile. The package manifest declares Node 20.9+ and npm 10+; use the pinned CI/container toolchain when reproducing a release gate. Current source is TypeScript / Next / Payload with PostgreSQL. Run local fixture tests on dedicated disposable databases.

```bash
git clone https://github.com/mosesjgunner/Renegade-CMS.git
cd Renegade-CMS
npm ci
cp .env.example .env
# Configure a local DATABASE_URL, APP_URL and a unique strong PAYLOAD_SECRET.
docker compose up -d --wait
npm run db:migrate
npm run dev
```

Use a second terminal for `npm run jobs:worker` if the task requires background processing. `npm run db:seed` requires fixture opt-in and is never for production. See [CONTRIBUTING](../../CONTRIBUTING.md), [package scripts](../../package.json) and [CI workflows](../../.github/workflows/).

## Check a change

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
npm run test:integration
npm run build
npm run test:smoke
npm run check:regression
```

The full browser and migration gates require the isolated environment described by the actual [browser configuration](../../playwright.config.ts), [test scripts](../../scripts/) and [release checklist](../RELEASE_CHECKLIST.md). Do not run integration or migration acceptance against a shared or production DB. A skipped bundle check is not a passing production build.

Before proposing a change:

1. Check the actual source and existing canonical service, permissions and tenant model. Avoid a second implementation of the same capability.
2. Test the relevant native journey, including permission-denied and failure/retry cases where applicable.
3. Record what passed, skipped, failed or remains provider-blocked at the exact revision. Use small redacted receipts; don't commit raw traces, secrets, fixture databases or build artifacts.
4. Keep fixes scoped and open a reviewable PR. Wait for the relevant CI result and owner review.

## Architecture and governance

Use [architecture](../architecture/) and [decisions](../decisions/) to understand the contracts. Read the nearest current source and tests before changing a governed boundary. Preserve the license and third-party notices ([LICENSE](../../LICENSE), [THIRD_PARTY_NOTICES](../../THIRD_PARTY_NOTICES)), data portability, role checks, and independent self-hosting.
