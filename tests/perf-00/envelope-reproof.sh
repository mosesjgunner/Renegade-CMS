#!/usr/bin/env bash
# PERF-00 — #88 memory-envelope re-proof harness.
#
# Re-runs the RC2-H-06 envelope method against the CURRENT candidate's
# production standalone artifact: the server runs inside a systemd scope
# with a hard cgroup memory cap (MemoryMax, MemorySwapMax=0) while the
# RC4-14 bench route matrix hammers it. Memory is accounted two ways:
#   1. cgroup v2 files (memory.current sampled every 200 ms, memory.peak
#      and memory.events/oom_kill read at the end) — available on a normal
#      systemd host (CI runner with systemd, the owner's lab box).
#   2. process-tree RSS sampling of the scope's MainPID (fallback) — gives
#      the honest peak-demand figure on rigs whose sandbox hides the
#      cgroup tree, where the cap itself cannot be verified to bite.
# The result JSON records which accounting source was used and whether
# cap enforcement was verified; an unverified cap is never reported as an
# enforced pass. PostgreSQL runs OUTSIDE the scope (as in H-06); its RSS
# is reported separately by the runbook, never folded into the app figure.
#
# Usage:
#   tests/perf-00/envelope-reproof.sh \
#     --profile lean|standard --cap 1G|2G \
#     --env <envfile> --bench-db-url <url> --out <result.json> [--port 3210] \
#     [--driver systemd|docker]
#
# Drivers: `systemd` (default) runs the artifact in a systemd scope as
# described above. `docker` (PERF-13, the runbook's CI variant) runs the
# same staged artifact under `docker run --memory=<cap>
# --memory-swap=<cap>` in the repo's runtime base image and reads the
# container's own cgroup memory.current/memory.peak/memory.events —
# equivalent accounting, different driver; the verdict JSON records
# which driver produced the numbers. A host whose container cgroup is
# not readable yields NOT_RUN, never an estimate.
#
#   tests/perf-00/envelope-reproof.sh --self-test [--out <result.json>]
#     Proves the harness mechanics that this rig supports (scope lifecycle
#     + RSS sampling; cgroup accounting when visible). Needs no build.
#
# Exit codes: 0 = leg completed and fits, 3 = NOT RUN (precondition
# missing, e.g. no standalone artifact), 1 = harness failure / does not fit.
set -u

PROFILE="" CAP="" ENVFILE="" BENCH_DB_URL="" OUT="" PORT=3210 SELFTEST=0 DRIVER=systemd
while [ $# -gt 0 ]; do
  case "$1" in
    --profile) PROFILE="$2"; shift 2 ;;
    --cap) CAP="$2"; shift 2 ;;
    --env) ENVFILE="$2"; shift 2 ;;
    --bench-db-url) BENCH_DB_URL="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --driver) DRIVER="$2"; shift 2 ;;
    --self-test) SELFTEST=1; shift ;;
    *) echo "unknown arg: $1" >&2; exit 1 ;;
  esac
done

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$REPO_ROOT"

listener_pid() {
  # pid listening on tcp port $1 (systemd does not populate MainPID for
  # scopes on every rig; the listener is unambiguous)
  ss -tlnp "sport = :$1" 2>/dev/null | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2
}

tree_rss_bytes() {
  # sum RSS (bytes) of a pid and all descendants; refuses bogus roots
  local root="$1" pids frontier next="" p rss total=0
  [ -n "$root" ] && [ "$root" -gt 1 ] 2>/dev/null || { echo 0; return; }
  pids="$root" frontier="$root"
  while [ -n "$frontier" ]; do
    next=""
    for p in $frontier; do
      next="$next $(pgrep -P "$p" 2>/dev/null)"
    done
    frontier="$(echo "$next" | tr ' ' '\n' | grep -v '^$' || true)"
    [ -n "$frontier" ] && pids="$pids $frontier"
  done
  for p in $pids; do
    rss="$(awk '/^VmRSS:/{print $2}' "/proc/$p/status" 2>/dev/null || echo 0)"
    total=$((total + rss * 1024))
  done
  echo "$total"
}

cgroup_dir_for() {
  # $1 = unit base name; prints the cgroup dir if readable, else nothing
  local cg
  cg="$(systemctl show -p ControlGroup --value "$1.scope" 2>/dev/null)"
  if [ -n "$cg" ] && [ -f "/sys/fs/cgroup${cg}/memory.current" ]; then
    echo "/sys/fs/cgroup${cg}"
  fi
}

if [ "$SELFTEST" = "1" ]; then
  OUT="${OUT:-/tmp/perf00-envelope-selftest.json}"
  if [ -n "$(listener_pid 3299)" ]; then
    python3 - "$OUT" <<'PY'
import json, sys
doc = {"harness": "tests/perf-00/envelope-reproof.sh --self-test", "status": "FAIL",
       "note": "port 3299 already occupied before start - refusing to cross-wire a measurement onto a foreign process; stop the stale scope/process first"}
with open(sys.argv[1], "w") as fh:
    json.dump(doc, fh, indent=2)
print(json.dumps(doc))
PY
    exit 1
  fi
  STUB="$(mktemp -d)"
  cat > "$STUB/stub.js" <<'JS'
const http = require('http')
const hog = []
http
  .createServer((req, res) => {
    if (req.url === '/hog') {
      for (let i = 0; i < 24; i++) hog.push(Buffer.alloc(8 * 1024 * 1024, 1))
      res.end('hogged ' + hog.length)
    } else {
      res.end('ok')
    }
  })
  .listen(3299, '127.0.0.1')
JS
  UNIT="perf00-selftest-$$"
  systemd-run --scope --unit="$UNIT" -p MemoryMax=128M -p MemorySwapMax=0 \
    -p MemoryAccounting=yes node "$STUB/stub.js" >/dev/null 2>&1 &
  sleep 1
  OK=0
  for _ in $(seq 1 50); do
    curl -s -o /dev/null --max-time 2 http://127.0.0.1:3299/ && { OK=1; break; }
    sleep 0.2
  done
  MAINPID="$(listener_pid 3299)"
  CG_DIR="$(cgroup_dir_for "$UNIT")"
  RSS_BEFORE="$(tree_rss_bytes "${MAINPID:-0}")"
  curl -s -o /dev/null --max-time 5 http://127.0.0.1:3299/hog || true
  sleep 0.5
  RSS_AFTER="$(tree_rss_bytes "${MAINPID:-0}")"
  CG_PEAK=0
  [ -n "$CG_DIR" ] && CG_PEAK="$(cat "$CG_DIR/memory.peak" 2>/dev/null || echo 0)"
  # teardown by pid: on degraded-systemd rigs `systemctl stop` alone has
  # been observed to leave scope processes alive; kill, verify, then stop.
  [ -n "${MAINPID:-}" ] && kill -TERM "$MAINPID" 2>/dev/null
  for _ in $(seq 1 25); do
    [ -z "$(listener_pid 3299)" ] && break
    sleep 0.2
  done
  [ -n "$(listener_pid 3299)" ] && [ -n "${MAINPID:-}" ] && kill -KILL "$MAINPID" 2>/dev/null
  systemctl stop "$UNIT.scope" 2>/dev/null || true
  rm -rf "$STUB"
  python3 - "$OUT" "$OK" "${MAINPID:-0}" "$RSS_BEFORE" "$RSS_AFTER" "$CG_PEAK" "$CG_DIR" <<'PY'
import json, sys
out, ok, mainpid, rss_before, rss_after, cg_peak, cg_dir = sys.argv[1:8]
rss_before, rss_after = int(rss_before), int(rss_after)
delta = rss_after - rss_before
mechanics = []
if ok == "1":
    mechanics.append("scope lifecycle (start/serve/stop) works")
if 100 * 1024 * 1024 < delta < 400 * 1024 * 1024:
    mechanics.append(f"process-tree RSS sampling works (one 192 MB hog moved RSS by {delta} bytes)")
if cg_dir:
    mechanics.append(f"cgroup accounting visible at {cg_dir} (memory.peak={cg_peak})")
else:
    mechanics.append("cgroup accounting NOT visible on this rig (sandbox exposes only its own leaf cgroup; systemd reports MemoryCurrent=[not set]) - cap enforcement must be verified on a normal systemd host")
passed = ok == "1" and 100 * 1024 * 1024 < delta < 400 * 1024 * 1024
doc = {
    "harness": "tests/perf-00/envelope-reproof.sh --self-test",
    "status": "PASS" if passed else "FAIL",
    "scopeMainPid": int(mainpid),
    "rssBeforeHogBytes": rss_before,
    "rssAfterHogBytes": rss_after,
    "hogRssDeltaBytes": delta,
    "cgroupPeakBytes": int(cg_peak),
    "mechanicsProven": mechanics,
    "note": "Mechanics proof only - NOT a product envelope measurement.",
}
with open(out, "w") as fh:
    json.dump(doc, fh, indent=2)
print(json.dumps(doc, indent=2))
PY
  [ "$OK" = "1" ] && [ "$((RSS_AFTER - RSS_BEFORE))" -gt 104857600 ] && [ "$((RSS_AFTER - RSS_BEFORE))" -lt 419430400 ] && exit 0 || exit 1
fi

# ---- real leg preconditions -------------------------------------------------
if [ -z "$PROFILE" ] || [ -z "$CAP" ] || [ -z "$ENVFILE" ] || [ -z "$BENCH_DB_URL" ] || [ -z "$OUT" ]; then
  echo "missing required args (see header)" >&2
  exit 1
fi

not_run() {
  python3 - "$OUT" "$1" <<'PY'
import json, sys
doc = {"harness": "tests/perf-00/envelope-reproof.sh", "status": "NOT_RUN", "fits": None, "note": sys.argv[2]}
with open(sys.argv[1], "w") as fh:
    json.dump(doc, fh, indent=2)
print(json.dumps(doc))
PY
  exit 3
}

[ -f ".next/standalone/server.js" ] || not_run "no production standalone artifact at .next/standalone/server.js - this rig cannot run the production build (documented OOM ceiling); run on a build-capable environment per ENVELOPE-REPROOF-RUNBOOK.md"
case "$DRIVER" in
  systemd) command -v systemd-run >/dev/null || not_run "systemd-run unavailable on this rig" ;;
  docker) command -v docker >/dev/null || not_run "docker unavailable on this rig (driver=docker)" ;;
  *) echo "driver must be systemd|docker" >&2; exit 1 ;;
esac

case "$PROFILE" in
  lean) MODULES_ENV="" ;;
  standard) MODULES_ENV="all" ;;
  *) echo "profile must be lean|standard" >&2; exit 1 ;;
esac

# ---- stage the standalone artifact ------------------------------------------
STAGE="$(mktemp -d)"
cp -r .next/standalone/. "$STAGE/"
mkdir -p "$STAGE/.next"
cp -r .next/static "$STAGE/.next/static" 2>/dev/null || true
cp -r public "$STAGE/public" 2>/dev/null || true

UNIT="perf00-envelope-${PROFILE}-$$"
CONTAINER=""
CG_DIR=""
WRAP_PID=""

server_alive() {
  if [ "$DRIVER" = "docker" ]; then
    [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null)" = "true" ]
  else
    kill -0 "$WRAP_PID" 2>/dev/null
  fi
}

stop_server() {
  if [ "$DRIVER" = "docker" ]; then
    docker logs "$CONTAINER" > "/tmp/${UNIT}.log" 2>&1 || true
    docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  else
    # teardown by pid first (degraded-systemd rigs can leave scope
    # processes alive after `systemctl stop`), then stop the scope
    local lpid
    lpid="$(listener_pid "$PORT")"
    [ -n "$lpid" ] && kill -TERM "$lpid" 2>/dev/null
    for _ in $(seq 1 50); do
      [ -z "$(listener_pid "$PORT")" ] && break
      sleep 0.2
    done
    lpid="$(listener_pid "$PORT")"
    [ -n "$lpid" ] && kill -KILL "$lpid" 2>/dev/null
    systemctl stop "$UNIT.scope" 2>/dev/null || true
  fi
}

if [ "$DRIVER" = "docker" ]; then
  CONTAINER="$UNIT"
  docker pull node:24-alpine >/dev/null 2>&1 || {
    rm -rf "$STAGE"
    not_run "cannot pull the node:24-alpine runtime image on this rig (driver=docker)"
  }
  docker run -d --name "$CONTAINER" \
    --memory="$CAP" --memory-swap="$CAP" \
    -p "${PORT}:3000" \
    --env-file "$ENVFILE" \
    --env PORT=3000 --env HOSTNAME=0.0.0.0 \
    ${MODULES_ENV:+--env RENEGADE_MODULES="$MODULES_ENV"} \
    -v "$STAGE:/app" -w /app \
    node:24-alpine node server.js >/dev/null 2>&1 || {
    docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
    rm -rf "$STAGE"
    not_run "docker run failed to start the staged artifact (driver=docker)"
  }
  CID="$(docker inspect -f '{{.Id}}' "$CONTAINER" 2>/dev/null)"
  for candidate in "/sys/fs/cgroup/system.slice/docker-${CID}.scope" "/sys/fs/cgroup/docker/$CID"; do
    if [ -n "$CID" ] && [ -f "$candidate/memory.current" ]; then
      CG_DIR="$candidate"
      break
    fi
  done
  if [ -z "$CG_DIR" ]; then
    stop_server
    rm -rf "$STAGE"
    not_run "container cgroup accounting not readable on this host (driver=docker) - refusing to estimate"
  fi
else
  systemd-run --scope --unit="$UNIT" \
    -p MemoryMax="$CAP" -p MemorySwapMax=0 -p MemoryAccounting=yes \
    -p EnvironmentFile="$ENVFILE" \
    --setenv=PORT="$PORT" \
    ${MODULES_ENV:+--setenv=RENEGADE_MODULES="$MODULES_ENV"} \
    node "$STAGE/server.js" > "/tmp/${UNIT}.log" 2>&1 &
  WRAP_PID=$!
fi

SAMPLES="$(mktemp)"
(
  while true; do
    MP="$(listener_pid "$PORT")"
    CGD="$CG_DIR"
    [ -z "$CGD" ] && CGD="$(cgroup_dir_for "$UNIT")"
    CGV=-1
    [ -n "$CGD" ] && CGV="$(cat "$CGD/memory.current" 2>/dev/null || echo -1)"
    RSSV=0
    # Under the docker driver the port listener is the docker proxy, not
    # the app; its RSS is meaningless, so only cgroup samples count.
    [ "$DRIVER" = "systemd" ] && [ -n "$MP" ] && [ "$MP" != "0" ] && RSSV="$(tree_rss_bytes "$MP")"
    echo "$CGV $RSSV" >> "$SAMPLES"
    sleep 0.2
  done
) &
SAMPLER_PID=$!

READY=0
for _ in $(seq 1 180); do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:${PORT}/" 2>/dev/null)"
  [ "$code" = "200" ] && { READY=1; break; }
  server_alive || break
  sleep 1
done
if [ "$READY" != "1" ]; then
  kill "$SAMPLER_PID" 2>/dev/null
  stop_server
  rm -rf "$STAGE" "$SAMPLES"
  python3 - "$OUT" "$CAP" "$DRIVER" <<'PY'
import json, sys
doc = {"harness": "tests/perf-00/envelope-reproof.sh", "status": "FAIL", "fits": False, "driver": sys.argv[3],
       "note": f"standalone server did not become ready under cap {sys.argv[2]} - if the server log shows an OOM kill, the profile does not fit this cap"}
with open(sys.argv[1], "w") as fh:
    json.dump(doc, fh, indent=2)
print(json.dumps(doc))
PY
  exit 1
fi

# ---- session + bench ----------------------------------------------------------
SESSION_FILE="$(mktemp --suffix=.json)"
if [ -f "$HOME/workspace/with-env.py" ]; then
  python3 "$HOME/workspace/with-env.py" "$ENVFILE" npx tsx tests/rc4-14/make-session.ts 2>/dev/null | tail -1 > "$SESSION_FILE"
else
  # Portable path (CI, PERF-13): no rig-local with-env.py exists there.
  # The env files this harness takes are KEY=value lines, so source the
  # file in a subshell and run the same helper under the same env.
  ( set -a; . "$ENVFILE"; set +a; npx tsx tests/rc4-14/make-session.ts ) 2>/dev/null | tail -1 > "$SESSION_FILE"
fi
BENCH_OUT="$(dirname "$OUT")/envelope-bench-${PROFILE}.json"
BENCH_DATABASE_URL="$BENCH_DB_URL" node tests/rc4-14/bench.mjs routes \
  "http://127.0.0.1:${PORT}" "$SESSION_FILE" "$BENCH_OUT" 10 || true

sleep 2 # settle window
[ -z "$CG_DIR" ] && CG_DIR="$(cgroup_dir_for "$UNIT")"
CG_PEAK=0 OOM_KILL="" ACCOUNTING="process-tree-rss"
if [ -n "$CG_DIR" ]; then
  CG_PEAK="$(cat "$CG_DIR/memory.peak" 2>/dev/null || echo 0)"
  OOM_KILL="$(grep -E '^oom_kill' "$CG_DIR/memory.events" 2>/dev/null | awk '{print $2}')"
  ACCOUNTING="cgroup"
fi
if [ "$DRIVER" = "docker" ] && [ -z "$OOM_KILL" ]; then
  [ "$(docker inspect -f '{{.State.OOMKilled}}' "$CONTAINER" 2>/dev/null)" = "true" ] && OOM_KILL="1"
fi
kill "$SAMPLER_PID" 2>/dev/null
stop_server
rm -rf "$STAGE" "$SESSION_FILE"

python3 - "$OUT" "$PROFILE" "$CAP" "$SAMPLES" "$CG_PEAK" "${OOM_KILL:-}" "$ACCOUNTING" "$BENCH_OUT" "$DRIVER" <<'PY'
import json, sys
(out, profile, cap, samples_path, cg_peak, oom_kill, accounting, bench_out, driver) = sys.argv[1:10]
cg_samples, rss_samples = [], []
with open(samples_path) as fh:
    for line in fh:
        parts = line.split()
        if len(parts) == 2:
            cg, rss = int(parts[0]), int(parts[1])
            if cg >= 0:
                cg_samples.append(cg)
            rss_samples.append(rss)
bench_errors = None
try:
    with open(bench_out) as fh:
        bench = json.load(fh)
    runs = [r for route in bench["results"] for r in route["runs"]]
    bench_errors = sum(1 for r in runs if r["status"] == 0 or r["ms"] < 0)
except Exception:
    bench_errors = -1
peak = int(cg_peak) if accounting == "cgroup" and int(cg_peak) > 0 else (max(rss_samples) if rss_samples else 0)
cap_bytes = {"1G": 1024**3, "2G": 2 * 1024**3}.get(cap, 0)
fits = (
    bench_errors == 0
    and peak > 0
    and (cap_bytes == 0 or peak < cap_bytes)
    and (oom_kill in ("", "0") if accounting == "cgroup" else True)
)
doc = {
    "harness": "tests/perf-00/envelope-reproof.sh",
    "status": "PASS" if fits else "FAIL",
    "driver": driver,
    "profile": profile,
    "cap": cap,
    "fits": fits,
    "accountingSource": accounting,
    "capEnforcementVerified": accounting == "cgroup",
    "appScopePeakBytes": peak,
    "sampledCgroupPeakBytes": max(cg_samples) if cg_samples else None,
    "sampledRssPeakBytes": max(rss_samples) if rss_samples else None,
    "settledRssBytes": rss_samples[-1] if rss_samples else None,
    "cgroupOomKillEvents": (int(oom_kill) if oom_kill != "" else None),
    "benchErrorRuns": bench_errors,
    "benchRoutes": bench_out,
    "note": "App scope only. PostgreSQL runs outside the scope; account for it separately per the runbook (H-06 measured ~123 MB). When accountingSource is process-tree-rss, the peak is the demand figure and cap ENFORCEMENT was not verified on this rig - the enforced proof requires a normal systemd host (see runbook).",
}
with open(out, "w") as fh:
    json.dump(doc, fh, indent=2)
print(json.dumps(doc, indent=2))
PY
grep -q '"fits": true' "$OUT" && RC=0 || RC=1
rm -f "$SAMPLES"
exit $RC
