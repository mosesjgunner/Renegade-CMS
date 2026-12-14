# P1 native private MP4 intake

The opt-in v2 editor can append a private video already owned by the member. The keyboard-accessible
**Check and add video** action saves immediately to the current revision; it is disabled while there
are unrelated unsaved edits. The server selects an unlocked picture track and appends at the active
sequence's end. It does not use caller-supplied timing, size, checksum, track or placement metadata.

The proof is deliberately bounded: private silent H.264 MP4, exactly one stream, at the sequence's
constant frame rate, at most 32 MiB / 30 seconds / 1,800 frames. The existing restricted FFprobe path
materializes the original owned bytes and checks their hash and decoded integer frame timestamps.
The save rechecks source ownership, privacy policy and full pin before committing the canonical
source rate, frame count, and clip range to an undoable checkpoint. No upload, publish or render
happens during intake.

- The PostgreSQL integration uses real private 24-frame footage and tests a variable-rate MP4 whose
  average is also 30 fps. It checks saved and reopened metadata, unchanged revision on rejection,
  forged metadata, repeat/stale edit, wrong site, and another member.
- The Chromium journey tests an append after frame 105, draft preservation, undo, redo, and reopen.
  It also checks that still-only export disappears when moving footage is present, after already
  exporting the original still timeline and before re-opening the legacy recipe copy.

This is a bounded source intake and placement checkpoint, not the full P1 edit-operation journal
or a proof of VFR persistence, mixed-audio import, moving-footage playback/render, or conversion
parity for other legacy projects.
