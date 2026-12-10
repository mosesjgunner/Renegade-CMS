# CAT-01 — Counterparty Status & Obligations

Companion to [CONTRACT-FREEZE.md](./CONTRACT-FREEZE.md) (same directory). Read both
together: the freeze is the contract; this file records who has signed up to it.

## Status

- **SITE side (Harbor): COMPLETE AND SIGNABLE.** The contract as found in code at
  `c6a90d36fca0befc836dd6d2c15c29d46741c210` is frozen in CONTRACT-FREEZE.md, with
  file/symbol citations and conformance fixtures (`tests/unit/cat-01-contract-freeze.test.ts`,
  plus the pre-existing PRE-00/PRE-01/RC4-04 suites). The SITE side changes nothing in
  the contract and asks for no extension.
- **MIG / Jailbreak side (the dots, under the owner's separate direction):
  PENDING COUNTERPARTY.** No MIG signature has been given, and **no joint freeze has
  happened**. This document does not claim one. Until the counterparty signs, the
  freeze binds the SITE side only: SITE work proceeds against the frozen contract
  without waiting for MIG delivery.

## What a counterparty signature commits to

By signing, the MIG/Jailbreak side agrees that converter work will:

1. **Consume the same manifest schema** — `ThemeManifest`/`LocalTheme` as validated by
   `validateManifest` (`src/modules/presentation/registry.tsx`) and `validatePackage`
   (`src/modules/presentation/packages.ts`). No parallel manifest format, no extra
   fields smuggled past the closed key set.
2. **Consume the same token schema** — `DesignTokens` through `validateTokens`
   (`src/modules/presentation/tokens.ts`), including its contrast gates. Converted
   values that cannot pass are reported, never forced.
3. **Render through the single Puck registry and the native lifecycle** — the
   `puckVisualEditor` adapter and palette derivation
   (`src/modules/presentation/puck-adapter.ts`), `renderPresentation`
   (`src/modules/presentation/document.tsx`), and theme state changes only through
   `changeTheme`/preflight (`src/modules/presentation/lifecycle.ts`) and the site
   preflight (`src/modules/presentation/compatibility.ts`).
4. **No second theme engine, registry, or lifecycle** — no duplicate theme store, no
   converter-private activation path, no second content store. Converted themes
   become installable packages under the same discovery/digest rules
   (`discoverThemes`) or they do not activate.
5. **Stage converted output, accounted per region** — conversion lands as draft
   `page-layouts` records via the staging seam
   (`stageWordpressThemeConversion`), with every source region carrying exactly one
   report outcome and `unaccounted = 0`; rollback removes staged records and verifies
   prior theme state. This includes closing the two open obligations recorded in
   CONTRACT-FREEZE.md §12 on the MIG side of the seam: **G2** (wire the converter
   into an operator flow — it has zero production callers at the freeze base) and
   the converter-intake half of **G3** (converted-theme token activation; SITE owns
   the native activation-wiring half).
6. **CAT-G09 is a JOINT INTEGRATION CHECK, not a SITE release gate** (re-scoped per
   the SITE-01 reconciliation §3.4/§4). "Jailbreak consumes the same contract in the
   same UI" is executed later, jointly, when MIG delivery exists to check. No SITE
   packet, gate, or release waits on it, and its non-execution at any given time is
   not a SITE failure.

## Signature block

| Party                  | Role                                               | Status                                                |
| ---------------------- | -------------------------------------------------- | ----------------------------------------------------- |
| SITE (Harbor)          | Contract owner for the native presentation surface | **SIGNED** — freeze complete at `c6a90d3`, 2026-12-09 |
| MIG / Jailbreak (dots) | Converter consumer of the frozen contract          | **PENDING COUNTERPARTY**                              |

A counterparty signature is recorded by adding the signing party's name/agent, the
date, and the base SHA they signed against **to this table** — not by editing the
freeze text. If the contract has changed since `c6a90d3`, the signature must name the
recorded contract revision (per the freeze statement in CONTRACT-FREEZE.md) it
accepts.
