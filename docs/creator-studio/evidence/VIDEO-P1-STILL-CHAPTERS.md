# Video Studio P1: chapters in converted still-image recipes

**Proven scope:** the optional v1-to-v2 copy for supported short still-image
recipes preserves chapter titles and the milliseconds written by the v1 MP4
export. A chapter becomes a sequence marker at a 30 fps frame boundary. The
first chapter must start at zero, and every title and millisecond must survive
the mapping unchanged. A chapter that would be shifted, dropped, or unsupported
blocks conversion and names the affected version; the legacy project remains
available and unchanged.

Plain still recipes retain their original converter identity. Chapter-bearing
copies preserve the saved cursor, version order and pinned source assets;
repeating the same conversion opens the existing copy. The limited native
still export verifies encoded picture frames and chapter title/start/end
metadata before making the file available. This is not a general renderer
or support for captions, voiceover, effects, or moving-source conversion.

The real PostgreSQL/FFmpeg comparison exports the unchanged legacy source
and the new copy, verifies nine picture frames and two chapters with the same
titles and time ranges, and checks redo/undo across a version with an alternate
chapter. A 150 ms chapter that would become 167 ms at 30 fps is rejected.
