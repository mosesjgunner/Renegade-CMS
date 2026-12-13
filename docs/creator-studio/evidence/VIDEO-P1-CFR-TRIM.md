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
