"""Local-only APP-02A namespace rehearsal; this is not a configured build runner."""
import errno
import json
import os
import pathlib
import signal
import select
import socket
import subprocess
import tempfile

if not __debug__:
    raise SystemExit("Do not disable fixture assertions.")
if os.getuid() == 0:
    raise SystemExit("Run the fixture as an unprivileged user.")
probe = r'''
import errno,json,os,pathlib,socket,sys
assert os.getuid() != 0
assert os.readlink("/proc/self/ns/net") != sys.argv[1]
assert os.readlink("/proc/self/ns/pid") != sys.argv[2]
assert "REN_FIXTURE_SECRET" not in os.environ
assert pathlib.Path("/input/marker").read_text() == "immutable fixture"
assert not pathlib.Path(sys.argv[3]).exists()
assert not pathlib.Path("/home").exists()
try:
    pathlib.Path("/input/marker").write_text("changed")
except OSError as e:
    assert e.errno in (errno.EROFS, errno.EACCES, errno.EPERM)
else:
    raise AssertionError("input is writable")
with socket.socket() as s:
    s.settimeout(1)
    try:
        s.connect(("127.0.0.1",int(sys.argv[4])))
    except OSError:
        pass
    else:
        raise AssertionError("host loopback reachable")
status = pathlib.Path("/proc/self/status").read_text()
assert "CapEff:\t0000000000000000" in status
# Try beyond tmpfs capacity, not host disk.
try:
    with open("/work/exhaust", "wb") as f:
        for _ in range(10):
            f.write(b'x' * 1024 * 1024)
except OSError as e:
    assert e.errno == errno.ENOSPC
else:
    raise AssertionError("bounded work volume did not fill")
print(json.dumps({"uid":os.getuid(),"network":"isolated","pid":"isolated","source":"read-only","sibling":"absent","environment":"cleared","capabilities":"empty","workVolume":"ENOSPC"}))
'''
with tempfile.TemporaryDirectory(prefix="renegade-namespace-proof-") as root:
    base = pathlib.Path(root)
    inputs = base / "input"
    inputs.mkdir()
    (inputs / "marker").write_text("immutable fixture")
    sibling = base / "other-site-private"
    sibling.write_text("synthetic sibling data")
    # Listener is local and in the controller namespace. No internet traffic.
    with socket.socket() as listener:
        listener.bind(("127.0.0.1",0))
        listener.listen(1)
        port = listener.getsockname()[1]
        cmd = [
            "/usr/bin/unshare","--user","--map-current-user","--net",
            "/usr/bin/bwrap","--unshare-user","--unshare-pid","--unshare-ipc",
            "--unshare-uts","--disable-userns","--cap-drop","ALL","--die-with-parent",
            "--new-session","--clearenv","--setenv","PATH","/usr/bin",
            "--ro-bind","/usr","/usr","--ro-bind","/lib","/lib",
            "--ro-bind","/lib64","/lib64","--proc","/proc","--dev","/dev",
            "--ro-bind",str(inputs),"/input","--size","8388608","--tmpfs","/work",
            "--size","8388608","--tmpfs","/tmp","--remount-ro","/","--chdir","/work",
            "/usr/bin/python3","-I","-c",probe,os.readlink("/proc/self/ns/net"),
            os.readlink("/proc/self/ns/pid"),str(sibling),str(port)
        ]
        p = subprocess.run(cmd,env={"PATH":"/usr/bin","REN_FIXTURE_SECRET":"synthetic controller secret"},capture_output=True,text=True,timeout=15)
        if p.returncode:
            raise SystemExit(p.stderr or "Isolation probe failed")
        print(p.stdout.strip())
        # Deliberately create a descendant in another POSIX session. The PID
        # namespace must terminate it too when the controller is cancelled.
        cancel_probe = """
import subprocess,sys,time
subprocess.Popen([sys.executable, "-I", "-u", "-c",
                  "import time; print('descendant-ready', flush=True); time.sleep(60)"],
                 start_new_session=True)
time.sleep(60)
"""
        cancel_cmd = cmd[:cmd.index("/usr/bin/python3")] + [
            "/usr/bin/python3", "-I", "-u", "-c", cancel_probe
        ]
        child = subprocess.Popen(cancel_cmd, env={"PATH":"/usr/bin"},
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 start_new_session=True)
        try:
            if not select.select([child.stdout], [], [], 5)[0]:
                raise AssertionError("Escaped-session descendant never started")
            assert child.stdout.readline().strip() == b"descendant-ready"
            os.killpg(child.pid, signal.SIGKILL)
            # EOF on the inherited pipes is an observation that the descendant,
            # not merely the shell wrapper, has stopped holding the descriptors.
            child.communicate(timeout=5)
            assert child.returncode != 0
            print(json.dumps({"cancel":"terminated","escapedDescendantPipe":"closed"}))
        finally:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=5)
    assert (inputs / "marker").read_text() == "immutable fixture"
    assert sibling.read_text() == "synthetic sibling data"
