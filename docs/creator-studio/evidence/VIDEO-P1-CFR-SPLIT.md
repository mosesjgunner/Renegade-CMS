# Native moving-clip split

A saved plain 1× picture clip can split inside its placed range if its owned private MP4 passes
the restricted probe for silent constant-frame-rate footage at the sequence rate. The server
derives frame count and rate from the pinned original bytes. The caller supplies the clip,
sequence, whole split frame, and saved revision, not the timing evidence or right clip ID.

- The left piece keeps the old ID. The right piece begins on the requested frame; both pieces
  use adjacent source windows. Sequence length, clip start and clip end are unchanged.
- The saved operation carries the verified pin digest and frame count, and the inverse joins only
  contiguous pieces on the same track with the same source. PostgreSQL writes the checkpoint and
  inverse together. Undo and redo preserve the two save states.
- The moving split button checks and saves immediately, so it is unavailable while another edit
  is unsaved. Still split remains a staged edit. Neither path publishes any footage.

The local PostgreSQL fixture cuts timeline frames [10,18) at 13 and source frames [2,10) at 5,
then applies the recorded inverse to recover the original timeline exactly. Boundary and fractional
frames, forged evidence, another owner, stale replay, and mean-30 variable-rate footage are
rejected. The Chromium journey cuts a real 24-frame MP4 at timeline frame 114, then saves, undoes,
redoes and reopens. It also runs still export and legacy-copy regressions.

This is not moving-footage playback, export, cross-track editing, transitions, retiming, or
VFR support. It does not complete P1.
