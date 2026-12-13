# SITE-04 CE-05 — RESULT (SITE-side migration/portability legs)

**Packet:** CE-05 — migration and portability reality check.
**Base:** tranche-2 delivery commit `09ca9147`. **Branch:**
`v1-site-04-completion-sweep`. One parked local commit; no push, no PR.
**Verdict:** the SITE-side restore leg **runs and restores content and
layouts completely** onto a fresh instance through the canonical
portability CLI — and it surfaces two S2 findings (CE05-01, CE05-02,
both in the CE-08 ledger): the restored site loses its lead form and
all of its kit imagery. The converter legs remain PRE-05/dots
territory; the activation leg stays held with PX-12.

## What ran

`tests/integration/site04-ce05-portability-roundtrip.integration.test.ts`
on `site04sweep_release_acceptance` (source) +
`site04ce05fresh_release_acceptance` (fresh instance), 195/195
migrations each, via `node scripts/run-integration.mjs`: **4/4 PASS**
(~53 s). The round-trip uses only the operator CLI
(`src/scripts/portability.ts`) — the same tool an owner runs:

| Leg                           | Verdict               | Evidence                                                                                                                                                                                                                                                                                    |
| ----------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Export                        | PASS                  | F01 fixture (local-services install) exported through the CLI to an encrypted archive; the CLI's record count equals the in-process `exportPortableSite` manifest census exactly.                                                                                                           |
| Preflight                     | PASS                  | CLI preflight against an empty target reports `dryRun: true` and writes nothing (target content/layout counts stay 0).                                                                                                                                                                      |
| Restore onto a fresh instance | PASS with findings    | CLI `import --apply`: `validationErrors: []`; content and page-layouts restore at **exact census counts** on the new instance; the fixture's About page crosses over with its title intact. Media restores **0 of 4** (CE05-02) and the report's only failed rows are those 4 media assets. |
| CE05-01 finding leg           | PASS (finding pinned) | Census contains no `form-definitions` / `form-submissions` / `contacts`; the restored instance's form count for the site is 0.                                                                                                                                                              |

## Findings (full text in the CE-08 defect ledger)

- **CE05-01 (S2):** the portable format carries no forms, submissions
  or contacts. A restored site's primary CTA — its lead form — does
  not exist until re-created by hand, and nothing in the import
  report says so. Either the format grows form portability (with the
  personal-data policy decided explicitly) or the restore report
  must name the omission.
- **CE05-02 (S2):** starter-installed media assets carry no
  `checksum` on their records; export propagates
  `String(record.data.checksum)` (`"undefined"`); import
  byte-verification refuses every such asset. 4/4 kit assets refused
  in this run. The restored site loses all kit imagery while its
  layouts reference it.

## Observed behavior, not a defect

- **Same-instance re-import aborts by design.** This lane's first
  attempt targeted a site in the _same_ database: every record
  identity-collided with its own source (`already exists on the
target with different content`), the default `abort` policy stopped
  the run, created 0, overwrote nothing. That is the non-destructive
  policy (HARD-06 F6-6, owner ruling) working; the supported restore
  target is a fresh instance, which is what the passing leg uses.
- **A lived-in instance refuses a duplicate restore** on the format's
  instance-wide unique keys (member emails, slugs) — observed when
  this lane re-ran against its own previous restore before the test
  learned to provision a genuinely fresh instance. Consistent with
  the same policy.

## Not run / held

- **Converter legs** (WordPress source → staged draft → review):
  PRE-05's suites are the standing evidence; the converter is the
  dots' MIG lane (D6 seam). Not re-run here.
- **Activation-wiring leg:** held with **PX-12** (owner/counterparty
  decision). No converter or activation code was written in this
  packet.
- **Rollback leg:** for the restore shape proven here, rollback is
  discarding the target instance/site — the import is
  non-destructive and the source is untouched throughout (asserted
  implicitly: source census taken before and used after). A
  publish-then-rollback run on a migrated _live_ site belongs to the
  F06 gate run with MIG, not to this sweep.

---

## Fix addendum — 2026-12-12, lane `fix/ce05-portability`

Both findings above are **FIXED**; this suite's pins were flipped to
assert the corrected behavior (the suite now builds a genuine inquiry
on the source site first — the CE-07 pattern — so the census holds a
real submission and lead contact):

- **CE05-01:** `form-definitions`, `form-schemas`,
  `form-submissions` and `contacts` joined `PORTABLE_COLLECTIONS`.
  The owner ruled (Dec 12, 2026): **personal data travels by
  default; the owner can uncheck.** Implemented exactly: definitions
  and schemas always export/restore; submissions and contacts are
  included by default, excluded only by the export's explicit
  opt-out (`exportPortableSite({ includePersonalData: false })` /
  CLI `--exclude-personal-data`); the archive stays encrypted; and
  the export report, the archive manifest (`personalData` block)
  and the import report (per-collection `collectionCounts` plus the
  archive's personal-data statement) state exact counts either way —
  exported, restored, and excluded-by-choice. The suite proves both
  directions: the default archive restores the form, its schema,
  the submission (still linked to the restored form) and the
  contact at exact census; the unchecked archive carries the form
  and schema, no submission/contact, and states the excluded counts.
- **CE05-02:** the starter installer now records the media
  checksum from the actual bytes at install (`sha256:` digest, the
  media machinery's format); the exporter recomputes it from the
  bytes for assets installed before that; the import writes the
  verified digest onto the restored record. The round-trip now
  restores media at census with **zero failed rows**, and every
  restored asset carries its verified checksum.
