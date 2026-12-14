# Video Studio P1: ordinary fixed-rate clip trim

On an owned v2 project, the saved `clip.trim` operation accepts a whole-frame
delta, an explicit head or tail, and `mode: "trim"`. The head moves the
timeline start and source in together, keeping the end fixed; the tail
changes source out and duration without moving the start. The server verifies
the original private MP4 and its decoded fixed-rate timing before editing.
The saved history retains the timing receipt and exact inverse with the
checkpoint; undo and redo go through the normal revision checks.

This backend path is restricted to plain, silent, same-rate picture at 1×.
It refuses linked or nested edits, ripple, transitions, clip animation,
overlaps, cuts that consume the clip, and changes that require marker
movement. Existing legacy edit and render paths are unchanged. This does
not add trim controls to the preview editor or support rendering moving
footage.

Focused unit tests cover both edges and reverse replay. The PostgreSQL and
bundled FFmpeg integration sends the trim through the authenticated POST
handler and checks the saved source window, exact inverse, undo, redo,
stale revision, invalid source handles, forged evidence, and expired rights.

## Preview control

The opt-in timeline offers **Trim from** and **Frames to remove** on a saved moving clip.
This control shortens one end, does not ripple later clips, and does not support extension.
The signed frame delta maps to the existing server-verified operation; no caller-supplied timing
evidence is sent. The action checks and saves immediately, and is disabled while there are
unrelated unsaved edits. Undo and redo are available from saved history.

The local Chromium journey removes three frames from the start of the right split, holding its
end, then removes two from the end of the left split, holding its start. It asserts both timeline
and source windows, the saved receipt and inverse, the dirty-draft guard, and undo/redo/reopen. The
same journey checks still export and the separate legacy recipe copy. This does not enable
moving-footage playback or export.
