# EXTENSION-PRO release assets — format-gate repair (2026-12-30)

The three release-asset commits (`7ebd699b`, `6dc74333`, `baa362f1`)
each failed CI at step 8, "Run canonical clean-clone release
verification", in ~2m 50s — an early-stage failure, distinct from the
integration-stage failure on `36be021f` underneath them.

Diagnosis (stages run in order at `baa362f1`; the asset commits
changed only files under `handoff/`, verified by diff against
`36be021f`): fresh migration acceptance PASS, fixture seed PASS,
upgrade migration acceptance PASS, then the format stage
(`prettier --check .`) FAILS on `assets/ASSETS.md` — its sha256
table is not prettier-formatted (unpadded table cells). `ASSETS.md`
arrived unformatted in the first asset commit (`7ebd699b`) and is
byte-identical at `baa362f1`, which is why all three runs failed
identically. The `.b64` payloads are not the cause: prettier infers
no parser for `.b64` and directory-mode checks skip them.

Repair: `assets/ASSETS.md` reformatted with the repo's prettier
(`prettier --write`). Whitespace only — the filename set and every
sha256 in the manifest are byte-identical before and after (verified
by comparing the extracted digest set and the whitespace-stripped
text). No `.b64` file is touched, and `handoff/` was not added to
`.prettierignore`: the manifest is a living document, not an
immutable receipt, so it stays inside the format gate like the rest
of the tree.

Verification on the repair branch after this commit: the full
early-stage chain (fresh migrations → fixture seed → upgrade
migrations → format) passes, with the format stage now covering the
assets directory.
