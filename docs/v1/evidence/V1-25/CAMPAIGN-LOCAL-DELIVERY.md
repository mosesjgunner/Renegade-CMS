# V1-25 local same-release delivery proof

`tests/integration/rc314-campaign-release.integration.test.ts` starts an isolated loopback
Bluesky fixture and refuses to run unless the audience adapter is the development mail capture.

The release publishes its article and exactly one social post while the draft newsletter is
blocked. A confirmed double-opt-in member and a pending member share the selected test list.
On retry after review, the release creates one newsletter delivery and queues one worker job
for the confirmed reader. The real job worker accepts that message into the local mail sink,
including the newsletter body and the one-click unsubscribe header. The stored delivery and
local receipt share a provider message ID. Replaying the job and the release does not create a
second receipt or social request. The pending member receives no campaign delivery.

The release saga's newsletter result is still a **queue** receipt; this integration verifies
delivery separately at the worker boundary. The two transports are local fixtures. Live social,
mail and carrier receipts remain **NOT VERIFIED**; this does not close V1-25.
