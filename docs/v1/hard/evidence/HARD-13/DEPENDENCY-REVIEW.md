# HARD-13 — Dependency risk review (HC-118 / HC-119 / HC-120)

Date: 2026-12-11. Base: main `98ce6e7`. Reviewer: HARD-13 lane.
Method: every unique `name@version` in `package-lock.json` (999
entries) was queried against the OSV.dev advisory database
(`querybatch`), and each hit was triaged by severity, graph position
(direct / transitive, runtime / dev-only) and reachability in this
product's actual usage. `npm audit` could not be the source: the
registry audit endpoint is egress-blocked in the build environment
(403 `policy_denied`), which is also why the shipped `report:audit`
release stage records NOT RUN there — by design, never a gate. OSV
is an independent source for the same GHSA corpus.

## Summary

16 advisories across 6 packages. **2 packages remediated in-lane**
by within-range lockfile refresh (HC-119). **4 packages carry
exceptions** (HC-120), each with mitigation and expiry below. No
indiscriminate upgrades were run; `npm update` was scoped to the
two remediated packages and the lockfile delta was proven surgical
(exactly two `name@version` entries changed, nothing else).

## Remediated in-lane (HC-119)

| Package       | Was    | Now        | Advisories closed                                                                                                   | Why it was safe                                                                                                                                                                                                     |
| ------------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ws`          | 8.21.3 | **8.23.2** | GHSA-37g9-w4hg-h9qr (memory-exhaustion DoS via unbounded pong responses; fixed 8.23.0)                              | Both parents declare ranges the fix satisfies (payload `^8.16.0`, happy-dom `^8.21.0`); OSV re-query of 8.23.2 returns zero advisories. Runtime-reachable (Payload's websocket surface), so this one mattered most. |
| `cross-spawn` | 7.0.6  | **7.1.2**  | GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f (Windows batch/argument injection; fixed 7.1.0/7.1.1) | Both parents declare `^7.0.6` (cross-env, eslint); OSV re-query of 7.1.2 returns zero advisories. The advisories are Windows-only and production is Linux containers, but the fix was free, so it landed.           |

## Exceptions (HC-120)

Each exception expires at the **earlier** of its trigger event or
**2027-03-11** (90 days), when it must be re-triaged in the next
HARD pass or a dependency pass.

### EX-1 — `dompurify@3.4.15` (7 advisories) — NOT REACHABLE AS USED

GHSA-6688-9rhm-gjv2, GHSA-c6gr-qvv4-5v3f, GHSA-cg2g-xh64-v4q7,
GHSA-hrxw-jjj6-2g2j, GHSA-mrv2-3pqr-j5jr, GHSA-p98j-92pf-mc4p,
GHSA-qm7q-q8h9-jg8q (fixes: 3.4.16–3.5.0).

- **Position:** transitive only, pinned at exactly `3.4.15` by
  `monaco-editor`, which additionally _vendors_ its own copy of the
  library inside its esm tree. There is no first-party import of
  dompurify anywhere in `src/`.
- **Reachability:** every one of the seven advisories requires a
  non-default DOMPurify configuration — `IN_PLACE` mode,
  `SAFE_FOR_TEMPLATES`, or `PARSER_MEDIA_TYPE:
application/xhtml+xml`. Monaco's usage sets none of them (verified
  by inspecting the vendored copy's call sites), and the surface is
  the authenticated Payload admin editor in any case.
- **Mitigation:** none required beyond the configuration posture
  above; any future first-party DOMPurify use must not enable
  `IN_PLACE` or `SAFE_FOR_TEMPLATES` without re-triaging this
  exception.
- **Expiry trigger:** the next `monaco-editor` / Payload bump, which
  is the only honest path to a fixed version (an npm `overrides`
  entry cannot replace a vendored copy).

### EX-2 — `minimatch@10.2.6` (2 advisories) — DEV-ONLY

GHSA-c859-jr93-m5j4 (`escape()` output mismatch), GHSA-g3hv-75wg-m249
(globparts amplification DoS). Fix exists only in the 11.x major.

- **Position:** dev-only, transitive through the ESLint toolchain
  (`@eslint/config-array`, `@eslint/eslintrc`,
  `@typescript-eslint/*`, eslint plugins). Parents declare `^10`
  ranges, so no within-range fix exists.
- **Reachability:** lint-time glob matching over repository-owned
  file paths. No attacker-controlled input reaches it in CI or in
  the shipped product (it is not in the runtime graph at all).
- **Mitigation:** none beyond dev-only status; do not expose lint
  tooling to untrusted input.
- **Expiry trigger:** the next ESLint toolchain refresh.

### EX-3 — `vitest@3.2.7` + `@vitest/mocker@3.2.7` (2 advisories) — DEV-ONLY

GHSA-82fw-gwwq-j7x9 (path traversal / arbitrary file read via the
mocker's redirect mock), GHSA-qxg6-89mg-rqv8 (code injection via
unauthenticated manual mock registration). Fixes exist only in the
4.x major (4.1.11 / 4.1.12).

- **Position:** `vitest` is a direct devDependency pinned exactly
  (`3.2.7`); `@vitest/mocker` is its transitive companion. Neither
  ships in the product.
- **Reachability:** both advisories require a _running, reachable
  vitest server_ (browser mode / UI / mock-registration endpoint).
  This project's usage is `vitest run` — a one-shot CLI in CI and on
  developer machines — which exposes no server.
- **Mitigation:** never run `vitest` in watch/UI/browser mode on a
  shared or network-exposed host; CI's one-shot usage is the norm.
- **Expiry trigger:** a dedicated test-tooling pass to vitest 4
  (filed forward — it is a major upgrade with its own migration
  surface and does not belong inside a hardening lane).

## Also reviewed, no findings

- **postinstall patches** (`scripts/apply-patches.mjs`): in-repo,
  fail-closed, string-target patches to Payload's document-lock
  behaviour. They are part of the supply-chain surface by
  construction (they modify installed code) and are accepted as-is:
  versioned with the repo, reviewed in the open, and they throw when
  their targets drift.
- **`overrides` block** in `package.json`: the project's existing
  security-pin mechanism (undici, js-yaml, esbuild, the Payload
  3.90.2 pins, …). This pass needed no new override — the two
  remediations were reachable within declared ranges.
- The remaining **993** locked packages returned no OSV advisories
  at their locked versions on the review date.
