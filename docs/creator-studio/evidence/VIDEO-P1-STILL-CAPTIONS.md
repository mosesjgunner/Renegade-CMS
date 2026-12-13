# Video Studio P1: preserve captions in converted still projects

The optional still recipe copy keeps supported plain-text captions in a native
caption document, linked from a caption clip spanning the 30 fps picture
sequence. Both endpoints must retain the exact milliseconds written by the
legacy subtitle export. Unsupported cue syntax or time mapping rejects the
whole copy and identifies the version and cue; the original remains unchanged.

The recipe has no language field, so the mapping report records the English
default. The copied history retains all checked versions, pins, and the
selected cursor. The legacy project and its existing captioned MP4 export
remain available. Native export of a captioned copy is explicitly refused:
rendering those captions is not part of this production change.

The local PostgreSQL test converts an owned project, retries the copy, and
reopens it after redo/undo. FFmpeg extracts the actual UTF-8 text and times
from the original MP4 subtitle stream, and the test compares that output with
the restored native cues. It also verifies off-grid refusal, native export
refusal, and that the source was not changed.
