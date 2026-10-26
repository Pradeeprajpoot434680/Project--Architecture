# Adaptive Resource-Aware DDoS Defense System (HAProxy + Docker prototype)

A containerized research prototype that routes HTTP traffic to four Node.js
backends according to the **request rate of each source IP** and the **live CPU
utilization of the backends**. HAProxy measures per-IP request rates with a
stick table, a Lua action classifies each request into a routing band using
dynamic thresholds, and an independent Node.js controller adapts those
thresholds from Docker CPU statistics.

This is a **laboratory prototype**, not an Internet-scale DDoS protection
service (see [Research limitations](#18-research-limitations)).

---

## Table of contents

1. [Project overview](#1-project-overview)
2. [Architecture](#2-architecture)
3. [Technology stack](#3-technology-stack)
4. [Directory structure](#4-directory-structure)
5. [Backend resource allocation](#5-backend-resource-allocation)
6. [Request-rate classification rules](#6-request-rate-classification-rules)
7. [Adaptive threshold algorithm](#7-adaptive-threshold-algorithm)
8. [CPU normalization method](#8-cpu-normalization-method)
9. [Docker prerequisites](#9-docker-prerequisites)
10. [Build and startup](#10-build-and-startup)
11. [Configuration validation](#11-configuration-validation)
12. [Example requests](#12-example-requests)
13. [Controller and HAProxy log inspection](#13-controller-and-haproxy-log-inspection)
14. [Resource monitoring](#14-resource-monitoring)
15. [Controlled-load experiment](#15-controlled-load-experiment)
16. [Failure-handling behavior](#16-failure-handling-behavior)
17. [Security considerations](#17-security-considerations)
18. [Research limitations](#18-research-limitations)
19. [Troubleshooting](#19-troubleshooting)
20. [Shutdown and cleanup](#20-shutdown-and-cleanup)

---

## 1. Project overview

One HAProxy instance fronts four application containers (`c1`..`c4`) that
differ only in their Docker resource limits ("routing bands"):

| Band | Backend | Destination |
|---|---|---|
| 1 | `b_c1` -> `c1` | Tracked source-IP rate **< T1** |
| 2 | `b_c2` -> `c2` | **T1 <= rate < T2** |
| 3 | `b_c3` -> `c3` | **T2 <= rate < T3** |
| 4 | `b_c4` -> `c4` | **rate >= T3** (restricted backend) |

A separate Node.js **controller** container samples `docker stats` for all four
backends once per second and adjusts the thresholds:
`C1 CPU -> T1`, `C2 CPU -> T2`, `C3 CPU -> T3` (`C4` is monitored only,
because the design has exactly three thresholds — see
[section 7](#7-adaptive-threshold-algorithm)).

The controller writes `state/thresholds.txt` **atomically** (temp file +
rename); a Lua background task inside HAProxy re-reads that file about once
per second. No file I/O happens on the per-request path.

The complete control loop:

```text
Incoming HTTP request
        |
        v
HAProxy measures the source-IP request rate (stick table, 10 s window)
        |
        v
Lua action compares the rate against the current T1, T2, T3
        |
        v
HAProxy routes to c1, c2, c3, or c4 (txn.band variable)
        |
        v
Backend processes the request
        |
        v
Node.js controller collects Docker CPU/memory statistics (1 Hz)
        |
        v
Controller adjusts T1, T2, T3 independently
        |
        v
Controller validates ordering and atomically writes thresholds.txt
        |
        v
HAProxy Lua refreshes the thresholds (~1 Hz background task)
        |
        v
Subsequent requests use the updated thresholds
```

---

## 2. Architecture

```mermaid
flowchart TB
    Clients["HTTP clients<br/>(host 127.0.0.1:8080)"] --> HAProxy

    HAProxy["HAProxy (haproxy:3.2, one instance)<br/>frontend ft_main<br/>stick-table ip size 100k expire 30s store http_req_rate(10s)<br/>http-request track-sc0 src<br/>set-var(txn.rate) sc_http_req_rate(0)<br/>lua.select_backend -> txn.band<br/>use_backend b_c1..b_c4"]

    HAProxy -->|"txn.band = 1"| C1
    HAProxy -->|"txn.band = 2"| C2
    HAProxy -->|"txn.band = 3"| C3
    HAProxy -->|"txn.band = 4"| C4

    C1["c1 — Node.js app<br/>2 CPU / 2 GB"]
    C2["c2 — Node.js app<br/>1.5 CPU / 1.5 GB"]
    C3["c3 — Node.js app<br/>1 CPU / 1 GB"]
    C4["c4 — Node.js app<br/>0.5 CPU / 0.5 GB"]

    C1 -.->|"docker stats"| Stats["Docker Engine<br/>(stats API via docker.sock)"]
    C2 -.-> Stats
    C3 -.-> Stats
    C4 -.-> Stats

    Stats --> Controller["controller — Node.js<br/>docker stats 1 Hz<br/>policy + ordering checks"]
    Controller -->|"atomic write (tmp + rename)"| State["state/thresholds.txt<br/>(bind mount, rw)"]
    State -->|"io.open read, ~1 Hz task"| Lua["adaptive.lua task<br/>(inside HAProxy)"]
    Lua --> HAProxy
```

Exact wiring (matches `docker-compose.yml`):

- **Network:** one dedicated bridge network `ddosnet`; HAProxy reaches the
  backends as `c1:3000` .. `c4:3000`. No application port is published to the
  host.
- **Published ports (host loopback only):** `127.0.0.1:8080` (HTTP) and
  `127.0.0.1:8404` (HAProxy statistics page).
- **Shared state:** `./state` is mounted **read-only** into HAProxy
  (`/state:ro`) and **read-write** into the controller (`/state`).
- **Docker socket:** mounted read/write into the controller *only* so its
  embedded Docker CLI can query statistics. This is a highly privileged mount;
  see [section 17](#17-security-considerations).

There is exactly **one** HAProxy instance. Everything dynamic happens inside
it: per-IP tracking in the stick table, band selection in the Lua action, and
threshold refreshes in the Lua background task.

---

## 3. Technology stack

| Component | Technology |
|---|---|
| Application server | Node.js 22 (built-in `http` module only) |
| Reverse proxy | HAProxy **3.2** (official `haproxy:3.2` image, Lua enabled) |
| Dynamic routing logic | HAProxy Lua (`core.register_action`, `core.register_task`) |
| Adaptive controller | Node.js 22 (built-in modules; Docker CLI via `child_process`) |
| Resource monitoring | Docker CLI `docker stats --no-stream --format '{{json .}}'` |
| Container runtime | Docker Engine + `docker compose` |
| Controller-to-HAProxy channel | shared file `state/thresholds.txt` (atomic writes) |
| Host OS | Linux (any Docker-capable host; CPU/memory limits are Linux cgroup features) |

No Python, no npm runtime dependencies. The controller image installs only
`docker-cli` so it can call `docker stats` against the mounted socket.

---

## 4. Directory structure

```text
adaptive-haproxy-ddos/
├── docker-compose.yml        # 6 services, limits, network, mounts, policies
├── app/
│   ├── Dockerfile            # node:22-alpine, no npm dependencies
│   └── server.js             # /health, JSON identity payload, /work?ms=N
├── haproxy/
│   ├── haproxy.cfg           # frontend, stick table, band routing, 4 backends, stats
│   └── adaptive.lua          # per-request band action + 1 Hz threshold refresh task
├── controller/
│   ├── Dockerfile            # node:22-alpine + docker-cli, runs as node user
│   └── controller.js         # stats sampling, policy, ordering repair, atomic write
├── state/
│   └── thresholds.txt        # "50 100 150" initially; rewritten by the controller
├── tools/
│   ├── loadgen.js            # bounded keep-alive load generator for experiments
│   ├── traffic.js            # paced multi-client generator (compose `loadgen` service)
│   └── Dockerfile            # loadgen service image (node + iproute2 for alias IPs)
├── .gitignore                # ignores controller.jsonl, tmp files, .env
└── README.md
```

Runtime artifacts (created by the controller, removed by `make clean` /
[section 20](#20-shutdown-and-cleanup)):

- `state/controller.jsonl` — one structured JSON record per monitoring tick.
- `state/thresholds.tmp` — exists only for microseconds during atomic writes.

---

## 5. Backend resource allocation

| Container | Role | CPU limit | Memory limit | Bandwidth limit |
|---|---|---|---|---|
| `c1` | Primary legitimate backend (rate < T1) | 2.0 cores (`cpus: "2.0"`) | 2 GB (`mem_limit: 2g`) | **Not configured** |
| `c2` | Overflow legitimate backend (T1..T2) | 1.5 cores | 1.5 GB | **Not configured** |
| `c3` | Lower-priority backend (T2..T3) | 1.0 core | 1 GB | **Not configured** |
| `c4` | Restricted backend (rate >= T3) | 0.5 core | 512 MB | **Not configured** |

**Honest statement about bandwidth:** no bandwidth limit exists in this
implementation. Docker CPU and memory limits are cgroup controls and do
**not** shape network traffic. Everything: `cpus`/`mem_limit` are enforced by
Docker; the four backends share the same bridge network with no egress
limitation. If bandwidth shaping is ever required it must be added explicitly
(e.g., `tc`/netem inside the containers) and documented.

The limits do map to the routing-band roles: later bands get progressively
fewer resources, so a source IP classified into a higher band experiences the
consequences of that classification. `c4` is a *restricted-resource* backend —
it still answers normally; it does **not** block, inspect, or quarantine
anything (see [Limitation E](#e-c4-is-not-a-quarantine-block-service)).

---

## 6. Request-rate classification rules

### Exact boundaries

With thresholds `T1`, `T2`, `T3` (initially `50 100 150`):

| Tracked source-IP rate | Band | Destination |
|---|---|---|
| rate < T1 | 1 | c1 |
| T1 <= rate < T2 | 2 | c2 |
| T2 <= rate < T3 | 3 | c3 |
| rate >= T3 | 4 | c4 |

Worked examples with the initial `50 100 150`:

| Rate | Destination | Why |
|---|---|---|
| 20 | c1 | 20 < 50 |
| 50 | c2 | 50 >= T1, 50 < T2 |
| 75 | c2 | in [T1, T2) |
| 100 | c3 | 100 >= T2, 100 < T3 |
| 125 | c3 | in [T2, T3) |
| 150 | c4 | 150 >= T3 |
| 200 | c4 | 200 >= T3 |

This is implemented in `haproxy/adaptive.lua`:

```lua
local band = 1
if r >= thresholds.t3 then band = 4
elseif r >= thresholds.t2 then band = 3
elseif r >= thresholds.t1 then band = 2 end
```

### Source-IP classification, NOT a per-request quota

Every request is classified by the **current tracked rate of its source IP**
at the moment it arrives. It is explicitly **not** a policy where "the first
50 requests go to c1, the next 50 to c2", and there is no per-request counter.
Repeated requests from one IP share the same stick-table entry, so the
destination may change mid-session as the rate crosses a threshold.

### What `http_req_rate(10s)` actually measures

`sc_http_req_rate(0)` in combination with
`stick-table type ip size 100k expire 30s store http_req_rate(10s)` counts the
requests made by one source IP within a **sliding 10-second tracking window**.
It is a rate metric, not "requests in the last clock second" and not a plain
counter: a burst of 300 requests within 3 s reads as roughly a rate of 100
per 10 s window unit for as long as the window still contains those requests,
and values decay as old samples age out. Plan experiments accordingly (a 1 s
probe is a poor proxy for a 10 s window).

### IP is not a user

Many genuine users can share one public IP (NAT gateways, university or
corporate proxies). A family of 40 people behind one NAT reading news produces
a source-IP rate that, at T3=150, may out-rate a lone attacker. This prototype
explicitly treats classification as **band assignment**, not attacker
identification; nothing here "proves" an IP is malicious
([Limitation B](#b-a-high-request-rate-does-not-prove-malicious-intent)).

---

## 7. Adaptive threshold algorithm

### Control policy (per controlled backend, evaluated independently each tick)

| Condition (quotaCpuPercent) | Action on that backend's threshold |
|---|---|
| < 70% (recovery target) | increase by `THRESHOLD_STEP` = 2 |
| 70%–80% | **no change** (dead-band prevents oscillation) |
| 80%–(HIGH + OVERLOAD_WINDOW) | decrease by `THRESHOLD_STEP` |
| >= HIGH + OVERLOAD_WINDOW (saturated) | decrease by `THRESHOLD_STEP` **× overload**, capped at `OVERLOAD_MAX_DELTA` per tick; the whole ladder slides down together |

Mapping (`controller/controller.js`):

- **C1 CPU -> T1.** Overloaded c1 lowers T1, pushing more high-rate source
  IPs into the c2/c3/c4 bands. Underloaded c1 raises T1 to accept more traffic.
- **C2 CPU -> T2.** Same policy applied to the T1..T2 boundary.
- **C3 CPU -> T3.** Same policy applied to the T2..T3 boundary.
- **C4 CPU: monitoring only — with one bounded overload override.** `t4`
  does not exist. Normally C4's CPU is only logged in `controller.jsonl`.
  The single exception: when c4 exceeds `C4_OVERLOAD_HIGH_PERCENT`  (80% of
  its own quota), T3 is driven **down** by `C4_OVERLOAD_STEP`, at most once
  per `C4_OVERLOAD_COOLDOWN_MS` (cooldown), and — when the ladder is near
  its ordering floor — T2 / T1 are slid down with it. While the override is
  engaged, owner-driven increases of the whole ladder (T1/T2/T3) are paused.
  Once c4 falls below `C4_OVERLOAD_RELEASE_PERCENT` (70%) normal control
  resumes. The override never raises any threshold and always keeps
  `10 <= T1 < T2 < T3 <= 300` with gaps >= 5. Every engagement, release, and
  decrease is logged with the c4 CPU utilization that triggered it.

  Tuning for fast response: the controller samples `docker stats` every
  `MONITOR_INTERVAL_MS` (default **100 ms**), and a saturated backend applies
  `THRESHOLD_STEP × overload points above the 80% target — capped at
  `OVERLOAD_MAX_DELTA` = **40** per tick. At 100% quota that is `2 × 20 = 40`
  per tick, so the ladder falls from 300 toward 50 in roughly five to ten
  seconds of sustained overload. Facultatively shrink `OVERLOAD_MAX_DELTA`
  (slower, gentler), raise `OVERLOAD_COEFF` (more aggressive per tick), or
  restore the 1 s polling interval if `docker stats` on this host is slow or
  noisy on a busy system.

Documented caveat: lowering a threshold does **not** mathematically guarantee
that a specific backend's CPU drops. It changes *which source IPs map to
which band*; the resulting CPU depends on traffic distribution, per-request
cost, band occupancy, and the spare capacity of other backends
([Limitation C](#c-cpu-feedback-does-not-guarantee-a-strict-80-ceiling)).

### Ordering, bounds, and correction strategy

Hard invariants, enforced on every tick in `repairThresholds()`:

- `10 <= T1 < T2 < T3 <= 300` (respecting `THRESHOLD_MIN`, `THRESHOLD_MAX`)
- `T2 - T1 >= 5` and `T3 - T2 >= 5` (`THRESHOLD_MIN_GAP`)

When a proposed step violates a boundary, the documented correction is a
top-down clamp: T1 is clamped into `[min, max - 2*gap]`, T2 into
`[T1+gap, max-gap]`, T3 into `[T2+gap, max]`. Every correction is logged in
the tick's `notes` array. Between 70% and 80% CPU nothing changes, so idle
systems do not oscillate.

At saturation the thresholds converge toward the boundaries: with all backends
idle, thresholds drift up (bounded by `THRESHOLD_MAX = 300` and the gaps);
under sustained load they drift down until a boundary or correction applies.

### Why "controller write file, Lua read file"?

The controller is an independent process/container; HAProxy 3.2 reads config
dynamically through Lua. A plain file on a shared volume is the simplest
channel that satisfies both sides, and with the temp-file-then-rename write
it is safe against partial reads (Lua either sees the old or the new complete
line, never a half-written one).

---

## 8. CPU normalization method

`docker stats` reports **CPUPerc on a scale where 100% equals one full host
core** — a container using 0.5 core shows `50%` regardless of its quota.
Comparing that raw number against an 80% target would be wrong for every
quota other than exactly 1.0 core. The controller therefore normalizes:

```text
usableCores     = min(quotaCores, CPU_SATURATION_CORES)
quotaCpuPercent = dockerCpuPercent / usableCores
```

with `quotaCores` taken from the same `cpus:` values used by Docker Compose
(2.0, 1.5, 1.0, 0.5 for c1..c4) and `CPU_SATURATION_CORES` (default **1.0**)
encoding the maximum cores one backend can actually put to work. The
prototype backends are single-process Node.js servers: one event loop can
never sustainably exceed ~one core, even when granted 2.0 via `cpus:`.
Normalizing against the full quota would make a saturated c1 report only
~50% and the controller would treat it as idle, so a backend with a large
quota is measured against one core while a small quota (c4: 0.5) remains the
limiting factor. Override `CPU_SATURATION_CORES` (or the per-container
quotas) only when the backend process model changes (e.g. cluster workers).
The result answers: *"what fraction of the cores this backend can actually
put to work is in use?"*

The raw (`dockerCpuPercent`) and normalized (`quotaCpuPercent`) values are
both logged per tick in `state/controller.jsonl`, so you can replay and
cross-check any decision.

Known caveats (validate under load before research conclusions):

- Docker computes CPUPerc over a sampling window that is shorter than the
  1 s controller tick; spikes can be missed or blurred.
- Values can slightly overshoot 100% due to scheduling artifacts, and the
  ratio is only as correct as the `cpus:` values passed to Docker.
- `CPU_SATURATION_CORES = 1.0` assumes single-process backends. If you run
  multiple workers per backend, raise it to match their combined saturation
  level, otherwise the controller will over-react above the real one (since
  e.g. two cores of saturation would read as 200%).
- An alternative implementation — reading `/proc` delta counters from the
  Docker Engine stats API between consecutive ticks — was considered and is
  listed as future work; it would remove the dependence on the CLI output
  format. The CLI approach was chosen because its semantics are stable and
  inspectable, and because it needs no extra dependencies.
- Applied to this prototype: because each backend is one single-threaded
  Node.js process, c1 and c2 can realistically saturate at ≈50% and ≈67% of
  quota respectively (one busy core is only 50% of a 2-core quota). See
  [section 15](#15-controlled-load-experiment) for the measured implication.

Per-tick JSONL record structure:

```json
{
  "timestamp": "…",
  "cpu": { "c1": {"quotaCpuPercent": 1.0, "memoryPercent": 0.6, "dockerCpuPercent": 2.0}, "c2": {…}, "c3": {…}, "c4": {…} },
  "thresholdsBefore": {"t1": 50, "t2": 100, "t3": 150},
  "thresholdsAfter":  {"t1": 52, "t2": 100, "t3": 150}
}
```

(`cpu.*.dockerCpuPercent` and optional `notes`, `statsError`,
`thresholdFileRewritten` keys appear when relevant. All values are
runtime-computed; they are illustrative here.)

---

## 9. Docker prerequisites

- Linux Docker host (CPU limits and the `docker.sock` mount were designed for
  Linux; on Docker Desktop/WSL2 adjust the socket path and verify behavior).
- Docker Engine **20.10+** (tested with Docker 29.7.2 and Compose v5.5.0).
- Compose v2 syntax (plugin form: `docker compose ...`).
- The images used: `haproxy:3.2`, `node:22-alpine` (pulled automatically at
  build time).
- Optional: host GID of the `docker` group, if you want the controller to
  reach the socket without extra privileges — see the next section and
  [Known issue K1](#k1-controller-cannot-read-varrundockersock-permission-denied).

---

## 10. Build and startup

From the project root:

```bash
# 1. Validate the Compose file without starting anything
docker compose config -q

# 2. Build the images and start all six services detached
docker compose up -d --build

# 3. Confirm everything is up and healthy
docker compose ps
```

`docker compose ps` should list 6 running services: `haproxy`, `c1`, `c2`,
`c3`, `c4`, `controller`. The application containers start serving within a
couple of seconds; HAProxy health checks (every 2 s, `rise 2`) mark each
backend UP shortly after.

---

## 11. Configuration validation

Run the built-in configuration checker inside the running HAProxy container:

```bash
docker compose exec haproxy haproxy -c -f /usr/local/etc/haproxy/haproxy.cfg
```

Expected output ends with:

```text
Configuration file is valid
Warnings were found. Your configuration ... [count of warnings]
```

The warnings typically mention the stats listener or the stick-table fetch
placement and are harmless here; the same configuration is loaded by the
running proxy, which also proves the Lua file was parsed and
`core.register_action("select_backend", ...)` succeeded (HAProxy fails fast
at startup if `lua-load` points to a file with a syntax error or an unknown
function).

Additional sanity checks:

```bash
# The Lua action must exist. This should NOT return "unknown action"
docker compose exec haproxy haproxy -vv | grep -i lua
```

`config -q`, build/startup, and the runtime `haproxy -c` were all executed on
the reference environment and pass (see
[Validation performed](#validation-performed-on-the-reference-environment)
below).

---

## 12. Example requests

```bash
# Health check through the proxy (band chosen by rate; on a fresh IP this is c1)
curl -s http://127.0.0.1:8080/health
# -> {"container":"c1","role":"primary-legitimate","path":"/health",...}

# Plain request: identity of whichever backend the current band selects
curl -s http://127.0.0.1:8080/
for i in $(seq 1 20); do
  curl -s http://127.0.0.1:8080/
  echo
done
# All 20 requests come from your one source IP, so after a few seconds the
# tracked rate climbs, crosses T1/T2/T3, and the same IP starts being served
# by c2, c3 and eventually c4. Watch the "container" field migrate.

# Controlled CPU work (one request is a smoke test only)
curl -s 'http://127.0.0.1:8080/work?ms=50'
# -> {"container":"...","workMs":50,"processingMs":50.xxx,...}

# HAProxy statistics dashboard (helps debugging routing/checks)
curl -s http://127.0.0.1:8404/_haproxy_stats -o /dev/null -w '%{http_code}\n'
```

Notes:

- responses always contain the four fields `container`, `role`, `path`,
  `timestamp` (runtime ISO-8601) plus `processingMs`.
- `processingMs` includes the deliberate CPU burn when the URL is `/work`,
  clamped to a safe maximum of **100 ms** per request (env `MAX_WORK_MS`
  caps it inside the app; the clamp exists so a testing script cannot
  accidentally freeze a backend).
- requests hitting `use_backend` rules only reach healthy servers; when a
  backend is DOWN HAProxy answers 503 rather than silently re-routing bands
  (documented failure policy, [section 16](#16-failure-handling-behavior)).

---

## 13. Controller and HAProxy log inspection

Controller (stdout, and the JSONL file on the shared volume):

```bash
docker compose logs -f controller
# ...or the structured per-tick file:
tail -f state/controller.jsonl
```

Every line is one JSON record. Useful events to expect:

- `controller-started` (with the resolved CONFIG, quota map, thresholds)
- `tick` — one per second with metrics + before/after thresholds
- `thresholds-adjusted` — emitted with level `info` when at least one
  threshold changed, also recorded with `notes` when a repair clamps a value
- `threshold-file-unavailable`, `invalid-threshold-file` — recoverable
  conditions; the controller keeps running and re-checks next tick
- `statsError` — `docker stats` failed (e.g. daemon restarting); thresholds
  are held and the loop continues

HAProxy (`docker compose logs -f haproxy`) includes:

- `thresholds updated: T1=T... T2=... T3=...(source=file)` from the Lua task,
  whenever the file content actually changed
- one `[adaptive] src-rate=... band=... thresholds=[T1=.. T2=.. T3=..]` log
  per request (level `info`), plus the standard HAProxy HTTP log with the
  chosen backend, so you can correlate routing decisions with traffic.

Application containers also log JSON to stdout on every request
(`docker compose logs -f c1 c2 c3 c4`).

---

## 14. Resource monitoring

```bash
# Docker's own view (CPU% where 100% = one host core)
docker stats --no-stream c1 c2 c3 c4
```

Compare with `quotaCpuPercent` in the newest `controller.jsonl` line

```bash
tail -n 1 state/controller.jsonl | python3 -m json.tool   # or jq
```

Expected discrepancies (documented, not bugs):

- Docker samples over a shorter window than the controller's 1 s tick, so
  spikes may be missed by one of the two observers.
- `docker stats` shows raw CPUPerc (one core = 100%); the controller
  additionally divides by the container's `cpus` quota to get utilization
  *relative to its allocation*. Compare `dockerCpuPercent` with `docker stats`
  directly, and `quotaCpuPercent` with `docker stats / quota`.
- Memory figures include page cache; do not compare MemPerc against
  "memory the app allocated".

For research-grade measurements, aggregate the `controller.jsonl` records
(thresholds and CPU over time) and the application/HAProxy logs (per-request
backend, latency from `processingMs`) — these are the implemented
measurements. Per-request end-to-end latency measured *by the client* and
per-second error rates require extra instrumentation: `tools/loadgen.js`
already reports per-backend distribution, latency percentiles (p50/p95/max)
and error codes from the client side, which covers the client-side half.

---

## 15. Controlled-load experiment

`tools/loadgen.js` opens a bounded keep-alive pool and reports a JSON summary:

```bash
node tools/loadgen.js [host] [totalRequests] [workers] [workMs]
# e.g. 800 requests, 12 concurrent, 100 ms of CPU work per request:
node tools/loadgen.js 127.0.0.1 800 12 100
```

The single-host, single-IP design is intentional: all sockets share one
source-IP stick-table entry, so the tracked rate climbs quickly and you can
watch band switching in real time (`docker compose logs -f haproxy`). Do not
point this tool (or any other) at systems you do not own. The command above is
a *bounded* experiment (a fixed request count, p50/p95/max latency summary at
the end), not an open-ended flood.

### Multi-source traffic generator (`tools/traffic.js` via the `loadgen` service)

To populate all four bands at once you need many *source IPs*, not just many
client labels:

```bash
docker compose run --rm loadgen
# host equivalent (single source IP — fine for smoke tests):
node tools/traffic.js [host] [port] [clientCount] [requestsPerClient]
                      [workers] [workMs] [reqIntervalBaseMs] [reqIntervalStepMs]
                      [source-ips]
```

The `loadgen` service runs one container on `ddosnet` with `CAP_NET_ADMIN`;
at startup it adds alias IPs `<subnet>.201 .. .201+N-1` to its interface and
binds each client label to its own address, so `track-sc0 src` sees N distinct
source identities in the stick table. Each client is paced by default
(base 40 ms, step 0.5 ms per client index, ±10% jitter, 40 requests per client
per round), so the 30 per-IP rates straddle T1..T3 and traffic lands on all
four backends; `backendDistribution` in the JSON report and the HAProxy stats
page (`127.0.0.1:8404/_haproxy_stats;csv`) verify the split. The default
pacing keeps c4 comfortably below its 80% overload trigger; to exercise the
controller's c4-overload → T3 override, lower the pacing (e.g. base 20 ms or
0) until c4's `quotaCpuPercent` exceeds 80 in `controller.jsonl`.

### A repeatable end-to-end recipe

1. Start clean: see [section 20](#20-shutdown-and-cleanup), then
   `docker compose up -d --build`. Verify `state/thresholds.txt` contains the
   initial `50 100 150` (reset it manually if the previous run already moved
   it — nothing else needs restarting; the Lua task picks up the file within
   1 s).
2. In one terminal, `tail -f state/controller.jsonl`.
3. In another, run the load generator with heavy work
   (`node tools/loadgen.js 127.0.0.1 3000 1 100`: 1 worker ≈ 10 req/s keeps
   the source-IP rate inside the c3 band while each request burns ~100 ms of
   CPU).
4. Observe in `controller.jsonl`: the c3 `quotaCpuPercent` rises above 80
   (it converges to the container's full single-core budget, ≈100% of its
   1.0-core quota), and T3 starts stepping down
5. Stop the load and watch the recovery loop raise every threshold back
   toward its bounds.

Fast-response variant: by default (since the last deploy) the controller polls
`docker stats` every **100 ms** and uses an adaptive overload delta (`STEP ×
load points above 80%`, capped at **40** per tick) so the whole threshold
ladder can move from 300 toward 50 in about **five to ten seconds** of
sustained overload. The `OVERLOAD_COEFF`, `OVERLOAD_MAX_DELTA`,
`OVERLOAD_SATURATION_WINDOW` and `MONITOR_INTERVAL_MS` environment variables
on the controller service tune this behaviour; restore the original 1 s polling
and `STEP`-only deltas via `docker compose` if you need the gentler original
behaviour.

**Measured caveat (verified in the lab environment):** because each backend is
a single-threaded Node.js process, c1 (2.0 quota) and c2 (1.5 quota) cap out
at roughly every-value-cycles-around-50% and ~67% of quota — they can never
reach the 80% "overload" trigger with ordinary CPU-bound requests. Their
thresholds therefore drift *upward* under normal load and only ever go down
when traffic lands entirely on c3/c4 (which can saturate relative to their
smaller quotas). This asymmetry is an artifact of the Node single-process
architecture, not of the control law; the control law itself is tested with
the c1 (2.0) and c2 (1.5) cases documented but not exercised end-to-end.
See [section 8](#8-cpu-normalization-method) for the underlying math.

Do **not** claim the adaptive policy outperforms fixed thresholds without
recording the actual metrics from such experiments; nothing in this
repository asserts that result ([Limitation G](#g-the-feedback-algorithm-must-be-evaluated-empirically)).

---

## 16. Failure-handling behavior

Behavior under each degraded condition, either by design or as measured in
the reference environment:

| Scenario | Behavior |
|---|---|
| One backend container becomes unhealthy | HAProxy removes it from the rotation after 3 consecutive failed `/health` checks (~6 s with `inter 2s fall 3`). Requests whose band has no healthy server get a **503**; bands are *not* auto-re-routed to a different backend (that would silently weaken the rate-based policy and is left as documented future work). Recovery on `rise 2` re-admits it. |
| One application container is stopped | Same as above; if the container keeps restarting (`restart: unless-stopped`), clients in that band see intermittent 503s while it is down. |
| Docker statistics fail (daemon restart, CLI error) | The tick logs a `statsError`, keeps previous thresholds, and keeps running. No crash — `spawnSync` errors are caught. |
| Threshold file unreadable or temporarily missing | The controller re-creates it on the next tick it can write (atomic tmp+rename). HAProxy's Lua keeps the last valid thresholds in memory and logs `threshold file unavailable or invalid`. |
| Threshold file contains malformed values | Both the Lua parser and the controller's parser reject anything that is not three positive, strictly increasing integers; Lua retains the last valid values, the controller falls back to the previous (or default) values and logs a warning. |
| Controller container restarts | New controller reads `thresholds.txt` from disk, repairs ordering if needed, writes it back atomically, and keeps sampling. No gap in HAProxy behavior because the Lua task holds the previous values. |
| A threshold hits `THRESHOLD_MIN` (10) or `THRESHOLD_MAX` (300) | Values are clamped; the `notes` array records the clamp. There is no oscillation because CPUs between 70% and 80% provoke no change. |
| Threshold spacing constraint becomes active (`gap >= 5`) | Same top-down clamp strategy as above; every correction is logged. |
| HAProxy container restarts | Lua re-reads the file at load time (`refresh_once()` at startup) so it never serves using built-in defaults unless the file is also unreadable, in which case builtin `50 100 150` apply until the file reappears. |

---

## 17. Security considerations

**The Docker socket is a root-equivalent file system handle.** Mount
`/var/run/docker.sock` into a container and that container can start
privileged containers, read your whole host filesystem via bind mounts, and
control Docker entirely. The controller needs only *statistics*; giving it
the socket is the simplest mechanism available but it is **not** safe with
untrusted code, and this architecture is explicitly scoped to an **isolated
local research lab** — not to shared or Internet-reachable environments.

Hardening options if you want to go further (out of scope of the current
code but worth studying):

- run the controller against a minimally privileged Docker *API proxy* that
  only exposes `GET /containers/{id}/stats`;
- switch the controller to speak to `/var/run/docker.sock` over the raw HTTP
  unix-socket API instead of shelling out to the CLI (same socket, but no
  CLI binary in the container);
- place the proxy on a dedicated network segment and disable inter-container
  networking for the controller;
- drop more capabilities from the controller image than the default
  non-root `node` user already provides.

Other surface notes:

- HAProxy is published on `127.0.0.1` only; it is not reachable from other
  hosts by default. The stats page (port 8404) is on the same loopback
  binding and has no authentication — keep it off untrusted networks.
- The `/work?ms=N` endpoint lets anyone burn CPU inside the backends. In this
  lab it is protected only by the 100 ms per-request clamp and by Docker CPU
  quotas; do not expose it.
- The shared `state/` directory is trusted: the controller can overwrite the
  thresholds HAProxy obeys. That is by design (single-authority feedback
  loop) and assumes only trusted processes write there.

---

## 18. Research limitations

**This prototype is not a complete DDoS defense technology.** Read this
section before drawing any conclusion.

### A. Not a complete DDoS defense

This is a routing-classification prototype for resource-aware application
layer experiments. It does **not** by itself solve network-layer volumetric
attacks, attacks that saturate the uplink or the host before reaching
HAProxy, attacks from many distinct source IPs (rate-limiting per IP spreads
the attack rather than stopping it), TCP SYN floods, connection exhaustion,
spoofed addresses, or attacks aimed at HAProxy itself. Do **not** present
this system as production DDoS protection; that requires upstream filtering,
anycast scrubbing, CDN/WAF layers and capacity headroom that are out of scope
here.

### B. A high request rate does not prove malicious intent

Rate-based banding is an *allocation* decision, not an attribution decision.
Legitimate high-rate clients (monitoring agents, crawlers, NATed user
groups) exist and this system deliberately routes them to a lower-priority
band without any claim about intent.

### C. CPU feedback does not guarantee a strict 80% ceiling

Sampling is periodic (1 Hz), threshold steps are small (±2), routing changes
take effect only for subsequent requests and only against a 10 s stick-table
window. Overshoot, undershoot, and oscillation are all possible, particularly
when per-request costs vary (a 100 ms CPU request is worth 200 idle ones).

### D. Routing thresholds do not enforce traffic-share percentages

There is no slider that makes c1 receive exactly 70% and c2 20% of the
requests. Band occupancy depends on the distribution of per-IP rates, which
the controller never observes individually. Any "c1 should get N% of
traffic" claim would need an additional, separately designed policy.

### E. C4 is not a quarantine block service

`c4` is a restrictively-resourced backend; it answers normally and imposes no
inspection, filtering, or blocking. Calling it "the attacker's backend" is a
useful narrative for the experiment but not a technical claim.

### F. Resource limits and bandwidth limits are different tools

CPUs and memory are cgroup limits. Nothing here shapes or rate-limits
network traffic, anywhere, by any mechanism. See the explicit statement in
[section 5](#5-backend-resource-allocation).

### G. The feedback algorithm must be evaluated empirically

Nothing in the code (or this README) claims the adaptive design outperforms
static thresholds. Any conclusion requires controlled experiments measuring
CPU, latency, error rate, per-backend request distribution, and threshold
stability against a static-threshold baseline with the same workload.
`tools/loadgen.js` and the JSONL log give you most of the raw material;
error-rate and end-to-end client latency need the client-side summary the
load generator already prints.

---

## 19. Troubleshooting

**K1: controller cannot read `/var/run/docker.sock` (permission denied).**
The controller container runs as the non-root `node` user and is added to a
supplementary group (configurable via `group_add` in `docker-compose.yml`,
with `${DOCKER_GID:-999}`) so it can read the socket, whose owning group ID
is host-specific. Check your host's `docker` group id:

```bash
stat -c '%g' /var/run/docker.sock
```

Write it into a `.env` file next to `docker-compose.yml`
(`.gitignore` already ignores `.env`):

```text
DOCKER_GID=984
```

Then `docker compose up -d controller` (or `docker compose down && up -d`).
`.env` is read automatically by `docker compose`.

**K2: `docker compose config -q` complains about `group_add`.** Same cause as
K1; the placeholder default `999` is fine on most hosts — silence is the
healthy case: no output means no errors.

**K3: `curl http://127.0.0.1:8080/health` returns 503.** HAProxy took over
before the backends reported healthy or a backend is repeatedly failing
`/health`. Wait ~10 s for `rise 2` and check `docker compose logs c1 c2 c3 c4`
and the `/haproxy_stats` page at `127.0.0.1:8404/_haproxy_stats`.

**K4: All requests seem stuck on one backend.** That is the expected behavior
of a single-IP source: classification is per source-IP, so from one curl loop
on one loopback IP the tracked rate just rises steadily. Use distinct source
IPs (e.g. requests through different Docker networks) to see per-IP banding.

**K5: Thresholds drift to their maximum when nothing happens.** Normal: all
backends idle below 70%, so the recovery step (+2) keeps firing until the
min/max/gap constraints clamp them. Under sustained load they come back down
within a few ticks. If they stay at max *while* a backend is clearly busy,
read the `quotaCpuPercent` column in `controller.jsonl`: a value near the
raw `dockerCpuPercent` for c1/c2 means the usable-core normalization is in
effect and the backend should cross the 80% target once truly saturated; if
it stays well below 80 there, the backend genuinely has headroom (still
true for lightly loaded bands).

**K6: `docker compose up` fails to pull `haproxy:3.2` or `node:22-alpine`.**
Network/DNS problem on the Docker host; retry, or pre-pull the images:
`docker pull haproxy:3.2 && docker pull node:22-alpine`.

**K7: Trying to run with `docker-compose` (v1, hyphen).** The Compose file
uses v2 syntax; use `docker compose` (with a space), the plugin form.

**K8: Lua warnings at HAProxy startup.** Their presence alongside
`Configuration file is valid` is fine — the same config is applied live and
the Lua action registers successfully.

---

## 20. Shutdown and cleanup

```bash
# Stop and remove all containers + the dedicated network
docker compose down

# Same, but also remove the built images (next `up` rebuilds from scratch)
docker compose down --rmi local

# Also wipe the shared runtime state (thresholds are re-created as the
# default 50 100 150 by the controller on its first tick after a fresh start,
# but you can restore the file yourself if you want it to be exact):
printf '50 100 150\n' > state/thresholds.txt
rm -f state/controller.jsonl state/*.tmp

# Or leave the state and just stop:
docker compose stop
```

Beware: `state/` is bind-mounted, so files created inside it remain on the
host even after `down`. `controller.jsonl` grows by one line per second while
the stack runs — delete it periodically or before committing anything
(it is already listed in `.gitignore`).

---

## Validation performed on the reference environment

Summarized from the session in which this repository was built; re-run
anything below with the given commands to reproduce:

| Check | Command | Result |
|---|---|---|
| Compose file syntax | `docker compose config -q` | pass |
| Build + startup (6 services) | `docker compose up -d --build`, `docker compose ps` | pass |
| HAProxy config check in runtime | `docker compose exec haproxy haproxy -c -f ...` | pass (config valid, warnings benign) |
| Lua action registered | implicit — proxy serves traffic routed by `use_backend b_c..` | pass |
| `/health` through the proxy | `curl -s http://127.0.0.1:8080/health` | pass (returns `c1`, fresh-IP band) |
| 20 sequential routed requests | loop in section 12 | pass (`container` field migrates c1→c2→c3→c4 as tracked rate climbs) |
| Threshold file maintained | `cat state/thresholds.txt` | pass (three increasing integers; controller rewrites atomically) |
| Controller metrics vs `docker stats` | cross-check in [section 14](#14-resource-monitoring) | consistent after quota normalization |
| Feedback loop observed | c3 loaded via `tools/loadgen.js`; T3 steps down; idle thresholds step up; boundary clamps logged | pass |
| Client-side request distribution and latency | `node tools/loadgen.js ...` JSON summary | pass |

What was **not** verified and remains open: behavior of the four-backend
scenario with multiple *distinct* source IPs simultaneously (needs extra
lab setup), multi-host deployment, malicious-payload or protocol-level
attack traffic, and long-duration (> minutes) stability runs.
