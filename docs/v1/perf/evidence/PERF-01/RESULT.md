# PERF-01 — Dead-code and dependency audit

**Disposition: two unreachable internal source files proposed for removal; no dependency changes.** This is an evidence-backed first cleanup packet, not a claim that all scanner findings are dead or that performance improved.

## Candidate and upstream baseline

- Candidate base: `da7bb8a11b372086b0deb1965f08801db7176213` (a clean `main` checkout before audit work). PERF-00 [#221](https://github.com/mosesjgunner/Renegade-CMS/pull/221) was already merged in the ancestry (`1457c8578a698821d9e050a4d5944f8766dba398)). Its PR CI passed, but the production resource-envelope measurements and budget ratification remain separate.
- The lockfile, overrides, patch scripts, migrations, prior release evidence, providers, theme assets, SDK and runtime configuration are unchanged. No Work/Codex or production accounts used.
- Node 24.22.3; npm 11.21.3; Knip 6.54.0 installed into a separate tools directory with install scripts disabled, not into the repository.

## Report-only audit

Knip's [Next.js integration](https://knip.dev/reference/plugins/next) covers framework conventions. This repo also needs explicit Payload map and migration roots, operational CLIs and worker scripts, SDK CLI/package entry, theme files, historical scripts, tests, and non-module entry points. See [the report configuration](knip.report.json) and [file dispositions](file-candidates.csv). Default scan reported 408 file candidates; the configured scan reported 55. These are **configuration-sensitive candidates**, not deletion counts. The same-version production-mode report still falsely flags known used packages and is not a deletion authority.

- **Keep `monaco-editor` and `yjs`.** `npm explain` confirms Payload UI's Monaco peer and Lexical's Yjs peer dependencies. The absence of first-party imports does not make them unnecessary. The old packaged-image audit also noted missing peers.
- **Keep `yaml`, `tailwindcss`, and `server-only`.** Positive controls: `tests/rc1-18c/profiles.mjs` imports YAML; `src/app/(frontend)/styles.css` imports Tailwind and `postcss.config.mjs` configures its plugin; two module/network test mocks name `server-only`. Do not rewrite package classification as part of this slice.
- **Direct imports currently supplied transitively** include `pg`, `drizzle-orm` and `xss` on repo paths; Playwright, esbuild and CBOR-related imports also need per-entry review. This is follow-up classification, not a deletion list. Route package/lock stewardship through the single writer.
- **Keep historical and dynamic surfaces.** Payload string component paths and its generated import map, the generated types, migration registration, CLI/worker manifests and theme packaging are not ordinary import-only trees. Keep the documented `src/modules/public/seo.ts` compatibility alias. Leave podcast browser/worklet and apparently unwired operator features to their owning product lanes rather than remove useful implementation.
- **Do not drop dependency overrides or patches.** `scripts/apply-patches.mjs` still expresses Payload global locking and lock-owner projection behavior. This pass does not re-prove an upstream replacement. Preserve the existing pinned overrides and prior audit history.

### Narrow removals

| File                                         | Positive and negative source trace                                                                                                                                                                                                                                                          | Expected parity                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `src/modules/admin/UnavailableWorkspace.tsx` | Only current symbol reference is its definition. The historical RC08D-04 record identifies this as the superseded fulfillment placeholder. The live `src/app/(frontend)/admin/fulfillment/page.tsx` uses `FulfillmentCommandCenter`; generated map/bootstrap do not select the placeholder. | Real fulfillment page and its permissions are unchanged.                       |
| `src/modules/core/errors.ts`                 | Symbol and path searches found only self-references in executable source. No CLI, manifest, worker, Payload import-map or public SDK export refers to it.                                                                                                                                   | No status/error-response behavior is changed; current response helpers remain. |

Compared before and after both removals, regenerated Payload types and import map were byte-identical. Regeneration also showed pre-existing drift versus the tracked versions, so the generated files were restored untouched. No migration generated or deleted.

## Size and gate

33 authored lines / 1,037 source bytes removed. Declared dependency counts stay **30 runtime / 16 dev / 1,015 non-root lock entries**; 40 package names appear at more than one version across the lockfile and were not blindly deduplicated. Because these files were unreachable, no artifact-size, bundle-size, response time or memory improvement is claimed. The hosted canonical run must verify production packaging and browser journeys; no comparable artifact/client size measurement is asserted here.

Rollback: revert the focused two-file cleanup commit. No data changes, feature flags, configuration changes, or migrations need rollback.
