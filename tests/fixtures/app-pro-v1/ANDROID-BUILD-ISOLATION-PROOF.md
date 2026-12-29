# APP-02A · Linux isolation prerequisite rehearsal

This is a local synthetic qualification fixture, not a production Android executor.
The existing app-build runner remains unavailable by default.

## Reproduce

On a disposable Linux host with unprivileged user/network namespaces, Python 3,
util-linux `unshare` and bubblewrap supporting `--disable-userns` and
`--size`, run as a normal non-root account:

```sh
/usr/bin/python3 tests/fixtures/app-pro-v1/native-android-namespace.proof.py
```

The fixture opens only a synthetic loopback listener; it does not contact a real
network service. It creates its own temporary input and sibling-site marker,
then starts an isolated non-root process with a different network/PID namespace,
read-only fixture input, cleared environment, no effective capabilities and
bounded temporary volumes. The process tries to mutate the frozen input, reach
the controller's listener, read another site's marker and exhaust its own
8 MiB work volume. Any unexpected success fails the fixture. Finally a child
starts a descendant in its own POSIX session; cancelling the controller must
close the inherited pipes within five seconds.

## Observed

Local fixture run on Linux, bubblewrap 0.12.0, as UID 1000:

- Different network and PID namespaces: PASS.
- Host loopback inaccessible and synthetic controller secret absent: PASS.
- Read-only frozen input; sibling-site marker inaccessible and unchanged: PASS.
- Non-root effective UID and empty effective capabilities: PASS.
- 8 MiB work volume reports ENOSPC without filling the host disk: PASS.
- Cancellation terminates the escaped-session descendant: PASS.

Failure to create the namespace, enforce the volume limit or run the probe is
a failing qualification, not permission to fall back to an unrestricted process.

## Scope and outstanding proof

This fixture does **not** build APKs/AABs, qualify a production container or set
`nativeRunnerSupported()` to true. It proves only the listed boundary behaviors
with synthetic input. The separate Android binary and fenced job proofs remain
required. A full execution qualification must run the pinned SDK and build
inside the same boundary, independently verify the promoted artifact, keep the
private signing material in a distinct signer, enforce total CPU/memory/PID and
aggregate storage quotas, and reproduce the mixed workload on the actual
deployment host. Physical Android install, deep links, accessibility, update
and authorized store/provider tests are separate acceptance gates.
