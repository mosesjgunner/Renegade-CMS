# Video Studio P1: split a saved still

The opt-in timeline can split a plain still at a whole frame inside the clip.
The left half keeps its ID. The right half starts at the split frame.
The two placed and source ranges remain contiguous; this does not change
sequence length or the pinned original. A single split saves only after the
operator selects **Save timeline**. The server assigns the right clip's
durable ID and saves the split, join inverse, and source pins atomically.
A mixed draft still saves the complete checkpoint.

The reducer refuses endpoint and fractional cuts, clips on locked tracks,
non-image sources, and compound edits such as linked clips and transitions.
Actual video splitting, animated clips, transitions, and a direct Join
button are out of this slice. Undo and redo are available through saved history.

The local Chromium journey in `tests/video-project/browser.mts` checks
keyboard staging on revision 6, the saved receipt, undo and redo, reopening
the second half, and downloading a real private 105-frame 30 fps MP4 from
revision 9. Source-time offsets in a still do not change the sampled image.
The legacy recipe editor and its original projects are unchanged.
