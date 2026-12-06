# Import and export

## What is actually executable

Only two content import paths are executable today, plus one feed path in the podcast modules:

- **Renegade portable format** — the versioned, encrypted archive described below, via the portability CLI.
- **WordPress WXR** — the legacy migration pipeline (`src/modules/portability/legacy-migration/`), which parses a WXR export, quarantines unsupported material, and imports posts, pages, authors, taxonomy, media and redirects.
- **Podcast RSS** — episode import lives in the podcast modules, not in the portability registry.

The import adapter registry in `src/modules/portability/contracts.ts` also declares mapping boundaries for other sources (Markdown, RSS/Atom, Ghost, Medium, Substack, phpBB, bbPress, Discourse, event/timeline and legacy-CMS maps, and others). Entries labelled `contract-only` (or `requires-source-fixture`) are **contracts only**: they declare accepted inputs, preserved fields and limitations, but there is no parser or executable import behind them. They are not supported imports. Registry entries labelled `implemented-contract` are exactly the three executable paths above.

Imports never auto-enrol marketing consent or finalize financial records, and identity, consent and financial mappings require an explicit reviewed run after a dry run.

## Portable archive

The version-1 portable manifest is checksummed and refuses secret material: record keys are screened (in snake_case, camelCase and PascalCase alike) for secrets, passwords, tokens, API keys, credentials, OAuth material, private/recovery keys, seed phrases and card numbers before an export is built. The portable archive uses AES-256-GCM with a separately held 32-byte key; restore authenticates the ciphertext and validates the manifest checksums. Never export OAuth/provider secrets, session tokens, passkey private material, wallet private keys, recovery keys, raw payment credentials, IdP secrets, or plaintext break-glass material.

Export a site with:

```
npm run portability -- export --site-id <source-site-uuid> --file site.rpa.json --key <64-hex-character-key>
```

The command exports only the selected site's records and copies each selected media object into the encrypted archive; a missing object is an actionable failure rather than a silently incomplete export. The key is intentionally never written to the archive or checkpoints. On import, each media object's decoded bytes are hashed and verified against the checksum recorded in the archive before anything is stored; a mismatch fails that media record loudly.

The HTTP route `GET|POST /api/migration/export` (staff role plus a per-site operator grant required) returns **summary metadata only** — format, version, record and media counts, per-collection counts, checksums, exclusions and transfer notes. It never returns the plaintext manifest, media bytes or member records; use the CLI above for the actual encrypted export.

## Importing a portable archive

Import requires an existing, separately created target site:

```
npm run portability -- import --target-site-id <destination-site-uuid> --file site.rpa.json --key <key>
```

This runs dry by default and prints the planned report without writes; a dry run persists no checkpoint. `--apply` performs the write and persists the checkpoint file. `--checkpoint <file> --resume` resumes a failed `--apply` run and the checkpoint carries the failed-row details.

### Document IDs are not preserved

Payload assigns **new document IDs** on import; the source archive's IDs are not carried over. The importer tracks a source-ID → new-ID map for every row it writes and rewrites references in later records through that map, so relationships inside the archive resolve to the new IDs. The source site record itself is never imported over the target: every site-scoped record is remapped to the target site. Anything that hard-codes a source document ID (external links, integrations, other systems) will not point at the imported copy.

Media objects are restored under the destination site's storage prefix.

### Collision behaviour (as shipped)

Collision handling differs per path. A read-only preflight (`npm run portability -- preflight ...`, and the preflight phase inside portable import) detects and names collisions before any write; it does not change what is attempted.

- **Portable import, identity collision:** a record whose ID already exists in the target is **updated** in place (repeat import is idempotent). An existing ID that belongs to another site fails with an explicit conflict.
- **Portable import, unique-key collision (slug, email, derived keys):** the colliding row **fails per-row**; the preflight report names the collision and the records blocked by it, and the failed row appears in the report's failed rows. Other rows are unaffected.
- **Legacy (WXR) migration, site slug:** if the new site's slug is taken, a numeric suffix is **auto-appended** (`slug`, `slug-1`, ...) until it is unique. Preflight warns that this will happen.
- **Legacy (WXR) migration, existing content:** content, authors, taxonomy, redirects and layouts already present in the target are **reused** (the run records them as skipped, not duplicated). With the `rejectDuplicates` option, an existing content item is instead rejected with a `DUPLICATE_ITEM_REJECTED` error.

**The collision default is an open owner decision.** The behaviours above are what the code ships today; whether they are the right defaults has not been decided, and they should not be treated as settled policy.

## Legacy (WordPress WXR) migration reports

The legacy pipeline reports an acceptance checklist per run. Entries are only marked passed when that stage actually measured them:

- A **dry run** acquires no media and writes nothing, so it reports media-checksum verification and idempotency as **not verified** (false). Its unsupported-quarantined entry is a measured count: every detected unsupported artifact must have exactly one quarantine record (zero detected artifacts is a measured pass).
- An **execute** run measures theme safety from its conversion reports (every script/style/PHP region must be quarantined, never converted) and the same quarantine accounting, but a single execution does not measure idempotency, so it reports that as not verified. Idempotency is measured by the verification stage and by re-running an import.
