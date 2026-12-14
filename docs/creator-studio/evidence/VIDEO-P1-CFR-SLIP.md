# Video Studio P1: shift a clip's source without moving it

In the opt-in timeline preview, choose earlier or later source frames, enter a
positive whole-frame count, and use **Check, shift and save video**. This changes
which source frames are selected. The placed start and duration do not change,
and the rest of the timeline is untouched. The source frame labels are zero-based
and inclusive. Save any unrelated draft first.

The authenticated `clip.slip` handler rechecks the saved source and writes an
atomic revision with timing evidence and an inverse. The browser sends only the
clip, sequence, delta and revision, not evidence. Supported source: private,
plain, silent, same-rate H.264 MP4 at normal speed. Source bounds, locks and
coordinated edits remain server-enforced.

The Chromium journey uses a real 24-frame fixture, rejects a shift before the
first source frame without creating a revision, then shifts source frames 0–6
to 3–9 while the clip stays at timeline frame 105 for seven frames. It checks
the rest of the timeline, exact inverse, undo, redo and reload. An unrelated
draft disables the action and remains intact. Still export and legacy recipe
copy run in the same journey. This does not enable moving-footage playback or
export.
