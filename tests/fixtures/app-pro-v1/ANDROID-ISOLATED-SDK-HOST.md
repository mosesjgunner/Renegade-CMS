# APP-02A / APP-07A · Native Android SDK host qualification

This is an opt-in **fixture**, not an installed or approved production worker.
It uses the existing generated reader and staff projects, exact pinned Android
SDK, Gradle wrapper, dependency verification and lock, and a disposable
fixture key. Do not put real signing credentials in its toolchain file.

## Run on a disposable Linux build host

Use a non-root host account, pinned Node dependencies, the existing
[Android binary proof](ANDROID-BINARY-PROOF.md) toolchain prerequisites, Python
3 and bubblewrap with unprivileged user/network namespaces. Prepare the
verified SDK, JDK, wrapper and offline dependency cache before starting; the
Gradle home must contain both `caches` and `wrapper` from the verified
provisioning step.

```sh
/usr/bin/python3 tests/fixtures/app-pro-v1/native-android-isolated-build.proof.py --self-test
/usr/bin/python3 tests/fixtures/app-pro-v1/native-android-isolated-build.proof.py --preflight-only
/usr/bin/python3 tests/fixtures/app-pro-v1/native-android-isolated-build.proof.py \
  --toolchain /absolute/fixture-toolchain.json \
  --output /absolute/new-fixture-artifacts
```

The first command checks the controller's bounded output, timeout and
rejection paths with synthetic fixtures. The second requires a distinct
network namespace with working internal loopback (needed by Gradle's private
daemon), while denying access to the controller's listener. The full build
will not start if the preflight fails.

The final command runs the existing four-output SDK fixture inside that
boundary. Only the exact source subset, trusted Node dependencies, pinned
toolchain and fixture key are mounted read-only. The cache is copied into a
private 3 GiB scratch volume; temp space is capped separately at 256 MiB.
The controller has a 15-minute total deadline and bounded stdout/stderr.
No CMS environment or database connection is inherited. The four final
artifacts and selected digest-only receipts are recovered into a new
owner-only output directory; no key, Gradle logs or private build tree
is exported. Re-run the independent SDK verifier on the extracted
artifacts and record exact SHA-256 values before accepting the host.

## Observed on the local development computer

- Downloaded official JDK 17, Android platform 36 r2/build-tools 35 and Gradle
  8.13 archives matched the pinned hashes; the existing locked and strictly
  verified reader project compiled APK and AAB during cache provisioning.
- The separate [namespace prerequisite fixture](ANDROID-BUILD-ISOLATION-PROOF.md)
  passed non-root, inaccessible host loopback, read-only input, no sibling
  files, private bounded work volume and cancellation checks.
- This controller's self-test passed one valid four-file response, seven
  rejection cases and three process failure/limit cases.
- **Full SDK namespace qualification: HOLD.** The local nested sandbox
  refuses the netlink operation needed to bring up a private loopback. The
  host preflight exited nonzero; the isolated build did not run. The prior
  compiled APK/AAB evidence is independent of this host qualification.

The full test must run on an actual prospective Linux build host. Also
qualify CPU, memory and PID limits at the host/container boundary, concurrent
site isolation, independently verified artifact promotion, signing isolation,
and the device workflow. None of these prerequisites permits flipping the
production worker on merely because the fixture self-test passes.
