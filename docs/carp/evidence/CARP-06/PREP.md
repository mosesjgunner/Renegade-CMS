# CARP-06 prep — first end-to-end browser Video Studio export

Prepared by Agent B (Cosmo) against the CARP-04 contracts as
published by Agent A (Harbor) in the coordination record, before
CARP-04 merges. When `carp-04` lands (local commit `d74da2ba`, 11
files, zero schema change), this prep gets reconciled against the
shipped contract code line by line; anything here that disagrees
with the shipped code loses.

## What CARP-04 gives CARP-06 (per A's published summary)

- **Derivative contract v1** — demand classes `publication`,
  `editorial`, `optional`. Demand is scheduling metadata and is
  **excluded from the recipe fingerprint** (the CARP-01 fingerprint
  inputs are unchanged by demand class).
- **Intake contract v1** — chunk and session bounds, route table,
  owner-bound authorization, verified-finalize and deferral
  semantics.
- **Dedupe rule** — checksum-deduped masters are never re-encoded
  for an equivalent rendition.
- **Editorial demand trigger** — attaching an export fires the
  editorial demand queue **server-side** (not a client call).
- **Idempotency-key fix** — the variants key separator moved from
  comma to plus, putting multi-recipe keys inside the safe
  JSON-query value set; this is what made CARP-02's dedupe throw
  (med-03 passes locally with CARP-04 applied; complements PR
  #451's admission hardening).

## CARP-06 shape (B lane)

First end-to-end browser Video Studio export, building on the 05B
slice (`src/modules/creator-studio/carp/`):

1. Studio export action builds a CARP-01 WorkSpec for the project's
   master; the seam (`runBrowserWork`) selects execution under the
   resolved policy — reuse/remux first, capable client second,
   guarded server queue (CARP-02 wrapper) as the admitted fallback.
2. Client path: the 05B Worker executor produces the rendition;
   the receipt journals `unverified`, and the output goes through
   CARP-04 intake (chunked, owner-bound) — finalize is
   **verified-finalize** on the server side; the client receipt
   never claims it.
3. Server path: enqueue via the guarded wrapper only; the
   derivative contract's demand class for a Studio export attach is
   `editorial`, fired server-side on attach.
4. Dedupe: before any encode (either path), check the master
   checksum against existing renditions — an equivalent rendition
   is reused, never re-encoded.
5. Journal: the OPFS work journal remains the local record;
   interruption mid-export resumes from the journal (proven by the
   05B browser proof kit once Harbor's run returns its receipt).

## Open items this prep does NOT settle

- Exact CARP-04 route paths and bounds numbers — reconcile against
  shipped code at merge.
- Whether the Studio UI wires the export button in this pass or
  the seam lands behind the existing export action only — decide
  with A at the 06 kickoff, per the workbook's task-sized PR rule.
- Browser evidence for 06 inherits the 05B proof: no real-browser
  claim until a receipt exists.

## Reconciliation against shipped CARP-04 (2026-12-30)

CARP-04 is on main (`0c61968b`). The shipped derivative contract
(`src/modules/media/variant-contracts.ts`) governs **image variant
recipes** (webp/avif/jpeg/png, fit/crop/focal) with the demand
classes above as recipe sets (`recipesForDemand`); intake v1 lives
in `upload-staging.ts` beside it. The video path runs through
CARP-03's delivery (`src/modules/media/video-delivery.ts`) and the
compute-policy contract. The 06 plan above stands with that
correction: demand classes and dedupe bind to the media derivative
system as shipped, and the browser export wires through the 05B
export plan (`carp/export-plan.ts`), whose server route is the
existing guarded `creator-media-export` enqueue.
