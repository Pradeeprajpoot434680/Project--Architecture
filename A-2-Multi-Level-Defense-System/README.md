# A-2 Multi-level defense system

## Architecture

```mermaid
flowchart LR
    Client -->|public HTTP :8080| L1["LB-1 · 10s per-client count"]
    TG["Traffic generator container"] -->|simulated clients · :18080| L1
    L1 -->|count ≤ 100| L2["LB-2 · trusted L1 count"]
    L1 -->|count > 100| L3["LB-3 · trusted L1 count"]
    L2 -->|0–50| C1["C1 · 2 CPU / 2 GiB"]
    L2 -->|51–100| C2["C2 · 1.5 CPU / 1.5 GiB · 20 Mbit/s"]
    L3 -->|101–150| C3["C3 · 1 CPU / 1 GiB · 5 Mbit/s"]
    L3 -->|151+| C4["C4 · 0.5 CPU / 0.5 GiB · 1 Mbit/s"]
    C1 --> DB[(MySQL 8.0)]
    C2 --> DB
    C3 --> DB
    C4 --> DB
```

This is the X=100 configuration: X=100, Y=X/2=50, and Z=1.5X=150 requests per source IP per rolling 10-second window. LB-1 is the public entry point on port 8080; LB-2 and LB-3 are parallel branches. The stack has four application containers (C1–C4) and one on-demand traffic-generator service. Backend ports are private to the Compose network. Port 18080 is a test-only listener published on host loopback; it accepts simulated `X-Forwarded-For` addresses and must not be exposed beyond localhost. MySQL and the dashboard are supporting services. The dashboard (`localhost:3001`) and localhost-only HAProxy stats page (`localhost:9999`) are observability endpoints, not application entry points.

## Rate definitions and boundaries

The rate is HAProxy's `http_req_rate(10s)` for a client's requests in the rolling 10-second stick-table window. A new request is tracked before LB-1 evaluates the counter. With X=100, Y=50, and Z=150, routing uses these inclusive ranges:

| L1 observed count | Destination | Branch-local category |
|---:|---|---|
| 1–50 | LB-2 | 1–50 → C1 |
| 51–100 | LB-2 | 51–100 → C2 |
| 101–150 | LB-3 | 101–150 → C3 |
| 151+ | LB-3 | 151+ → C4 |

HAProxy stick tables are local to each HAProxy process in this Compose setup; there is no peers/state replication. LB-1 is the authoritative counter. On port 8080 it overwrites incoming `X-Forwarded-For` with the address of the connected client and adds `X-A2-Client-Rate` with its current count. The localhost-only test listener on port 18080 instead tracks the explicitly supplied simulated IP. LB-2 and LB-3 keep local branch counters for observability, but choose the destination using LB-1's count header. Thus LB-3 does not mistake its partial branch count for the client's total rate.

A high request rate is only a routing category. It does not prove malicious intent. This is a local/dev demonstration; L1 sees the network source IP. To preserve real client addresses in deployment, configure a trusted upstream proxy and only accept forwarded addresses from that proxy.

## Resource limits and bandwidth

Compose applies CPU and memory limits to each backend. In Compose, `2G`, `1536M`, and similar values are binary byte limits (GiB/MiB in practice).

The `tc-c2`, `tc-c3`, and `tc-c4` helper containers share each backend's network namespace and apply Linux TBF egress shaping with `tc`. C1 has no added qdisc. Defaults are C2 20 Mbit/s, C3 5 Mbit/s, and C4 1 Mbit/s; override them with `C2_EGRESS_MBIT`, `C3_EGRESS_MBIT`, and `C4_EGRESS_MBIT` in the environment or `.env`. The shaper sidecars need `NET_ADMIN`; the Node app container does not.

This configuration shapes **egress from the backend container** (HTTP responses and other traffic it sends). A root qdisc does not limit packets arriving at the container. To shape ingress too, Linux needs an IFB device: attach an ingress qdisc to `eth0`, redirect packets with `tc action mirred egress redirect dev ifb0`, then place a TBF qdisc on `ifb0`. IFB support depends on the host kernel/module (`ifb`); it is intentionally not enabled by this portable Compose file. Shaping the opposite direction can be done on the Docker host's backend veth instead. Rate limiting caps throughput; when offered load exceeds the rate, the queue increases latency until packets drain or the configured queue limit drops them.

## Deploy and validate

From this directory:

```sh
docker compose up --build -d
docker compose up -d --force-recreate l1
docker compose ps
docker compose logs -f l1 l2 l3 c1 c2 c3 c4
```

The forced L1 recreate applies the localhost-only test port and reloads its bind-mounted HAProxy configuration.

Open <http://localhost:3001/> for live tier/backend health and CPU/memory readings. Open <http://localhost:9999/stats> for L1 HAProxy stats (credentials: `admin` / `ChangeThisPassword`). Backend HTTP responses include `X-Backend-Instance`; application logs include the instance ID, request ID, path, status, timing, source IP, and request headers with credentials redacted.

Check each HAProxy config against the HAProxy 3.2 image:

```sh
docker compose run --rm --no-deps l1 haproxy -c -f /usr/local/etc/haproxy/haproxy.cfg
docker compose run --rm --no-deps l2 haproxy -c -f /usr/local/etc/haproxy/haproxy.cfg
docker compose run --rm --no-deps l3 haproxy -c -f /usr/local/etc/haproxy/haproxy.cfg
```

Check applied egress shaping:

```sh
docker compose exec tc-c2 tc qdisc show dev eth0
docker compose exec tc-c3 tc qdisc show dev eth0
docker compose exec tc-c4 tc qdisc show dev eth0
```

The backend containers log to stdout and to individual Docker named volumes. Follow output with `docker compose logs -f c1 c2 c3 c4`; inspect a file with `docker compose exec c1 sh -c 'tail -f /app/logs/application.log'`. `docker compose down` preserves database and log volumes. `docker compose down -v` deletes them, including database data.

## Controlled routing demonstration

Run this on the same host as the Compose stack:

```sh
node test-routing.js
```

It waits 11 seconds for previous probe traffic to leave HAProxy's 10-second measurement window, then sends 260 GET requests to `/api/health`, concurrency 5, without spoofing `X-Forwarded-For`. The request count is bounded to 250–300 and the target is local by default. It prints the number of responses served by C1–C4 using `X-Backend-Instance`, throughput, and p50/p95 latency. The burst must fit inside 10 seconds for all four categories to appear; set `CONCURRENCY=10` (maximum) or reduce machine contention if the script reports a longer duration. Other clients sharing the same source IP can affect the counts. The backend does not apply its own rate limiter; HAProxy routes requests according to the configured thresholds.

For smaller route/auth smoke checks, use `node test-a2.js` (`COUNT` 1–100, concurrency 1–5). That script intentionally spreads route batches out and is not the threshold-boundary demonstration.

Three scripts model different request volumes per simulated source IP. Run them from the host with `node traffic-tests/clients-200.js`, `node traffic-tests/clients-100.js`, or `node traffic-tests/clients-3-4.js`. By default, they create four, four, and twenty distinct client IPs respectively. Set `CLIENTS` to change the number of clients and `CONCURRENCY` to adjust each client's bounded request concurrency. They report backend distribution, HTTP/network failures, throughput, p50, p95, and maximum end-to-end response time.

The same scripts can run inside the Compose traffic-generator container, which targets `l1:18080` over the private Docker network:

```sh
docker compose run --rm traffic-generator
docker compose run --rm -e TRAFFIC_SCRIPT=clients-200.js traffic-generator
docker compose run --rm -e TRAFFIC_SCRIPT=clients-100.js traffic-generator
```

The default container run uses the 3–4 request profile. `clients-200.js` should split each client's burst approximately 50/50/50/50 over C1–C4 if all 200 requests arrive inside the same 10-second window. `clients-100.js` should send approximately 50 each to C1 and C2, with none to C3/C4. `clients-3-4.js` should route all requests to C1. To inspect all four rate boundaries through one actual source IP, run `node test-routing.js` after previous traffic has aged out of the 10-second window.

For the continuous changing-IP probe, run `node test.js`. It simulates a new client IP per request and is restricted to `http://localhost:18080`; do not point it at port 8080, where L1 correctly discards client-supplied forwarding headers and sees the load generator's real source IP. With a fresh test window, each newly generated IP should generally route to C1 because its per-IP count stays below 50.

### Different client patterns

The two scripts in `traffic-tests/` use only `http://localhost:18080`, which is bound to host loopback. They pass reserved documentation-only IPs in `X-Forwarded-For`; the dedicated test frontend tracks those values, while the public port 8080 continues to overwrite client-supplied forwarding headers.

```sh
node traffic-tests/genuine-users.js
node traffic-tests/load-generators.js
```

`genuine-users.js` simulates 1–20 clients. Each gets a different IP, sends a random 1–30 product requests, and waits between requests. `load-generators.js` simulates 1–8 clients; each uses one IP for a random 1–200 CPU-work requests before the next client gets a new IP. Its maximum is 1,600 requests per run and concurrency is capped at 20. Both report per-backend response counts, HTTP statuses, throughput duration, and p50/p95 latency. The load script only routes to C4 for a client whose random batch reaches at least 151 requests inside the 10-second window; rerun it if no batch does. Use the dashboard and `docker stats` to compare backend CPU and memory while the scripts run. The backend has no application-level rate limiter.

Stop the stack with:

```sh
docker compose down
```
