"""Opt-in APP-02A Android SDK boundary qualification (synthetic fixtures only).

Never run as root or against production credentials or a customer build.
This tool does not configure or enable the CMS build runner.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import selectors
import shutil
import signal
import socket
import subprocess
import tempfile
import time

REPO = Path(__file__).resolve().parents[3]
FIXTURE = "tests/fixtures/app-pro-v1"
MAX_OUTPUT = 16 * 1024 * 1024
SOURCES = (
    "android-offline-build.ts", "android-template.ts", "android-reader-template.ts",
    "android-staff-template.ts", "android-reader-range-template.ts",
    "android-reader-session-template.ts", "android-artifact-verifier.ts",
    "contracts.ts", "settings.ts", "run-build-process.ts",
)
FILES = (
    "javaHome", "sdkRoot", "gradleHome", "wrapperJar", "gradleDistributionZip",
    "dependencyVerificationFile", "dependencyLockFile", "debugKeystore",
)
DIGESTS = (
    "dependencyVerificationSha256", "dependencyLockSha256", "debugCertificateSha256",
)

# The sandbox must have its OWN working loopback for Gradle's private daemon.
# It must not be able to reach the controller's loopback listener.
PREFLIGHT = r"""
import json,os,socket,sys
assert os.getuid() != 0 and os.readlink('/proc/self/ns/net') != sys.argv[1]
assert 'CapEff:\t0000000000000000' in open('/proc/self/status').read()
assert {line.split(':',1)[0].strip() for line in open('/proc/net/dev').read().splitlines()[2:]} <= {'lo'}
with socket.socket() as own:
    own.bind(('127.0.0.1',0))
    own.listen(1)
    with socket.create_connection(own.getsockname(), timeout=2):
        connection,_=own.accept()
        connection.close()
with socket.socket() as outside:
    outside.settimeout(1)
    try:
        outside.connect(('127.0.0.1',int(sys.argv[2])))
    except OSError:
        pass
    else:
        raise AssertionError('Controller loopback reached')
print(json.dumps({'localLoopback':'PASS','controllerLoopback':'DENIED',
                  'networkNamespace':'separate','uid':os.getuid()}))
"""

# Fixed child command, not an input-provided script. All temporary data remains
# inside the bounded sandbox; stdout contains only four published fixture outputs.
BUILD = r"""
set -eu
mkdir /work/gradle
cp -a /seed-caches /work/gradle/caches
cp -a /seed-wrapper /work/gradle/wrapper
chmod -R u+rwX /work/gradle
/tools/node --import /app/node_modules/tsx/dist/loader.mjs \
  /app/tests/fixtures/app-pro-v1/native-android-binary.proof.mts \
  --isolated /config/toolchain.json /work/proof >&2
/usr/bin/python3 -I /config/extract.py
"""

EXTRACT = r"""
import base64,json,pathlib
root=pathlib.Path('/work/proof')
results=[]
for audience in ('reader','staff'):
    for fmt in ('apk','aab'):
        name=audience+'-'+fmt
        receipt=json.loads((root/(name+'-receipt.json')).read_text())
        folder='apk' if fmt=='apk' else 'bundle'
        artifact=root/name/'app'/'build'/'outputs'/folder/'debug'/('app-debug.'+fmt)
        assert artifact.is_file() and not artifact.is_symlink()
        assert 0 < artifact.stat().st_size <= 2*1024*1024
        results.append({'name':name+'.'+fmt,'receipt':receipt,
                        'content':base64.b64encode(artifact.read_bytes()).decode('ascii')})
print(json.dumps(results))
"""

def sandbox():
    if os.getuid() == 0 or not __debug__:
        raise ValueError("Run as non-root with assertions enabled")
    cmd = [
        "/usr/bin/bwrap", "--unshare-user", "--unshare-net", "--unshare-pid",
        "--unshare-ipc", "--unshare-uts", "--hostname", "renegade-fixture",
        "--disable-userns", "--cap-drop", "ALL",
        "--die-with-parent", "--new-session", "--clearenv",
        "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "HOME", "/work",
        "--setenv", "LANG", "C.UTF-8",
        "--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib",
        "--ro-bind-try", "/lib64", "/lib64", "--symlink", "usr/bin", "/bin",
        "--proc", "/proc", "--dev", "/dev",
    ]
    return cmd

def run_bounded(cmd, seconds):
    """Kill the wrapper on timeout/output overflow; its PID namespace reaps descendants."""
    with subprocess.Popen(
        cmd, env={"PATH": "/usr/bin:/bin"}, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, start_new_session=True,
    ) as process:
        buffers = {"out": bytearray(), "err": bytearray()}
        deadline = time.monotonic() + seconds
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout, selectors.EVENT_READ, "out")
            selector.register(process.stderr, selectors.EVENT_READ, "err")
            try:
                while selector.get_map():
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise TimeoutError("Isolated fixture timed out")
                    for key, _ in selector.select(min(remaining, 1)):
                        block = os.read(key.fd, 65536)
                        if not block:
                            selector.unregister(key.fileobj)
                            continue
                        buf = buffers[key.data]
                        buf.extend(block)
                        if len(buf) > (MAX_OUTPUT if key.data == "out" else 256 * 1024):
                            raise ValueError("Isolated fixture output exceeded bound")
                if process.wait(timeout=max(1, deadline - time.monotonic())) != 0:
                    # Tool stderr may expose private paths; report a bounded generic failure.
                    raise RuntimeError("Namespace or fixture command failed; no artifact accepted")
                return bytes(buffers["out"])
            finally:
                if process.poll() is None:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait(timeout=5)

def preflight():
    with socket.socket() as controller:
        controller.bind(("127.0.0.1", 0))
        controller.listen(1)
        # Never fall back to a non-isolated process on a failed namespace setup.
        cmd = sandbox() + [
            "--size", "8388608", "--tmpfs", "/work", "--remount-ro", "/",
            "--chdir", "/work", "/usr/bin/python3", "-I", "-c", PREFLIGHT,
            os.readlink("/proc/self/ns/net"), str(controller.getsockname()[1]),
        ]
        return json.loads(run_bounded(cmd, 15))

def checked_path(value, directory=False):
    path = Path(value)
    if (not path.is_absolute() or path.resolve(strict=True) != path
            or path.is_symlink() or (not path.is_dir() if directory else not path.is_file())):
        raise ValueError("Toolchain paths must be existing, canonical local paths")
    return path

def validate_toolchain(path):
    path = checked_path(path)
    if path.stat().st_size > 65536:
        raise ValueError("Toolchain configuration too large")
    raw = json.loads(path.read_text())
    if set(raw) != set(FILES) | set(DIGESTS):
        raise ValueError("Unexpected toolchain configuration fields")
    paths = {key: checked_path(raw[key], key in FILES[:3]) for key in FILES}
    for k in DIGESTS:
        if not isinstance(raw[k], str) or len(raw[k]) != 64 or any(c not in "0123456789abcdef" for c in raw[k]):
            raise ValueError("Invalid pinned digest")
    return paths, {key: raw[key] for key in DIGESTS}

def build(toolchain, output):
    # All inputs copied or mounted from fixed trusted source paths. No checkout
    # .git, .env, operator home, CMS secrets, Docker socket, or host database.
    paths, digests = validate_toolchain(toolchain)
    output = Path(output)
    parent = checked_path(output.parent, directory=True)
    if not output.is_absolute() or output != parent / output.name or output.exists():
        raise ValueError("New absolute output directory required")
    node = Path(shutil.which("node") or "").resolve(strict=True)
    if not node.is_file():
        raise ValueError("Pinned local Node binary required")
    modules = (REPO / "node_modules").resolve(strict=True)
    if not modules.is_dir():
        raise ValueError("Repository's reviewed dependencies required")
    cache = checked_path(paths["gradleHome"] / "caches", directory=True)
    wrapper = checked_path(paths["gradleHome"] / "wrapper", directory=True)
    with tempfile.TemporaryDirectory(prefix="renegade-isolated-fixture-") as temporary:
        root = Path(temporary)
        src = root / "app/src/modules/app-builder"
        fixtures = root / ("app/" + FIXTURE)
        src.mkdir(parents=True)
        fixtures.mkdir(parents=True)
        (root / "app/node_modules").mkdir()
        (root / "app/package.json").write_text('{"type":"module"}')
        for file in SOURCES:
            shutil.copyfile(REPO / "src/modules/app-builder" / file, src / file)
        for file in ("native-android-binary.proof.mts", "reader-a.json", "staff-b.json"):
            shutil.copyfile(REPO / FIXTURE / file, fixtures / file)
        cfg = root / "config"
        cfg.mkdir()
        (cfg / "extract.py").write_text(EXTRACT)
        etc = root / "etc"
        etc.mkdir()
        (etc / "passwd").write_text(f"fixture:x:{os.getuid()}:{os.getgid()}:Fixture:/work:/bin/sh\n")
        (etc / "group").write_text(f"fixture:x:{os.getgid()}:\n")
        (etc / "hosts").write_text("127.0.0.1 localhost renegade-fixture\n")
        (etc / "nsswitch.conf").write_text("passwd: files\ngroup: files\nhosts: files\n")
        virtual = {
            "javaHome": "/jdk", "sdkRoot": "/sdk", "gradleHome": "/work/gradle",
            "wrapperJar": "/pins/wrapper.jar", "gradleDistributionZip": "/pins/distribution.zip",
            "dependencyVerificationFile": "/pins/verification.xml",
            "dependencyLockFile": "/pins/lockfile", "debugKeystore": "/pins/fixture.keystore",
        }
        (cfg / "toolchain.json").write_text(json.dumps(virtual | digests))
        cmd = sandbox()
        for host, guest in [
            (root / "app", "/app"), (modules, "/app/node_modules"),
            (cfg, "/config"), (etc, "/etc"), (node, "/tools/node"), (cache, "/seed-caches"),
            (wrapper, "/seed-wrapper"),
        ] + [(paths[key], virtual[key]) for key in FILES if key != "gradleHome"]:
            cmd += ["--ro-bind", str(host), guest]
        cmd += [
            "--size", str(3 * 1024**3), "--tmpfs", "/work",
            "--size", str(256 * 1024**2), "--tmpfs", "/tmp",
            "--remount-ro", "/", "--chdir", "/app",
            "/bin/sh", "-c", BUILD,
        ]
        results = json.loads(run_bounded(cmd, 15 * 60))
    accepted = validate_outputs(results, digests["debugCertificateSha256"])
    output.mkdir(mode=0o700)
    try:
        for name, (data, receipt) in accepted.items():
            for file, content in [(name, data), (name + ".json", json.dumps(receipt).encode())]:
                fd = os.open(output / file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "wb") as stream:
                    stream.write(content)
    except Exception:
        shutil.rmtree(output)
        raise
    print(json.dumps({"outputs": sorted(accepted), "fixtureOnly": True}))

def validate_outputs(results, signer):
    # Verify the four bounded exact receipt digests before promoting anything
    # outside the namespace. The existing SDK verifier checks APK/AAB internals.
    names = {f"{a}-{f}.{f}" for a in ("reader", "staff") for f in ("apk", "aab")}
    if not isinstance(results, list) or len(results) != 4:
        raise ValueError("Exactly four fixture outputs required")
    accepted = {}
    for item in results:
        name = item["name"]
        if name not in names or name in accepted:
            raise ValueError("Unexpected fixture output")
        encoded = item["content"]
        if not isinstance(encoded, str) or len(encoded) > 3 * 1024**2:
            raise ValueError("Fixture output encoding too large")
        data = base64.b64decode(encoded, validate=True)
        receipt = item["receipt"]
        fmt = name.rsplit(".", 1)[-1]
        if receipt["output"] != fmt or receipt["artifact"] != "app-debug." + fmt:
            raise ValueError("Fixture output format mismatch")
        for key in ("specDigest", "sourceDigest"):
            digest = receipt[key]
            if not isinstance(digest, str) or len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
                raise ValueError("Invalid fixture source digest")
        if (not 0 < len(data) <= 2 * 1024**2 or receipt["bytes"] != len(data)
                or receipt["sha256"] != hashlib.sha256(data).hexdigest()
                or receipt["signerSha256"] != signer):
            raise ValueError("Fixture output/receipt mismatch")
        # Copy only the fixed public receipt fields; never export arbitrary child metadata.
        public = {key: receipt[key] for key in (
            "artifact", "output", "bytes", "sha256", "signerSha256", "specDigest", "sourceDigest"
        )}
        accepted[name] = (data, public)
    if set(accepted) != names:
        raise ValueError("Missing fixture output")
    return accepted

def self_test():
    import copy
    signer = "a" * 64
    records = []
    for audience in ("reader", "staff"):
        for fmt in ("apk", "aab"):
            name = f"{audience}-{fmt}.{fmt}"
            data = name.encode()
            records.append({
                "name": name, "content": base64.b64encode(data).decode("ascii"),
                "receipt": {"artifact": "app-debug." + fmt, "output": fmt,
                            "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(),
                            "signerSha256": signer, "specDigest": "b" * 64,
                            "sourceDigest": "c" * 64, "unreviewed": "not exported"},
            })
    assert len(validate_outputs(records, signer)) == 4
    assert all("unreviewed" not in r for _, r in validate_outputs(records, signer).values())
    negatives = []
    for field, value in (("sha256", "d"*64), ("bytes", 1), ("signerSha256", "e"*64),
                         ("output", "ipa"), ("sourceDigest", "bad")):
        changed = copy.deepcopy(records)
        changed[0]["receipt"][field] = value
        negatives.append(changed)
    duplicate = copy.deepcopy(records)
    duplicate[1] = duplicate[0]
    negatives.extend([duplicate, records[:-1]])
    for changed in negatives:
        try:
            validate_outputs(changed, signer)
        except ValueError:
            pass
        else:
            raise AssertionError("Invalid result accepted")
    assert run_bounded(["/usr/bin/python3", "-I", "-c", "print('fixture')"], 3) == b"fixture\n"
    for code, seconds in (("import time;time.sleep(30)", 0.1),
                          ("import sys;sys.exit(4)", 3),
                          ("import sys;sys.stderr.write('x'*300000)", 3)):
        try:
            run_bounded(["/usr/bin/python3", "-I", "-c", code], seconds)
        except (RuntimeError, ValueError, TimeoutError):
            pass
        else:
            raise AssertionError("Invalid process result accepted")
    print(json.dumps({"localHarnessSelfTest":"PASS","outputNegativeCases":len(negatives),
                      "processNegativeCases":3,"sdkQualified":False}))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preflight-only", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--toolchain")
    parser.add_argument("--output")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return
    if not args.preflight_only and not (args.toolchain and args.output):
        parser.error("Specify --preflight-only or both --toolchain and --output")
    try:
        print(json.dumps(preflight()), flush=True)
        if not args.preflight_only:
            build(args.toolchain, args.output)
    except (OSError, RuntimeError, ValueError, TimeoutError, TypeError, KeyError) as error:
        # Do not print arbitrary tool output or credentials.
        parser.exit(1, "HOLD: " + type(error).__name__ + " — isolated fixture was not accepted.\n")

if __name__ == "__main__":
    main()
