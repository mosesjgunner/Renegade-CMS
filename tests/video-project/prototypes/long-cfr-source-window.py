#!/usr/bin/env python3
"""Isolated CFR AVC byte-window proof. Requires Python 3, FFmpeg and FFprobe."""
import hashlib
import json
import os
import re
import statistics
import subprocess as sp
import sys
import tempfile
import threading
import time
from pathlib import Path

FPS = 30
FRAMES = 66 * FPS
GOP = 60
W, H = 96, 20
MAX_PACKET_BYTES = 4 * 1024 * 1024
MAX_WINDOW_BYTES = 8 * 1024 * 1024
MAX_WINDOWS = 2
PREFIX = b"\x00\x00\x00\x01"

def run(argv, data=None):
    started = time.perf_counter()
    child = sp.Popen(argv, stdin=sp.PIPE if data is not None else sp.DEVNULL,
                     stdout=sp.PIPE, stderr=sp.PIPE)
    done = threading.Event()
    rss = [0]
    def sample():
        while not done.is_set():
            try:
                status = Path(f"/proc/{child.pid}/status").read_text()
                match = re.search(r"^VmHWM:\s+(\d+)", status, flags=re.M)
                if match:
                    rss[0] = max(rss[0], int(match[1]))
            except FileNotFoundError:
                pass
            done.wait(.005)
    monitor = threading.Thread(target=sample)
    monitor.start()
    try:
        out, err = child.communicate(data, timeout=90)
    except sp.TimeoutExpired:
        child.kill()
        child.communicate(timeout=5)
        raise
    finally:
        done.set()
        monitor.join()
    if child.returncode:
        raise RuntimeError(f"{argv[:2]}: {err.decode(errors='replace')}")
    return out, dict(ms=round((time.perf_counter() - started)*1000, 1), sampledPeakKiB=rss[0])

def ff(*args):
    return ["ffmpeg", "-hide_banner", "-nostdin", "-v", "error", *args]

def decode(src):
    return ff("-threads", "2", *src, "-an", "-sn", "-vf", f"crop={W}:{H}:0:0,format=gray",
              "-fps_mode", "passthrough", "-filter_threads", "1", "-threads", "1",
              "-f", "rawvideo", "pipe:1")

def markers(data):
    stride = W * H
    assert len(data) % stride == 0
    return [sum(1 << b for b in range(12) if data[f * stride + 10 * W + b * 8 + 4] > 128)
            for f in range(len(data) // stride)]

def avcc(meta):
    dump = meta["extradata"]
    raw = bytes.fromhex("".join(line.partition(":")[2].strip().split("  ", 1)[0]
                                for line in dump.strip().splitlines()))
    assert raw[0] == 1
    size_len = (raw[4] & 3) + 1
    pos = 6
    sets = bytearray()
    for kind in range(2):
        count = raw[5] & 31 if not kind else raw[pos]
        if kind:
            pos += 1
        assert count
        for _ in range(count):
            size = int.from_bytes(raw[pos:pos+2], "big")
            pos += 2
            sets.extend(PREFIX + raw[pos:pos+size])
            pos += size
    return size_len, sets

def decode_window(fd, windows, start, count, nal_size, parameter_sets):
    units = list(range(start // GOP, (start + count - 1) // GOP + 1))
    assert len(units) <= MAX_WINDOWS
    packets = [packet for i in units for packet in windows[i]]
    expected_bytes = sum(p[2] for p in packets)
    assert expected_bytes <= MAX_WINDOW_BYTES
    video = bytearray(parameter_sets)
    for i, (frame, offset, size) in enumerate(packets):
        data = os.pread(fd, size, offset)
        assert len(data) == size
        nals, pos = [], 0
        while pos < size:
            length = int.from_bytes(data[pos:pos+nal_size], "big")
            pos += nal_size
            assert length and pos + length <= size
            nals.append(data[pos] & 31)
            video.extend(PREFIX + data[pos:pos+length])
            pos += length
        if i % GOP == 0:
            assert 5 in nals
    raw, cost = run(decode(["-f", "h264", "-i", "pipe:0"]), video)
    got = markers(raw)
    presentation = sorted(p[0] for p in packets)
    assert got == presentation
    selected = [marker for frame, marker in zip(presentation, got) if start <= frame < start + count]
    return selected, {**cost, "videoBytes": expected_bytes, "packets": len(packets)}, video

def sha(path):
    with path.open("rb") as reader:
        return hashlib.file_digest(reader, "sha256").hexdigest()

def probe_packets(source):
    return run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_packets",
                "-show_entries", "packet=pts,dts,pos,size,flags", "-of", "json", str(source)])

def frames_on_grid(pts, dts, *, num, den, last_dts):
    tick = pts * num * FPS
    if tick % den or (last_dts is not None and (dts - last_dts)*num*FPS != den):
        raise ValueError("source is not on the supported constant-rate clock")
    return tick // den

def reject_vfr(root):
    vfr = root / "negative-vfr.mp4"
    if not vfr.exists():
        run(ff("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=1", "-an",
               "-vf", "select='not(eq(mod(n,5),2))'", "-fps_mode", "vfr", "-c:v", "libx264",
               "-threads", "1", "-bf", "0", "-video_track_timescale", "30000", str(vfr)))
    index, _ = probe_packets(vfr)
    last_dts = None
    for packet in json.loads(index)["packets"]:
        pts, dts = int(packet["pts"]), int(packet["dts"])
        try:
            frames_on_grid(pts, dts, num=1, den=30000, last_dts=last_dts)
        except ValueError:
            return
        last_dts = dts
    raise AssertionError("VFR fixture was not refused")

def main(root):
    root.mkdir(parents=True, exist_ok=True)
    source = root / "66s-cfr-avc.mp4"
    if not source.exists():
        filters = ["drawbox=x=0:y=0:w=96:h=20:c=black:t=fill"]
        filters.extend(f"drawbox=x={b*8}:y=0:w=8:h=20:c=white:t=fill:enable='bitand(n,{1<<b})'"
                       for b in range(12))
        run(ff("-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=66", "-an",
               "-vf", ",".join(filters), "-filter_threads", "1", "-c:v", "libx264",
               "-preset", "veryfast", "-threads", "4", "-b:v", "4M", "-pix_fmt", "yuv420p",
               "-g", str(GOP), "-keyint_min", str(GOP), "-sc_threshold", "0", "-bf", "2",
               "-x264-params", "open-gop=0", "-movflags", "+faststart", str(source)))
    original = sha(source)
    source_bytes = source.stat().st_size
    meta, _ = run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_streams", "-show_data",
                   "-show_entries", "stream=codec_name,time_base,extradata,width,height", "-of", "json", str(source)])
    stream, = json.loads(meta)["streams"]
    assert stream["codec_name"] == "h264" and (stream["width"], stream["height"]) == (1280, 720)
    nal_size, parameter_sets = avcc(stream)
    num, den = map(int, stream["time_base"].split("/"))
    index, index_cost = probe_packets(source)
    windows, last_dts, last_offset, reordered = [], None, 0, 0
    for packet in json.loads(index)["packets"]:
        pts, dts, offset, size = (int(packet[k]) for k in ("pts", "dts", "pos", "size"))
        frame = frames_on_grid(pts, dts, num=num, den=den, last_dts=last_dts)
        assert 0 < size <= MAX_PACKET_BYTES and last_offset <= offset <= source_bytes - size
        last_dts, last_offset = dts, offset + size
        if "K" in packet["flags"]:
            assert frame == len(windows) * GOP
            windows.append([])
        if windows[-1] and frame < windows[-1][-1][0]:
            reordered += 1
        windows[-1].append((frame, offset, size))
    assert len(windows) == FRAMES // GOP and reordered > 0
    for i, window in enumerate(windows):
        assert sorted(p[0] for p in window) == list(range(i * GOP, (i+1)*GOP))
    full, oracle_cost = run(decode(["-i", str(source)]))
    oracle = markers(full)
    assert oracle == list(range(FRAMES))
    ranges = [(47, 30), (293, 9), (979, 38), (1019, 8), (1919, 25), (1951, 29)]
    results = []
    for start, count in ranges:
        with source.open("rb") as reader:
            actual, proof, payload = decode_window(reader.fileno(), windows, start, count, nal_size, parameter_sets)
        assert actual == oracle[start:start+count]
        results.append(dict(start=start, count=count, **proof))
    # Real process termination with no output commit, then reopen and retry the same span.
    with tempfile.TemporaryFile() as buffered:
        buffered.write(payload)
        buffered.seek(0)
        child = sp.Popen(decode(["-f", "h264", "-i", "pipe:0"]), stdin=buffered,
                         stdout=sp.PIPE, stderr=sp.PIPE)
        try:
            assert len(child.stdout.read(W * H)) == W * H
            child.terminate()
            child.communicate(timeout=5)
            assert child.returncode != 0
        finally:
            if child.poll() is None:
                child.kill()
                child.communicate(timeout=5)
    with source.open("rb") as reader:
        start, count = ranges[-1]
        restarted, _, _ = decode_window(reader.fileno(), windows, start, count, nal_size, parameter_sets)
    assert restarted == oracle[start:start+count] and sha(source) == original
    reject_vfr(root)
    print(json.dumps(dict(seconds=66,sourceBytes=source_bytes,frames=FRAMES,windows=len(windows),
                          presentationReorders=reordered, indexBytes=len(index),index=index_cost,
                          oracle=oracle_cost, matches=sum(r[1] for r in ranges), seeks=results,
                          medianDecodeMs=statistics.median(r["ms"] for r in results),
                          cancellationAndReopen=True, originalUnchanged=True, variableRateRejected=True), indent=2))

if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without Python optimization: assertions are the proof.")
    main(Path(sys.argv[1]))
