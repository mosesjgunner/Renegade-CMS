# SP-12D bounded local theme font admission

## Inspected

Base: `305e2018cf648d6ec3968aeff2d28e63b4552518` (Renegade 0.5.1).

- ADR-0006 and SITE-01 CAT-01 contract freeze §8: deployment-owned, inert theme assets; the on-disk declaration remains exactly `{ path, sha256 }`. No browser-supplied fonts, executable renderer, or arbitrary CSS registration.
- `src/modules/presentation/packages.ts` previously accepted any `.woff2` declaration with an arbitrary SHA and read the entire asset before comparing the hash. It did not establish font rights or validate its type or length. All three shipped theme packages have empty asset arrays. No package-font renderer consumes a newly supplied family.
- `discoverThemes` feeds the existing owner-authorized, site-scoped Theme Center API and `changeTheme` / `preflight` / `resolveConfiguration`; these use the same discovery result before activation and rollback. Public rendering remains deployment-owned.
- SP-12D's bundled receipt at `public/fonts/licenses/manifest.json` already pins four actual Latin WOFF2 files and the full OFL-1.1 notice for each family. It is the single authoritative allowlist for this slice.

## Implementation boundary

- Keep the existing asset declaration, theme state, token vocabulary and renderer registry. Accept only the exact reviewed bundled font digests, then verify actual WOFF2 magic, declared binary length, byte count, SHA and matching local OFL notice. Unknown fonts, altered bytes or absent/altered notices make a package incompatible. An asset copy does not register a new family. The theme can use the already-installed typography token without embedding a duplicate font file.
- Bound file reads at the open handle (font to exact known length, other package assets at 25 MiB, manifest 64 KiB, notice 16 KiB); reject final symlinks, non-regular files, growth/truncation and mismatched bytes. No new external service.
- Docker source/CLI imports and standalone web import use the same font receipt and notices. The installed web notice is a required counterpart for known font bytes, not a claim about an arbitrary uploaded license label.
- Missing/unknown rights fail closed in the existing package preflight. Active configuration and canonical content survive a failed activation. Existing unrelated packages and old token overrides are unchanged.

## Remaining / not verified

Arbitrary local font acquisition, independent theme-package redistribution with packaged notices, font-subset conversion and dynamic font-face installation need a reviewed extension of the frozen package contract. Do not treat these capabilities as implemented; there is no new arbitrary font upload or provider route. A standalone third-party package must include appropriate license notices when distributed independently. Hosted Docker image acceptance and production bundle checks are distinct from local tests.

No external provider keys, network acquisition requests, real customer data or money were used for this slice.

## Local evidence

- Fresh isolated PostgreSQL 17.6: 228/228 migrations applied; 7/7 integration checks across font admission and existing theme/presentation lifecycle. The actual new database journey drafts a reviewed package with a known local font, deletes its installation notice, refuses activation without changing state, restores the exact notice, activates, and rolls back to the prior configuration.
- 39/39 focused unit checks (five files), including unknown digests, wrong bytes, missing/modified notices, oversize sparse file, standalone notice fallback and existing package behavior.
- No new public-facing control was introduced in this validation-only slice. Prior SP-12D browser evidence covers bundled font load; lifecycle checks cover token persistence; no new browser or Docker image is claimed locally.
