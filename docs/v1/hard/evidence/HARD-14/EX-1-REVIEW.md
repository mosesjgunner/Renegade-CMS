# HARD-14 / HC-142 — EX-1 (dompurify) review at the recorded trigger checkpoint

**Trigger state: NOT FIRED, but the picture changed.** The EX-1
trigger was "the next monaco-editor or Payload bump." Neither has
moved on this base: monaco-editor is still 0.57.0, Payload still
3.90.2. The review the trigger guards was performed anyway, and it
found new facts HARD-13 did not have:

## New advisory against the pinned version

- **GHSA-6688-9rhm-gjv2 / CVE-2026-109345** (published 2026-10-05):
  DOMPurify `IN_PLACE` mode returns a force-removed rawtext root
  whose text carries attacker markup; a pure HTML reparse executes
  it. Affected: dompurify ≤ 3.4.15 (OSV SEMVER range `introduced 0,
fixed 3.4.16`). The tree's copy is exactly 3.4.15, pinned exactly
  (`"dompurify": "3.4.15"`) by monaco-editor 0.57.0 — no lockfile
  refresh can move it.

## Reachability: still nil, re-verified against the shipped bundle

- The flaw requires the `IN_PLACE` sanitize option. Monaco's only
  sanitize path, `esm/vs/base/browser/domSanitize.js`, builds its
  configs from `ALLOWED_TAGS` / `ALLOWED_ATTR` and adds
  `RETURN_DOM_FRAGMENT` — `IN_PLACE` appears nowhere in the shipped
  bundle outside dompurify's own default (`IN_PLACE = cfg.IN_PLACE
|| false`).
- First-party code still never imports dompurify (grep over `src/`
  and `tests/`: 0 hits, re-run in this lane).

## The vendored-copy finding (why an override would be cosmetic)

Monaco's ESM build — the build the editor actually loads — vendors
its own dompurify source at
`esm/vs/base/browser/dompurify/dompurify.js`. The npm `dompurify`
package monaco depends on is not the editor's runtime copy. A
scoped npm override to 3.4.16 would change the audit/SBOM line
while leaving the shipped editor code byte-identical: compliance
theater, not a fix. HARD-14 does not land cosmetic security
changes.

## Disposition

- **EX-1 stays**, with this review attached. The exposure remains
  non-reachable through the only consumer, and the honest fix is
  the recorded trigger itself.
- **The fix now has a concrete target:** monaco-editor **0.58.0**
  (current latest) pins dompurify **3.4.17**, past the 3.4.16 fix.
  The monaco bump is an editor-surface change and belongs to its
  own pass; it is filed to HARD-15 as a named pre-release decision
  with this evidence, not forced into this lane.
- Expiry discipline unchanged: EX-1 lapses at the earlier of the
  monaco/Payload bump or 2027-03-11, and the final gate re-checks
  it against OSV at freeze time.
